# Gather 工程手册

> 面向后续维护者、贡献者和学习者的工程经验沉淀。最后更新：2026-11-23。
>
> 本手册解释“为什么这样做、怎么验证、踩过哪些坑、下一次如何避免”。逐条故障记录在 [DEBUG_LOG.md](DEBUG_LOG.md)，功能矩阵在 [VERIFICATION.md](VERIFICATION.md)，架构取舍在 [ADR](adr/)。三者是证据，本手册是索引与方法。

## 0. 怎么读

推荐顺序：

1. 根 [README](../README.md) 与 [ROADMAP](ROADMAP.md)：产品定位、阶段目标、明确不做的事。
2. [ADR 0001](adr/0001-desktop-shell.md) 与 [ADR 0002](adr/0002-editor-core.md)：Electron + CodeMirror 的基础选择。
3. [ADR 0003](adr/0003-file-safety.md) 到 [ADR 0007](adr/0007-workspace.md)：文件安全、恢复、导出、预览与工作区。
4. [ADR 0008](adr/0008-search.md) 与 [ADR 0009](adr/0009-workspace-search.md)：单文件查找与跨文稿搜索。
5. [ADR 0010](adr/0010-session-continuity.md)：窗口、工作区与最后文稿的跨重启恢复。
6. [ADR 0011](adr/0011-reading-and-focus.md) 与 [ADR 0012](adr/0012-reading-navigation.md)：阅读/专注、目录/查找/源行同步与代码高亮。
7. [DEBUG_LOG](DEBUG_LOG.md) 的 P1-24 到 P1-33：最近几批真实失败、根因与防回归。
9. [VERIFICATION](VERIFICATION.md)：当前能复现的命令、矩阵和未验证项。
10. 本手册第 2–8 节：把单点经验放回工程方法。
11. 源码阅读，推荐顺序：`packages/core` → `packages/editor` → `apps/desktop/src/main` → `preload` → `renderer` → `apps/site` → `packages/cli`。

证据分级必须写清楚：

| 级别 | 含义 | 能证明什么 |
| --- | --- | --- |
| 本地 | 本机真实执行 | 这台机器、这个构建、这个时间点可用 |
| CI | GitHub Actions 干净 runner | 类型检查、测试、构建可复现 |
| staging | 未签名 Windows 目录包（Linux 未跑） | Electron 运行时与真实窗口路径可用 |
| 公网 | GitHub Pages + HTTP 哈希 | 部署产物与仓库构建一致 |
| 注入/单元 | 模拟失败或纯函数测试 | 特定边界被覆盖，不代表整机可用 |
| 未验证 | 没有执行记录 | 不能声称通过 |

## 1. 不可动摇的产品约束

Gather 是本地优先的 Markdown 写作工作台，不是云协作 SaaS，也不是“AI 一键写完”。

- **Markdown 文件是唯一真相。** 预览、装饰、搜索结果、导出都从源文本派生，不维护第二份文档模型。
- **本地优先。** 文稿留在用户磁盘；不要求账号、不默认上传、不把云同步当顺手功能。
- **免费且离线可用。** 不依赖付费云 API；未来 AI 采用本地模型与用户自带 key（BYOK）。
- **审阅优先。** AI 输出只能进入 diff，逐块接受或拒绝后才落盘；不存在静默自动改稿。
- **Windows / Linux 桌面 + 一等 CLI。** CLI 不是桌面端的配件，读写同一批文件、遵守同一条边界。
- **工业级不是“功能多”。** 是字节保真、失败可恢复、路径有边界、结论可复核、边界敢写明。
- **不伪造。** 不编造下载链接、测试数、截图、跨平台结果或用户文稿；公开截图使用公共示例目录与合成内容。
- **审美是产品的一部分。** 安静、留白、克制的写作界面；不堆 SaaS 卡片与营销口号。

这些约束会直接决定技术选择。例如：为了“文件是唯一真相”，预览只能用 CodeMirror Decoration；为了“本地优先”，搜索不能偷偷把全文上传到服务端。

## 2. 架构地图与不变量

```text
Renderer (React, sandbox, no Node)
   │  minimal contextBridge API
   ▼
Preload (contextBridge only)
   │  ipcRenderer.invoke
   ▼
Main process (windows, dialogs, file I/O, recovery, workspace root)
   │  utilityProcess.fork
   ▼
Workspace search worker (Node, no window, bounded scan)
```

| 层 | 职责 | 不能做 |
| --- | --- | --- |
| `packages/core` | Markdown → 清洗 HTML、A4 文档、文本格式、计数 | 依赖 Electron / DOM |
| `packages/editor` | CodeMirror 扩展、预览装饰、搜索面板、编辑器句柄 | 读盘、持有工作区根路径 |
| `apps/desktop/main` | 窗口、菜单、对话框、文件 I/O、冲突检测、恢复、导出、工作区边界 | 把 Node 暴露给页面 |
| `apps/desktop/preload` | 最小 API 白名单 | 透传 `ipcRenderer` 或 `fs` |
| `apps/desktop/renderer` | React UI、编辑状态、搜索面板、状态提示 | 直接 `require`、直接读绝对路径 |
| `packages/cli` | `doctor/export/new` | 伪造 PDF/DOCX 能力 |
| `apps/site` | 静态项目站 | 伪造下载或功能截图 |
| `packages/paper-core` | 纯 TS 几何解析（token→行→栏→块→章节/图表/参考文献）与 xref 急救 | 依赖 DOM / Node / Electron |
| `@gather/core/library` | SQLite 文献库内核（WAL、乐观锁、回收站、undo 批、FTS5、0.2 JSON 迁移），Node-only | 被渲染端运行时 import（渲染端只能 `import type`） |
| `@gather/core/services` | 元数据多源、翻译、LLM 提示词、SSRF 校验，Node-only | 同上；渲染端只经 IPC 调用 |
| `apps/desktop/renderer/reader` | pdf.js 会话、`RenderScheduler`、TextLayer 选区→页分数矩形、批注/查找/分屏、parse Web Worker | 直接读盘、直连外网、`terminate` 共享 worker |
| `apps/desktop/renderer/store` | 标签、命令分发、快捷键解析、后台全文索引器 | 绕过 `shortcutRegistry` 另挂 `keydown` |

核心不变量：

