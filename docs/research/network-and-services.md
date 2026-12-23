# 本机网络与外部服务实测（2026-12-23）

机器：Windows，1920×1080 主屏。Node 在 PATH 中默认 v20.18.0（npm 10.8.2），另有全局 bun 1.3.11。Playwright 浏览器缓存已有 chromium-1223 / chromium-1259。Electron 与 electron-builder 缓存（nsis、winCodeSign）均存在。

## 学术元数据 / PDF 接口（curl/node fetch 直连实测）
- `https://export.arxiv.org/api/query?id_list=1706.03762` → 200，0.31s（可用、快，优先用于 arXiv 元数据）。
- `https://arxiv.org/pdf/1706.03762` → 200，但 12s 内未下完（大 PDF 下载需要流式、进度条、长超时与可取消）。
- `https://api.openalex.org/works/https://doi.org/10.48550/arXiv.1706.03762` → 200，3.03s（可用，适合做 DOI 元数据与开放获取 PDF 链接回退）。
- `https://api.semanticscholar.org/graph/v1/paper/ARXIV:1706.03762?fields=title` → 200，0.59s（当前可用，但易 429，不能作唯一来源，需退避与缓存）。
- `https://api.crossref.org/works/...`（带示例 mailto）→ 429（需要带真实感的 UA/重试退避/多源回退，不能单押）。
- `https://api.github.com` → 200，0.93s。
- `https://api.mymemory.translated.net/get?...` → 200，可用作兜底翻译（注意匿名额度有限，需缓存与分批）。

## 翻译通道实测
1. `https://edge.microsoft.com/translate/auth` → 404（旧 token 地址已失效，不要用）。
2. `https://api-edge.cognitive.microsofttranslator.com/translate` 无 token 不可用。
3. **`https://edge.microsoft.com/translate/translatetext?from=en&to=zh-CHS&api-version=3.0` 可用（200）**：
   - Headers 需带 Edge UA、`Origin: https://www.microsoft.com`、`Referer: https://www.microsoft.com/`。
   - **Body 必须是 JSON 字符串数组**：`["第一段", "第二段"]`，不能是 `[{Text:...}]` 或对象小写（对象会报 400 解析错误）。
   - 响应：`[{"translations":[{"text":"...","to":"zh-Hans"}]}]`。
4. Google `translate.googleapis.com` 和 `clients5.google.com` 在本机均超时，不作默认也不作硬依赖。
5. 术语坑实测：直接翻 `Attention Is All You Need... Transformer` 会把 Transformer 译成“变形金刚”。
   - 解决：`__TERM0__` 形式占位符在 Edge 返回中原样保留（已验证 `__TERM0__` 输出保留，语序正常）。
   - 实现：翻译前用词表（内置 ML/CS/数学术语 + 用户术语表，长词优先）把术语替换为 `__GTERM0__` 等 token，翻译后还原为目标译法（默认保留英文缩写或学科固定译法）。
   - 支持用户配置 OpenAI-compatible API（baseURL/apiKey/model）做大模型学术翻译、段落解释、全文问答与总结；API Key 在 Electron main 进程用 `safeStorage` 加密落盘，绝不写明文到 localStorage，也绝不自动读取其他软件配置里的密钥。
6. 本地 Ollama 未运行（11434 无响应），无相关 API Key 环境变量。可提供“连接本地 Ollama / 自定义 OpenAI 兼容接口”的设置项与连接测试按钮。

## Zotero 本机情况
- 安装于 `C:\Program Files\Zotero`，当前未运行（127.0.0.1:23119 不通）。
- 默认 `C:\Users\卒星轩\Zotero\zotero.sqlite` 及乱码目录副本均为 0 条目、0 PDF 附件、0 批注、0 集合。
- 结论：不需要优先做 sqlite 底层迁移，重点做好 PDF 直接导入、BibTeX / RIS / CSL JSON 导入导出、复制引用（APA/GB/T 7714/BibTeX/CSL JSON），并预留 Zotero 本地 API 导入选项（可选）。

## 桌面多窗口硬约束（来自用户历史明确反馈）
- 不得做成单实例只聚焦旧窗口。
- 再次启动 exe → 在已有后端进程中**新开一个独立窗口**（共享同一文献库、设置、批注与文件存储）。
- 菜单/侧栏/快捷键 `Ctrl+Shift+N` 提供「新建窗口」。
- 多窗口同时修改同一条目需要版本号/updatedAt 乐观并发或广播刷新（`webContents.send` 广播 `library:changed`），避免旧窗口覆盖新数据。

## 测试与安装安全
- Electron UI 测试优先用 Playwright `_electron.launch`（DOM 选择器、选区构造、截图、性能计时、多窗口数量断言）。
- 原生桌面最终验收用 Computer Use 只读观察/截图/点击非破坏性控件；不用 UI 自动化跑安装程序（避免额外确认边界）。
- 安装走 NSIS 静默参数（Git Bash 需 `MSYS_NO_PATHCONV=1`），安装前确认无旧版本进程正在写库，保留用户数据目录。
