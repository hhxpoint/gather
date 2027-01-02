# Gather 验证矩阵

快照日期：2026-12-22。这里记录“实际执行过什么”，并明确哪些平台/场景没有执行。过时结果应更新或标注为历史基线，不能把计划写成结论。文中的 Phase 0/1/2 是历史里程碑标签；当前公开版本是 `0.1.0`，`0.2.0`（论文阅读器）已本地构建、未发布。

## 环境

| 环境 | 版本/说明 |
| --- | --- |
| 本地系统 | Windows 11 x64 |
| 本地 Node | Electron 38.8.6 内置 Node 22.22.0（系统默认 Node 20 不支持所需的 `require(ESM)`） |
| CI | GitHub Actions `ubuntu-latest` 与 `windows-latest`，Node 24 |
| 桌面壳 | Electron 38 + electron-vite 4 |
| PDF 引擎 | pdfjs-dist 6.5.438（worker 以同源 `.mjs` 资产加载，CSP 不放宽） |
| 论文解析 | `@gather/paper-core` 0.2.0，纯 TypeScript 零依赖 |
| 编辑器 | CodeMirror 6 + Lezer |
| 仓库 | `hhxpoint/gather`，main |

## 可复现命令

```bash
npm ci
npm run typecheck

# Windows 本地（使用 Electron 自带 Node 22）
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/electron.exe \
  ./node_modules/vitest/vitest.mjs run --config vitest.config.ts

# Linux/macOS 或 Node 22/24
npm test

npm run build
node packages/cli/dist/cli.js doctor --json

# 未签名便携目录包（不依赖 electron-builder 网络工具）
npm run stage -w @gather/desktop

# Windows 产物
apps/desktop/release/win-unpacked/Gather.exe
```

本地 `npm test` 需要 Node 22/24；系统 Node 20 会在 `sanitize-html` 的 ESM 依赖链或 Vitest reporter 上失败。

## 自动化测试清单

当前 20 个测试文件、158 个测试（Windows 上 156 通过、2 个 POSIX-only 测试跳过；Ubuntu CI 预期全部执行）。0.2.0 新增 4 个 `paper-core` 测试文件共 32 用例；原有 16 个文件数量未变，仅 `workspace-search.test.ts` 夹具补 `kind: 'markdown'`：

| 文件 | 数量 | 覆盖 |
| --- | --- | --- |
| `packages/paper-core/test/tokenize.test.ts` | 5 | transform 求字号与页外 token 剔除、保留带空格的空白 token、基线聚类与按 x 排序、按水平间隙（非字距）补空格、输入乱序仍自上而下 |
| `packages/paper-core/test/layout.test.ts` | 10 | 合成双栏页 gutter 检测、窄页不切栏、行数太少不切、左栏先读且全宽行原位、单栏保序、垂直间隙分段、字号变化分段、小写续行修复断词、大写续行保留复合词、普通行空格拼接 |
| `packages/paper-core/test/structure.test.ts` | 13 | 编号标题、关键词标题、图表标题、参考文献条目、顶部/底部边缘带判页眉页脚、首块最大判 title、普通段落为 body、字符数加权中位正文字号、`[n]` 拆分、`n.` 回退、DOI/arXiv/年份解析、无标识符返回 null、分级大纲构建 |
| `packages/paper-core/test/parse.test.ts` | 4 | 端到端组装 pages/outline/references/fullText 与 schema 版本、左栏先于右栏、标题块检测、空输入 |
| `packages/core/test/markdown.test.ts` | 7 | GFM、HTML 清洗、链接/图片协议、A4 打印规则、文档模板、计数 |
| `packages/core/test/text-format.test.ts` | 10 | LF/CRLF/BOM、混合行尾、无结尾换行、跨 IPC 校验 |
| `packages/editor/test/text-commands.test.ts` | 6 | 选区包装、行前缀、插入 |
| `packages/editor/test/live-preview.test.ts` | 6 | 图片/链接语法、转义 label、http/https 判定、畸形输入 |
| `apps/desktop/test/image-preview.test.ts` | 5 | 本地图片 data URI、编码文件名、目录逃逸/绝对/远程/缺失拒绝、缓存 |
| `apps/desktop/test/external-links.test.ts` | 10 | http/https 放行、危险协议/凭据/畸形值拒绝 |
| `apps/desktop/test/workspace.test.ts` | 5 | 工作区递归/跳过目录/排序、目录边界、绝对路径/穿越/缺失/目录拒绝 |
| `apps/desktop/test/workspace-search.test.ts` | 10 | 字面量大小写、正则/非法模式、BOM+CRLF 行号、每行/总量上限、二进制/超大文件跳过、预览 span、目录逃逸拒绝 |
| `apps/desktop/test/session.test.ts` | 10 | 窗口矩形归一化/副屏/最小尺寸、异步与同步往返、损坏/版本、工作区会话根/相对路径与清除 |
| `apps/desktop/test/reading-utils.test.ts` | 5 | ATX/Setext 标题、fenced code 跳过、标题清理、最近标题源行映射、HR/引用不误判 |
| `apps/desktop/test/file-io.test.ts` | 11 | 真实临时目录 round-trip、外部修改拒绝、Save As、20 MiB、POSIX 只读目录 |
| `apps/desktop/test/file-watcher.test.ts` | 4 | 外部修改、自写忽略、删除/重建、轮询差异 |
| `apps/desktop/test/recovery.test.ts` | 9 | 快照读写/覆盖/丢弃/损坏/写删串行、注入失败、POSIX 只读目录 |
| `apps/desktop/test/atomic-write.test.ts` | 9 | ENOSPC/EIO/EACCES、sync/close/rename 失败清理 |
| `apps/desktop/test/file-errors.test.ts` | 10 | OS 错误中文映射、IPC 前缀清理 |
| `apps/desktop/test/export-html.test.ts` | 9 | 相对图片 data URI、URL 编码文件名、目录逃逸拒绝、SVG/缺失告警、代码块不误伤、远程/data 图片、目录消失、文件名清洗 |

Phase 1 CI 基线：