1. **Markdown 原文是数据，预览是视图。** 任何预览组件都必须能一键回到源码。
2. **渲染进程不读盘。** 文件路径只在主进程解析；渲染层传相对路径、查询和内容。
3. **每次保存都先写临时文件、`fsync`、再原子替换。** 冲突时拒绝覆盖，保留双方内容。
4. **未保存内容必须有恢复快照。** 崩溃恢复不是“以后再说”的附属功能。
5. **外部副作用必须显式。** 外链只允许 http/https；图片预览限制在文稿目录；搜索不写文件。
6. **所有边界都要有上限。** 文件大小、目录深度、结果数量、正则时间、导出图片预算。

0.3.0 文献工作台新增的层与数据流：

```text
Renderer（sandbox）
  │  contextBridge: window.gather.*  →  { ok: true, data } | { ok: false, error: { code, message, current? } }
  │  gather-pdf://paper/<sha256>      →  主进程协议处理器按 HTTP Range 读盘（原始字节不经 IPC）
  ▼
Preload（只解包信封、按 channel 注册/移除 listener）
  ▼
Main（单实例锁；Map<webContents.id, BrowserWindow>；原生菜单/托盘；safeStorage）
  ├─ LibraryStore（SQLite WAL + FTS5 + version 乐观锁 + undo 批 + onChange 广播 library:changed）
  ├─ note-files（<libraryRoot>/notes/<paperId>.md；fs.watch 400ms 防抖；noteVersionsSeen 防自回声）
  ├─ pdf-prepare（xref 急救副本 → <userData>/repaired-cache；侧车绑定源文件 size/mtime）
  └─ services（Crossref/arXiv/S2/OpenAlex、翻译、LLM；所有出网经 SSRF 校验）
Renderer 内部：reader/（共享 workerPort 的 pdf.js、并发 ≤2 的 RenderScheduler、跑 paper-core 的 parse Web Worker）
              store/（标签/命令/快捷键/后台索引器；会话标签仅主窗口持久化）
```

7. **原始 PDF 字节不过 IPC。** 渲染端只拿 `gather-pdf://paper/<64 位十六进制摘要>`；URL 路径只接受摘要，query 只用于缓存穿透，不参与文件解析。
8. **原文件永不修改。** 急救副本写在缓存目录；彻底删除不碰外链原文件，managed 文件先移入库内隔离区；`peekPreparedCache` 只在源文件 size/mtime 未变时返回副本。
9. **写操作以 `event.sender.id` 为 `sourceWindowId`，不信渲染端传值；带 `version` 乐观锁，`VERSION_CONFLICT` 必须把 `current` 回给渲染端处理，绝不 last-write-wins。**
10. **`gather.internal` 永不进 `shell.openExternal`。** `setWindowOpenHandler`、`will-navigate`、`shell:openExternal` 三处都先 `parseGatherDeepLink`，再 `safeExternalUrl`。
11. **共享 pdf.js worker 全局只有一个。** 关闭文档/切标签只 `loadingTask.destroy()`，绝不 `worker.terminate()`。
12. **页码三套约定不混用。** 记录与结构（`pageIndex`、`outline[].page`、`captions[].page`、`sections[].page`）为 0 基；`missingContentPages`、深链 `?page=`、AI 文本中的 `[p.X]` 为 1 基。
13. **快捷键单一来源。** `SHORTCUT_DEFS` 注册表；`menuOwned` 五个由原生菜单加速键处理，其余菜单项不配 accelerator；菜单 `menu-action` 与 `keydown` 汇入同一个 `runCommand`。

## 3. 文件安全

### 3.1 读取

- 以字节读取，先判断大小（桌面端 20 MiB 上限），再判断 UTF-16/BOM、NUL 与非法编码。
- 编辑器拿到的是 LF 归一化、去 BOM 的文本，同时保留原始格式元数据（BOM、LF/CRLF、混合行尾）。
- 文件版本使用 `mtimeMs + size + SHA-256`，保存前重新计算并与打开时比较。
- 不跟随符号链接；工作区读取前重新 `realpath` 并做目录包含检查。

### 3.2 写入

核心顺序只有一条：

```text
检查版本/冲突
  → 在目标同目录创建独占临时文件（wx, 0600）
  → 写入 → fsync → close
  → rename 覆盖目标
  → 任一步失败：删除临时文件，原文件不动
```

不要先截断目标文件再写。不要用普通 `writeFile` 直写用户文稿。失败注入测试覆盖 ENOSPC/EIO/EACCES、sync/close/rename 失败与临时文件清理。

`Save As` 是显式覆盖目标：不需要旧版本；普通保存必须带版本并与磁盘当前版本一致。

### 3.3 冲突与外部修改

- 外部程序改写文件后，保存被拒绝，编辑器内容保留。
- 用户可以选择“载入磁盘版本”或“另存为”；不允许后写者静默覆盖。
- watcher 使用 `fs.watch` + 轮询补充；自写事件通过路径与时间窗口忽略，最终用 SHA-256 确认。
- 删除/移动也要提示；不能把磁盘消失当成“保存成功”。

### 3.4 恢复快照

- 输入停止约 2.2 秒或持续编辑 15 秒写入；保存在 `app.getPath('userData')`，最多 20 份。
- 快照 ID：有路径用 SHA-256，无路径用 `untitled-<uuid>`。
- 快照写入同样原子；恢复后仍是“未保存”，需要用户主动保存。
- **切换文稿要清理旧快照。** 使用 save epoch 让在途快照失效，并丢弃被替换路径/ID 的旧快照；否则用户确认丢弃后，恢复横幅会在下一次打开时再次出现。
- 强杀、恢复、另存为、丢弃都有真实窗口证据；断电与真实满盘仍未验证。

### 3.5 导出

- 隐藏 `BrowserWindow` + `printToPDF` 生成 A4 PDF；HTML 由同一个清洗后的渲染链路生成。
- 本地图片只接受文稿目录内的光栅格式，经 `realpath` 包含检查，转 data URI；单图 8 MiB、总预算 24 MiB。
- 导出先写临时文件再替换，失败不留下半个文件。
- PDF 回读验证不能用 `pdftotext` 单独判断中文：它会漏 CJK；用 `pdfjs-dist` 提取文本并渲染页面。headless Chrome 直接 PDF 截图可能空白，不能当作导出失败的唯一依据。

### 3.6 工作区

