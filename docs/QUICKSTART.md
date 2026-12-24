# Gather 下载后怎么用

这份指南面向第一次下载 Gather 的人。应用不需要账号，打开文稿不需要联网；Markdown 文件始终留在你选择的本地文件夹。

当前公开版本是 [`v0.3.3`](https://github.com/hhxpoint/gather/releases/tag/v0.3.3) 未签名正式版（含文献库、PDF 阅读、批注笔记、翻译与 AI 伴读，并保留 Markdown 写作能力）。Windows 安装器可能触发 SmartScreen；Linux 图形会话、IME 与字体回退尚未实测。遇到问题请附系统版本与终端输出。

> **阅读顺序**：第 1–2 节是 v0.3.3 的下载与安装校验；装好后文献工作台的使用直接看第 9 节。第 3–8 节记录的是历史 `v0.1.0` 纯写作安装包的界面操作（其中 Markdown 编辑、文件安全与导出机制在 v0.3.3 的笔记与文稿编辑中仍然沿用）。历史 `v0.1.0` 安装包仍可在 [v0.1.0 Release](https://github.com/hhxpoint/gather/releases/tag/v0.1.0) 下载。

## 1. 选择并校验下载

| 系统 | 建议文件 | 适用方式 |
| --- | --- | --- |
| Windows 10/11 x64 | `Gather-Setup-0.3.3.exe` | 安装版（推荐），创建开始菜单/桌面快捷方式 |
| Windows 10/11 x64 | `Gather-Portable-0.3.3.exe` | 单文件运行，不经过安装器 |
| Linux x86_64 | `Gather-0.3.3-linux-x86_64.AppImage` | 单文件 AppImage |
| Debian / Ubuntu amd64 | `Gather-0.3.3-linux-amd64.deb` | 系统包管理器安装 |

下载页：[项目站下载区](https://hhxpoint.github.io/gather/#download) · [GitHub Release](https://github.com/hhxpoint/gather/releases/tag/v0.3.3)

可选校验：

```powershell
# Windows PowerShell
Get-FileHash .\Gather-Setup-0.3.3.exe -Algorithm SHA256
```

```bash
# Linux：把 SHA256SUMS.txt 与安装包放在同一目录
sha256sum -c SHA256SUMS.txt
```

完整 SHA-256 列表见 [Release 的 SHA256SUMS.txt](https://github.com/hhxpoint/gather/releases/download/v0.3.3/SHA256SUMS.txt)。

## 2. 安装或直接运行

### Windows 安装版

1. 双击 `Gather-Setup-0.3.3.exe`。
2. 若 SmartScreen 提示“未知发布者”，确认文件来源与 SHA-256 后，选择“更多信息 → 仍要运行”。这是未签名正式版的预期行为。
3. 选择安装目录，完成安装，从开始菜单或桌面启动 Gather。覆盖安装不会删除 `%APPDATA%\Gather` 下的文献库与配置（卸载默认也不删该目录）。

### Windows 便携版

双击 `Gather-Portable-0.3.3.exe` 即可运行，不需要安装。它仍会在用户配置目录保存窗口、文献库与恢复快照，不是“配置完全随文件走”的绿色版。

### Linux AppImage

```bash
chmod +x Gather-0.3.3-linux-x86_64.AppImage
./Gather-0.3.3-linux-x86_64.AppImage
```

如果系统缺少 FUSE 2 运行库，按发行版安装对应的 FUSE 2 包后再运行。Linux 桌面启动是当前最需要真实反馈的部分，尚未进入已验证矩阵。

### Linux deb

```bash
sudo apt install ./Gather-0.3.3-linux-amd64.deb
```

安装后从应用菜单启动 Gather，或在终端运行 GUI 可执行文件 `gather`。需要 GTK3、NSS、ALSA 等 Electron 运行库。

## 3. 第一次打开（第 3–8 节适用于 v0.1.0 纯写作界面）

> 如果你安装的是 **v0.3.2**，主界面是「文库 / 阅读 / 设置」标签体系，请直接看[第 9 节](#9-文献工作台v032-与源码构建)；下面第 3–8 节描述的是 `v0.1.0` 纯 Markdown 写作安装包的界面。

首次启动会显示一篇示例文稿，标题是“未命名文稿”。它只是起步内容，不会上传到任何服务器。

- **打开已有文稿**：`Ctrl+O`。当前公开构建只提供 Windows/Linux 安装包。
- **打开整个文件夹**：`Ctrl+Shift+O`。侧栏会递归列出 Markdown 文稿，点击即可切换。
- **另存为新文件**：`Ctrl+Shift+S`，选择保存位置和文件名。
- **保存修改**：`Ctrl+S`。Gather 不会自动改写原文件；标题栏的未保存标记消失才表示已写盘。

桌面端当前没有单独的“新建空白文稿”菜单。要在桌面端开始一篇新文稿，可以直接改写首次出现的未命名文稿并用“另存为”保存，或先用任意编辑器创建一个 `.md` 文件再打开。

## 4. 常用操作

| 操作 | 快捷键 / 位置 |
| --- | --- |
| 打开文件 | `Ctrl+O` |
| 打开文件夹工作区 | `Ctrl+Shift+O` |
| 保存 / 另存为 | `Ctrl+S` / `Ctrl+Shift+S` |
| 查找 / 替换 | `Ctrl+F` / `Ctrl+H` |
| 在工作区中查找 | `Ctrl+Shift+F` |
| 切换实时预览 | `Ctrl+Shift+P` |
| 阅读模式 | `Ctrl+Shift+R` |
| 专注模式 | `Ctrl+Shift+Enter` |
| 退出阅读/专注 | `Esc` |
| 导出 PDF | `Ctrl+Shift+E`，或“文件 → 导出 PDF…” |
| 导出 HTML | “文件 → 导出 HTML…” |

阅读模式包含目录、全文查找、代码语法高亮和纸色/夜读主题。专注模式隐藏侧栏与工具条，只留正文；`Esc` 返回。

## 5. 文稿、恢复与隐私

- 文稿保存在你打开或另存为的本地路径；Gather 不建立云端副本，也不要求登录。
- 未保存内容会定期写入恢复快照：Windows 为 `%APPDATA%\Gather\recovery`，Linux 通常为 `~/.config/Gather/recovery`。它是崩溃恢复，不是自动保存原文件。
- 强杀或崩溃后重启，应用会显示恢复横幅；点击恢复后仍需主动保存。
- 如果磁盘文件被其他程序修改，保存会被拒绝，并让你选择载入磁盘版本或另存为。不会静默覆盖外部内容。
- 恢复快照未加密，依赖操作系统账户权限；重要文稿仍应使用 `git` 或外部备份。
- 远程图片不会自动加载；文档目录内的本地图片会经边界校验后预览。

## 6. 升级与卸载

当前没有自动更新。新版本需要回到 [GitHub Releases](https://github.com/hhxpoint/gather/releases) 手动下载；不要从第三方站点获取安装包。

- **Windows 安装版**：设置 → 应用 → 已安装的应用 → Gather → 卸载。用户配置与恢复快照可能保留在 `%APPDATA%\Gather`，确认不再需要后再手动删除。
- **Windows 便携版**：删除 exe 即可；用户配置仍在 `%APPDATA%\Gather`。
- **AppImage**：删除 `.AppImage` 文件即可。
- **deb**：`sudo apt remove gather`。用户配置仍在 `~/.config/Gather`。

## 7. 遇到问题

| 现象 | 先检查 |
| --- | --- |
| Windows 提示“Windows 已保护你的电脑” | 确认下载来源为 `github.com/hhxpoint/gather`，核对 SHA-256；未签名正式版需要“更多信息 → 仍要运行” |
| Linux 双击 AppImage 没反应 | 先 `chmod +x`，再从终端运行看错误；检查 FUSE 2 与 GTK3/NSS 运行库 |
| 打开文件后无法保存 | 检查目录写权限、磁盘空间与文件是否只读；冲突横幅表示外部内容已变化 |
| 重启后出现“恢复快照” | 点击恢复，确认内容后用 `Ctrl+S` 保存；丢弃会删除该快照 |
| 切换文稿提示未保存 | 先保存或明确丢弃；Gather 不会静默替你选择 |
| 需要报告问题 | 附操作系统、Gather 版本、复现步骤、终端/界面错误文本；不要附带真实隐私文稿 |

## 8. 当前边界

- 安装包未签名，没有自动更新、升级/回滚或干净 VM 安装矩阵。
- Linux AppImage/deb 已构建并上传，但尚未在 Linux 图形会话、IME、字体回退与 200% 缩放下验收。
- 桌面端仍缺少阅读标注、精确段落/字符同步、打印专用版式、工作区树形新建/重命名/删除、跨文稿替换和 AI/RAG/DOCX。
- 详细验证证据与未验证项见 [VERIFICATION](VERIFICATION.md)；崩溃恢复、冲突拒绝与导出实现见 [README](../README.md) 与 [ADR](adr/)。

## 9. 文献工作台（v0.3.3 与源码构建）

v0.3.2 公开安装包和 `v0.3.2` tag / `main` 源码都是文献阅读与管理工具：SQLite 文献库、多窗口、流式 PDF 阅读器、批注/笔记/翻译/AI。第 1–8 节的写作能力仍是底层（笔记就是 Markdown）。**下面的快捷键与界面在 v0.3.2 安装包和当前源码中都适用**。

### 源码构建

如果不想用安装包，也可以直接从源码运行与 `v0.3.2` 安装包一致的代码：

```bash
git clone https://github.com/hhxpoint/gather.git && cd gather
git checkout v0.3.2        # 与 v0.3.2 安装包同源；想要后续修复用 git checkout main
npm ci
npm run build -w @gather/desktop        # electron-vite build
npx electron apps/desktop                # 开发运行，数据在 %APPDATA%\Gather
```

> `v0.3.0` tag（`39bceab`）是文献工作台的初始打标快照，不含后来修掉的 16 处阅读器/检索/大纲细节与外部笔记并发覆盖修复（`all-fields` 检索参数计数、高 DPI 双重缩放、纸张滤镜、批注气泡焦点、回跳描框、2ms mtime 窗口外部修改漏检等，见 [DEBUG_LOG](DEBUG_LOG.md) P3-12 ~ P3-28）。这些修复已全部包含在 **`v0.3.1`** 及之后的安装包与 tag 中；日常跟进最新修复用 `main`。

打包 Windows 安装版：`cd apps/desktop && npx electron-builder --publish never -c.electronDist="<仓库绝对路径>/node_modules/electron/dist"`（本机避免重新下载 Electron；产物在 `apps/desktop/release/`，见 DEBUG_LOG P2-7/P3-8）。

### 第一次打开

- 首启会在 `%APPDATA%\Gather\library\` 建 `gather.sqlite`、`files/`、`notes/`。如果目录里有 0.2 的 JSON 数据，会自动迁移并显示"已从旧版数据完成迁移"横幅，原数据有备份。
- 界面是三个标签页体系：固定的「文库」标签 + 每篇文献一个阅读标签 + 「设置」标签；`Ctrl+T` 再开一个文库标签，`Ctrl+W` 关闭，`Ctrl+Shift+T` 重开刚关的，`Ctrl+Tab` 切换。
- 再次双击 exe、`Ctrl+N`、`Ctrl+Shift+N` 都会**新开一个独立窗口**共享同一文献库；关闭主窗口会驻留托盘，托盘菜单「完全退出」才真正退出。

### 导入文献

| 方式 | 操作 |
| --- | --- |
| 拖拽 | 把 `.pdf` 拖进任意窗口，松开即导入（可在设置里切换"管理=复制进库 / 链接=保留原位置"） |
| 文件 / 文件夹 | 右上角「添加文献」或 `文件` 菜单 |
| DOI / arXiv / 标题 | 「添加文献 → DOI / arXiv / 标题」，检索候选后一键入库，可勾选自动下载开放获取 PDF |
| BibTeX / RIS / CSL JSON | 「添加文献 → BibTeX / RIS / CSL」，粘贴或从文件导入 |
| 命令行 | `Gather.exe path\to\a.pdf` 首次启动会直接导入并打开 |

导入时读取 PDF 元数据并在后台联网补全标题/作者/摘要（Crossref/arXiv/Semantic Scholar/OpenAlex，可在设置关闭）；手动编辑过的字段不会被自动覆盖。全文索引在空闲时后台进行，状态栏显示进度，可取消。

### 阅读

- 选中文字弹出气泡：7 种颜色、高亮（`Alt+1`）/下划线（`Alt+2`）/便签（`Alt+3`），可写评论，「加入笔记」会把摘录与回跳链接写进笔记；`Alt+4` 框选区域并自动提取文字。跨页选区会按页分别生成批注；删除一条批注后可在底部提示条里撤销。
- `Ctrl+F` 页内查找（跨页命中高亮，`Enter`/`Shift+Enter` 上一处/下一处）；**触摸板双指捏合**或 `Ctrl+滚轮` 以光标为锚平滑缩放（放大后可用滚动条或双指滑动查看四周，点工具栏「适宽」一键回到页宽适配）；`[` / `]` 开关左侧目录栏与右侧笔记栏。
- 左栏：原生目录与智能目录可切换、页面缩略图、图表标题、参考文献（每条可一键入库）。
- 右栏：批注列表（按页分组、筛选、定位、删除）、笔记、翻译、AI 伴读。
- 选中文献后 `Ctrl+Enter` 向右分屏对照阅读，分屏顶部可开启同步滚动/同步缩放；**左右栏中间的分隔条可直接左右拖动调整比例**（双击恢复等宽，比例自动记住）。
- **全文对照翻译（v0.3.2 起；v0.3.3 起有明文按钮一键开启）**：最省事的方式是点阅读器工具栏的「全文对照翻译」按钮，或右侧「翻译」面板最上方的「开启全文对照翻译」——会自动左右分屏（左边原文、右边同页中文译文）、勾选同步滚动并开始翻译，再点一次「退出对照 / 退出全文对照翻译」关闭。也可以手动分屏后点右栏工具栏的「对照翻译」按钮，右栏每页按原位置显示中文译文：标题、正文、图题盖在同位置，图表、公式、参考文献、页眉页脚保持原样，作者名与邮箱不翻。工具栏显示「译 已完成/总数」，先译可见页，空闲时自动把全文翻完并缓存，下次秒开；失败的块保留原文，点「重试 N」补翻。用的是设置里的翻译引擎与术语表（未配 Key 时走 Edge，配了 OpenAI 兼容引擎就用它）；扫描版 PDF 没有文本层会提示不可用。再点一次按钮切回原文。
- **参考文献「入库」会连 PDF 一起下（v0.3.2 起）**：左栏「文献」页每条文献有「入库」「查库」。点「入库」先按 DOI/arXiv/标题核对库里是否已有（有就提示「已在库中」，不会重复入库），再联网检索元数据并校验标题确实是这一篇，然后从 arXiv 镜像 / OpenAlex / Semantic Scholar 找开放获取 PDF 下载落库，完成后提示「已入库并下载 PDF」；没有开放获取版本时保留为「无 PDF」条目并说明原因。「查库」按 DOI/arXiv/标题精确核对，而不是任意结果就算命中。
- **没有 PDF 的条目**：文库列表会标「无 PDF」，右键有「下载开放获取 PDF」「关联本地 PDF…」；打开这种条目不会卡在加载，而是显示「这篇文献还没有 PDF」和同样三个按钮（下载 / 关联本地 / 打开出版方页面）。下载带进度（「下载中 x / y MB」），大文件只要网络持续有数据就不会被掐断；之后再把同一篇的 PDF 拖进文库，会直接挂到这条已有条目上，不会变成两篇。
- `T` 翻译选中文字；气泡里的「解释」会带着选文打开 AI 伴读（需在设置配置 API Key 或 Ollama；未配置时显示本地规则速览）。
- 纸张主题（白纸/暖黄/羊皮纸/夜间）与阅读位置会自动保存；损坏 xref 的 PDF 会以急救副本打开并提示，原文件不会被修改。

### 文献库与引用

- 左栏智能视图（全部/星标/未读/最近/未分类/回收站）、集合树（右键新建/重命名/删除，拖拽条目归类）、标签 AND/OR 筛选；`Ctrl+B` 折叠左栏。
- 列表支持 `Shift`/`Ctrl` 多选、方向键移动、`Space` 开关右侧详情、`Enter` 打开、`Delete` 移入回收站（可撤销）。
- `Ctrl+Shift+C` 复制书目引用，`Ctrl+Shift+A` 复制文内引用（样式在设置/详情栏选择：GB/T 7714、APA、IEEE）；详情栏「引用与导出」或 `文件 → 导出所选` 可导出 BibTeX/RIS/CSL JSON。
- `Ctrl+K` 快速打开论文或执行命令（输入 `>` 查看命令）；`Ctrl+Shift+F` 聚焦文库搜索（范围可选全文/笔记/标签，全文命中会在条目下方显示页码与摘要）。
- `Ctrl+,` 打开设置，`?` 查看全部快捷键。