- 阅读工具批次：PR CI [45126930876](https://github.com/hhxpoint/gather/actions/runs/45126930876) 与 main CI [45127144335](https://github.com/hhxpoint/gather/actions/runs/45127144335)：Ubuntu 126 个测试全过（含 2 个真实 POSIX 只读目录测试）；Windows 124 通过、2 个 POSIX-only 跳过；typecheck、build 与 CLI `doctor --json` 均成功。阅读查找/目录/代码高亮没有自动化 UI 测试，由真实窗口验收。
- 阅读批次：PR CI [45121158938](https://github.com/hhxpoint/gather/actions/runs/45121158938) 与 main CI [45121313100](https://github.com/hhxpoint/gather/actions/runs/45121313100)：Ubuntu 121 个测试全过（含 2 个真实 POSIX 只读目录测试）；Windows 119 通过、2 个 POSIX-only 跳过；typecheck、build 与 CLI `doctor --json` 均成功。阅读/专注模式没有自动化 UI 测试，由真实窗口验收。
- 会话批次：PR CI [45109905613](https://github.com/hhxpoint/gather/actions/runs/45109905613) 与 main CI [45110083947](https://github.com/hhxpoint/gather/actions/runs/45110083947)：Ubuntu 121 个测试全过（含 2 个真实 POSIX 只读目录测试）；Windows 119 通过、2 个 POSIX-only 跳过；typecheck、build 与 CLI `doctor --json` 均成功。窗口/工作区恢复没有自动化 UI 测试，由真实重启/强杀验收。
- 工作区搜索批次：PR CI [45101872501](https://github.com/hhxpoint/gather/actions/runs/45101872501) 与 main CI [45102037935](https://github.com/hhxpoint/gather/actions/runs/45102037935)：Ubuntu 111 个测试全过（含 2 个真实 POSIX 只读目录测试）；Windows 109 通过、2 个 POSIX-only 跳过；typecheck、build 与 CLI `doctor --json` 均成功。`utilityProcess` 生命周期与搜索 UI 没有自动化测试，超时/跳转由真实窗口验收。
- 搜索批次：PR CI [44985468467](https://github.com/hhxpoint/gather/actions/runs/44985468467) 与 main CI [44985572444](https://github.com/hhxpoint/gather/actions/runs/44985572444)：Ubuntu 101 个测试全过（含 2 个真实 POSIX 只读目录测试）；Windows 99 通过、2 个 POSIX-only 跳过；typecheck、build 与 CLI `doctor --json` 均成功。搜索面板没有新增自动化 UI 测试，替换/撤销由真实窗口验收。
- 工作区批次：[44983062214](https://github.com/hhxpoint/gather/actions/runs/44983062214)：Ubuntu 101 个测试全过（含 2 个真实 POSIX 只读目录测试）；Windows 99 通过、2 个 POSIX-only 跳过；typecheck、build 与 CLI `doctor --json` 均成功。首轮 Windows 8.3 短路径失败，修复 `resolveWorkspaceFile` 与测试后复跑通过。
- 预览批次：[44974544499](https://github.com/hhxpoint/gather/actions/runs/44974544499)：Ubuntu 96 个测试全过（含 2 个真实 POSIX 只读目录测试）；Windows 94 通过、2 个 POSIX-only 跳过；typecheck、build 与 CLI `doctor --json` 均成功。
- 导出批次：[44917922628](https://github.com/hhxpoint/gather/actions/runs/44917922628)：Ubuntu 75 个测试全过（含 2 个真实 POSIX 只读目录测试）；Windows 73 通过、2 个 POSIX-only 跳过；typecheck、build 与 CLI `doctor --json` 均成功。
- 恢复批次：[44885022294](https://github.com/hhxpoint/gather/actions/runs/44885022294)（40 个测试）。
- 故障注入批次：[44886639093](https://github.com/hhxpoint/gather/actions/runs/44886639093)（63 个测试）。
- 可复现性批次：[44888732915](https://github.com/hhxpoint/gather/actions/runs/44888732915)：Ubuntu 65 个测试全部通过（含 2 个真实 POSIX 只读目录测试）；Windows 63 通过、2 个 POSIX-only 跳过，job 成功。
- 打包 spike：[44892062198](https://github.com/hhxpoint/gather/actions/runs/44892062198)：类型检查、65 个测试、构建与 CLI 冒烟通过；CI 不执行 staging 脚本，打包运行是本机手工验证。
- Phase 0：Windows/Ubuntu [44870544811](https://github.com/hhxpoint/gather/actions/runs/44870544811) 全绿；Pages [44870544823](https://github.com/hhxpoint/gather/actions/runs/44870544823) 成功。

## Windows 真实窗口矩阵

已实际执行：

- 生产构建启动、窗口显示、编辑器加载。
- 打开 Markdown、源码/实时预览切换、编辑、保存、另存为。
- BOM + CRLF 文稿保存后 42 字节逐字节一致。
- 打开 20 MiB+1 文件被拒绝，当前文稿保持不变，状态无 IPC 前缀。
- 编辑 `crlf-bom.md` 后打开 `lf.md`，Ctrl+Z 不回到上一篇。
- 外部改写后 Ctrl+S 被拒绝，外部内容保留；“另存为”恢复成功。
- 编辑后等待快照、`taskkill /F` 强杀、重启显示恢复横幅；恢复后保存清除快照。
- 未命名文稿快照恢复并通过另存为落盘。
- 外部改写/删除触发实时提示；载入磁盘版本成功。
- 从恢复快照进入路径文稿后，外部改写仍触发提示。
- 打开另一个文件后旧恢复快照保留在 userData。
- 原子写入重构后正常保存成功，目标目录无临时文件残留。
- CDP 实测生产 `file://` 响应带 CSP，内联脚本被 `script-src-elem` 阻止。
- Windows staged 目录包 `Gather.exe` 启动，打开 Markdown、编辑、保存成功；`resources/app` 路径、preload、renderer、userData 均正常。
- 最终 staging 构建打开合成文稿，通过文件菜单快捷键 `Ctrl+Shift+E` 打开导出 PDF 对话框；保存为 418,240 bytes。
- 同一窗口工具栏导出 HTML，保存为 273,742 bytes；状态栏分别显示“已导出 export-demo.pdf · 408 KB”“已导出 export-demo.html · 267 KB”。
- 预览构建打开 `preview-demo.md`：GFM 表格显示为真实 HTML 表格；点击后出现 `| 能力 |` 源码行，Control+End 离开后表格 widget 恢复。
- 本地图片预览 `complete=true`、natural 2560×2800、显示 567×520；点击后出现 `![Gather 编辑器真实界面](assets/gather-editor.png)` 源码行。
- 普通链接 Ctrl+点击触发系统浏览器，状态栏显示“已在系统浏览器中打开链接”；`javascript:` 外链 IPC 返回“只允许打开 http/https 链接。”。
- 工作区真实窗口：`gather-workspace-qa` 侧栏 3 个文稿，隐藏/依赖/非 Markdown 未出现；打开 `nested/笔记.md`、表格预览、脏状态确认与保存均成功。
- `Ctrl+Shift+O` 真实快捷键打开“打开 Markdown 工作区”，不再误触文件对话框。
- 查找替换真实窗口：`Ctrl+F` 打开中文面板，`Gather` 命中 7 处；`Ctrl+H` 聚焦替换；全部替换后正文更新；`Ctrl+Z` 恢复原文；Escape 关闭。
- 工作区搜索真实窗口：`Ctrl+Shift+F` 打开侧栏搜索，`Gather` 返回 8 处 / 4 个文稿；区分大小写 6 处 / 3 个文稿；正则日期 2 处 / 2 个文稿；非法正则显示错误；点击结果打开 `清单.md` 并定位到第 4 行第 7 列；760×600 视口无横向溢出。
- 搜索超时：60k 字符 `a` + `^(a+)+$` 在 8 秒被终止，UI 显示超时错误，应用继续运行；测试文件随后删除。
- 会话恢复真实窗口：窗口调整为 120,80,1000×700 后重启，位置/尺寸一致；最大化后重启实际 1920×1032，普通 bounds 保留；工作区与 `nested/笔记.md` 自动恢复。
- 会话降级：删除最后文稿后重启只恢复工作区并提示“上次文稿已不在文件夹”；重命名根目录后重启提示“记录已清除”；关闭工作区后重启不恢复。
- 会话与恢复快照：编辑后强杀重启，工作区/文稿恢复且恢复横幅出现；点击“恢复”得到未保存内容并进入脏状态。
- 专注模式真实窗口：header/toolbar/sidebar/footer 全部隐藏，编辑器可写，右上角退出胶囊存在；Esc 恢复，`Ctrl+Shift+Enter` 同样生效。
- 阅读模式真实窗口：680px 版心、引用、代码、表格、本地图片 data URI、进度 63.71%、纸色/夜读与 localStorage 持久化；隐藏编辑器 contenteditable=false，聚焦后插入文本长度不变；退出后 Undo 历史仍可恢复。

## 预览与链接矩阵

| 项 | 方式 | 结果 |
| --- | --- | --- |
| 表格 block widget | CodeMirror StateField + 核心清洗 HTML | 真实窗口渲染 3 列 4 行表格；点击/光标进入回源码，离开恢复 |
| 表格性能保护 | 阈值检查 | 文稿 >1.5 MiB、单表 >50k 字符或 >30 表时退回源码 |
| 本地图片 | 主进程 IPC + `realpath` + 8 MiB | `data:image/png;base64` 268,682 字符；点击回源码 |
| 图片目录边界 | 单元测试 | `../`、Windows 绝对路径、远程 URL、缺失、SVG 均返回 null |
| 图片缓存 | 5 秒 / 40 项 | 同一相对路径短时间内返回同一 data URI |
| 普通链接 | CDP 真实 Ctrl+点击 | 系统浏览器打开 `https://hhxpoint.github.io/gather/`；状态栏反馈 |
| 非法外链 | 主进程 + 单元测试 | `javascript:`/`file:`/`data:`/mailto/凭据/畸形值全部拒绝 |
| 远程图片 | 设计边界 | 显示“远程图片未自动加载”，不产生网络请求 |
| 高 DPI/缩放 | 未执行 | 预览图片按 CSS max-height 520 显示，未做 200% 缩放矩阵 |

## 查找替换矩阵

| 项 | 方式 | 结果 |
| --- | --- | --- |
| 打开查找 | 真实 `Ctrl+F` | 顶部中文面板出现，搜索框聚焦 |
| 匹配高亮 | 搜索 `Gather` | 7 个匹配 `.cm-searchMatch`，正文黄色高亮 |
| 打开替换 | 真实 `Ctrl+H` | 替换框获得焦点并选中当前替换文本 |
| 全部替换 | 面板“全部替换” | 正文 7 处变为 `Gather!`，doc 被标记未保存 |
| 撤销 | 编辑器 Ctrl+Z | 正文恢复原文；需要保存才清除脏标记 |
| 关闭 | Escape | 面板消失，正文保持 |
| 中文文案 | `EditorState.phrases` | 查找/替换/上一个/下一个/全部/区分大小写/正则/整词/全部替换/关闭 |
| 正则/大小写/整词组合 | 未逐项 | 开关可见；只用默认大小写不敏感搜索做了替换验收 |
| 搜索范围 | 设计边界 | 单文件查找/替换只作用于当前文稿；跨文稿查找见下一节，跨文稿替换未实现 |

## 工作区搜索矩阵

| 项 | 方式 | 结果 |
| --- | --- | --- |
| 打开 | 真实 `Ctrl+Shift+F` / 编辑菜单 | 侧栏切换为搜索面板，输入框聚焦，文件列表隐藏 |
| 字面量 | `Gather`，默认大小写不敏感 | 8 处 / 4 个文稿；包含 `GATHER` 与 `gather` |
| 区分大小写 | `Aa` 开启 | 6 处 / 3 个文稿；排除全大写与全小写 |
| 正则 | `2026-\d{2}-\d{2}` | 2 处 / 2 个文稿；行号 9 与 7 |
| 非法正则 | `(未闭合` | 显示“正则表达式无效”，无结果，不崩溃 |
| 空结果 | `不存在的词` | “0 处 · 0 个文稿”与空状态提示 |
| 点击跳转 | `nested/deep/清单.md:4:7` | 打开清单文稿，active line 第 4 行为“2. 搜索 Gather”，DOM selection 位于 `Gather` 前；无脏标记 |
| 关闭 | 侧栏搜索图标 | 搜索面板消失，恢复 4 个文稿列表 |
| 超时 | `^(a+)+$` + 60k `a` | 8 秒后显示“搜索超过 8 秒”，应用继续运行；独立进程被终止 |
| 预算 | 单元测试 | 200 条结果、2 MiB 单文件、64 MiB 总量、每行 3 条；二进制跳过并计数 |
| 路径边界 | 单元测试 | 伪造 `../outside/secret.md` 被跳过，不读取工作区外内容 |

## 会话与窗口矩阵

| 项 | 方式 | 结果 |
| --- | --- | --- |
| 窗口位置/尺寸 | 真实窗口 `resizeTo(1000,700)` + `moveTo(120,80)`，关闭重启 | `screenX=120 / screenY=80 / outerWidth=1000 / outerHeight=700` |
| 最大化 | 双击标题栏，关闭重启 | `window-state.json` 保留 120,80,1000×700 与 `maximized:true`；实际 1920×1032 |
| 屏幕外窗口 | 单元测试 `normalizeWindowState` | 无重叠时在主显示器居中；部分重叠时夹紧到工作区；最小 760×520 |
| 工作区 + 文稿 | 真实打开工作区/嵌套笔记，关闭重启 | 侧栏 3 个文稿，title `笔记.md · Gather`，状态“已恢复上次工作区与文稿 笔记.md” |
| 最后文稿缺失 | 删除 `nested/笔记.md` 后重启 | 工作区恢复到 2 个文稿，示例文稿保留，会话 `relativePath:null` |
| 根目录缺失 | 重命名工作区目录后重启 | 无侧栏，示例文稿保留，提示“上次工作区已不存在，记录已清除”，会话文件删除 |
| 显式关闭工作区 | 关闭后重启 | 不恢复工作区；窗口尺寸仍恢复；会话文件删除 |
| 与恢复快照共存 | 编辑后强杀，重启后点“恢复” | 横幅出现；恢复后内容包含未保存文本，标题变脏 |
| 损坏会话 | 单元测试 | 无效 JSON/版本/根/`../` 相对路径均返回空，不打开路径 |
| Linux/多显示器 | 未执行 | 未做 X11/Wayland 与真实拔插矩阵 |

## 专注与阅读矩阵

| 项 | 方式 | 结果 |
| --- | --- | --- |
| 专注模式 | header 按钮 / `Ctrl+Shift+Enter` | 四块 chrome `display:none`；编辑器保持可写；`focus-exit` 可见；Esc 恢复 |
| 阅读模式 | header 按钮 / `Ctrl+Shift+R` | `.reading-shell` 出现；正文 680px；header/toolbar/footer 隐藏 |
| 阅读排版 | 1184×755 staging | 标题、引用、代码、表格（568px 内容宽）、本地图片 naturalWidth 1184；无横向溢出 |
| 阅读进度 | 滚动到 1150px | `reading-progress` 63.71%，sticky 2px |
| 夜读 | 阅读 bar 切换 | `data-reading-theme=night`，背景 `rgb(28,33,29)`、正文 `rgb(217,215,202)`；`localStorage` 持久化 |
| 只读 | 阅读模式聚焦 `.cm-content` + `Input.insertText` | contenteditable=false；文本长度保持 524，无脏修改 |
| 撤销保留 | 插入 `UNDO-MARKER` → 进入阅读 → 退出 → Ctrl+Z | 标记移除，长度回到 524；编辑器从未卸载 |
| 阅读目录 | 真实阅读页面，点击标题 | 5 个标题；跳到第 3 项 `scrollTop=655`、进度 36.98%；当前标题高亮；Esc 关闭目录不退出阅读 |
| 阅读查找 | `Ctrl/Cmd+F` 等价入口，输入 `写作` | `1 / 2` → 下一个 `2 / 2`；CSS highlight all=2/current=1；无匹配显示“无匹配”并清空高亮 |
| 查找/目录 Esc | 真实键盘 | 第一次 Esc 关闭浮层并留在阅读；再次 Esc 才退出阅读 |
| 代码语法高亮 | 阅读 `ts` fenced code | 37 个 token span，含 `tok-keyword`/`tok-typeName`/`tok-definition`；无语言时保持纯文本 |
| 源行同步 | 编辑器 Ctrl+End → 阅读 → 退出 | 进入滚到后段；退出落回最后标题 `三、搜索与目录`（标题级近似） |
| 阅读导出 | 点击阅读 bar PDF | 打开“导出 PDF”保存对话框；取消后阅读保持；复用既有导出管线 |
| 阅读 760 | CDP `Emulation` 760×600 | 阅读正文 640px、无横向溢出；工具栏 328.8px |
| 远程图片 | 真实注入 `https://example.com/gather-remote.png` | DOM 无 http `img`，显示“远程图片未自动加载”占位；`performance.getEntriesByType("resource")` 无 example.com 请求 |
| 表格/图片/链接 | 真实阅读页面 | 本地图片经主进程 data URI；链接仅 http/https；表格与代码块由清洗 HTML 渲染 |

## 工作区矩阵

| 项 | 方式 | 结果 |
| --- | --- | --- |
| 目录扫描 | 真实临时目录/单元测试 | 递归列出 `.md/.markdown/.mdown/.mkd/.txt`；排序后 `a.md`、`nested/b.markdown`、`nested/deep/c.mdown`、`z.txt` |
| 跳过策略 | 单元测试 | `.hidden`、`node_modules`、`out`、非 Markdown 图片均不进入列表；符号链接不跟随 |
| 路径边界 | 单元测试 | `../outside`、绝对路径、缺失、目录、NUL、空字符串全部拒绝 |
| 真实侧栏 | staged Windows + 原生目录对话框 | 3 个文稿；`nested/笔记.md` 切换成功，当前项高亮 |
| 未保存确认 | 真实键盘/鼠标 | 修改后切换弹“当前文稿有未保存修改”，取消与确认路径均可用 |
| 工作区保存 | 真实 Ctrl+S | 状态“已保存 笔记.md · UTF-8 · LF”，侧栏保持当前项 |
| 快捷键 | 真实 `Ctrl+Shift+O` | 打开“打开 Markdown 工作区”，不再误触文件 |
| 最近工作区/树形/新建删除搜索 | 未实现 | 首版只做导航；刷新需手动 |
| 2000/深度 8 截断 | 未构造超限目录 | 代码有 `truncated` 与上限，真实超限目录未跑 |

## 导出与 PDF 矩阵

| 项 | 方式 | 结果 |
| --- | --- | --- |
| PDF 页面 | 隐藏 `BrowserWindow` + `printToPDF`，A4，`preferCSSPageSize` | 4 页；`%PDF-1.4` 头；418,240 bytes |
| PDF 文字 | `pdfjs-dist` `getTextContent()` | 4 页中文完整：标题、表格单元格、代码块、段落、列表 |
| PDF 视觉 | `pdfjs-dist` + `@napi-rs/canvas` 渲染 PNG | 页面 1/3 可见中文标题、GFM 表格、页边距与嵌入的本地截图 |
| PDF 工具误判 | `pdftotext -layout` | 仅抽到 Latin，中文为空；被 `pdfjs-dist` 结果推翻，不据此判定 PDF 缺字 |
| HTML 本地图片嵌入 | 文本检查 | 1 个 `data:image/png;base64`；0 个 `src="assets/gather-editor.png"`；1 个 `<table>`；`@page` 规则存在 |
| HTML 视觉 | headless Chrome 打开导出的 HTML 并截图 | 中文标题、表格、代码块和图片正常，无缺失资源图标 |
| 图片目录逃逸 | 单元测试（真实临时目录） | Windows 绝对路径告警、不嵌入；目录外 symlink 也会经 `realpath` 拒绝 |
| 非位图/缺失/目录消失 | 单元测试 | SVG、缺失文件、文稿目录删除都只产生告警，HTML 仍导出 |
| 导出写盘 | 真实窗口 + 原子写 | 目标文件生成；失败路径复用临时文件 + fsync + rename，不留下半文件 |
| 远程图片 | 设计边界 | 不内嵌为 data URI；打开 HTML 或打印 PDF 时依赖网络；本次合成文稿未依赖远程图 |
| DOCX / CLI PDF | 未实现 | 不应在站点或 README 声称可用 |

PDF 验收复现命令（PDF 渲染依赖已有 `pdfjs-dist`/`@napi-rs/canvas`；本仓库不把它们加入运行时依赖）：

```bash
# 文本与页面回渲染
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/electron.exe \
  /path/to/render-pdf.mjs

# 仓库内展示图来自真实 PDF 页面，不是 HTML 截图
docs/images/gather-pdf-export.png   # 952×1348，PDF 第 1 页
```

## 展示与站点

| 项 | 方式 | 结果 |
| --- | --- | --- |
| 产品截图 | staged Windows 应用 + CDP `Page.captureScreenshot` | 10 张真实截图：编辑器、恢复快照、外部修改拦截、表格预览、图片预览、文件夹工作区、查找替换、工作区搜索、阅读模式、阅读工具；无窗口装饰、无真实用户路径 |
| 示例内容 | 合成 Markdown，公开示例目录 `C:\Users\Public\...` | 不含真实用户文稿或账户 ID |
| 工作区搜索截图 | 1184×755，staged Windows + CDP | 61,289 bytes；侧栏 8 处 / 4 个文稿，清单文稿第 4 行激活，光标位于 `Gather` 前；SHA-256 `85a26ea2…` |
| 阅读模式截图 | 1184×755，staged Windows + CDP | 94,878 bytes；纸色 680px 版心、引用、进度线、夜读/返回编辑；SHA-256 `3c6dbcc4…` |
| 阅读工具截图 | 1184×755，staged Windows + CDP | 88,464 bytes；文内目录、token 高亮代码、表格与阅读工具栏；SHA-256 `b4462835…` |
| 本地站点构建 | `npm run build -w @gather/site` | 通过；静态页面、样式与 `images/` 截图复制到 `dist` |
| 桌面视口 | 1440×1400/900，headless Edge/Chrome + CDP | hero、产品、能力、CLI、构建、路线图分段检查；`scrollWidth = clientWidth` |
| 移动视口 | 390×844，CDP mobile emulation | top、product、download 检查；修复 Phase chip、状态栏与表头挤压 |
| 公网 Pages | build / deploy 两个 job | 阅读工具批次 [45127144374](https://github.com/hhxpoint/gather/actions/runs/45127144374) 成功；阅读 [45121313093](https://github.com/hhxpoint/gather/actions/runs/45121313093) 与会话 [45110083883](https://github.com/hhxpoint/gather/actions/runs/45110083883) 成功 |
| 公网内容 | `curl` + 本地构建对照 | 阅读工具批次公网 `index.html` SHA-256 与本地 `dist/index.html` 一致（`242551f7…`）；CSS 同样一致（`5b76a1b0…`）；页面包含 `10 / Reading tools`、126 个测试与 10 张产品截图 |
| 公网 Pages（Gather 0.1.0） | [45162824716](https://github.com/hhxpoint/gather/actions/runs/45162824716) | 成功；main CI [45162824811](https://github.com/hhxpoint/gather/actions/runs/45162824811) 双平台通过 |
| 公网下载页内容 | `curl` + CDP + 本地构建对照 | `index.html` 57,429 bytes，LF 归一 SHA-256 `791d25ca…` 与本地一致；CSS 37,996 bytes / `bfc60401…` 一致；5 个 `v0.1.0` 资产链接 + `SHA256SUMS.txt`；含 SmartScreen、AppImage `chmod +x`、deb `sudo apt install` 与“下载后怎么用”；无 Phase/prerelease/旧版本文案；1440 `scrollWidth=1425`，390 `scrollWidth=390`；5 个下载按钮在 390 下均为 320px 宽 |
| 公网截图资源 | HTTP GET + SHA-256 | `gather-reading-tools.png` HTTP 200、88,464 bytes、SHA-256 `b4462835…`；`gather-reading.png` 94,878 bytes / `3c6dbcc4…`；其余截图继续可访问 |
| 本地 390px 产品截图组 | CDP 设备模拟 390×844 | `scrollWidth = clientWidth = 390`；10 张产品截图 naturalWidth 全非零；公网 HTML/CSS/图片与本地字节一致，故本地渲染证据适用于公网 |
| 阅读工具公网双视口 | CDP 1440×900 与 390×844 | 桌面 `scrollWidth = clientWidth = 1425`（1440 视口扣除滚动条），390 视口均为 390；`10 / Reading tools` 加载为 1184×755，10 张产品截图全部加载，无横向溢出元素 |
| 新导出卡片桌面 | 本地构建，1440 视口 | `scrollWidth = clientWidth = 1422`；PDF 预览图与 A4/PDF 标签可见 |
| 新导出卡片窄屏 | CDP `Emulation.setDeviceMetricsOverride` 390×844 | `scrollWidth = clientWidth = 390`；四张图片 `naturalWidth` 均非零；导出卡片单列完整显示 |
| 下载页桌面 | 本地构建 1440×1000，CDP | 标题“现在可以下载，Gather 0.1.0”；4 个安装包直链 + `SHA256SUMS.txt`；`scrollWidth=1425`、`innerWidth=1440`；SHA-256 详情展开后 4 行 |
| 下载页移动 | CDP 390×844 | `scrollWidth=innerWidth=390`；5 个 `.release-button` 宽度均为 320；下载区无横向溢出 |
| 下载页链接 | DOM + GitHub Release API | 4 个 `v0.1.0` 安装包链接与 Release 资产名完全一致；4 个 SHA-256 与 `SHA256SUMS.txt` 一致；页面不含 `Not published`、Phase 或 prerelease 文案 |
| 窄屏 QA 误判 | headless Chrome `--window-size=390` | 实际布局视口最小 500，截图被裁切；不作为移动端溢出证据 |

## 论文阅读矩阵（0.2.0）

| 场景 | 方式 | 结果 |
| --- | --- | --- |
| PDF 打开与读取上限 | `readPaperFile`：stat → 256 MiB 上限 → readFile → SHA-256 | 已落盘，主进程单测未覆盖；上限拒绝路径未在真实窗口触发 |
| worker 加载（CSP） | 生产构建产物核对 | 通过：`pdf.worker.min-<hash>.mjs` 1.27 MB 与主包同源，CSP 未放宽 |
| 几何结构解析 | `@gather/paper-core` 32 用例（合成几何夹具） | 通过：tokenize 5 / layout 10 / structure 13 / parse 4 |
| 双栏阅读顺序 | `parse.test.ts` 左栏先于右栏 + `layout.test.ts` gutter 检测 | 通过（合成夹具）；**真实论文 PDF 未实测** |
| 断词修复 | `layout.test.ts` 小写续行去连字符、大写续行保留 | 通过 |
| 参考文献/大纲 | `structure.test.ts` `[n]`/`n.` 拆分、DOI/arXiv/年份、分级大纲 | 通过（合成夹具） |
| 大纲跳转 | 解析 outline 回退 PDF 书签，dest 解析为页索引 | 已落盘；真实带书签 PDF 的跳转未在窗口验证 |
| 密码 PDF | `PasswordException` → 密码表单 | 已落盘；未用真实加密 PDF 验证 |
| 虚拟化渲染 | 视口 ±1 页 overscan，远页 `renderTask.cancel()` + 移除 canvas | 已落盘；500 页级 PDF 内存曲线未实测 |
| 标注坐标锚定 | 页面分数坐标（0..1 页宽高），`selectionToPageRects` + 行合并 | 类型层已定义；**真实窗口选区→高亮未验证** |
| 标注持久化 | 内容 SHA-256 键控 `paper-annotations.json`（version 1），逐条 `parseAnnotation` 重校验 | 已落盘；坏条目丢弃逻辑未单测，重开同一文件恢复标注未在窗口验证 |
| 标注保存防抖 | 600 ms；阅读位置/缩放 700 ms，关闭时同步 flush | 已落盘；强杀时最后一笔是否丢失未验证 |
| 工作区 PDF | `classifyFile` 识别 `.pdf`，`resolveWorkspaceFile` 校验路径 | 已落盘；工作区点开 PDF 未在窗口验证 |
| 快捷键/菜单 | 「打开 PDF 论文…」`Ctrl+Alt+P`（避开切换预览的 `Ctrl+Shift+P`） | 已落盘；未在真实窗口按键验证 |
| 真实论文 PDF 端到端 | — | **未执行**。上述解析结论全部来自合成几何夹具，不代表真实双栏论文效果 |

## 打包矩阵

| 目标 | 方式 | 结果 |
| --- | --- | --- |
| 0.2.0 本地 Windows 构建（2026-12-23） | electron-builder 26.18，`-c.electronDist=node_modules/electron/dist` 跳过下载（见 DEBUG_LOG P2-7） | 通过：`Gather-Setup-0.2.0.exe` 124,671,721 B / `dcabad2f…`；`Gather-Portable-0.2.0.exe` 110,769,287 B / `a4e90dd4…`；未签名；Linux 包未重新构建 |
| 0.2.0 哈希交叉核对 | Git Bash `sha256sum -c` vs PowerShell `Get-FileHash` | 两个安装包 SHA-256 完全一致；`SHA256SUMS.txt` 181 B |
| 0.2.0 exe 版本信息 | PowerShell `VersionInfo` | Setup / Portable / win-unpacked `Gather.exe` 均 ProductName=Gather、ProductVersion=0.2.0 |
| 0.2.0 打包后启动 | 本机双击等价（explorer 启动 win-unpacked `Gather.exe`） | 通过：主进程 + 3 子进程，窗口标题「未命名文稿 · Gather」，主进程 WS 128 MB |
| 0.2.0 asar 内容核对 | `asar list` + `asar extract` + Python 解析 | 通过：116 个渲染资产；`pdf.worker.min-CIqJB0yW.mjs`（1,271,915 B）在包内且与 bundle 引用哈希一致；paper-core 8 个核心函数、7 个 paper UI class、preload 6 个 API、主进程 6 个 `paper:*` IPC 通道、`CmdOrCtrl+Alt+P` 菜单均在 |
| 0.2.0 真实窗口打开 PDF | — | **未执行**。非交互会话无法截屏；打包态只验证到「启动 + bundle 完整」，论文阅读器端到端仍需用户手动打开一篇 PDF 确认 |
| 内部未打包目录（历史） | `npm run stage -w @gather/desktop` | 通过：约 328 MB，`Gather.exe` 可运行并保存文稿；仅供内部冒烟，不是发布物 |
| 未打包目录可执行文件哈希（历史） | 本地 Windows 构建 | `Gather.exe` 210,149,888 bytes；SHA-256 `62c62d17…`（重建会变化，不是发布校验和） |
| 本地 NSIS 安装包（0.1.0-phase.0 时期） | electron-builder，Windows | `Gather-Setup-0.1.0-phase.0.exe` 107,158,982 bytes；未签名；ProductName Gather / ProductVersion 0.1.0.0；本地 SHA-256 `43eb057f…` |
| 本地便携版（0.1.0-phase.0 时期） | electron-builder portable | `Gather 0.1.0-phase.0.exe` 97,381,784 bytes；启动到 1184×755 窗口，标题“未命名文稿 · Gather”；本地 SHA-256 `d492ffa8…` |
| 本地安装/卸载 | PowerShell 静默 `/S` 到 `C:/Users/Public/GatherInstallQA` | 安装 exit 0；启动 installed app；卸载器 `/S` exit 0；临时目录删除 |
| 应用图标 | SVG → Chrome 1024 PNG → Pillow ICO | 16–256 多尺寸；exe 关联 32×32 图标提取成功；`resources/icon.png` 598,018 bytes |
| Release 工作流 | [45161110408](https://github.com/hhxpoint/gather/actions/runs/45161110408) | 成功：Windows 3m29s、Ubuntu 1m27s、publish 43s；正式版 `v0.1.0` 创建并上传 5 个资产 |
| Release 资产 | GitHub API + `SHA256SUMS.txt` | `Gather-Setup-0.1.0.exe` 107,158,569 B；`Gather-Portable-0.1.0.exe` 97,381,791 B；`Gather-0.1.0-linux-x86_64.AppImage` 124,429,206 B；`Gather-0.1.0-linux-amd64.deb` 96,983,944 B；`SHA256SUMS.txt` 377 B |
| Release 哈希交叉核对 | GitHub API `asset.digest` vs `SHA256SUMS.txt` | 四个安装包的 SHA-256 完全一致（Setup `0f1f3f7b…`、Portable `5329527a…`、AppImage `6b46b262…`、deb `ee5f8881…`）；清单自身 SHA-256 为 `0ceeb978…` |
| Release 资产直链 | GitHub Release asset API | 5 个资产均为 `state=uploaded`，直链为 `https://github.com/hhxpoint/gather/releases/download/v0.1.0/<name>`；本机到 release-assets 网络严重限速/TLS 失败，未完成四个大文件的独立下载复核 |
| Release Windows 重装 | 从 Release 重新下载并安装 | 未完成；仅验证了同一提交、同一配置的本地 Windows 构建，不能把本地安装结论等同于最终资产 |
| Linux AppImage/deb | Ubuntu 24.04 runner，electron-builder 26.18 | AppImage 124,429,206 B；deb 96,983,944 B；已上传 v0.1.0 Release；Linux 图形会话、IME、字体回退未运行 |
| Linux 构建修复 | executableName / deb packageName / artifactName | 首次失败：`@gatherdesktop` 非法路径；第二次：deb 输出到不存在的 `release/@gather`；第三次：scoped 名仍进入 deb artifact path；最终显式命名后通过。详见 [DEBUG_LOG](DEBUG_LOG.md) P1-34/P1-35 |
| 发布说明文件 | `.github/release-body.md` + publish checkout | publish job 保留 checkout 以读取发布说明；随 45161110408 实际发布 |
| 代码签名 | — | 未做；无证书；安装包未签名，SmartScreen 可能警告 |
| 自动更新 / 升级 / 回滚 | — | 未实现、未测试 |
| 干净 VM 安装/卸载矩阵 | — | 未运行 |

## 失败与恢复矩阵

| 场景 | 方式 | 结果 |
| --- | --- | --- |
| 写入 ENOSPC | 注入 `open/write` 失败 | 临时文件清理，未 rename |
| sync/close 失败 | 注入 | 临时文件清理，未 rename |
| rename EACCES | 注入 | 临时文件清理，原文件保留 |
| 快照替换失败 | 注入 + 真实旧快照 | 旧快照仍可读 |
| 目录不存在 | 真实临时目录删除 | ENOENT，目录状态不变 |
| POSIX 只读目录 | 真实 `chmod 0500` | Ubuntu CI 通过：EACCES，原文件与旧快照保留；Windows 跳过 |
| 20 MiB 读取 | 真实 sparse 文件 | 拒绝读取 |
| CRLF 编码膨胀 >20 MiB | 真实字符串 | 拒绝写入 |
| 本体外部修改 | 真实第二进程写文件 | 实时提示 + 保存拒绝 |
| 强杀进程 | `taskkill /F` | 重启恢复快照 |
| 真实磁盘满 | 未执行 | 未验证 |
| 断电/掉电 | 未执行 | 未验证 |
| 只读挂载/文件系统 | 未执行（仅 POSIX 目录 chmod；Ubuntu CI 已通过） | 部分验证 |
| 8 小时 dogfood | 未执行 | 未验证 |

## 0.3.0（文献工作台）验证记录 — 2026-12-23

### 静态与单元测试（本机 Windows 11，Node 24）

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript 全量类型检查（含 main/preload/shared/renderer） | `npx tsc --noEmit -p apps/desktop/tsconfig.json` | 0 错误 |
| 全仓单元/集成测试 | `npx vitest run` | 25 个测试文件、218 通过 / 2 跳过 |
| 渲染端生产构建 | `npx electron-vite build` | 通过（main + preload + renderer + parse worker） |

覆盖新增内核：IPC 信封与校验、argv PDF 提取、目录扫描边界（符号链接/隐藏项/深度）、修复缓存与源文件 size/mtime 绑定、SQLite 文献库（乐观锁/回收站/撤销/FTS）、paper-core 几何解析、xref 急救、BibTeX/RIS/CSL 互通、翻译与元数据服务、SSRF 防护。

### 真实 PDF E2E 冒烟（Playwright `_electron` + dev 构建，隔离 userData）

样本：arXiv 1706.03762v7《Attention Is All You Need》（2.2 MB，15 页，双栏）。

| 场景 | 结果 |
| --- | --- |
| CLI argv 首启导入 → papers 表落库、详情页自动种子摘要 | 通过 |
| 文献库三栏：智能视图计数、列表行、详情元数据/摘要 | 通过（截图核对） |
| 阅读器打开：Range 流式加载、canvas 实绘 612×792、连续多页滚动 | 通过 |
| TextLayer：229 个可选中 span、跨页查找「attention mechanism」命中 11 处并跨页高亮 | 通过 |
| 选区气泡（7 色点 + 高亮/便签/框选 + 评论 + 加入笔记/复制引用/翻译/解释） | 通过（截图核对） |
| 气泡创建高亮 → SQLite 批注落库 → 跨行矩形防跨栏合并渲染 | 通过（截图核对） |
| 笔记面板：编辑/预览切换、自动保存版本号 | 通过（截图核对） |
| 会话标签重启恢复、隐藏库列表按需加载 | 通过 |
| 渲染端 console 错误/页面异常 | 全程为 0 |
| 横向滚动/布局约束（左右栏拖宽、右栏开合） | 修复后通过（scrollWidth=clientWidth） |

冒烟中发现并修复的真实缺陷：渲染调度器「运行中重复入队被丢弃」竞态；隐藏标签激活后可见页集合不重算；`ResizeObserver`/滚轮监听在加载分支早退后永不注册；`app-root` 布局外壳缺失；pdfjs-dist 6.5 依赖 Chromium 140 不具备的 `Math.sumPrecise`/`Map.getOrInsertComputed`，回退 5.4.530（自带 polyfill）。

### 打包与安装验收（Windows 11 x64）

| 项目 | 结果 |
| --- | --- |
| `electron-builder` NSIS + portable（本地 electronDist，未联网下载） | 通过 |
| 产物 | `Gather-Setup-0.3.0.exe`（119 MB）、`Gather-Portable-0.3.0.exe`（106 MB） |
| SHA-256 | `65b099b609ef7bfb28400a5daa6a98c49fe715b16b31bce86ea07923bdd3fb07`（Setup）、`d04c90e47afda095bbacf03926ae7d848f24e3b1eaca6a41255e54b63118dcb8`（Portable） |
| 安装前备份 | `%APPDATA%\Gather` 完整复制至 `Documents\Gather-backups\appdata-20261223-191732`（1.8 MB，robocopy /E） |
| 静默安装 `/S` | 通过，装至 `%LOCALAPPDATA%\Programs\Gather` |
| 注册表卸载项 `DisplayVersion` | `0.3.0` |
| 桌面 / 开始菜单快捷方式 | 均已创建（`Gather.lnk`） |
| `Gather.exe` FileVersion | `0.3.0` |
| 安装版真实数据首启（Playwright 驱动安装路径 exe） | 库界面正常、空库引导、状态栏 v0.3.0、console 零错误 |

### 0.3.0 未验证边界

- 真实联网元数据补全/翻译/OA 下载（冒烟环境无代理出口；逻辑有单测与 SSRF 防护覆盖）。
- 密码 PDF、损坏 xref PDF 的「结构急救」在 UI 层的人肉复核（逻辑有单测）。
- 多窗口并发编辑同一文献的乐观锁冲突横幅、托盘驻留与完全退出的 UI 走查。
- 笔记外部修改（Obsidian 等）冲突横幅实测；深链回跳 `gather.internal` 的 `shell.openExternal` 拒绝路径实测（main 侧有单测）。
- AI 问答/划词解释需自配 Key，未在冒烟中触发真实模型调用。
- IME 输入下的批注评论/笔记输入长测；Linux 包未重新构建；安装包仍未签名。
- 500 页以上 PDF 的长时阅读内存曲线。

## 未验证边界

- Windows 微软拼音/搜狗、Linux Fcitx5/IBus、X11/Wayland 的 IME 真机矩阵。
- Linux 图形会话启动、文件对话框、菜单、打印。
- 5 MiB/10 万字符性能、冷启动、内存基线。
- 200% 缩放、屏幕阅读器、全键盘可达性。
- 从 Release 重新下载四个大文件并安装/运行、代码签名、自动更新、回滚、干净 VM 安装矩阵。
- 真实满盘、只读挂载、断电、网络文件系统、文件锁。
- AI/RAG、DOCX、CLI PDF、Tauri bake-off。
- 远程图片自动预览/离线导出、页眉/页脚/页码/目录、不同平台字体一致性。
- 导出 20 MiB 边界、真实磁盘满时 PDF/HTML 写盘、只读目标目录。
- 图片缩放/平移、EXIF 方向、表格单元格富文本编辑、超大文稿表格虚拟化。
- Windows/Linux IME 下表格/图片预览的输入与选择行为。
- 多显示器真实拔插、Linux/macOS 窗口恢复、DPI 缩放切换。
- 最近工作区列表、单文件（无工作区）会话、滚动位置/光标恢复。
- 工作区树形折叠、新建/重命名/删除、跨文稿替换、外部新增自动刷新。
- 工作区搜索历史、包含/排除规则、流式结果与结果分组折叠。
- 阅读标注在真实窗口的选区/高亮/笔记/恢复、精确段落/字符级滚动同步、打印专用版式；全应用夜间主题；Linux 字体回退与 200% 缩放。
- 真实双栏/单栏/含公式表格论文的几何解析效果、500 页 PDF 内存曲线、加密 PDF、带书签 PDF 的大纲跳转。
- 工作区 2000 文件/深度 8 截断的真实目录与性能。

## v0.3.1 发布与安装包核验（2026-12-24）

### 构建与发布（GitHub Actions）

- tag `v0.3.1` 指向提交 `49a43761e87d746ae7f3324a20fcae6d58063cf3`（`chore(release): bump version to 0.3.1 and prepare literature workbench release`），7 个 workspace `package.json` 与 `package-lock.json` 版本统一为 `0.3.1`，内部依赖同步精确到 `0.3.1`；CLI `const VERSION` 从遗留的 `'0.1.0'` 修正为 `'0.3.1'`。历史 tag `v0.3.0`（`39bceab`）与 `v0.1.0` Release 资产未移动、未覆盖。
- 本地 Node `v24.24.0` 发版前检查：`npm run typecheck` 通过；`npm test` 25 文件 221 通过 + 2 跳过（共 223）；`npm run build`（desktop / site / cli）通过；`node packages/cli/dist/cli.js doctor --json` 返回 `"gather": "0.3.1"`。
- GitHub Actions（均 `success`）：
  - `CI` run [`51498116010`](https://github.com/hhxpoint/gather/actions/runs/51498116010)（`main` 分支 `49a4376`，ubuntu + windows）；
  - `Deploy website` run [`51498115979`](https://github.com/hhxpoint/gather/actions/runs/51498115979)（`main` 分支 `49a4376`）；
  - `Release` run [`51498141034`](https://github.com/hhxpoint/gather/actions/runs/51498141034)（tag `v0.3.1`，`windows-latest` 构建 NSIS / portable，`ubuntu-latest` 构建 AppImage / deb，`publish` job 汇总 `dist/*` 并生成 `SHA256SUMS.txt`）。
- Release `v0.3.1`（id `495563017`）非 draft、非 prerelease，`target_commitish` 为 `49a43761e87d746ae7f3324a20fcae6d58063cf3`；5 个资产全部 `state=uploaded`。下表 SHA-256 同时满足三方一致：GitHub Release 资产 API `digest`、官方 `SHA256SUMS.txt`（377 B，自身 SHA-256 `b025dc2b99f0ed5833673c02755836a79a08df994b700487d6e5ad2d044d458e`）、本机实下文件 SHA-256。

| 文件 | 精确字节数 | API digest / SHA256SUMS / 本机实算 SHA-256 |
| --- | --- | --- |
| `Gather-Setup-0.3.1.exe` | 124,155,722 | `6c41b724a4b2df6d1d3654c04056c19d902e2936ca85ad4d129778c6b8cd6158` |
| `Gather-Portable-0.3.1.exe` | 110,403,914 | `e8d5ddc755635029b52fbd70ea00f2c6bcc3991382734ea3fb94e257c9906ecd` |
| `Gather-0.3.1-linux-x86_64.AppImage` | 148,890,154 | `3695a1993ae88f714d05d7e0388ab0b3dac642c30b5877bb267428c5dd5cd6e3` |
| `Gather-0.3.1-linux-amd64.deb` | 115,469,296 | `7c43e4e009dd78c8c9a88715d7abdb495b15ba31da1d5a9bae3ae6345930f743` |

### 本机实下校验、覆盖安装与隔离冒烟（Windows x64 实机）

- 下载：通过 `curl -fL` 从 `releases/download/v0.3.1/...` 实际下载全部四个安装包到本机临时目录（不经 GitHub 网页手点），在该目录执行 `sha256sum -c SHA256SUMS.txt`，输出四行 `OK`（退出码 0）。
- 安装前检查：`Get-Process -Name Gather` 计数为 `0`；对 `%APPDATA%\Gather` 做全递归元数据快照（相对路径 + 文件大小 + mtimeMs，共 83 项，只读元数据不读内容）。
- 覆盖安装：以 `Gather-Setup-0.3.1.exe /S` 静默安装，退出码 `0`；安装目录 `%LOCALAPPDATA%\Programs\Gather\resources\app.asar` 更新（mtime `2026-12-24T03:13:40Z`），用 `@electron/asar` 读出包内 `package.json` 的 `version` 为 `"0.3.1"`；桌面快捷方式 `Gather.lnk` 存在且目标精确指向 `%LOCALAPPDATA%\Programs\Gather\Gather.exe`。
- 安装后 AppData 比对：安装完成后的 `%APPDATA%\Gather` 83 项元数据快照与安装前逐字节相等。
- 安装版隔离冒烟（对安装路径的 `Gather.exe` 传 `--gather-user-data=<临时目录>`、`--user-data-dir=<临时目录>`、`--remote-debugging-port=<空闲端口>`、`--no-proxy-server`，Playwright `connectOverCDP` 驱动真实 IPC）：
  - 界面文本包含 `0.3.1`，页面脚本错误 `pageErrors = []`；
  - 建隔离文献并保存笔记（`noteVersion=2`），外部改写笔记文件后用 `utimesSync` 把 mtime 差压到 `0.233ms`（<2ms）：`notes.read` 返回 `noteVersion=3`、包含外部新文本，全文搜索（`scope: 'notes'`）命中 `1`；
  - 第二次外部写入 mtime 差 `1ms`（<2ms）后，用旧 `noteVersion=2` 调用 `notes.write` 被拒绝，错误消息为「这篇笔记已在另一个窗口或外部编辑器（如 Obsidian）中修改。」（Electron IPC 序列化不保留自定义 `err.code`，按 message 判定）；
  - 最终 `noteVersion=4`，磁盘文件保留外部第二次写入内容、不含陈旧窗口覆盖内容；
  - 冒烟结束后临时目录已删除，再次比对 `%APPDATA%\Gather` 83 项元数据仍与安装前完全一致，`Get-Process -Name Gather` 计数回到 `0`。
- Release 正文后续仅通过 `gh release edit v0.3.1 --notes-file` 更新文字（补充精确大小/哈希表），不重跑 `release.yml`、不覆盖任何安装包资产，因此上述 SHA-256 在正文更新后保持不变。

## 对照翻译（分屏右栏）与「入库 → 下载 PDF」实测（2026-12-24，v0.3.2）

### 本地检查（Windows x64 实机，Node `v24.24.0`）

- `npm run typecheck`：5 个 tsconfig 0 错误。
- `npm test`：27 个测试文件，252 通过 + 2 跳过（共 254 项；跳过仍为 2 个 POSIX-only 用例）。较 v0.3.1 新增 `packages/paper-core/test/mirror.test.ts`（8 项）、`apps/desktop/test/mirror-fit.test.ts`（6 项）、`services.test.ts` 新增 `translateBlocksBatch` 重试（9 项）与 `acquireOpenAccessPdf` / 停滞看门狗 / 默认 fetch（7 项）、`library.test.ts` 新增元数据条目绑定 PDF（1 项）。
- `npm run build`（desktop / site / cli）通过。

### 真实应用 E2E（Playwright `connectOverCDP`，隔离 `--gather-user-data`，仓库外脚本）

- 输入：两篇公开 arXiv PDF（DDPM 25 页、CLIP 48 页）通过命令行导入隔离库；文库选中 DDPM 行 → `Ctrl+Enter` 向右分屏 → 点右栏工具栏「对照翻译」按钮（`aria-pressed` 变为 `true`）。
- 翻译链路（Edge 引擎，未配置任何 Key）：右栏状态走到「译 123/123 块」；DOM 中 `.mirror-block` 123 个，其中含中文 105 个；19 个侧栏页面带 `.mirror-layer`，这些页面内 `.textLayer` 计数为 0，主栏 `.textLayer` 保留 73 个；关闭对照翻译后右栏 `.textLayer` 恢复、`.mirror-block` 归零。空闲预取会在后台继续翻余下页面，因此不同轮次的块数在 122–144 之间浮动，均 100% 完成。
- 几何对齐：右栏页面框与 canvas 尺寸一致（`600×776`）；「6 Conclusion」标题块译文「6 结论」实测 `topFrac 0.0865 / hFrac 0.0189`，与解析几何 `1-(710+13.5)/792`、`(12+3)/792` 一致；图表、公式、页眉页脚与参考文献保持原文原位，作者与邮箱行保留原文。
- 滚动同步：勾选「同步滚动」后主栏 `scrollTop` 445 → 12936，右栏跟随 445 → 6504。
- 主题：白纸 / 暖黄 / 夜间三档下译文块底色与滤镜后的纸色一致（截图核对，夜间无浅色块、暖黄无白块）。
- 全程 `pageErrors = []`、`consoleErrors = []`，临时用户数据目录清理成功。

### 「没有 PDF」空状态与「入库 → 搜索 → 下载」（真实应用 E2E，隔离数据目录）

- 触发背景：用户安装版 v0.3.1 中，通过参考文献「入库」加入的 LIBERO 只有元数据，打开后永远「正在打开 PDF…」。只读检查用户库（复制 `gather.sqlite` + WAL 到临时目录后查询）：该条目 `storage='none'`、无 `digest`/`file_path`；`files/` 下仅有另一篇的 PDF。
- 复现与修复验证：隔离实例用 `importCandidate(..., { downloadPdf: false })` 建元数据条目 → 文库行出现「无 PDF」标记 → 打开后显示「这篇文献还没有 PDF」空状态，2 秒内 DOM 子树变更 0 次、无 spinner（修复前每秒约 250 次切换）。
- 一键下载（真实网络，arXiv 1706.03762，2,215,244 字节）：点击「下载开放获取 PDF」→ 按钮 / 状态显示「下载中 x / y MB」→ 文件落库 `storage='managed'`、`hasPdf=true` → 阅读器自动加载出 canvas，文库「无 PDF」标记消失；三次运行耗时 2.5 s / 16.2 s / 17.5 s。
- 大文件验证：同一链路对 LIBERO（arXiv 2306.03310，37,420,885 字节，与 `curl` 全量字节数一致）真实下载并落库加载，耗时 294 s（当时链路约 130 KB/s）；另一轮链路降到约 60 KB/s 时 8 分钟内到 29.1 / 35.7 MB，进度显示正常，测试因等待上限先行结束（未计入通过项）。
- 参考文献「入库」：打开 DDPM 的左栏「文献」页（73 条），后台自动标出「已在库中」；对「[4] Your GAN is secretly an energy-based model…（arXiv:2003.06060）」点「入库」→ 真实检索元数据、按标题相似度选中正确候选、下载 PDF → toast「已入库并下载 PDF：《Your GAN is Secretly an Energy-based Mod…》」，条目状态变「已在库中」，活跃条目 +1，0 页面错误。
- Electron 网络探针（独立最小应用）：`session.resolveProxy('https://export.arxiv.org/pdf/…')` 返回 `DIRECT`；Node `fetch`、`net.fetch` 及其与 `AbortSignal.timeout` / `AbortSignal.any` 组合对 1 KB Range 请求均 `206 application/pdf`。

### 未验证边界

- 译文质量取决于所选引擎：免 Key 的 Edge 机器翻译在密集数学段落上偶有生硬表述，术语表「保留原词」会按设计留下英文词条；配置 OpenAI 兼容引擎后的对照翻译未做长文实测。
- 扫描版 PDF（无文本层）只显示提示，不做 OCR；角色为公式/未知/参考文献的块不翻译。
- 「系统代理感知 fetch」只在 `resolveProxy` 判定为代理时启用 Chromium `net.fetch`，本机系统代理为关闭状态，该分支仅由探针验证了 `net.fetch` 可用，未在真实 Clash/PAC 环境下做下载长测；非开放获取（需订阅）的文献只会得到明确的失败原因，不会绕过出版方权限。
- Linux 实机与 200% 系统缩放下的译文块排版、大文件下载在 50 KB/s 以下链路的表现未走查。

## v0.3.2 发布与安装包核验（2026-12-24）

### 构建与发布（GitHub Actions）

- tag `v0.3.2` 指向提交 `3aee6c8f151c970f58d58f675119364c2caf082a`（`chore(release): bump version to 0.3.2 with mirror translation and reference PDF download`，其前一条 `db9dd29` 为功能提交），7 个 workspace `package.json`、内部依赖与 `package-lock.json` 统一为 `0.3.2`；CLI `VERSION` 与元数据 `User-Agent` 同步为 `0.3.2`。历史 tag `v0.3.1`、`v0.3.0`、`v0.1.0` 与其 Release 资产未移动、未覆盖。
- 本地 Node `v24.24.0` 发版前检查：`npm run typecheck` 通过；`npm test` 27 文件 252 通过 + 2 跳过（共 254）；`npm run build`（desktop / site / cli）通过；`node packages/cli/dist/cli.js --version` 返回 `0.3.2`。
- GitHub Actions：`CI` run [`51555456539`](https://github.com/hhxpoint/gather/actions/runs/51555456539)（`main` 分支 `3aee6c8`，ubuntu + windows）与 `Deploy website` run [`51555456675`](https://github.com/hhxpoint/gather/actions/runs/51555456675) 均 `success`；`Release` run [`51555511258`](https://github.com/hhxpoint/gather/actions/runs/51555511258)（tag `v0.3.2`）`build (windows-latest)`、`build (ubuntu-latest)`、`publish release` 三个 job 均 `success`。
- Release `v0.3.2`（id `495894897`）非 draft、非 prerelease，`target_commitish` 为 `3aee6c8f…`；5 个资产全部 `state=uploaded`。下表 SHA-256 三方一致：GitHub Release 资产 API `digest`、官方 `SHA256SUMS.txt`（377 B，自身 SHA-256 `a5d6a48422ee29f2fc1b6d5029529eccbe760028cbcc72aabe39b9de11a73270`）、本机实下文件 SHA-256。

| 文件 | 精确字节数 | API digest / SHA256SUMS / 本机实算 SHA-256 |
| --- | --- | --- |
| `Gather-Setup-0.3.2.exe` | 124,160,825 | `cedbd39fa0c63fe9abb22aaef64127491e4a796d39909f60272d710d4fa5d668` |
| `Gather-Portable-0.3.2.exe` | 110,412,478 | `77701aac3acb8fbf1ad9d791eb6a013f7df3276f6baa53f5ccf56e6fb1859691` |
| `Gather-0.3.2-linux-x86_64.AppImage` | 148,918,857 | `d928f29d96785e4c58dfbd7e2aecb7360719eea9a3e02e4017fcb96f2c3d6e3a` |
| `Gather-0.3.2-linux-amd64.deb` | 115,482,440 | `f8f89d0cd7ca06daf9787d1979d112ababa6052ec798913bef1d504bc4794e3a` |

### 本机实下校验、覆盖安装与隔离冒烟（Windows x64 实机）

- 下载：`curl -fL`（经本机代理）从 `releases/download/v0.3.2/...` 实际下载全部四个安装包与 `SHA256SUMS.txt`，`sha256sum -c SHA256SUMS.txt` 输出四行 `OK`；再逐个与 `gh api repos/.../releases/tags/v0.3.2` 的 `digest` 比对，`ALL_MATCH true`。
- 安装前：用户的 Gather 正在运行（4 个进程，含截图里的 LIBERO 标签），未代为结束进程；请用户自行从托盘「完全退出」后，`Get-Process -Name Gather` 计数为 `0` 才开始安装。安装前对 `%APPDATA%\Gather` 做了元数据快照（85 项，只读）。
- 覆盖安装：`D:\TEMP\Temp\gather-032\Gather-Setup-0.3.2.exe /S` 静默安装，退出码 `0`；`%LOCALAPPDATA%\Programs\Gather\resources\app.asar` 内 `package.json` 的 `version` 为 `"0.3.2"`，`Gather.exe` ProductVersion `0.3.2.0`，桌面 `Gather.lnk` 目标指向 `%LOCALAPPDATA%\Programs\Gather\Gather.exe`。
- 安装版隔离冒烟（对安装路径的 `Gather.exe` 传 `--gather-user-data=<临时目录>`、`--user-data-dir=<临时目录>`、`--remote-debugging-port=<空闲端口>`、`--no-proxy-server`，Playwright `connectOverCDP` 驱动真实 IPC，命令行导入公开的 DDPM arXiv PDF）：
  - 状态栏显示 `v0.3.2`；文库有 DDPM 行；
  - 用 `importCandidate(..., { downloadPdf: false })` 建元数据条目 → 打开后显示「这篇文献还没有 PDF」空状态，2 秒内 DOM 子树变更 0 次（修复前约 250 次/秒）；
  - 点「下载开放获取 PDF」→ 真实下载 arXiv 1706.03762（2,215,244 B）→ `storage='managed'` → 阅读器自动加载出 canvas；
  - 文库 `Ctrl+Enter` 分屏后右栏存在「对照翻译」按钮；
  - `pageErrors = []`，冒烟结束后临时目录已删除。
- 安装后用户数据比对：`%APPDATA%\Gather` 80 项快照与安装前 85 项的差异全部落在用户 **18:13:55 退出程序瞬间**的收尾写入（SQLite 把 2.2 MB WAL checkpoint 进 `gather.sqlite`、`-wal/-shm` 消失、`window-bounds-v2.json` 与 `lockfile` 回写/删除、Chromium GPUCache/DIPS/Session Storage 回写，最后一个文件写于 18:13:55.365）；该时刻之后（安装与两轮隔离冒烟期间）目录内没有任何文件被修改。用户的 PDF（`files/58/5898…pdf`，6,381,830 B，mtime 2026-12-23 11:46）与笔记文件（`notes/a8c70a60-….md`，mtime 2026-12-23 11:50）大小与时间戳不变。
- 本轮 Release 正文只通过 `gh release edit v0.3.2 --notes-file` 写入说明与哈希表，不重跑 `release.yml`、不覆盖任何资产。

## v0.3.3 全文对照翻译明文入口实测（Windows 桌面 Electron E2E）

- 脚本：仓库外 `fulltext-btn-e2e.cjs`（Playwright `connectOverCDP` 驱动真实 Electron，隔离 `--gather-user-data` 临时目录，命令行导入公开 DDPM arXiv PDF `2006.11239v2`）。
- 结果（`fulltext-btn-e2e-result.json`，`pass: true`）：
  - 单页阅读状态工具栏存在可见按钮「全文对照翻译」；
  - 点击后自动出现 `.reader-pane.side[data-mirror-split="1"]`，右栏 `aria-pressed="true"`（无需手动二次开启），同步滚动自动勾选；
  - 联网译出中文块：本轮 14 块（样例「去噪扩散概率模型」「摘要」），满足 ≥8 断言；按钮文案变为「退出对照」；
  - 打开右侧「翻译」栏，顶部卡片可见且按钮显示「退出全文对照翻译」；点击退出后分屏关闭、主按钮恢复「全文对照翻译」；
  - 再从面板按钮开启，分屏与右栏对照翻译再次自动打开；
  - `pageErrors = []`。
- 截图：`docs/images/showcase/fulltext-mirror-entry.png`（开启后实拍，右栏内层工具栏精简后「译 23/26」完整可见）。

### v0.3.3 构建、哈希核验、覆盖安装与安装版冒烟

- 发布提交：tag `v0.3.3` 指向 bump 提交 `9146248874741e8a1020aa30ba94525167c763d6`（前一条功能提交 `b4e5861`）；CI run `51574032825`、Pages run `51574032907`、Release run `51574039676`（windows / ubuntu / publish release 三 job）全部 `success`。历史 tag 与资产未移动、未覆盖。
- Release `v0.3.3`（id `496017552`）非 draft、非 prerelease，5 个资产 `uploaded`。本机实下全部 4 个安装包与 `SHA256SUMS.txt`，`sha256sum -c` 四行 `OK`，并与 API `digest`、本地 `hashlib.sha256` 三方一致：

| 文件 | 精确字节数 | SHA-256 |
| --- | --- | --- |
| `Gather-Setup-0.3.3.exe` | 124,161,201 | `f3d0b835e605099e3c2dbef286948ba64f2bcab85279d810fb772ed490d0b848` |
| `Gather-Portable-0.3.3.exe` | 110,413,405 | `3f722080f1071395ecaa1cca60452600cdef3038f803a8b8f178a23905f68763` |
| `Gather-0.3.3-linux-x86_64.AppImage` | 148,918,871 | `fb6980a38f9acd7de4b3305bb3e36ede4c4bddb76676b2ef68d31626a216efd9` |
| `Gather-0.3.3-linux-amd64.deb` | 115,484,908 | `a5c5c892bb34f073eb870ae48ab804384971b96978ec984350c1efd271922b9a` |

- 覆盖安装：安装前确认 `Gather` 进程数为 `0`（用户已自行退出，未代杀任何进程）；`/S` 静默安装退出码 `0`，`Gather.exe` ProductVersion `0.3.3.0`，`app.asar` 内 `version` 为 `0.3.3`。
- 安装版隔离冒烟（对安装路径 `Gather.exe` 传隔离 `--gather-user-data` 等临时参数）：状态栏 `v0.3.3`，工具栏按钮「全文对照翻译」点击后 `.reader-pane.side[data-mirror-split="1"]` 出现、右栏 `aria-pressed="true"`、同步滚动勾选；右侧「翻译」面板卡片按钮显示「退出全文对照翻译」并可干净退出分屏；`pageErrors = []`，结果 `pass: true`。
- 用户数据保护：安装前、安装后、冒烟后三次 `%APPDATA%\Gather` 文件元数据快照（各 51 个文件条目）两两比对差异均为 **0**。
- Release 正文仅通过 `gh release edit v0.3.3 --notes-file` 更新文字。

## v0.3.4 / v0.3.5 分栏拖拽、捏合缩放与窄栏工具栏实测（Windows 桌面 Electron E2E）

- 脚本：仓库外 `split-pinch-e2e.cjs`、`narrow-toolbar-e2e.cjs`、`installed-smoke-035.cjs`（Playwright `connectOverCDP` 驱动真实 Electron，隔离 `--gather-user-data` 临时目录，导入公开 DDPM arXiv PDF）。
- v0.3.4 源码 E2E（`split-pinch-e2e-result.json`）：11 项断言全过，`pageErrors = []`：
  - 分隔条拖动右栏宽 750 → 973.5px，`gather.splitRatio` 落盘 `0.6490`，双击恢复 750px；
  - 50 个 `deltaY=-4` 的 `ctrlKey` wheel 模拟触摸板捏合：缩放 222% → 344%（非瞬间跳 500%），页宽 1357 → 2107px，出现横向滚动（`scrollW` 2147 > `clientW` 663），光标下内容点横向漂移 0.72px；
  - 45 个 `deltaY=5` 外推后回落至 210%；开启「同步缩放」后右栏页宽同步变为 1786.5px（与主栏 292% 同绝对倍率一致）且无栈溢出；「适宽」恢复栏宽适配（599 / 663-64px）。
- 安装 v0.3.4 后的安装版冒烟发现边角问题：默认窗口下主栏约 600px 宽时工具栏按钮向右溢出到右栏下方，点击「退出对照」中心被 `.split-divider` 拦截（记为 [DEBUG_LOG](DEBUG_LOG.md) P3-41）。v0.3.4 已发布且 tag 未动，随后以 v0.3.5 修复。
- v0.3.5 窄栏源码 E2E（`narrow-toolbar-e2e.cjs`）：视口 1180px、主栏实测 583px 宽，真实鼠标点击主工具栏「全文对照翻译」开启分屏、再次点击同一按钮退出分屏均成功，`closedByToolbarClick: true`，`pass: true`，`pageErrors = []`。

### v0.3.5 构建、哈希核验、覆盖安装与安装版冒烟

- 发布提交：tag `v0.3.5` 指向 bump 提交 `0187da981056d65d177754f8bf047eff9d637749`（前两条功能提交 `9072f02`、`66676bc`）。说明：bump 脚本在改 README 阶段因匹配串未命中中断，tag 内 README/QUICKSTART/ROADMAP 仍写 v0.3.4 字样，版本号 package.json / CLI 均为 0.3.5；文档版本句随后在 `main` 的 `4f198b0` 与哈希同步提交中补齐，tag 未移动。CI run `51581736968`（success）与 Release run `51581738435`（ubuntu / windows / publish release 三 job 全 success）均通过；另一次 main CI `51579687316`（v0.3.4）亦 success。
- Release `v0.3.5`（id `496069507`）非 draft、非 prerelease。本机实下 4 个安装包与 `SHA256SUMS.txt`（377 B），`sha256sum -c` 四行 `OK`，并与 API `digest`、本地 `hashlib.sha256` 三方一致：

| 文件 | 精确字节数 | SHA-256 |
| --- | --- | --- |
| `Gather-Setup-0.3.5.exe` | 124,162,385 | `bbb91c3b881ac5c9c365d86e1204dd5f38c63960cafd446673f12bd8214ffbe7` |
| `Gather-Portable-0.3.5.exe` | 110,415,274 | `cea3f0e3af2fdc2824cfb035490eff9d8cb240df63ddb189475fd37fa3ae59d6` |
| `Gather-0.3.5-linux-x86_64.AppImage` | 148,923,066 | `37ca924dc9337bb84792e2f211e52e9ec4abdb7c7b9f837371f961d6f39ff9ab` |
| `Gather-0.3.5-linux-amd64.deb` | 115,485,952 | `e24e4d4931764dfb0dc8b91d28e225d2fd38cc6845cc6c9a337977712f4d871c` |

- 覆盖安装：v0.3.4 覆盖安装与冒烟后，用户继续使用前从托盘自行退出；v0.3.5 安装前 `Get-Process -Name Gather` 计数为 `0`（未代杀任何进程）。`/S` 静默安装退出码 `0`，`Gather.exe` ProductVersion `0.3.5.0`，`app.asar` 内版本为 `0.3.5`。
- 安装版隔离冒烟（对安装路径 `Gather.exe` 传隔离 `--gather-user-data` 等临时参数，`installed-smoke-035.cjs`）：状态栏 `v0.3.5`，`versionShown: true`，工具栏「全文对照翻译」自动分屏开启、`aria-pressed="true"`、同步滚动勾选；拖拽分隔条右栏增宽 154px；40 个 `deltaY=-4` 捏合增量使主栏页宽 612 → 870.2px、缩放标签 142%；随后**真实鼠标点击同一工具栏按钮干净退出分屏**（`exitedCleanly: true`）；`pageErrors = []`，最终 `pass: true`。
- 用户数据保护：安装前、安装后、冒烟后三次 `%APPDATA%\Gather` 文件元数据快照（各 51 个文件条目）两两比对差异均为 **0**。
- Release 正文仅通过 `gh release edit v0.3.5 --notes-file` 更新文字；历史 tag 与资产未移动、未覆盖。
## v0.3.6 动效层与快速打开

- 范围：ADR 0022 动效令牌、快速打开面板的命中高亮 / 滚动跟随 / 组字守卫，Toast 按 id 重挂以重放入场动画。文献库、PDF 渲染、翻译与 AI 逻辑未改。
- 本地结果（2026-12-31，Windows，Electron 内置 Node 22）：typecheck 通过；Vitest 257 通过 / 2 跳过；桌面端生产构建通过。
- 真实窗口：用演示文献库的副本录制 7 段操作（文库、快速打开、阅读、批注、笔记回跳、对照翻译、纸张与深色），全部走通。
- 发布：PR #44 合并后在合并提交 `3b1a26e` 打 tag，Release 运行 [53287286283](https://github.com/hhxpoint/gather/actions/runs/53287286283) 成功。
- 实下四个安装包，`sha256sum -c` 全部 `OK`：

| 文件 | 字节数 | SHA-256 |
| --- | --- | --- |
| `Gather-Setup-0.3.6.exe` | 124,163,301 | `ffa91701ecd380c7f33d787015918d9e11c2ffcc023bc33b78de1103e9a66fd6` |
| `Gather-Portable-0.3.6.exe` | 110,417,707 | `4128997ef575471da0029436b9ce4172371b13f308f66293a1a4a7bf83add055` |
| `Gather-0.3.6-linux-x86_64.AppImage` | 148,923,065 | `aba8ffef991c17e0542e1c496f409ac4336cdb125a3a1f5cc90880d47d340c36` |
| `Gather-0.3.6-linux-amd64.deb` | 115,611,312 | `a447db7c9073a6137c95d34dd87481ed105cccea349fc6f0b89c57d4caba306e` |

- 从 Setup 包解出的程序（隔离演示文献库）：版本 0.3.6，`Ctrl+K` 连按方向键后选中项仍可见，检索词高亮，回车能打开 PDF。
- 未做：覆盖安装、便携版启动、Linux 实机运行、真实输入法端到端。

## 维护

- 每次功能/修复批次更新本文件与 [DEBUG_LOG.md](DEBUG_LOG.md)。
- 只写实际执行过的命令与结果；本地结果与 CI 结果分开。
- CI 链接使用具体运行号；不要写“应该能过”。
- 失败矩阵中“注入”与“真实环境”必须分开，不能互相替代。
- 跨批次的工程方法、失败模式与验收清单见 [PLAYBOOK.md](PLAYBOOK.md)；本文件保留可复现矩阵，不重复方法论。