- 打开文件夹后最多列 2000 个文稿、深度 8；跳过隐藏项、`node_modules`、`out`、`dist`、`release`、`coverage` 与符号链接。
- 渲染层只发送 POSIX 风格相对路径；主进程 `resolve` + `realpath` + 包含检查 + 普通文件检查。
- **Windows 8.3 短路径坑：** 临时目录可能返回 `RUNNER~1`，`realpath` 返回 `runneradmin`。必须先对根做 `realpath`，再比较候选路径，否则合法文件会被误判为链接逃逸。单元测试的临时根也要先 `realpath`。
- 侧栏切换脏文稿前确认；确认后清理被替换文稿的恢复快照。

### 3.7 搜索

单文件查找使用 CodeMirror `search()`；跨文稿搜索使用独立工具进程：

- 字面量先转义，再与正则共用 `RegExp`；默认大小写不敏感，始终带 `g`/`u`，逐行匹配；零长度匹配主动推进 `lastIndex`。
- 预算：查询 200 字符、结果 200 条、单文件 2 MiB、总量 64 MiB、每行 3 条；前 8 KiB 含 NUL 视为二进制。
- 每个文件读取前重新 `resolveWorkspaceFile`；渲染层只拿相对路径、行、列、预览。
- 结果点击通过当前工作区文件表找回文件，再走 `workspace:openFile`；编辑器 `revealLine(line,column)` 用 transaction 设置光标并滚动。
- 8 秒超时由主进程计时；超时/取消调用 `child.kill()`。**必须监听 `error`、`exit`、`spawn`、`message` 四个事件。** 未监听的 `UtilityProcess` `error` 会让主进程退出，这是本仓库实际踩过的坑。

### 3.8 会话恢复

- 窗口状态与工作区会话分两个版本化 JSON，放在 `userData`；一个损坏不影响另一个。
- 窗口保存 `getNormalBounds` + `isMaximized`；启动时按当前显示器 `workArea` 归一化：最大重叠优先、夹紧到工作区、完全在屏外时主屏居中、最小 760×520。最大化在 `ready-to-show` 恢复，普通 bounds 保留。
- 工作区会话只保存 `{root, relativePath}`，不保存内容、光标或滚动位置。恢复必须重新 `listWorkspace`，相对路径只作为文件表中的键；根目录 ENOENT/ENOTDIR 才清除记录，权限错误保留重试。
- 文件打开、工作区切换、Save As 更新会话；关闭工作区清除。启动自动恢复，但若用户已经打开工作区/文件，忽略迟到的恢复结果。
- 窗口关闭使用同步原子写（临时文件 + fsync + rename），异步保存有 300ms 防抖。
- **会话恢复不等于恢复未保存内容。** 恢复文稿后，恢复快照横幅仍会出现；用户点击“恢复”才进入脏状态。
- 已实测：1000×700 @120,80 重启恢复；最大化 1920×1032；工作区/最后文稿恢复；文稿或根缺失降级；关闭工作区不恢复；强杀后横幅与恢复内容都在。多显示器拔插、Linux 窗口恢复未跑。

### 3.9 阅读与专注模式

- 阅读视图来自已清洗的 `renderMarkdown`，不建立第二份文档；图片在进入 DOM 前用 `DOMParser` 剥离非 data `src`（远程直接占位、本地等 IPC 返回 data URI），链接只放行 http/https。
- 编辑器在阅读模式下**保持挂载但只读**（`EditorView.editable(false)` + `EditorState.readOnly(true)`），退出后 Undo/选区仍在；只隐藏 DOM 不够，必须阻止隐藏编辑器接收输入。
- 专注模式只隐藏 chrome，编辑、搜索、保存、撤销不变；阅读/专注互斥，Esc 退出。搜索面板打开时 Esc 先关搜索，不退出专注。
- 阅读主题 paper/night 局部变量，写 localStorage；夜间只影响阅读外壳，不是全应用 dark mode。
- 阅读 680px 版心、1.95 行高、进度条；排版只使用清洗 HTML，不得直接插入原始 Markdown HTML。
- 阅读查找用 CSS Custom Highlight API（Range + 全部/当前 highlight），不修改文章 DOM；目录从源标题生成并赋 `data-source-line`；代码高亮复用 CodeMirror/Lezer 语言表。
- 查找高亮必须在异步代码 token 化完成后重跑，否则 Range 会失效；表格要包 `.reading-table` 才能撑满版心；Esc 在 capture 阶段先关查找/目录。
- 源行同步是标题级近似：进入滚到最近标题，退出把当前标题行交回编辑器；不承诺段落/字符级。

## 4. Electron 安全与跨进程

- `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`。
- preload 只暴露具名 API，不透传 `ipcRenderer`、`fs`、路径拼接。
- 生产 `file://` 响应注入 CSP；阻止新窗口和跨页导航；外部链接只允许 http/https，拒绝凭据与危险协议。
- IPC 参数必须在主进程解析和限制：文件版本、导出请求、恢复载荷、搜索开关都要验证；错误消息去掉 Electron IPC 前缀。
- 单实例锁避免两个进程写同一文稿；第二次启动只聚焦已有窗口。
- 工具进程模板：

```ts
const child = utilityProcess.fork(join(__dirname, 'worker.js'));
child.on('message', onResult);   // worker → main
child.on('error', onFailure);    // 必须监听，否则未处理 error 会冒泡
child.on('exit', onExit);        // 超时/崩溃/取消
child.on('spawn', () => child.postMessage(request));
const timer = setTimeout(() => child.kill(), 8000);
```

- 取消旧请求时先终止旧进程，再用请求 token 丢弃迟到结果；UI 只应用当前 token 的结果。
- Windows staging 目录包已验证真实窗口；Linux staging、asar 安装包中的 worker 路径与 dev server 尚未单独验证，不要写成“全平台已通过”。

## 5. CodeMirror 6 实践

- **源码是唯一文档。** 标题、引用、表格、图片、代码块都通过 Decoration / widget 呈现；不要另建 HTML 文档当编辑器。
- **Block widget 必须由 `StateField` 提供。** `ViewPlugin` 不能提供 block decoration；表格预览踩过这个限制。
- 外部打开文件时通过 `documentVersion` 重置 history；刷新外部内容不能污染撤销栈；格式命令保持单事务。
- 实时预览通过 Compartment 动态启停；预览回调通过 ref 读取最新值，避免反复重建扩展。
- 图片预览：CSS `display:none` + `loading="lazy"` 会导致图片永不加载；改为 eager，并在可见时再显示。
- 搜索面板：
  - 安装 `search({ top: true })`；只保留 `searchKeymap` 没有面板状态。
  - 用 `EditorState.phrases.of` 覆盖中文文案，不 fork 搜索包。
  - `openSearchPanel(view)` 会聚焦搜索框；之后不要再 `view.focus()`，否则焦点被抢回编辑器。
  - `Ctrl/Cmd+H` 打开面板后聚焦/选中替换框；替换全部走 CodeMirror transaction，原生 Undo 恢复。
- `revealLine` 模板：

```ts
const info = view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines));
const position = info.from + Math.min(Math.max(0, column - 1), info.length);
view.dispatch({
  selection: { anchor: position },
  effects: EditorView.scrollIntoView(position, { y: 'center' }),
});
view.focus();
```

- 性能保护：超大文稿/超大表格退回源码是设计边界，不是“完整虚拟化”。

## 6. 测试策略

### 6.1 运行环境

本地系统 Node 20 无法加载 `sanitize-html` 的 ESM 依赖链，Vitest 报告器也可能缺 `Map.groupBy`。本地用 Electron 内置 Node：

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/electron.exe \
  ./node_modules/vitest/vitest.mjs run
```

CI 使用 Node 24；本地结果与 CI 结果分开记录。

### 6.2 真实临时目录

- 文件 I/O、恢复、watcher、工作区测试必须用真实临时目录，不用 mock 文件系统。
- 临时根先 `realpath`，避免 Windows 8.3 短路径误判。
- POSIX 只读目录测试在 Windows 标记 skip；不要为了“全绿”伪造通过。
- 故障注入通过可替换的 `AtomicWriterOps` 完成，测试临时文件清理与原文件保留。
- 已知测试总数见 VERIFICATION；新增测试要同步更新 README、VERIFICATION、ROADMAP 与站点文案。

### 6.3 单元测试覆盖什么

适合：文本格式、GFM 清洗、路径边界、错误映射、搜索匹配/预算、导出图片解析、恢复快照原子写。

不适合：真实 Electron 窗口、原生文件对话框、系统浏览器、PDF 打印、输入法、焦点与滚动。这些必须用 staging + CDP/真实窗口另行验证。

## 7. 真实窗口 QA

### 7.1 构建与启动

```bash
npm run stage -w @gather/desktop
# 启动 release/win-unpacked/Gather.exe
# 需要 DevTools 协议时增加 --remote-debugging-port=9333
```

staging 是未签名冒烟包，不是发布物。截图与验收必须来自当前构建。

### 7.2 CDP 断言

- 用 `Page.captureScreenshot` 获取无窗口装饰的真实画面；用 DOM 查询断言命中数、active line、文件列表、overflow。
- 视口测试用 `Emulation.setDeviceMetricsOverride`；`--window-size=390` 的浏览器最小布局宽度约 500，不能作为 390 证据。
- 站点截图懒加载可能被快速滚动合并掉；逐张 `scrollIntoView` 后再等 `complete && naturalWidth > 0`。
- 页面完整性与部署产物用 SHA-256 对比，不以“看起来一样”作为结论。

### 7.3 原生对话框

- 优先使用 Windows UI Automation 的元素索引，而不是截图坐标；DPI、窗口缩放和截图尺寸变化会让坐标落到别处。
- 文件选择器可以先输入完整路径，再点击“选择文件夹”；每次操作后重新观察窗口状态。
- 这是测试工具经验，不是产品路径；不要把自动化脚本或真实用户路径写进仓库。

### 7.4 验收证据

一次 UI 验收至少包含：

1. 构建类型与启动方式。
2. 真实操作步骤（键盘/鼠标）。
3. DOM/状态断言（数量、行号、光标位置、保存状态）。
4. 失败路径（超时、非法输入、取消）。
5. 截图或文字日志。
6. 边界与未测项。
7. 应用是否继续存活（尤其是工具进程/正则/崩溃场景）。

合成文稿放在 `C:\Users\Public\...` 等公开目录，验收后删除；公开截图不含真实用户文件、账户 ID 或凭据。

## 8. CI、PR 与发布闭环

### 8.1 为什么用 Git Data API

本仓库经历了直接 `git push` 的 TLS reset。稳定的回写方式是：

```text
GET  main ref / commit
POST blobs（本地内容 → base64，校验 Git blob SHA）
POST tree（base_tree = main tree）
POST commit（parent = main）
POST ref（新分支）
POST pull request
```

要点：

- 提交前比较远程 main SHA，拒绝在移动后的基线上盲写。
- 只提交预期文件；提交后回读 tree/PR 文件列表与本地 blob SHA。
- 分支 + PR，不直推 main；CI 绿后合并。
- 不在日志、提交或 PR 中出现 token；使用本机 `gh` keyring。
- 文档 PR 与代码 PR 分开：代码先合并、Pages 部署，再用独立文档 PR 记录运行号与公网哈希。

### 8.2 Pages

- build 与 deploy 拆成两个 job，避免 artifact 竞态；构建成功不等于部署成功。
- 部署后用 `curl` + `Cache-Control: no-cache` 取公网文件，SHA-256 与本地 `dist` 比较。
- 页面在 1440 与 390 视口检查 `scrollWidth = clientWidth`，产品截图 naturalWidth 非零。
- 站点/锁文件变化才触发 Pages；纯文档 PR 通常不触发。

### 8.3 批次索引

| 批次 | PR / 合并 | CI | Pages | 主要经验 |
| --- | --- | --- | --- | --- |
| 导出管线 | #12 / `b237716` | 44918269575 | 44918269622 | A4 PDF、图片 data URI、先临时文件再替换 |
| 预览与安全外链 | #14 / `4e0c1e9` | 44981317065 | 44981317068 | Block widget 必须 StateField；图片 eager；外链协议白名单 |
| 文件夹工作区 | #16 / `a874667` | 44983351330 | 44983351367 | 2000 文件/深度 8；realpath；8.3 短路径；脏状态确认 |
| 单文件搜索 | #18 / `a4c63f2` | 44985572444 | 44985572472 | search() 状态；中文 phrases；打开面板不要抢焦点 |
| 工作区搜索 | #20 / `a6b51e1` | 45102037935 | 45102037910 | utilityProcess；预算/超时；error 监听；定位等待文稿版本 |
| 部署记录 | #21 / `b871d4c` | 45102465517 | — | 把运行号、哈希与边界写回仓库 |
| 会话恢复 | #23 / `f4825c8` | 45110083947 | 45110083883 | 窗口归一化；两个版本化存储；恢复路径重新列目录；与恢复快照共存 |
| 阅读与专注 | #25 / `b21ee48` | 45121313100 | 45121313093 | 只读派生阅读视图；隐藏编辑器只读；远程图片预剥离；版心与夜读 |
| 阅读工具 | #27 / `9c233e1` | 45127144335 | 45127144374 | CSS Highlight 查找；目录/源行同步；Lezer 代码高亮；阅读导出 |
| 图标与发行 | #29–#34 / `efe8cd6` | 45140133948 | — | SVG 图标；Actions 构建 NSIS/portable/AppImage/deb；Linux scoped 名/路径修复；Release 45140138861 |
| 下载页与记录 | #35–#39 / `7b380d1` | 45148678762 | 45148678830 | 真实资产/哈希上线；公网 LF 归一哈希；1440/390 无溢出；下载后上手指南 |
| 0.1.0 正式版 | #41–#42 / `4ec3be4` | 45162824811 | 45162824716 | 版本/锁文件/CLI/Release 默认 tag 一并升级；About 与公开文档去阶段标签；正常 latest Release 45161110408 |
| 0.2.0 论文阅读器 | 直推 `feat/paper-reader` / `2dd2055` | — | — | pdf.js 渲染、paper-core 几何解析、标注存储；P2 系列（DEBUG_LOG） |
| 0.3.0 文献工作台 | 直推 `feat/paper-reader` / `39bceab`，tag `v0.3.0` | — | — | SQLite 内核 + JSON 迁移；多窗口单后端；`gather-pdf://` 流协议；渲染调度 rerun；pdfjs 5.4 兼容 Electron 38；Playwright `_electron` 隔离冒烟；P3 系列（DEBUG_LOG） |

### 8.4 关键故障索引

完整细节见 [DEBUG_LOG](DEBUG_LOG.md)。这张表只帮助定位：

| 编号 | 主题 | 关键教训 |
| --- | --- | --- |
| P1-21 | 站点滚动、懒加载与移动端 | 懒加载图片需要真实进入视口；390 用设备模拟而不是窗口尺寸 |
| P1-22 | 项目展示仍停留在 Phase 0 | 展示内容必须跟当前构建同步，不能把计划写成已完成 |
| P1-23 | Pages 同 job 上传/部署竞态 | build 与 deploy 拆 job，artifact 名称固定 |
| P1-24 | 导出本地图片与原子写 | 图片目录边界、data URI 预算、目标文件失败清理 |
| P1-25 | PDF 验证误判 | `pdftotext` 漏 CJK；headless PDF 截图可能空白；用 pdfjs |
| P1-26 | 导出卡片撑宽窄屏 | 图片固有宽度需要 `min-width:0` 与固定预览高度 |
| P1-27 | 表格/图片预览与链接 | block decoration 用 StateField；lazy + hidden 不加载；外链白名单 |
| P1-28 | 工作区路径与快捷键 | 根先 `realpath`；8.3 短路径；`Ctrl+Shift+O` 显式检查 Shift |
| P1-29 | 单文件搜索状态 | 只装 keymap 没有面板；打开面板后不要抢搜索框焦点 |
| P1-30 | 工作区搜索进程 | 必须监听 `UtilityProcess` error；定位等待文稿版本提交 |
| P1-31 | 会话恢复 | 窗口越界归一化；会话只存路径并重新列目录；恢复快照仍需用户确认 |
| P1-32 | 阅读与专注 | 隐藏编辑器仍须只读；阅读视图不得卸载编辑器；远程图片不得自动加载 |
| P1-33 | 阅读查找/目录 | 代码高亮会重建 DOM；查找要重跑；表格要包滚动层；Esc 分层处理 |
| P1-34 | 图标、安装包与 Release | SVG 单一源；NSIS 静默安装不能用 Git Bash 传 `/S`；unsigned 不能写成签名 |
| P1-35 | Release Linux 构建 | scoped npm 名会进入 executable/artifact 路径；显式 `executableName`/`artifactName`；publish job 必须 checkout |
| P1-36 | 下载页上线 | 公网 HTML CRLF 与本地不同；比较前按 LF 归一；链接存在不等于资产已下载 |
| P1-37 | 下载后上手指南 | 下载页必须解释保存语义与恢复快照；桌面没有独立“新建”菜单时不要虚构 |
| P1-38 | 0.1.0 门面与版本 | 只改 About 不够；版本、锁文件、Release、站点/README 必须一起收口；旧 preview 保留但 Latest 指向 0.1.0 |
| P2-6 | 标注坐标系 | 页面分数坐标 + 内容 SHA-256 键；缩放无关 |
| P2-7 | electron-builder 下载卡住 | 本机一律 `-c.electronDist` 指向 `node_modules/electron/dist` |
| P3-1 | pdfjs-dist 与 Chromium 基线 | 6.x 依赖 Chrome 140 没有的 ES 方法；升级前 grep 是否自带 polyfill，并跑真实渲染 |
| P3-2 | 根组件缺 Provider / StrictMode | Provider 要在入口包；一次性 IPC 消费不能假设 effect 只跑一次 |
| P3-3 | `.app-root` 外壳丢失 | 布局 bug 先量 DOM 高度链；保留高度约束外壳 |
| P3-4 | 隐藏挂载标签的可见性 | `display:none→flex` 没有 scroll 事件；`active` 翻转要主动重算 |
| P3-5 | effect 在 `ref=null` 早退后不重跑 | 早退必须配"就绪依赖"（`pageSizes !== null`） |
| P3-6 | 调度器运行中重复入队丢失 | 定义 rerun 语义，并使用最新闭包 |
| P3-7 | Git Bash `/tmp` ≠ `%LOCALAPPDATA%\Temp` | 传路径前 `cygpath -w`；`--gather-user-data` 隔离冒烟数据 |
| P3-8 | electron-builder 路径/语法/EBUSY | `electronDist` 用绝对路径；`--win portable`；串行打包 |
| P3-9 | robocopy 与 `MSYS_NO_PATHCONV` | `/E` 与 `//E` 二选一；退出码 <8 即成功 |
| P3-10 | 渲染端类型层批量修正 | 子目录 `shared/` 路径深度；React 19 `ReactNode` 显式导入；pdf.js 5/6 render 参数兼容 |
| P3-11 | Playwright `_electron` E2E | 隔离 userData；隐藏标签先激活；选区前 `scrollIntoView`；多 y 重试 |

## 9. Windows / Linux 平台笔记

- Windows 临时目录可能是 8.3 短路径；用 `realpath` 归一化后再做包含检查。
- 仓库文本统一 LF；本地文件可能是 CRLF/BOM，保存策略必须显式。
- Windows 只读目录/权限行为与 POSIX 不同；POSIX 测试在 Windows skip，不能假装通过。
- headless Chrome/Edge 的最小布局宽度约 500；真实 390 用 CDP 设备模拟。
- 原生文件对话框的元素树比坐标稳定；截图坐标可能受 DPI 影响。
- 文件系统 watcher 在 Windows 上可能有延迟/重复事件；最终用 SHA-256 确认。
- Linux GUI、Fcitx5/IBus、X11/Wayland、AppImage/deb 尚未实际运行，不要写“Linux 已验证”。
- `asar` 中 worker 路径、签名与自动更新仍未验证。
- Git Bash 的 `/tmp` 可能映射到 `D:\TEMP\Temp` 而不是 `%LOCALAPPDATA%\Temp`；给 Windows 程序传路径前 `cygpath -w`，不要用 `/tmp` 推断 `%TEMP%`（P3-7）。
- `MSYS_NO_PATHCONV=1` 与 `//E`、`//S` 这类双斜杠开关二选一；禁用转换后写 `/E`、`/S`（P3-9、P1-34 后续修正）。
- electron-builder 的 `-c.electronDist` 用绝对路径（electron 可能被 hoist 到仓库根）；portable 目标写 `--win portable`；nsis 与 portable 串行跑，`EBUSY app.asar` 先确认无残留 builder 进程再重试（P3-8）。
- electron 内置 Chromium 版本决定前端库的 ES 基线：Electron 38 = Chromium 140，缺 `Math.sumPrecise`、`Map.prototype.getOrInsertComputed`（P3-1）。
- 每条 Bash 命令后 shell cwd 会重置；`export PATH` 与 `cd` 每次显式写；管道后取退出码用 `${PIPESTATUS[0]}`，`echo exit=$?` 读到的是 `head` 的。

## 10. 边界登记

### 已验证

- 打开/保存/另存、CRLF/BOM 字节保真、20 MiB 上限、冲突拒绝、原子写入故障注入。
- 恢复快照、强杀恢复、外部修改/删除提示、载入磁盘版本。
- A4 PDF 与含本地图片 HTML 导出，真实回读。
- GFM 表格/本地图片预览、安全外链。
- 文件夹工作区、侧栏切换、脏文稿确认、工作区搜索与超时。
- 窗口位置/尺寸/最大化、工作区与最后文稿跨重启恢复；缺失根/文稿降级；与恢复快照共存。
- 专注模式、阅读模式、纸色/夜读、阅读进度、只读编辑器与 Undo 保留；远程图片在 HTML 进入 DOM 前被阻断，无网络请求。
- 阅读目录、全文查找、当前/全部高亮、代码语法高亮、阅读 PDF/HTML 入口与标题级源行同步。
- Windows staging 启动与真实窗口路径；GitHub Pages 部署与哈希回读。
- GitHub Actions 在同一提交构建 Windows NSIS/portable、Linux AppImage/deb 并发布 GitHub Release；四个包 SHA-256 与 Release API digest、`SHA256SUMS.txt` 一致。
- Windows 安装器/便携版的本地构建安装、启动、卸载与图标嵌入。
- 公网下载页链接到真实 Release 资产；1440/390 无溢出；HTML/CSS 与本地构建 LF 归一哈希一致。
- 下载后上手指南覆盖 Windows/Linux 安装、首次打开、保存语义、快捷键、数据位置与卸载；站点三步引导链接到指南。
- Gather 0.1.0 作为正常 latest Release 发布：Windows NSIS/portable、Linux AppImage/deb、SHA256SUMS；公网下载页与 QUICKSTART 指向 0.1.0 资产。
- 0.3.0：SQLite 文献库（乐观锁冲突、回收站、undo、FTS5、JSON 迁移）与 `gather-pdf://` Range 协议、急救缓存 sidecar 绑定、IPC 信封/argv/目录扫描的单测（全仓 25 文件 218 通过，`tsc` 零错误）。
- 0.3.0：真实 PDF（arXiv 1706.03762，15 页双栏）Playwright `_electron` E2E——argv 导入落库、三栏文库、阅读器 canvas 实绘 + TextLayer 229 span、拖选气泡创建高亮并落库、跨页查找 11 处高亮、笔记面板；console 零错误。
- 0.3.0：Windows NSIS/portable 本地构建；安装前 robocopy 备份 `%APPDATA%\Gather`；`/S` 静默安装到 `%LOCALAPPDATA%\Programs\Gather`；注册表 `DisplayVersion=0.3.0`、桌面与开始菜单 `Gather.lnk`、exe FileVersion 0.3.0；安装版以真实数据首启零报错。

### 未验证

- Windows/Linux IME 矩阵、Linux 图形会话、200% 缩放、屏幕阅读器、全键盘可达性。
- 真实断电/满盘/只读挂载、8 小时 dogfood、5 MiB 文稿性能基线。
- asar 安装包中的工具进程、dev server 下的 worker、Linux worker。
- 干净 VM 安装/卸载、签名、自动更新、回滚。
- 从 Release 重新下载四个大文件并安装：本机到 release-assets 网络限速/TLS 失败，只有 API digest 与清单核对，不能算运行时复核。
- 0.3.0：联网元数据补全、翻译、OA PDF 下载、AI 真实模型调用（冒烟环境无代理出口，仅有单测与 SSRF 防护覆盖）。
- 0.3.0：密码 PDF、损坏 xref「结构急救」的界面走查；多窗口并发编辑的乐观锁冲突横幅、托盘驻留与完全退出的 UI 走查；笔记被 Obsidian 等外部修改的冲突横幅实测；IME 下批注评论/笔记长测；500 页以上 PDF 的内存曲线；Linux 包未重新构建。

### 未实现

- 最近工作区列表、单文件（无工作区）会话、滚动位置/光标恢复。
- 工作区树形折叠、新建/重命名/删除文件。
- 跨文稿替换、搜索历史、包含/排除规则、流式结果。
- DOCX、CLI PDF、图片缩放/平移、EXIF 方向。
- AI diff 审阅/逐块接受拒绝、本地 RAG（0.3.0 已有 BYOK 流式问答与本地规则速览）、云同步、多人协作。
- Tauri bake-off。

### 不要声称

- “生产级安全安装包”已有；当前只有未签名预览。
- “Release 资产已在本机重新下载安装”已有；当前只完成 API 摘要/清单核对。
- “AI 已经能自动改稿”已有。
- “所有平台稳定”已验证。
- “CI 绿”等于“GUI/IME/打印/文件对话框已通过”。
- “看起来像”等于“截图真实”或“公网哈希一致”。
- “0.3.0 已发布”已有；当前只有分支与 `v0.3.0` tag 推送，GitHub Release 仍是 0.1.0。
- “AI 伴读已用真实模型验证”已有；只有提示词/消息持久化单测与本地规则速览。
- “多窗口/密码 PDF/翻译面板已真机走查”已有；类型与单测覆盖，UI 长测未做。

## 11. 检查清单

### 新功能

1. 它改变了哪条不变量？是否引入第二份文档模型？
2. 数据从哪来、经过哪些进程、在哪个边界验证？
3. 失败时的用户可见行为是什么？能否恢复？
4. 文件/网络/正则/内存/结果数量的上限是什么？
5. 渲染层是否需要新 IPC？preload 是否最小？
6. 纯逻辑是否有单元测试？界面是否需要真实窗口验收？
7. 是否影响撤销、恢复、冲突、工作区路径？
8. 是否需要 ADR？是否需要更新 README/VERIFICATION/ROADMAP？
9. 是否有可复用的经验应写入本手册？
10. CI 双平台、构建、Pages 与公网哈希是否闭环？未测项是否写明？
11. 新引入的前端重库是否核对过 Electron 内置 Chromium 的 ES 基线（P3-1）？是否跑过真实渲染而不只是 tsc？
12. 新 effect 里 `if (!ref.current) return` 是否配了就绪依赖（P3-5）？在 `display:none` 下挂载的视图激活时是否重算可见性（P3-4）？
13. 新的按键去重任务队列是否定义了"运行中再次请求"的语义（P3-6）？
14. 页码是 0 基还是 1 基？跨 IPC / 深链 / AI 文本时是否按不变量 12 换算？

### Bug 修复

1. 用最小步骤复现，记录现象与环境。
2. 先定位根因；不要只改表现。
3. 收窄修复范围，避免顺带重构。
4. 能写回归测试就写；不能写的说明原因。
5. UI/文件/进程问题做真实窗口复测。
6. 在 DEBUG_LOG 追加 P1：现象、根因、修复、证据、防回归。
7. 更新 VERIFICATION 矩阵与测试数（如变化）。
8. 检查应用是否继续存活，而不只是“错误消失”。

### 发布 / 部署

1. 远程 main 是否仍然等于预期基线？
2. 分支只包含预期文件？回读 blob/PR 文件列表。
3. CI 双平台是否全绿？测试数是否与文档一致？
4. 构建是否包含新的 main/preload/renderer/worker 产物？
5. 合并后 main CI 与 Pages 是否完成？
6. 公网 HTML/CSS/图片 SHA-256 是否与本地一致？
7. 1440/390 是否无横向溢出？截图是否全部加载？
8. 文档 PR 是否记录本次运行号、哈希与边界？
9. QA 合成目录、临时脚本、浏览器 profile 是否清理？
10. 回滚 commit / 撤销路径是否写明？
11. Release：资产名无空格/`@`，四个包与 `SHA256SUMS.txt` 都在，API digest 与清单一致，旧资产已删除？
12. Release：站点/README 只链接真实资产，unsigned、SmartScreen 与 Linux 未实测边界是否写清？

### 安全审查

1. 渲染层是否仍无 Node/`fs`/绝对路径？
2. 外链是否只放行 http/https？是否拒绝凭据与危险协议？
3. 文件路径是否经过根 `realpath` + 包含 + 普通文件检查？
4. 图片预览/导出是否限制扩展名、大小、总预算与目录？
5. CSP、导航、新窗口、单实例是否仍有效？
6. 正则/大文件是否在隔离进程并有限时？
7. 日志、PR、截图是否含 token、用户文稿、账户 ID 或私有路径？
8. 失败注入是否覆盖 ENOSPC/EIO/EACCES、sync/rename 失败？

## 12. 学习路径与术语

### 建议的源码练习

1. 读 `packages/core/src/text-format.ts`，写出 LF/CRLF/BOM 的测试。
2. 读 `apps/desktop/src/main/atomic-write.ts`，为 rename 失败补一个断言。
3. 读 `apps/desktop/src/main/workspace.ts`，解释为什么根要先 `realpath`。
4. 读 `packages/editor/src/live-preview.ts`，找到表格 StateField 与图片 widget。
5. 读 `apps/desktop/src/main/workspace-search.ts`，修改预算并补测试。
6. 用 staging 打开一个合成工作区，执行一次真实搜索、超时与点击跳转。
7. 按第 8 节流程发一个只改文档的 PR，验证 CI 与合并状态。

### 术语

- **Source truth**：唯一可编辑的数据源；本项目中是 Markdown 文本。
- **Decoration**：CodeMirror 的显示层效果，不改变文档内容。
- **StateField**：随 EditorState 存储与更新的扩展；block widget 依赖它。
- **Utility process**：Electron 子进程，用于隔离 Node 扫描/正则。
- **Atomic write**：临时文件 + fsync + rename，避免半写文件。
- **Recovery snapshot**：未保存内容的崩溃恢复副本，不是自动保存覆盖磁盘。
- **BYOK**：Bring Your Own Key；用户自带模型凭据，未来 AI 阶段。
- **Conflict digest**：用 SHA-256/尺寸/时间识别外部修改。

## 13. 下一步与风险

优先候选：

1. 最近工作区列表、单文件会话、滚动位置/光标恢复。
2. 工作区树形折叠、新建/重命名/删除（需要明确确认、回收站与路径边界）。
3. 搜索历史、包含/排除规则、跨文稿替换的审阅边界。
4. 精确段落/字符级滚动同步、打印版式；0.3.0 阅读器的人肉长时回归（多窗口、密码 PDF、急救 PDF、IME 批注）。
5. IME 真机矩阵、200% 缩放/屏幕阅读器、5 MiB/10 万字符性能基线。
6. 安装包签名、自动更新、干净 VM 安装/卸载；Linux 图形会话与多显示器窗口恢复。
7. CLI PDF/DOCX、本地 AI 的 diff 审阅/逐块接受/RAG（0.3.0 已有 BYOK 问答与本地速览）；Tauri bake-off。

主要风险：

- 跨平台 GUI 与 IME 没有自动化，CI 绿不能替代真机。
- `utilityProcess`/asar/Linux 路径仍有未验证面。
- 搜索/替换与大文件性能缺少长期基线。
- 恢复快照未加密，依赖操作系统账户权限。
- 安装包、签名、自动更新与商标/域名尚未清障。
- 0.3.0 的联网能力（元数据、翻译、OA 下载、LLM）只在有代理出口的真实网络下做过有限验证，SSRF 防护有单测但真实重定向矩阵未跑。

## 12. 0.3 文献工作台的经验模式

具体故障见 [DEBUG_LOG](DEBUG_LOG.md) 的 P3 系列；这一节只写可迁移的方法。

### 12.1 先核对运行时基线，再引入重依赖

`npm install` 成功、`tsc` 通过、esbuild 能打包，都不能证明一个前端库能在 Electron 内置 Chromium 上运行。pdfjs-dist 6.5 在构建期完全正常，运行期才因 `Math.sumPrecise` 缺失而让 worker 静默失败（异常被 scheduler 的 `catch(() => undefined)` 吞掉，console 只有 warning）。做法：

1. 查 Electron 版本对应的 Chromium 版本（Electron 38 → Chrome 140）。
2. 对候选库 `grep` 近两年的 ES 提案方法名（`sumPrecise`、`getOrInsertComputed`、`fromAsync`、`Promise.try`、`RegExp.escape`），看是裸调用还是自带 polyfill。
3. 在目标 Electron 上跑一次真实功能的 E2E，断言产物（canvas 像素尺寸、span 数），而不是只断言"没有抛错"。
4. 自己写的调度器/队列不要 `catch(() => undefined)`：至少 `console.error` 并带上任务 key，否则排查时一片漆黑。

### 12.2 React effect 的"就绪依赖"

组件在加载态提前 return 另一棵 JSX 时，依赖 DOM ref 的 effect 会在首次提交时拿到 `null`。如果 effect 的依赖此后不再变化，监听器就永远不会注册——症状是"功能时有时无"或"完全没反应但没报错"。规则：

- effect 内 `if (!ref.current) return;` 必须配一个会在元素出现后变化的依赖（如 `pageSizes !== null`、`ready`）。
- `display:none` 宿主里挂载的视图，`clientHeight` 为 0；激活时不触发 `scroll`/`ResizeObserver` 之外的任何事件，所以"按视口计算"的 effect 要把 `active` 加进依赖并主动重算。
- Provider 要在入口处包裹；一次性 IPC（main 侧读后即删）不要放在会被 StrictMode 双调用的 effect 里。

### 12.3 键去重任务队列的 rerun 语义

以 key 去重的调度器（同页同缩放只渲染一次）必须回答："job 正在跑时又来一个同 key 请求怎么办。"0.3.0 的答案是：记录 `rerunRequested` 与**最新的 start 闭包**，job settle 后若未被显式 `remove` 则重新入队；rerun 必须用最新闭包，因为旧闭包里的 `disposed` 已被 cleanup 置为 true。同时 `remove(key)` 要 cancel 进行中的 `RenderTask`，避免同一 canvas 被两个 render 任务同时写。

### 12.4 pdf.js 5.x 与 6.x 的 API 差异速查

| 能力 | 5.4.530（当前） | 6.5.438 |
| --- | --- | --- |
| `page.render` | 运行时需要 `canvasContext` | 类型要求 `canvas` |
| 兼容写法 | `render({ canvas, canvasContext, viewport, transform })` 两版都接受 | 同左 |
| 矩形转换 | 类型声明无 `convertToViewportRectangle`；用 `convertToViewportPoint(x1,y1)`/`(x2,y2)` 自己算 | 同 |
| 文本层 | `new TextLayer({ textContentSource, container, viewport })`，`await render()`；容器需 `--scale-factor`/`--total-scale-factor`（TextLayer 也会自行设置） | 同 |
| ES 基线 | 自带 `Math.sumPrecise` polyfill | 依赖更新的 Chromium |

### 12.5 Electron 的 Playwright `_electron` E2E

- 隔离：给应用加一个启动前 `app.setPath('userData', dir)` 的测试参数（这里是 `--gather-user-data=<dir>`），E2E 永远带它；安装版只做一次只读首启验收。
- 启动：dev 构建 `electron.launch({ args: ['.', …], cwd: 'apps/desktop' })`；安装版 `executablePath` 指向 exe。`firstWindow()` 后立刻挂 `console`/`pageerror` 采集，结束前断言错误列表为空。
- 驱动：会话恢复可能让某个标签成为激活标签，其他标签在 `display:none` 里且按需加载——先点标签再等元素；目标在视口外时先 `scrollIntoView` 再取 `boundingBox`，否则 `elementFromPoint` 为 none。
- 选区：拖选起点必须落在文本 span 上（行间空隙不会选字），在多个 y 位置重试直到气泡出现；用 `locator.selectText()` 可以快速二分"文本层不可选"还是"鼠标事件没到"。
- 断言选区内容要在 `page.screenshot()` 之前做。

### 12.6 诊断顺序

1. 先量，不猜：DOM 高度链（`clientHeight/display/overflow` 逐级打印）、`canvas.width/height`、`scrollWidth/clientWidth`、`elementFromPoint`。
2. 再加探针：在可疑函数入口/各退出点 `console.info`，Playwright 采集后立刻删除；探针留在代码里是债。
3. 二分定位：`selectText()` 证明文本层可选 → 问题在事件链；`[pageview] effect active=false` 证明问题在上游状态。
4. 区分"代码 bug"与"环境误会"：P3-7 的 `/tmp` 映射让一个正确的功能看起来像坏的。怀疑代码前先核对路径、cwd、退出码（`${PIPESTATUS[0]}`）。

### 12.7 安全边界在 E2E 里怎么证明

- `gather.internal` 不进系统浏览器：main 侧三处拦截有单测；E2E 里点击笔记中的回跳链接应留在应用内（标签切换 + 页面脉冲），可在 Playwright 里监听 `app.evaluate` 的 `shell.openExternal` 调用计数。
- API Key：只经 `ai:saveConfig` 走 `safeStorage`，`ai:config` 只返回 `hasApiKey`；E2E 不应能在任何 IPC 响应或 `localStorage` 里找到明文 Key。
- 外部修改冲突：笔记面板在 `VERSION_CONFLICT` 时必须显示横幅而不是静默覆盖，断言横幅文案与「加载最新版本」行为。

每一次新批次都应把新的失败、边界与验证方式写回 [DEBUG_LOG](DEBUG_LOG.md)、[VERIFICATION](VERIFICATION.md) 与本手册，而不是只留在对话或 PR 里。
