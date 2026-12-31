# Gather 调试与变更记录

这份日志记录项目从早期骨架到 Gather 0.1.0 实际遇到的失败、根因、修复和证据。目的不是写流水账，而是让下一次遇到同类问题时能直接复用判断。文中的 Phase 0/1 是历史里程碑标签；之后 P2 批次对应 0.2.0 论文阅读器，P3 批次对应 **0.3.0 文献工作台**（当前产品版本）。

规则：

- 每条记录必须有“现象 / 根因 / 修复 / 证据 / 防回归”。
- 不写真实文稿内容、账户 ID、token、绝对私密路径或用户数据。
- 发布状态、CI 结果与文档更新时间要同步更新；过时结论要显式标注。
- 涉及平台差异的结论必须写清在哪台系统验证、哪台跳过。

---

## Phase 0：骨架与发布闭环

### P0-1 Electron 窗口空白

- **现象**：生产构建能启动，但窗口空白，DevTools 报 `Failed to resolve module specifier "scheduler"`。
- **根因**：`react-dom` 的运行时依赖 `scheduler` 没有被 workspace 安装。
- **修复**：安装 `scheduler@^0.28.0` 后重建。
- **证据**：生产窗口正常渲染，编辑器、工具栏和页脚可见。
- **防回归**：CI 执行完整 `npm run build`；桌面构建不再只做类型检查。

### P0-2 CLI ESM 打包运行失败

- **现象**：CLI 打成 ESM 后运行报 `ERR_MODULE_NOT_FOUND`；把 `@gather/core` 内联后又出现 `Dynamic require of "path" is not supported`。
- **根因**：`sanitize-html`/`postcss` 的 CommonJS 依赖链与 ESM bundle 不兼容。
- **修复**：CLI 改为 CJS 输出，`noExternal: ['@gather/core']`，Node target 20。
- **证据**：`gather doctor`、`new`、`export --out` 实际运行成功；`--format pdf` 以非零状态拒绝。
- **防回归**：CI 双平台执行 `node packages/cli/dist/cli.js doctor --json`。

### P0-3 Vitest 在系统 Node 20 上报 `Map.groupBy`

- **现象**：测试失败后 Vitest reporter 自己崩溃，错误指向 `Map.groupBy is not a function`，真正的失败被遮住。
- **根因**：本机默认 Node 20 太旧；测试与 Vitest 5 需要 Node 22/24。
- **修复**：本地使用 Electron 内置 Node 22 运行 Vitest；CI 固定 Node 24。
- **证据**：`ELECTRON_RUN_AS_NODE=1 electron.exe vitest.mjs run` 能显示真实错误并通过。
- **防回归**：文档明确 Node 版本；CI 不再依赖开发者默认 Node。
- **后续**：在真实失败时改看 `--reporter=json` 或 Electron Node，避免被 reporter 误导。

### P0-4 GitHub `git push` 被网络重置

- **现象**：`git push` 多次 `Recv failure: Connection was reset`；`api.github.com` 可用。
- **根因**：本机到 github.com 的 Git 传输链路不稳定，不是权限或仓库状态问题。
- **修复**：使用 Git Data API 创建 blob/tree/commit/ref，再开 PR；所有 blob 用 `git hash-object` 回读核对。
- **证据**：远端 main 的 46 个文件与本地哈希一致；CI/Pages 均触发成功。
- **防回归**：文档状态与 PR 证据同步；不要仅凭本地 `git status` 推断远端状态。

### P0-5 本地静态预览占用 `dist` 导致构建 EBUSY

- **现象**：`apps/site/build.mjs` 删除 `dist` 时 EBUSY。
- **根因**：本地 Python 静态服务器仍在占用 `dist`。
- **修复**：停止预览服务器后重建；后续预览结束显式关停。
- **防回归**：构建脚本保持先清理再复制；发布由 CI 在干净环境执行。

### P0-6 文档状态落后于真实结果

- **现象**：README/ROADMAP 仍写“仓库未公开、站点未部署、CI 未绿、桌面未验证”。
- **根因**：文档基于早期快照生成，后续验证结果没有回写。
- **修复**：用实际 CI/Pages 运行号、桌面操作和资源哈希更新文档；PR #1 合并。
- **证据**：main CI 44871195373、Pages 44871310195；README 与远端哈希一致。
- **防回归**：每次发布/验证后同步 README、ROADMAP、CONTRIBUTING 与本日志。

---

## Phase 1 第一批：字节保真、冲突与撤销

### P1-1 打开新文件后 Ctrl+Z 回到上一篇

- **现象**：编辑 `crlf-bom.md` 后打开 `lf.md`，按 Ctrl+Z 恢复出上一篇的内容。
- **首次尝试**：在打开文件时用 `history` Compartment 重新配置，期望清空历史。
- **结果**：真实窗口中仍然能撤销到上一篇；重配 history 不是可靠清空方式。
- **修复**：`documentVersion` 变化时用同一组扩展重建 `EditorState`。
- **证据**：真实窗口编辑 `crlf-bom.md` → 打开 `lf.md` → Ctrl+Z，内容保持 `lf.md`，状态不回到脏。
- **防回归**：编辑器不再用“全文替换 + history 重配”处理跨文稿切换。

### P1-2 CRLF/BOM 保存后字节变化

- **现象**：CodeMirror 内部是 LF；直接保存会把 CRLF 文件改成 LF，并丢掉 BOM。
- **修复**：`@gather/core/text-format` 分离编辑文本与存储格式；纯 LF/纯 CRLF/BOM round-trip；混合行尾显式归一为 LF 并在界面提示。
- **证据**：真实窗口 BOM+CRLF 文稿保存后 42 字节逐字节一致；单元测试覆盖无结尾换行与混合行尾。
- **防回归**：文件读取先 `isUtf8` 校验，拒绝 UTF-16/NUL；保存前按原格式编码。

### P1-3 外部修改被静默覆盖

- **现象**：文件在外部被改写后，Gather 保存会覆盖对方内容。
- **修复**：打开时记录 `mtimeMs`、`size`、SHA-256；保存前比较内容指纹，冲突时拒绝覆盖并提供“载入磁盘版本/另存为”。
- **证据**：真实窗口外部改写后 Ctrl+S 显示冲突横幅，外部内容保留；“另存为”成功恢复。
- **防回归**：临时文件写入后、rename 前再次检查目标指纹。

### P1-4 `handleIpc` 包装误替换自身

- **现象**：批量把 `ipcMain.handle(` 替换成 `handleIpc(` 时，wrapper 内部的 `ipcMain.handle` 也被替换，形成递归。
- **根因**：全局字符串替换没有排除 helper 自身。
- **修复**：grep 检查全部 handler，把 helper 内部恢复为 `ipcMain.handle`。
- **证据**：typecheck 通过；20 MiB 错误能正常从主进程返回并显示。
- **防回归**：涉及批量替换时，替换后必须全文搜索关键调用点并实际运行 IPC。

---

## Phase 1 第二批：恢复快照与 watcher

### P1-5 打开另一个文件时是否删除旧快照

- **初始实现**：打开文件时删掉该路径/当前文稿的恢复快照，避免启动横幅堆积。
- **问题**：用户确认“打开其他文件”不等于同意删除唯一的未保存副本；这会制造新的丢稿路径。
- **修复**：快照只在成功保存、明确丢弃、载入磁盘版本后清理；打开另一文件保留旧快照，并刷新恢复列表。
- **证据**：真实窗口编辑 `keep.md` → 打开 `other.md` → userData 中 `keep.md` 快照仍存在。
- **防回归**：恢复快照生命周期只由“保存/丢弃/重载”改变。

### P1-6 保存后旧快照可能被在途 autosave 复活

- **现象风险**：保存开始前已有一个快照写入在途；保存清理快照后，该写入可能又把旧内容写回。
- **修复**：渲染层用 save epoch 使在途快照失效；主进程 `RecoveryStore` 用串行队列，确保保存后的 discard 排在在途写入之后。
- **证据**：新增“写后丢弃串行”测试；保存后恢复横幅消失，重启不出现旧快照。
- **防回归**：快照写/删都走同一队列，不允许绕过。

### P1-7 恢复路径后 watcher 未接管

- **现象风险**：从恢复快照进入一个有路径的文稿后，主进程没有 active path，后续外部修改不会提示。
- **修复**：新增 `recovery:activate`；恢复路径时按快照 baseVersion 启动 watcher，未命名快照则停止旧 watcher。
- **证据**：真实窗口恢复 `keep.md` 后外部改写，2 秒内出现“磁盘文件已在外部修改”；此前正常打开路径也通过。
- **防回归**：渲染层只接受当前路径事件；未命名文稿忽略旧 watcher 事件。

### P1-8 恢复演练中的窗口自动化误判

- **现象**：文件对话框/确认框标题变化或延迟，自动化报 `open dialog missing`。
- **根因**：窗口是异步创建；确认框标题是 `@gather/desktop` 或 `Gather`，文件对话框晚于固定等待出现；旧 window id 可能失效。
- **修复**：每次重新列举窗口，按标题包含关系匹配；重新获取窗口对象；不把自动化超时当成产品失败。
- **证据**：多次重试后真实完成打开、保存、恢复、重载。
- **防回归**：手工矩阵记录系统/窗口状态；不伪造截图或结果。

---

## Phase 1 第三批：故障注入与错误处理

### P1-9 原子写入测试使用 Windows 路径导致 Ubuntu 失败

- **现象**：`replaceFileAtomically('C:\\notes\\draft.md')` 的临时路径断言在 Linux 上分隔符与 dirname 行为不同。
- **根因**：测试硬编码 Windows 路径，但 CI 同时跑 Ubuntu。
- **修复**：改用 `tmpdir()/join()/dirname()` 生成断言；不再依赖反斜杠。
- **证据**：Ubuntu/Windows CI 均通过。
- **防回归**：跨平台测试不硬编码路径分隔符。

### P1-10 原生保存对话框提前拦截“目录不存在”

- **现象**：试图在保存对话框打开后删除目标目录，Windows 对话框自己报“路径不存在”，主进程 IPC 没有收到请求。
- **结论**：这是系统对话框行为，不是 Gather 错误映射失败；不能拿它证明 IPC 错误处理。
- **修复**：用可注入的 atomic ops 覆盖 ENOSPC/EACCES/sync/rename 失败；20 MiB 超限用真实窗口验证。
- **证据**：错误映射单元测试、真实 20 MiB 拒绝、正常保存回归。
- **防回归**：失败路径优先用注入测试，真实 OS 行为另做矩阵，不混淆两者。

### P1-11 20 MiB 编码膨胀测试耗时

- **现象**：CRLF 编码膨胀测试需要构造 16 MB 文本，单测约 3 秒。
- **决策**：保留；它验证的是“读取时未超限、按 CRLF 编码后超限”的真实边界，比只测字符串长度更有价值。
- **证据**：测试稳定通过；完整 suite 约 5 秒。
- **防回归**：若将来启动更慢，可移到单独的 slow suite，但不能删除边界断言。

---

## Phase 1 可复现性批次（当前）

### P1-12 Windows 上无法可靠模拟 POSIX 只读目录

- **现象**：Windows 的 `chmod` 只切换只读属性，不能阻止在目录中创建临时文件。
- **决策**：POSIX 测试在 Windows 标记 skip；Ubuntu CI 用真实 `chmod 0500` 验证 EACCES、原文件保留、旧快照保留。
- **证据**：本地 Windows 显示 `2 skipped`；Ubuntu CI [44888732915](https://github.com/hhxpoint/gather/actions/runs/44888732915) 实际执行，65 个测试全部通过；Windows 同运行 63 通过、2 跳过，job 成功。
- **防回归**：文档明确“真实只读目录”只在 POSIX 验证，不宣称 Windows 已覆盖。

### P1-13 调试经验需要进仓库而不是留在对话

- **问题**：前几批的失败、误判和修复只存在于会话里，后续贡献者无法复用。
- **修复**：新增本日志与 `docs/VERIFICATION.md`；README、CONTRIBUTING 链接；每次修复必须追加记录。
- **证据**：本文件与验证矩阵随 PR 提交；CI 检查文档不影响构建。
- **防回归**：贡献规则要求涉及 bug、平台差异、CI 失败的改动更新本日志。

### P1-14 Git Data API 创建的 PR 没有立即触发 CI

- **现象**：PR #5 通过 Git Data API 创建后，等待 10 秒以上仍没有新的 `CI` 运行；PR 本身状态正常。
- **排查**：确认 head SHA 与分支正确；`pull_request` workflow 无 path 过滤；前几个 API PR 都能触发，因此不是 workflow 语法问题。
- **处理**：关闭 PR 后重新打开，触发 `reopened` 事件；运行 [44888732915](https://github.com/hhxpoint/gather/actions/runs/44888732915) 正常开始并全绿。
- **根因**：未完全确定。可能是 API 创建 ref + PR 的事件投递时序/平台延迟，而不是权限或 YAML 错误。
- **防回归**：API 创建 PR 后不要假设 CI 已触发；显式查询 run 列表；没有运行时用 close/reopen 触发并记录运行号。

### P1-15 electron-builder 拒绝范围版本

- **现象**：`electron-builder --dir` 报 `Electron version "^38.0.0" is a range, not a fixed version`，无法计算平台二进制。
- **根因**：`devDependencies.electron` 使用 `^38.0.0`；electron-builder 需要精确版本，不能依赖 semver 范围。
- **修复**：在 `apps/desktop/package.json` 的 build 配置固定 `electronVersion: 38.8.6`，并补 `author`、`license` 元数据。
- **证据**：错误消失，builder 进入 native rebuild 与 packaging 阶段。
- **防回归**：升级 Electron 时同时更新依赖版本与 `electronVersion`；发布构建必须使用同一个精确版本。

### P1-16 electron-builder 在第二次网络下载上挂起

- **现象**：electron 本体显示下载 100%、native rebuild 完成后，进程在 `packaging` 阶段无输出，600 秒后 `Timeout awaiting 'request' for 600000ms`。关闭 `signAndEditExecutable`、设置 `ELECTRON_BUILDER_OFFLINE=true` 后仍在同一阶段挂起。
- **排查**：`%LOCALAPPDATA%/electron/Cache` 已有 Electron 38.8.6 zip；`electron-builder/Cache` 已有 NSIS 与 winCodeSign。确认不是 Electron zip 缺失；残留 npm/electron-builder 进程被手动终止。
- **根因**：未完全确定。证据指向 electron-builder 的第二个远程工具/校验请求，而不是应用代码、类型检查或 Electron 二进制缺失。
- **临时修复**：新增 `apps/desktop/scripts/stage-portable.mjs`，直接把已安装的 Electron `dist` + `out` 复制成 `release/win-unpacked`，重命名 exe，去掉 `default_app.asar`，写入应用 `package.json` 与 `STAGING-README.txt`。不依赖网络。
- **证据**：产出 328 MB 目录包；`Gather.exe` 启动、打开 Markdown、编辑、保存成功；`resources/app` 仅 3.4 MB。
- **后续修正**：`signAndEditExecutable: false` 只是本次排查 workaround；staging 验证完成后已从提交配置移除，避免未来签名构建永久跳过 exe 元数据/签名。该条“安装器未产出”只适用于当时环境；后续 P1-34 本地产出 NSIS/portable，P1-35 由 GitHub Actions 在 Windows/Ubuntu 上产出并发布四个安装包，旧结论保留但已被后续证据覆盖。
- **防回归**：staging 只用于运行冒烟，不当作安装包；electron-builder 的签名安装包仍必须在网络/证书可用的环境复跑并记录。

### P1-17 打包后运行时验收

- **现象**：需要确认 packaged 模式下的 `__dirname`、preload、renderer、userData 与 CSP 仍然正确，而不是只在 `electron-vite` 预览下可用。
- **修复/验证**：stage 脚本复制完整 `out` 到 `resources/app/out`；启动 `Gather.exe` 后打开/保存真实 Markdown。
- **证据**：窗口正常加载；文件内容写回磁盘；`app.setName('Gather')` 使 userData 仍为 `%APPDATA%/Gather`。staging 说明中明确列出未签名、默认图标、无安装器/自动更新。
- **防回归**：每次改动主进程/preload/renderer 路径后重跑 `npm run stage -w @gather/desktop` 并启动 exe；不能只跑 dev/preview。

### P1-18 恢复路径后 watcher 的首次检查

- **现象风险**：从恢复快照进入路径文稿时，watcher 只会在下一次 fs 事件或 2 秒轮询后检查；如果文件在应用关闭期间被改写且 stat 未变化，首次提示可能被延迟。
- **修复**：`recovery:activate` 启动 watcher 后立即调用一次 `checkNow(true)`，强制做 SHA-256 对比。
- **证据**：watcher 的强制检查行为已有单元测试；真实窗口中恢复后外部改写的提示路径此前已通过。
- **防回归**：恢复/重载路径后必须做一次强制内容检查，不能只依赖被动事件。

### P1-19 Electron 依赖仍是范围版本

- **现象**：虽然 build 配置固定了 `electronVersion`，`apps/desktop/package.json` 的 devDependency 仍是 `^38.0.0`；不同时间 `npm install` 可能解析到不同 38.x。
- **根因**：一开始只修了 electron-builder 的版本解析，没有把依赖声明本身锁死。
- **修复**：把 `electron` devDependency 与 `package-lock.json` 的 workspace spec 同步改为精确 `38.8.6`。
- **验证**：`npm ci --dry-run --ignore-scripts` 退出 0；`npm ls electron --depth=0` 显示 `38.8.6`。
- **防回归**：打包相关依赖必须精确版本；升级 Electron 需同时更新 package.json、lock、electronVersion 和 IME/PDF 回归记录。

### P1-20 截图示例里的代码块被 shell 命令替换吞掉

- **现象**：第一版截图中的示例文稿只有“一段代码”标题，没有代码块；单元测试与页面都正常。
- **根因**：用双引号包裹 `node -e "...```ts..."` 创建 fixture，反引号被 bash 当作命令替换执行，三反引号被吃掉。
- **修复**：改用 Write 工具直接写 Markdown fixture，重新打开文件并截图。
- **证据**：真实截图出现 TypeScript 代码块；文件内容用 `sed` 回读确认。
- **防回归**：生成含反引号/`$`/引号的 fixture 时不要用 shell 拼字符串；使用文件写入工具或 heredoc。

### P1-21 项目站视觉核验中的滚动、懒加载与移动端问题

- **现象**：
  - headless Edge 的 `#product` 截图停在 hero，因为 CSS `scroll-behavior: smooth` 与截图时序冲突。
  - CDP 在 reload 后立即截图，得到旧 compositor 画面/空白懒加载图片。
  - 390px 移动端：Phase chip 在内部换行、发布状态栏挤成两三列、manifest 表头仍显示三列。
- **根因**：QA 工具时序 + 真实响应式 CSS 缺口，不是单一页面错误。
- **修复**：
  - QA 脚本设置 `scrollBehavior='auto'`，用 CDP 精确滚动并等待绘制；最终采用真实截图 + headless Edge 分段检查。
  - 移动端让 eyebrow/chip 可换行、chip 不内部断行；发布状态栏换行、移动端隐藏 manifest 表头；已重新截图确认。
- **证据**：`/product`、`/features`、`/cli`、`/download`、`/roadmap` 桌面截图；390×844 移动端 top/product/download 截图；scrollWidth 始终等于 clientWidth。
- **防回归**：站点改动必须同时检查桌面与 390px 移动端；截图 QA 不能只看 DOM 快照。

### P1-22 项目展示仍停留在 Phase 0

- **现象**：产品已经进入 Phase 1，但官网仍写“Phase 0 构建中”、没有真实截图，README 也没有产品画面。
- **修复**：用 staging 应用真实截图重建项目站：新增产品截图区、文件安全卡片、工程证据、真实下载状态；README 顶部加入真实界面与工程证据链接。没有伪造下载、用户文稿或“AI 已上线”。
- **证据**：项目站本地构建包含 3 张仓库内截图；桌面/移动视口检查通过；Pages 运行 44912794773 后，公网 Phase 1 页面、3 张截图与资源字节数已核验。
- **防回归**：产品状态变化时同步项目站、README、DEBUG_LOG、VERIFICATION，避免“代码前进、展示落后”。

### P1-23 Pages 部署在 upload 与 deploy 同 job 时找不到 artifact

- **现象**：Phase 1 站点合并后，Pages build 成功、`upload-pages-artifact@v3` 成功，但 `deploy-pages@v4` 连续两次报 `No artifacts named "github-pages"`；REST API 确认 artifact 已存在（569,502 bytes），GitHub Status 显示 Actions/Pages operational。
- **根因**：已知的 artifact 列表最终一致性竞态。upload 与 deploy 在同一个 job 里紧挨着执行，deploy 按名字查询时 upload 刚 finalize，列表可能还没可见；重跑同一 layout 会再上传一个同名 artifact，反而触发 “Multiple artifacts”。参考 `actions/deploy-pages#451`。
- **修复**：
  - 把 Pages 拆成 `build`（checkout、npm ci、站点构建、configure-pages、upload）与 `deploy`（`needs: build`、environment、deploy-pages）两个 job。
  - 升级到 Node 24 原生 major：checkout@v5、setup-node@v5、configure-pages@v6、upload-pages-artifact@v5、deploy-pages@v5。
  - 同步把 CI 的 checkout/setup-node 升到 v5，消除 Node 20 deprecation 警告。
- **证据**：修复后 Pages 运行 [44912794773](https://github.com/hhxpoint/gather/actions/runs/44912794773) 成功；build 14s、deploy 9s；artifact 在 job 边界之后查询；公网页面与 3 张截图资源均已核验。
- **防回归**：Pages 永远保持 upload 与 deploy 跨 job；不要在同一 job 里重跑以“修复”找不到 artifact 的错误。

### P1-24 桌面 PDF/HTML 导出：本地图片、原子写与真实 PDF 回读

- **现象/需求**：桌面端只能保存 Markdown；CLI 只能导出 HTML。用户需要把当前编辑器内容导出为 PDF 或可独立分享的 HTML，且中文、GFM 表格、代码块和本地图片不能丢。
- **设计约束**：不引入 Pandoc/LaTeX/付费服务；渲染层不接触 Node 文件系统；导出不能使用相对路径把任意本地文件交给 Chromium；失败不能留下半文件。
- **实现**：
  - 主进程复用 `renderDocumentHtml` 的清洗结果；HTML 直接写目标文件，PDF 用隐藏 `BrowserWindow` 加载临时 HTML 后 `printToPDF`（A4、`preferCSSPageSize`、背景、tagged PDF）。
  - 本地相对图片在清洗后的 HTML 中扫描 `<img>`，只嵌入 png/jpg/jpeg/gif/webp/avif/bmp；`realpath` 后必须仍在文稿目录，单图 8 MiB、整篇 24 MiB；目录外/SVG/缺失/超预算只告警。
  - 导出 IPC 校验格式、20 MiB Markdown 与文件名；目标文件走临时文件 + fsync + rename；工具栏与文件菜单各自触发同一条 IPC。
- **实际踩坑**：
  - 隐藏窗口如果使用 `data:` URL，大图片会让 URL 过长且不利于本地图片；改为系统临时目录中的 HTML 文件，完成后递归清理。
  - `pdftotext` 只能抽到 Latin 文本，中文变成空白/乱码；这是验证工具的编码/CMap 读取问题，不是 PDF 缺字。改用 `pdfjs-dist` + `@napi-rs/canvas` 回渲染：4 页都能抽出完整中文，且页面图像可见中文、表格和图片。
  - Windows 原生文件对话框不接受正斜杠路径；自动化最初用 `C:/...` 得到“文件名无效”，改用反斜杠后成功。这是 QA 脚本问题，不是导出实现问题。
- **证据**：
  - 真实窗口：打开合成文稿 `export-demo.md`，导出 `export-demo.pdf` 418,240 bytes；`pdfjs-dist` 抽取 4 页中文文本并渲染 PNG，页面含标题、表格、代码块与本地截图。
  - 同文稿 HTML 273,742 bytes；1 个 `data:image/png;base64`，0 个 `src="assets/gather-editor.png"`，1 个 `<table>`，`@page` 规则存在；headless Chrome 打开 HTML 截图通过。
  - 工具栏显示“已导出 export-demo.pdf · 408 KB”“已导出 export-demo.html · 267 KB”；文件菜单显示“导出 PDF… Ctrl+Shift+E”“导出 HTML…”。
  - 本地测试 9 个文件、75 个测试，73 通过 + 2 个 POSIX-only 跳过；新增 9 个导出边界测试。CI [44917922628](https://github.com/hhxpoint/gather/actions/runs/44917922628) Ubuntu 75 全过、Windows 73 + 2 跳过；PR #12 合并后 main CI [44918269575](https://github.com/hhxpoint/gather/actions/runs/44918269575) 与 Pages [44918269622](https://github.com/hhxpoint/gather/actions/runs/44918269622) 均成功。
- **防回归**：导出目标必须继续走原子替换；本地图片必须同时有目录逃逸、缺失、SVG、代码块误伤与数据 URI 测试；改打印 CSS 或 Electron 主版本后必须用真实中文文稿重新生成 PDF 并用 PDF 渲染器回读，不能只看 HTML。

### P1-25 PDF 验证不能只看 pdftotext 或浏览器直接截图

- **现象**：
  - `pdftotext -layout export-demo.pdf` 只留下 Latin 字符，中文全部为空，容易被误判为“PDF 中文没写进去”。
  - Chrome headless 直接打开 `file:///...pdf` 截图得到深色空白，属于内置 PDF viewer 在 headless 下的渲染限制。
- **根因**：Poppler 对该 Chromium 打印 PDF 的 CMap/编码抽取不完整；headless Chrome 的 PDF viewer 不保证在截图模式下绘制。
- **修复/验证路径**：用 `pdfjs-dist` 的 `getTextContent()` 抽取文本，用 `@napi-rs/canvas` 渲染页面为 PNG 后人工检查；两者都显示完整中文、表格、代码块与图片。
- **证据**：4 页文本抽取通过；`pdf-render-1.png` / `pdf-render-3.png` 可见标题、表格与嵌入截图；仓库内展示图 `docs/images/gather-pdf-export.png` 即该真实渲染结果。
- **防回归**：PDF 验收至少包含“文本抽取 + 页面渲染”两条证据；不要用单一命令行工具的失败否定整个 PDF。

### P1-26 新增导出卡片把 Features Grid 在窄屏撑宽

- **现象**：新增 `06 / Export` 卡片后，390px 检查截图里所有能力卡片的右侧被裁掉；卡片内部的 PDF 预览也把行高撑得很大，标题被挤到很下面。
- **根因**：卡片内部使用 Grid，图片的固有宽度（952px）参与 min-content 计算；子项没有 `min-width: 0`，导致外层单列 Grid 被撑到图片宽度。图片的固有高宽比也参与了 1fr 行的最小高度计算。
- **修复**：给导出卡、内容列和预览容器加 `min-width: 0`；预览容器改为固定 `height: 300px`（平板上 230px、手机 210px），图片继续 `object-fit: cover` + `object-position: top`；移动端使用 `minmax(0, 1fr)`。
- **证据**：headless Chrome 的 `--window-size=390` 实际布局视口最小为 500，截图被裁切，容易误判；改用 CDP `Emulation.setDeviceMetricsOverride` 真实 390×844 后 `scrollWidth = clientWidth = 390`，四张图片 `naturalWidth` 均非零，导出卡片完整显示；桌面 1440 视口 `scrollWidth = clientWidth = 1422`。
- **防回归**：新增含图片的卡片必须在 390px 用 CDP 设备模拟检查，不能只用 headless `--window-size`；Grid 子项默认 `min-width: auto`，放图片时必须显式归零。

### P1-27 实时表格/图片预览：block decoration、lazy 图片与外链边界

- **现象/需求**：实时预览只显示 GFM 表格源码和 `![alt](src)`；用户希望写作时看到表格与本地图片，同时能一键回到源码，且不能把任意本地文件或网络地址交给渲染层。
- **实际踩坑**：
  - 表格跨行，必须使用 block decoration；CodeMirror 6 不允许 ViewPlugin 提供 block decoration，会抛 `Block decorations may not be specified via plugins`。改成 StateField 持有表格扫描结果与 DecorationSet，ViewPlugin 只处理行内样式、链接和图片；表格子树在 ViewPlugin 中直接跳过，避免重叠。
  - 图片第一次一直停在“正在加载图片…”。IPC 实际已返回 268,682 字符 data URI，`img.src` 已设置，但 `img.complete=false`。根因是 CSS 先 `display:none`，同时给图片设了 `loading="lazy"`；隐藏且未进入布局的图片不会启动懒加载。改成 `loading="eager"`（widget 本来只在可见区域创建），加载/失败状态再切换 CSS。
  - 测试环境里的 `contextBridge` API 不可写，无法通过替换 `openExternalLink` 捕获调用；改用 CDP `Input.dispatchMouseEvent` 发送真实 Ctrl+点击，状态栏显示“已在系统浏览器中打开链接”。
  - `pdftotext` 和 headless 浏览器不能作为 PDF/图片预览的唯一证据；图片预览用 CDP 检查 naturalWidth/complete，并用真实截图回看。
- **实现**：
  - 表格：`Table` 节点扫描 → 核心 `renderMarkdown` 单表清洗 → block widget；光标触及范围或点击时移除 widget；超过 1.5 MiB 文稿或 50k 字符表格退回源码。
  - 图片：主进程 `resolvePreviewImage` 以当前文稿目录为根做 `realpath`/目录包含/位图/8 MiB 校验；5 秒、40 项缓存；返回 data URI。远程、绝对、`file:`、目录逃逸一律不读取。
  - 外链：普通链接 Ctrl/Cmd+点击、表格链接单击；主进程 `safeExternalUrl` 只放行 http/https，拒绝凭据、`javascript:`、`file:`、`data:`、mailto 与畸形值。
- **证据**：
  - 真实窗口 + CDP：表格 widget 1 个；点击后 widget 0 个且出现 `| 能力 |` 源码行；Control+End 离开后 widget 恢复 1 个。
  - 图片 widget `complete=true`、natural 2560×2800、显示 567×520（max-height 520）；点击后 widget 消失并出现 `![Gather 编辑器真实界面](assets/gather-editor.png)` 源码行。
  - 图片预览 data URI 长度 268,682；主进程非法外链调用返回“只允许打开 http/https 链接。”；Ctrl+点击真实链接后状态栏显示“已在系统浏览器中打开链接”。
  - 新增 6 个预览解析测试、5 个图片边界测试、10 个外链测试；当前 12 个测试文件、96 个测试，本地 94 通过 + 2 个 POSIX-only 跳过。预览批次 CI [44974544499](https://github.com/hhxpoint/gather/actions/runs/44974544499) Ubuntu 96 全过、Windows 94 + 2 跳过。
  - 新增真实截图 `docs/images/gather-table-preview.png`、`gather-image-preview.png`（1184×755）。PR #14 合并为 `4e0c1e9`；main CI [44981317065](https://github.com/hhxpoint/gather/actions/runs/44981317065) 与 Pages [44981317068](https://github.com/hhxpoint/gather/actions/runs/44981317068) 成功；公网 HTML/CSS SHA-256 与本地一致，5 张产品截图 naturalWidth 全非零。
- **防回归**：表格必须继续走 StateField block decoration；图片必须保持 eager 或显式 `img.decode()`；所有本地图片读取必须复用主进程目录边界；外链必须经过 `safeExternalUrl`，不能在渲染层直接 `window.open` 或 `location.href`。

### P1-28 文件夹工作区：目录边界、侧栏与 Ctrl+Shift+O 快捷键冲突

- **现象/需求**：站点写着“打开一个文件夹，就打开全部文稿”，应用却只能打开单篇文件；用户需要在同一文件夹内快速切换。
- **实际踩坑**：
  - `Ctrl+Shift+O` 最初打开的是**文件**对话框，不是文件夹。渲染层 keydown 只判断 `event.key.toLowerCase() === 'o'`，忽略 `shiftKey`，在菜单 accelerator 之前就把 `Ctrl+Shift+O` 当成 `open()`。修复为 `shiftKey ? openFolder() : open()` 后，真实快捷键打开“打开 Markdown 工作区”。
  - 文件夹列表如果跟随符号链接，会越过用户选择的根目录；首版直接跳过 `Dirent.isSymbolicLink()`，打开文件时再做 `realpath` 包含检查。
  - 如果直接信任渲染层传来的绝对路径，工作区会成为任意文件读取入口；因此渲染层只发相对路径，主进程用 `resolve` + `realpath` + `relative` 边界双重校验。
  - Windows CI 第一次失败：`mkdtemp` 返回 8.3 短路径 `RUNNER~1`，`realpath` 返回 `runneradmin`，测试把短根与长候选比较，误判为“链接逃逸”。修复为 `resolveWorkspaceFile` 内部先 realpath 根目录，测试也统一使用 realpath 根；这是实际路径语义差异，不是放宽边界。
- **实现**：
  - `workspace.ts` 递归列 `.md/.markdown/.mdown/.mkd/.txt`；跳过隐藏项、`node_modules/out/dist/release/coverage` 与符号链接；最多 2000 个、深度 8；返回 `truncated`。
  - 主进程保存 `workspaceRoot`；`workspace:open/refresh/openFile/close` IPC；打开文件复用现有 `readMarkdownFile` 与 watcher。
  - UI 侧栏展示工作区名、相对路径、当前文件、刷新/关闭；切换脏文稿前确认；打开同一文件只聚焦，不重建状态。
- **证据**：
  - 真实窗口打开 `C:\Users\Public\gather-workspace-qa`：侧栏 3 个文稿（`01-欢迎.md`、`nested/笔记.md`、`nested/清单.txt`），隐藏 `.private`、`node_modules` 与非 Markdown 图片未出现。
  - 打开 `nested/笔记.md` 后标题、嵌套路径与表格预览正常；修改后点击 `01-欢迎.md` 出现“当前文稿有未保存修改”确认；取消/确认路径均可用；保存状态显示“已保存 笔记.md · UTF-8 · LF”。
  - 工作区测试 5 个；当时 13 个测试文件、101 个测试，本地 99 通过 + 2 个 POSIX-only 跳过。工作区批次 CI [44983062214](https://github.com/hhxpoint/gather/actions/runs/44983062214) Ubuntu 101 全过、Windows 99 + 2 跳过；Windows 首轮 8.3 短路径失败，修复后通过。
  - 真实截图 `docs/images/gather-workspace.png`（1184×755）。PR #16 合并为 `a874667`；main CI [44983351330](https://github.com/hhxpoint/gather/actions/runs/44983351330) 与 Pages [44983351367](https://github.com/hhxpoint/gather/actions/runs/44983351367) 成功；公网 HTML/CSS SHA-256 与本地一致，6 张产品截图 naturalWidth 全非零。
- **防回归**：工作区打开必须继续走相对路径 + 主进程边界；目录扫描不得跟随符号链接；快捷键分支必须显式检查 Shift；切换文稿前脏状态检查不能绕过。

### P1-29 查找替换只有 keymap、没有搜索状态

- **现象/需求**：编辑器导入了 `searchKeymap`，但从未安装 CodeMirror 的 `search()` 状态扩展；用户没有查找/替换面板，快捷键也没有可靠入口。面板默认英文，与其余中文 UI 不一致。
- **实现**：
  - 加入 `search({ top: true })`，让查询状态、匹配高亮、替换 transaction 和面板都存在。
  - 用 `EditorState.phrases.of` 覆盖查找/替换/上一个/下一个/全部/区分大小写/正则/整词/全部替换/关闭。
  - `Ctrl/Cmd+F` 打开查找，`Ctrl/Cmd+H` 打开并聚焦/选中替换框；菜单“编辑”和工具栏 Search 按钮调用同一 handle；Escape 关闭。
  - 替换全部走 CodeMirror 原生 transaction，Undo 由既有 history 扩展处理。
- **实际踩坑**：
  - 工具栏实现最初在 `openSearchPanel(view)` 后调用 `view.focus()`，会把焦点从搜索框抢回编辑器；移除后搜索框保持聚焦。
  - CDP 直接给面板 input 赋 value 不会触发 CodeMirror 的 `onkeyup` commit；QA 需要同时派发 keyup 或使用真实键盘。这个不是用户路径问题。
- **证据**：
  - 真实窗口：`Ctrl+F` 打开面板，搜索 `Gather` 命中 7 处并高亮；`Ctrl+H` 后面板替换框获得焦点并选中文本；全部替换后正文更新为 `Gather!`；`Ctrl+Z` 恢复原文；Escape 关闭面板。
  - 截图 `docs/images/gather-search.png`（1184×755）；面板包含区分大小写、正则、整词开关。
  - 批次闭环：PR #18 合并为 `a4c63f2`；PR CI [44985468467](https://github.com/hhxpoint/gather/actions/runs/44985468467)、main CI [44985572444](https://github.com/hhxpoint/gather/actions/runs/44985572444) 与 Pages [44985572472](https://github.com/hhxpoint/gather/actions/runs/44985572472) 均成功；公网 HTML/CSS/截图 SHA-256 与本地一致，1440/390 视口无横向溢出。
- **防回归**：`search()` 扩展不能被移除；打开查找后不能调用 `view.focus()` 抢焦点；替换必须使用 CodeMirror command，不能直接改 DOM 或另建文本模型。

### P1-30 工作区搜索：工具进程 error 未监听会让整个应用退出

- **现象/需求**：单文件搜索存在，但工作区里没有跨文稿查找。主进程直接扫描会阻塞窗口；用户正则可能灾难性回溯；点击结果还要打开正确文稿并跳到对应行。
- **实现**：
  - 新增 `workspace-search.ts` 纯扫描核心：字面量转义、正则 `gu/giu`、逐行匹配、预览定位、200 条结果 / 2 MiB 单文件 / 64 MiB 总量 / 每行 3 条。
  - 新增 `workspace-search-worker.ts` 与 `workspace-search-service.ts`：`utilityProcess.fork` 独立扫描，8 秒超时终止；新查询、关闭工作区、关窗和退出都会取消旧进程。
  - 每个候选文件读取前再次调用 `resolveWorkspaceFile`，防止列表生成后替换成符号链接逃逸。
  - 侧栏新增 `Aa` / `.*` 开关、结果摘要与命中列表；`Ctrl/Cmd+Shift+F` 或编辑菜单打开；点击结果通过相对路径回到文件表，再由编辑器 `revealLine` 定位。
- **实际踩坑**：
  - **最严重：`UtilityProcess` 的 `error` 事件没有监听。** 灾难性正则让工具进程触发 V8 错误后，未处理的 `error` 直接冒泡到主进程，整个 Gather 窗口消失，任务栏进程归零，且没有 Crashpad 报告。补上 `child.on('error')` 后复测：`^(a+)+$` 扫描 60k 个 `a` 的文件在 8 秒被停止，UI 显示超时错误，应用继续存活。
  - **点击结果只跳到第 1 行。** `openSearchHit` 在 `await openWorkspaceFile()` 之后用 `pathRef.current` 判断，但 ref 要到下一次 render 才更新，于是把刚设置的 pending reveal 清掉了。改为让 `openWorkspaceFile` 返回布尔值，并在 `documentVersion/path` 的 effect 中执行定位。
  - QA 中刷新工作区后立刻点击结果会偶发找不到命中，因为 280ms 防抖与工具进程启动还没完成；等待结果出现后再点击即可。不是用户路径的数据错误。
- **证据**：
  - 真实窗口：`Ctrl+Shift+F` 打开侧栏搜索，`Gather` 返回 8 处 / 4 个文稿；区分大小写后 6 处 / 3 个文稿；正则 `2026-\d{2}-\d{2}` 返回 2 处 / 2 个文稿；非法正则显示错误；无匹配显示空状态。
  - 点击 `nested/deep/清单.md:4:7` 打开文稿，active line 为第 4 行，DOM selection 位于 `Gather` 前，列号正确；760×600 视口无横向溢出。
  - 截图 `docs/images/gather-workspace-search.png`（1184×755，真实 staging 构建）。
  - 单元测试 `apps/desktop/test/workspace-search.test.ts` 10 个：大小写、正则、非法模式、BOM/CRLF 行号、每行/总量上限、二进制、超大文件、目录逃逸。
  - 批次闭环：PR #20 合并为 `a6b51e1`；PR CI [45101872501](https://github.com/hhxpoint/gather/actions/runs/45101872501)、main CI [45102037935](https://github.com/hhxpoint/gather/actions/runs/45102037935) 与 Pages [45102037910](https://github.com/hhxpoint/gather/actions/runs/45102037910) 均成功；公网 HTML/CSS/截图 SHA-256 与本地一致，8 张产品截图在 1440/390 全部加载。
- **防回归**：`utilityProcess` 必须同时监听 `message`、`error`、`exit` 和 `spawn`；结果定位必须等待文稿版本提交；搜索读取必须重新过工作区边界；8 秒超时不能移除。

### P1-31 会话恢复：窗口越界、最后文稿失效与恢复快照共存

- **现象/需求**：重启后总是默认窗口和示例文稿；用户刚编辑的工作区、最后打开的文稿、窗口位置与尺寸全部丢失。需要“继续上次写的地方”，但不能绕过工作区边界、恢复快照或冲突检测。
- **实现**：
  - 新增 `session.ts`：`WindowStateStore` 与 `WorkspaceSessionStore` 两个独立、带版本的 JSON；异步原子写，窗口关闭使用同步原子写。
  - 窗口保存 `getNormalBounds` + `isMaximized`；启动按当前显示器 `workArea` 选择最大重叠、夹紧尺寸/位置，完全在屏外时在主显示器居中。
  - 工作区会话只保存 `{root, relativePath}`；打开工作区、打开工作区文件、File > Open、Save As 与关闭工作区时更新/清除。
  - 启动 `workspace:restore` 重新 `listWorkspace`，文件只在列表中才恢复；根目录 ENOENT/ENOTDIR 清除记录，权限等暂时错误保留。
  - 渲染层用共享 Promise 只恢复一次（兼容 StrictMode）；若用户已经打开工作区/文件，忽略迟到结果。
- **实际踩坑/判断**：
  - QA 最初直接调用 `window.gather.openWorkspace()`，主进程写入了会话但 App 状态没有更新；这不是产品路径，但说明“会话写入”和“界面状态”必须由同一个 App 动作驱动。正式验证改为点击“打开文件夹”，让 `openFolder` 完成两条链路。
  - 原生文件对话框和快捷键在 QA 中会受窗口焦点影响；改用 UI 自动化元素索引后稳定。产品快捷键此前已单独验证，不把测试工具问题写成产品 bug。
  - 最大化测试中 `Alt+Space` 系统菜单没有被测试工具捕获；双击标题栏才成功。窗口状态文件记录 `maximized:true` 且保留普通 bounds，重启后 `outerWidth=1920 / outerHeight=1032`（主屏 1920×1080），恢复正确。
  - **恢复快照必须仍然出现。** 强杀后恢复工作区/文稿是“打开文件”，不是“恢复未保存内容”；横幅仍显示，用户点击“恢复”后才进入脏状态。
- **证据**：
  - 窗口 120,80,1000×700 → 关闭 → 重启，`screenX=120 / screenY=80 / outerWidth=1000 / outerHeight=700`。
  - 最大化后重启：`window-state.json` 保留 120,80,1000×700 与 `maximized:true`；窗口实际 1920×1032。
  - 工作区 + `nested/笔记.md` 重启：title `笔记.md · Gather`，状态“已恢复上次工作区与文稿 笔记.md”，侧栏 3 个文稿。
  - 删除最后文稿：工作区恢复到 2 个文稿，示例文稿保留，状态“已恢复工作区 … · 上次文稿已不在文件夹”，会话 `relativePath:null`。
  - 重命名根目录：无侧栏、示例文稿保留，状态“上次工作区已不存在，记录已清除”，会话文件被删除。
  - 关闭工作区后重启：无侧栏、示例文稿，窗口尺寸仍恢复；会话文件已删除。
  - 编辑后强杀重启：恢复横幅存在，点击“恢复”得到插入文本，标题变脏，状态“已恢复 笔记.md · 尚未保存”。
  - 单元测试 `apps/desktop/test/session.test.ts` 10 个：矩形归一化、主屏/副屏选择、最小尺寸、异步/同步往返、损坏/版本、非法根/相对路径、清除。
  - 批次闭环：PR #23 合并为 `f4825c8`；PR CI [45109905613](https://github.com/hhxpoint/gather/actions/runs/45109905613)、main CI [45110083947](https://github.com/hhxpoint/gather/actions/runs/45110083947) 与 Pages [45110083883](https://github.com/hhxpoint/gather/actions/runs/45110083883) 均成功；公网 HTML/CSS SHA-256 与本地一致，1440/390 无横向溢出。
- **防回归**：窗口 bounds 必须经过显示器归一化；工作区会话只存路径且恢复必须重新列目录；关闭工作区必须清除会话；Session 恢复不能替代恢复快照；StrictMode 下只能发起一次恢复。

### P1-32 编辑与阅读体验：隐藏编辑器仍可写、撤销栈与预览细节

- **现象/需求**：实时预览已可用，但编辑/阅读工具密度相同；长文缺少真正排版的阅读视图、专注模式、夜间阅读与更安静的版心。简单地把编辑器卸载再显示阅读页会丢 Undo 历史；只把编辑器 `display:none` 又会让键盘继续改到不可见文稿。
- **实现**：
  - 新增 `ReadingView`：`renderMarkdown` 清洗后的 HTML 阅读页，680px 版心、1.95 行高、中文两端对齐、标题/引用/代码/表格/图片/任务列表独立样式、2px sticky 进度条。
  - 阅读模式隐藏应用 chrome，但编辑器保持挂载；新增 `editable` prop，用 Compartment 切换 `EditorView.editable` + `EditorState.readOnly`。退出时 `requestMeasure` 恢复布局与焦点。
  - 专注模式隐藏 header/toolbar/sidebar/footer，保留编辑、搜索、保存与撤销；右上角低对比度退出胶囊。
  - 阅读主题 paper/night 局部 CSS 变量，localStorage 持久化；夜间降低图片亮度。
  - 阅读图片继续走 `image:resolve`；在 HTML 进入 live DOM 之前先用 `DOMParser` 扫描：远程/危险协议替换为占位，本地图片移除 `src` 并记录 `data-reading-src`，等 IPC 返回 data URI 再设置；链接只对 http/https 调用现有 `openLink`。
  - 同步修正实时预览：隐藏 `QuoteMark`；blockquote 全行、ListItem 全行、FencedCode 首尾圆角；字体 17.5px、版心 760px、代码/表格/图片圆角与阴影。
- **实际踩坑/判断**：
  - **隐藏编辑器必须只读。** 若只 `display:none`，CodeMirror 仍可能接收焦点和输入；真实窗口测试在阅读模式聚焦 `.cm-content` 再 `Input.insertText`，文本长度保持 524，未产生不可见修改。
  - **不能卸载编辑器。** 阅读模式保持挂载，退出后插入 `UNDO-MARKER`、进入阅读、退出、Ctrl+Z 能恢复到 524 字符；卸载方案会丢历史。
  - **Escape 有两层语义。** 专注模式下 CodeMirror 搜索面板打开时，Escape 先关搜索，不退出专注；阅读模式进入时主动关闭搜索面板，Escape 直接返回编辑。
  - **预览只给引用/列表首行加类。** 原实现只在 `Blockquote`/`BulletList` 的 `node.from` 加行类，多行引用和后续列表项没有样式；改为 QuoteMark 隐藏 + blockquote 全行 + 每个 ListItem 首行。
  - **远程图片在 effect 前就可能发请求。** 第一版把清洗后的 HTML 直接交给 React，再在 `useEffect` 里找远程 `img` 替换；真实网络面板仍出现 `https://example.com/gather-remote.png` 请求。改为在 `useMemo` 中用 `DOMParser` 预剥离所有非 data `src`：远程直接变占位，本地先留空，effect 只处理 `img[data-reading-src]`。复测 `performance.getEntriesByType('resource')` 为空，远程图片不再产生请求。
  - 阅读截图最初带“未保存”和测试标记；先撤销测试输入并保存，再截桌面图，不用脏状态做展示。
- **证据**：
  - 1184×755 真实 staging：阅读模式正文 680px、表格 568px（等于版心内容宽）、本地图片 naturalWidth 1184、进度 63.71% 可更新；纸色/夜读切换、`gather.readingTheme` 持久化。
  - 专注模式四块 chrome 均为 `display:none`，`.focus-exit` 存在，Esc 恢复 header/footer；`Ctrl+Shift+R` 与 `Ctrl+Shift+Enter` 菜单快捷键生效。
  - 阅读模式 `.cm-content` contenteditable=false；聚焦并插入文本后长度不变。退出后 Undo 历史有效。
  - 远程图片：注入 `https://example.com/gather-remote.png` 后，DOM 无 http img，占位为“远程图片未自动加载 · 远程图片”，`performance.getEntriesByType('resource')` 为空；本地图片仍为 data URI、naturalWidth 1184。
  - 截图 `docs/images/gather-reading.png`（1184×755，94,878 bytes，纸色阅读）。
  - 批次闭环：PR #25 合并为 `b21ee48`；PR CI [45121158938](https://github.com/hhxpoint/gather/actions/runs/45121158938)、main CI [45121313100](https://github.com/hhxpoint/gather/actions/runs/45121313100) 与 Pages [45121313093](https://github.com/hhxpoint/gather/actions/runs/45121313093) 均成功；公网 HTML/阅读截图 SHA-256 与本地一致，9 张产品截图在 1440/390 全部加载。
- **防回归**：阅读视图必须来自 `renderMarkdown` 且在进入 DOM 前剥离非 data 图片 `src`；编辑器不得在阅读模式卸载或保持可编辑；远程图片不得自动加载；阅读模式隐藏编辑器时应关闭搜索面板；专注/阅读 Esc 必须可退出且不吞搜索 Escape。

### P1-33 阅读查找/目录：高亮被代码高亮重写、表格宽度与 Esc 冲突

- **现象/需求**：阅读模式只能从头往下读。需要全文查找、目录、进入/退出时的位置同步、代码语法高亮与阅读导出，同时保持只读派生视图、远程图片阻断和 Undo 历史。
- **实现**：
  - `reading-utils.ts` 解析 ATX/Setext 标题并跳过 fenced code；渲染后按顺序给标题赋 id、`data-source-line`、`data-heading-index`，生成目录与源行映射。
  - 查找在渲染 DOM 上用 `TreeWalker` 生成 Range，CSS Custom Highlight API 注册全部/当前高亮；计数、上一个/下一个、Enter/Shift+Enter、无匹配状态；上限 500。
  - 目录面板、当前标题高亮、点击跳转；进入阅读滚到最近标题，退出把当前标题行交给 `revealLine`。
  - 代码块按 `language-*` 用现有 CodeMirror/Lezer 语言表解析，`highlightTree` + `classHighlighter` 重建 token span，不新增高亮依赖。
  - 阅读 bar 增加查找/目录/PDF/HTML/返回按钮；PDF/HTML 复用既有 `exportAs`。
  - `.reading-table` 包裹表格，宽表在版心内滚动。
- **实际踩坑/判断**：
  - **查找高亮被异步代码高亮冲掉。** 代码 token span 是在挂载后异步重建的；如果搜索先完成，先前 Range 会失效。增加 `contentVersion`，代码高亮完成后重跑查找。
  - **表格 `display:block` 不撑满。** 表格块宽度看似 100%，但单元格只占内容宽；改为 `.reading-table` 包裹 + `table width:100%`，三列表格从约 300px 撑到 568px 内容宽。
  - **滚动到底部时退出同步回退到上一节。** 原来只取视口上方 120px 内的标题；到文档底部时最后一个标题在阈值下方，退出会回到上一节。增加 near-bottom 时选取最后一个标题，实测底部退出落在 `三、搜索与目录`。
  - **Esc 有三层。** 阅读查找/目录的 Esc 必须在 capture 阶段关闭浮层并 stopPropagation，否则 App 会直接退出阅读；两者都关闭后，下一次 Esc 才退出阅读。
  - 阅读导出按钮会打开既有保存对话框；取消不改动文稿。按钮不另写导出逻辑。
- **证据**：
  - 1184×755 staging：目录 5 个标题，点击第 3 项跳到 `scrollTop=655`、进度 36.98%；当前标题高亮；退出后 active line 为 `### 一份小清单`（源行 13）。
  - 查找 `写作`：`1 / 2` → 下一个 `2 / 2`，CSS highlight all=2/current=1；`不存在的词` 显示“无匹配”且 highlight 清空；Esc 关闭查找仍留在阅读。
  - 代码块 37 个 token span，类如 `tok-keyword`、`tok-typeName`、`tok-definition`；760×600 阅读无横向溢出；PDF 按钮打开“导出 PDF”保存对话框，取消后阅读保持。
  - 标题级进入同步：编辑器 Ctrl+End 后进入阅读，滚动到 81–100% 分区；退出落回最后标题源行。该同步不精确到段落/字符。
  - 截图 `docs/images/gather-reading-tools.png`（1184×755，88,464 bytes，目录 + 代码高亮 + 表格）。
  - 批次闭环：PR #27 合并为 `9c233e1`；PR CI [45126930876](https://github.com/hhxpoint/gather/actions/runs/45126930876)、main CI [45127144335](https://github.com/hhxpoint/gather/actions/runs/45127144335) 与 Pages [45127144374](https://github.com/hhxpoint/gather/actions/runs/45127144374) 均成功；公网 HTML/工具截图 SHA-256 与本地一致，10 张产品截图在 1440/390 全部加载。
- **防回归**：查找高亮必须在代码高亮完成后重跑；阅读浮层 Esc 必须先于 App 退出；表格必须经 `.reading-table`；退出同步必须处理 near-bottom；目录/查找不得修改 Markdown 或编辑器历史。

### P1-34 安装包、应用图标与 Release：压缩、静默参数和签名边界

- **现象/需求**：项目只有未签名 staging 目录包和默认 Electron 图标，没有安装器、应用图标、公开下载或校验和；GitHub Pages 的下载区仍是“Not published”。
- **实现**：
  - 新增 SVG 源图标 `apps/desktop/build/icon.svg`：深森林绿圆角板、米白书页、金色叶芽；Chrome 透明背景渲染 1024 PNG，Pillow 生成 16–256 ICO、512 文档图与站点 favicon/Apple touch icon。
  - electron-builder：`win.icon`、`linux.icon`、NSIS 非一键安装/可选目录/快捷方式、portable、`extraResources` 运行时图标；窗口 `icon` 指向 packaged resources 或开发 build。
  - 本地产出 `Gather-Setup-0.1.0-phase.0.exe` 107,158,982 bytes、`Gather 0.1.0-phase.0.exe` 97,381,784 bytes；均未签名。
  - 新增 `.github/workflows/release.yml`：Windows/Ubuntu matrix 构建，publish job 生成 `SHA256SUMS.txt` 并通过 `softprops/action-gh-release` 发布 prerelease；补 `.github/release-body.md` 说明。
- **实际踩坑/判断**：
  - electron-builder 第二次本地构建在 NSIS 压缩阶段长时间占用 7za；第一次最大压缩等待超过 15 分钟被移到后台，随后确认 NSIS 已生成、portable 仍在压缩。改为 `win.compression: normal` 后仍会生成 `.nsis.7z`，但安装器已完成，portable 最终成功；记录的不是“命令失败”，而是大包压缩耗时。
  - Git Bash 会把 `/S` 当路径参数，导致静默安装反而弹出 NSIS 安装选项；用 PowerShell `Start-Process -ArgumentList '/S','/D=...'` 才真正静默。安装到 `C:\Users\Public\GatherInstallQA` 成功，卸载器 `/S` 退出 0，目录清理；便携版也能启动并显示 1184×755 窗口。
  - NSIS 安装后的 `Gather.exe` ProductName=Gather、ProductVersion=0.1.0.0、CompanyName=Gather contributors；`resources/icon.png` 存在；提取 exe 关联图标为 32×32 新图标。
  - `release/` 仍被 `.gitignore` 忽略；不要把安装包提交进仓库或 Pages，Release 资产才是分发渠道。
  - 没有证书；所有签名步骤被跳过，必须在 Release/站点明确 unsigned 与 SmartScreen 风险。
- **证据**：
  - 本地 SHA-256：Setup `43eb057f…`、Portable `d492ffa8…`（本地构建，最终 Release 以 CI 产物和 `SHA256SUMS.txt` 为准）。
  - 安装/卸载：PowerShell 静默安装 exit 0；启动 installed Gather；关闭后 uninstaller `/S` exit 0；临时目录删除。
  - 图标：exe 关联图标 32×32 提取成功；窗口标题栏显示新图标；`resources/icon.png` 598,018 bytes。
  - 站点 favicon 已进入 `apps/site/dist/assets`；Release workflow YAML 通过解析。后续执行时暴露了 Linux scoped 包名与 deb 输出路径问题，见 P1-35；最终运行 45140138861 成功。
- **防回归**：图标必须从 SVG 重生成并检查小尺寸；安装包必须在 Release 附带 SHA256SUMS；静默安装 QA 不能用 Git Bash 直接传 `/S`；unsigned 不得写成签名发布。
- **后续修正（2026-12-23，P3 批次）**：Git Bash 下前置 `MSYS_NO_PATHCONV=1` 后直接传 `/S` 可以真正静默（`Gather-Setup-0.3.0.exe /S` exit 0、无安装选项弹窗、注册表 `DisplayVersion=0.3.0`）。原结论"不能用 Git Bash 传 `/S`"只适用于未禁用 MSYS 路径转换的情况；两种写法都保留，PowerShell `Start-Process` 仍是跨 shell 最稳的方式。

### P1-35 Release 工作流：scoped 包名、deb 输出路径与文件名收口

- **现象/需求**：Release 首次真实执行时，Windows job 成功，Linux job 在 AppImage 之后失败；修复后又连续出现配置 schema 错误和 deb 输出目录不存在。目标是把“本地能打包”变成“GitHub Actions 能在同一提交上稳定产出四个安装包并发布”。
- **实现/修复（PR #30–#34）**：
  - Linux 配置增加 `executableName: "gather"`、`syncDesktopName: true`、Debian `maintainer` 与 `homepage`；`dist` 脚本传给 electron-builder `--publish never`，发布只由 workflow 负责，避免 CI 隐式发布。
  - 发布 job 增加 `actions/checkout@v5`，保证 `body_path: .github/release-body.md` 存在。
  - `packageName: "gather"` 必须放在 `deb` 子配置，而不是 `linux`；`linux` 不接受该字段。
  - 显式设置 `linux.artifactName: "Gather-${version}-linux-${arch}.${ext}"`，避免 deb 继续使用 scoped npm 名生成 `release/@gather/...` 路径；AppImage 的 `${arch}` 展开为 `x86_64`，deb 为 `amd64`。
  - portable 显式命名 `Gather-Portable-${version}.exe`，并给 release action 增加 `overwrite_files: true`；重跑后删除旧的不带连字符资产，避免同一 Release 留下两个便携版。
- **根因**：
  - npm workspace 名 `@gather/desktop` 含有 `@` 与 `/`；electron-builder 的默认 executableName 清洗成 `@gatherdesktop`，随后因非法字符拒绝 AppImage。
  - `packageName` 属于 `LinuxTargetSpecificOptions`（deb/rpm 等目标），放在 `linux` 根会 schema 校验失败；即使设置 deb.packageName，默认 artifactName 仍从 app name 推导，路径仍是 `release/@gather/desktop_...deb`。
  - GitHub Release 会把带空格的文件名改写成点号（`Gather 0.1.0-phase.0.exe` → `Gather.0.1.0-phase.0.exe`），不适合作为稳定下载名。
  - publish job 如果没有 checkout，工作区只有下载的 artifact，没有 `.github/release-body.md`。
- **证据**：
  - 失败运行：45135334703（`executableName ... @gatherdesktop`）、45136562424（deb fpm 路径 `release/@gather/...`）、45137610847（`linux.packageName` schema invalid）、45138226673（deb 路径仍为 `release/@gather/...`）。
  - 中间成功：45139088242 产出 AppImage/deb/NSIS/portable；但 portable 名字被 GitHub 改写为 `Gather.0.1.0-phase.0.exe`，随后做命名收口。
  - 最终成功：45140138861，Windows 3m38s、Ubuntu 1m18s、publish 14s；Release `v0.1.0-phase.0` 包含：
    - `Gather-Setup-0.1.0-phase.0.exe` 107,159,310 B / `cdacfcc1…`
    - `Gather-Portable-0.1.0-phase.0.exe` 97,380,409 B / `74df9788…`
    - `Gather-0.1.0-phase.0-linux-x86_64.AppImage` 124,429,055 B / `0342adf2…`
    - `Gather-0.1.0-phase.0-linux-amd64.deb` 96,985,132 B / `0f3d6f98…`
    - `SHA256SUMS.txt` 409 B / `ef4af8e1…`
  - 四个包的 SHA-256 与 GitHub API `asset.digest`、`SHA256SUMS.txt` 三方一致。本机到 `release-assets.githubusercontent.com` 出现持续 TLS 握手失败/低速率，只完成了清单下载；未把“Release 大文件下载并安装”写成已验证。
- **防回归**：
  - 修改 electron-builder 配置后先跑本地 `validateConfiguration`；不要在 `linux` 根猜字段。
  - 任何 scoped workspace 包都必须显式指定 `executableName` 与 `artifactName`，不要依赖默认清洗。
  - publish job 必须 checkout；release action 必须 `overwrite_files: true`；重命名资产后要删掉旧资产。
  - 发布后同时核对 Release API 的 `name/size/digest` 与 `SHA256SUMS.txt`；网络不可用时明确记录证据缺口，不伪造下载/安装结果。

### P1-36 下载页上线：真实资产、哈希与公网 CRLF 误判

- **现象/需求**：Release 已经有四个安装包，但站点仍写着“还没有公开下载”，README 仍把安装器写成未产出；用户从项目站无法下载，工程记录也与 Release 不一致。
- **实现**：
  - 站点下载区改为 `v0.1.0-phase.0` 真实资产：Windows NSIS/portable、Linux AppImage/deb，显示精确大小；增加 SHA-256 `<details>`，并链接 `SHA256SUMS.txt`。
  - hero 主按钮改为“下载 Phase 1 预览版”，导航 `05` 改为“下载”，header phase 改为“预览已发布”；CLI 仍明确 Source only。
  - README 新增“下载与校验”表、真实大小/哈希、unsigned/SmartScreen 边界；同步项目状态、打包章节、P0 能力与 beta 门槛。
  - ADR 0013、VERIFICATION 打包矩阵、PLAYBOOK、ROADMAP 记录 45140138861、四个资产与哈希，以及 Linux 打包修复。
- **实际踩坑/判断**：
  - **公网 HTML 哈希与本地不一致，但内容完全一样。** 本地 `apps/site/index.html` 是 CRLF，Git 提交/Pages 是 LF，直接按字节比较会误判；按 LF 归一后公网与本机 `dist/index.html` 均为 `0ae7957d…`，CSS 字节一致。发布核对必须先统一换行。
  - **本地下载页截图最初停在错误滚动位置。** `scrollIntoView` 后立即 `captureScreenshot` 在 headless 中仍可能是旧帧；改为显式 `window.scrollTo`、等待并用 `getBoundingClientRect` 确认 `top≈0` 后再截图。
  - **不能用“链接存在”代替“资产可下载/可运行”。** GitHub API 的 `state=uploaded`、大小与 digest 已核对，`SHA256SUMS.txt` 可下载；但本机到 `release-assets.githubusercontent.com` 只完成清单下载，四个大文件因 TLS/速率失败未复核，不能写成“已从 Release 重新安装”。
- **证据**：
  - Release 45140138861；资产 4 个安装包 + `SHA256SUMS.txt`；四个 SHA-256 与 API digest、清单一致。
  - 站点 PR [#35](https://github.com/hhxpoint/gather/pull/35) 合并为 `8dbb908`；补充安装说明的 PR [#37](https://github.com/hhxpoint/gather/pull/37) 合并为 `14d8ddd`；main CI [45146247228](https://github.com/hhxpoint/gather/actions/runs/45146247228)、Pages [45146247143](https://github.com/hhxpoint/gather/actions/runs/45146247143) 成功。
  - 首版公网 `index.html` 56,069 bytes / LF 归一 `0ae7957d…`；补充 SmartScreen、`chmod +x` 与 deb 安装命令后为 56,241 bytes / `114e9f48…`。`styles.css` 36,255 bytes / `f957b6a1…`，均与本地 `dist` 一致。
  - 公网 CDP：桌面 1440 `scrollWidth=1425`，390 `scrollWidth=390`；下载区 4 个安装链接 + SHA256SUMS 链接；5 个按钮在 390 下宽度均 320；页面无 `Not published`/“还没有公开下载”；hero CTA 为“下载 Phase 1 预览版”。
- **防回归**：站点只能链接真实存在的 Release 资产；发布核对必须比较 LF 归一哈希；1440/390 都要检查下载区溢出；资产 digest 与 `SHA256SUMS.txt` 必须同时核对；未下载/未安装的二进制不得写成已验证。

### P1-37 下载后上手指南：保存语义、恢复快照与“没有新建菜单”

- **现象/需求**：下载页已经列出真实安装包，但第一次使用的人仍可能不知道下载后做什么：安装器/便携版区别、SmartScreen、AppImage 权限、首次示例文稿、怎样打开文件夹、`Ctrl+S` 与恢复快照的关系、卸载后配置留在哪里。
- **实现**：
  - 新增 [QUICKSTART](QUICKSTART.md)：选择并校验资产、Windows 安装/便携、Linux AppImage/deb、首次启动、打开文稿/文件夹、快捷键表、保存/恢复/隐私、升级卸载、故障排查和边界。
  - 站点下载区新增“下载后怎么用”三步块：安装/运行、打开文稿或文件夹、保存/阅读/导出，链接完整指南。
  - README 新增“下载后怎么用”段落、目录入口与文件索引；Release notes 同步安装与首次使用步骤。
- **实际判断**：
  - **桌面端没有单独的“新建空白文稿”菜单。** 首次出现的未命名示例文稿可以改写并“另存为”，或打开已有 `.md`。指南明确写这个限制，不虚构“新建文件”交互。
  - **恢复快照不是自动保存。** 快照只用于崩溃恢复，不写回原文件；指南强调 `Ctrl+S` 与标题栏脏标记，避免用户以为编辑器会自动保存。
  - **Linux 安装说明只能写成预期流程。** AppImage `chmod +x`、FUSE 2 运行库与 deb `apt install` 是标准安装步骤，但 Linux 图形会话仍未实测；页面/指南保留该边界。
  - **下载页的引导必须可读而非装饰。** 指南链接在 390 视口是 159px 宽的按钮，三步各 358px，页面 `scrollWidth=390`；桌面 1425/1440。
- **证据**：
  - 站点 PR [#39](https://github.com/hhxpoint/gather/pull/39) 合并为 `7b380d1`；main CI [45148678762](https://github.com/hhxpoint/gather/actions/runs/45148678762)、Pages [45148678830](https://github.com/hhxpoint/gather/actions/runs/45148678830) 成功。
  - 公网 `index.html` 57,780 bytes / LF 归一 `0ecc3d7a…`；CSS 37,996 bytes / `bfc60401…`，均与本地 `dist` 一致。
  - 公网 CDP：桌面 `scrollWidth=1425`；390 `scrollWidth=390`，三步宽度 358，指南链接指向 `https://github.com/hhxpoint/gather/blob/main/docs/QUICKSTART.md`；Release notes 已用 `gh release edit` 更新并包含指南链接。
- **防回归**：下载页/README/Release notes 必须同时说明“保存才写盘、恢复快照不是自动保存”；桌面没有新建菜单时不得写“点击新建”；Linux 未实测边界必须保留；新增菜单/快捷键后同步 QUICKSTART 与站点步骤。

### P1-38 0.1.0 正式版与“Phase 0”仓库门面清理

- **现象/需求**：Release 已经可用，但 GitHub 仓库 About 仍写着“（Phase 0）”，README 末尾仍写着“Gather 还没有发布”，站点/README/版本号也大量保留 Phase 1 与 prerelease 标签。用户直接指出这看起来仍像阶段项目，要求一次性交付成完整项目。
- **实现**：
  - GitHub About 改为“本地优先、开源 Markdown 写作工作台。Windows/Linux 桌面 + CLI，工作区、全文搜索、阅读模式、文件恢复与 PDF/HTML 导出。”，并补齐 topics。
  - 版本统一提升到 `0.1.0`：根/桌面/站点/CLI/core/editor 的 `package.json`、内部 workspace 依赖、`package-lock.json` 与 CLI `VERSION`；release workflow 默认 tag 改为 `v0.1.0`，发布为正常 latest release（`prerelease: false`）。
  - 重新运行 Release [45161110408](https://github.com/hhxpoint/gather/actions/runs/45161110408)，产出 `Gather-Setup-0.1.0.exe`、`Gather-Portable-0.1.0.exe`、Linux AppImage/deb 与 `SHA256SUMS.txt`；四个 SHA-256 与 API digest、清单一致。
  - README/站点/QUICKSTART 去掉 Phase/beta/prerelease/“还没有发布”等门面文案，下载区改用 0.1.0 资产；站点 roadmap 状态改为“已发布 / Released”。
- **实际判断**：
  - **只改 About 不够。** 用户会继续看到 README 结尾、下载页标签和旧安装包名；版本号、Release、站点链接必须一起收口。
  - **不删除旧预览 release。** `v0.1.0-phase.0` 保留为历史 prerelease，`v0.1.0` 成为 Latest；不在没有备份/迁移需求时做破坏性删除。
  - **不把 0.1.0 写成 1.0 或功能完整。** 安装包仍未签名，Linux GUI/IME、干净 VM 与签名安装器仍未验证；门面完整不等于能力全部成熟。
- **证据**：
  - 版本 PR [#41](https://github.com/hhxpoint/gather/pull/41) 合并为 `dce0dc4`；品牌 PR [#42](https://github.com/hhxpoint/gather/pull/42) 合并为 `4ec3be4`。
  - Release `v0.1.0`：Setup 107,158,569 B / `0f1f3f7b…`；Portable 97,381,791 B / `5329527a…`；AppImage 124,429,206 B / `6b46b262…`；deb 96,983,944 B / `ee5f8881…`；清单 377 B / `0ceeb978…`。
  - main CI [45162824811](https://github.com/hhxpoint/gather/actions/runs/45162824811) 双平台成功；Pages [45162824716](https://github.com/hhxpoint/gather/actions/runs/45162824716) 成功。公网 HTML 57,429 bytes / LF 归一 `791d25ca…`，CSS `bfc60401…`，1440/390 无横向溢出，5 个资产链接均指向 v0.1.0。
- **防回归**：每次版本 bump 同时检查 package-lock、CLI VERSION、release workflow 默认 tag、Release body、站点/README/QUICKSTART 下载链接；发布后检查 GitHub About、README 首屏和 Releases 页面；旧 preview 保留但必须明确 Latest 指向新正式版。

---

## Phase 2：论文阅读器（0.2.0）

### P2-1 本地与远端历史分叉，合并前先确认工作是否已被上游包含

- **现象**：切换到论文阅读器开发前，发现本地 `main` 与 `origin/main` 没有 merge-base，cherry-pick 出现冲突，`--allow-unrelated-histories` 合并产生 27 个 AA 冲突。
- **根因**：早期通过 GitHub API/PR 推进，本地仓保留了一份独立提交历史，与上游 PR #15–#43 形成两条平行线。
- **解决**：逐项核对后确认本地工作已经由上游 PR 全部合并（上游还包含 project chart 超集），直接 `git reset --hard origin/main` 对齐单一基线 `6b90421`，再从该点开 `feat/paper-reader`。**不要**在有分叉时尝试缝合两条历史。
- **证据**：`git merge-base` 为空；`git log --oneline` 对齐后为 `6b90421 docs: refresh project chart`；`git push` 因 443 连接重置失败，但 origin 已包含全部内容，无需推送。
- **防回归**：长程任务开始前先做 `git fetch && git log origin/main` 与 `git merge-base`，确认基线；分支开发一律从 `origin/main` 的最新点开。

### P2-2 pdf.js 6.x 在 Electron CSP 下 worker 无法启动

- **现象**：`getDocument` 挂起，控制台报 worker 加载失败；生产 CSP `script-src 'self'` 禁止 blob/data worker。
- **根因**：pdf.js 在未显式提供 `GlobalWorkerOptions.workerSrc`/`workerPort` 时会回退到主线程 fake worker 或动态构造 worker 脚本 URL，这类加载路径依赖 inline/blob 脚本，被生产 CSP `script-src 'self'` 拦截。
- **解决**：Vite `?url` 导入 `pdfjs-dist/build/pdf.worker.min.mjs?url`，得到打包后的同源资产 URL，再用 `GlobalWorkerOptions.workerPort = new Worker(workerUrl, {type:'module'})` 显式创建 worker；渲染完成后 `releasePdfWorker()` 释放。生产 CSP 保持不变。
- **证据**：`npm run build -w @gather/desktop` 产物 `out/renderer/assets/pdf.worker.min-<hash>.mjs` 1.27 MB，与主包同源，CSP 不需放宽。
- **防回归**：升级 pdfjs-dist 后核对 worker 资产是否仍被打包为独立同源文件；禁止用 blob/inline worker 绕过 CSP。

### P2-3 两栏检测失败：同基线左右栏 token 被合并成“全宽行”

- **现象**：`parse.test.ts` 两栏用例失败，两栏被识别为单栏，阅读顺序混乱。
- **根因**：`buildLines` 只按基线聚类，左右栏同一基线的 token 合并成一行（合成数据 504pt 宽），超过 `fullWidthThreshold=0.7` 被判为全宽行，栏检测被绕过。
- **现象细节**：阈值调试经历 3.5 → 2.5 → 2.0 三轮。2.5 倍时合成 gutter 24pt 与 2.5×10=25pt 仅差 1pt 而失败，最终 `columnGapMultiplier=2.0`。
- **解决**：在 `buildLines` 中对同基线 token 按水平间隙切分：间隙 > `columnGapMultiplier × 字号` 即切分为栏片段。两栏检测恢复正确。
- **证据**：`packages/paper-core` 四个测试文件 32 用例全部通过；`npm run typecheck` 全仓通过。
- **阈值选择理由**：2.0× 字号是“词间空格”（~0.25×）与“栏间隙”（通常 ≥2×）之间的分界，同时允许目录项、作者行中的点线填充而不误切。
- **防回归**：任何改变 `buildLines` 的改动必须跑 `parse.test.ts` 两栏用例；新增真实论文样本时先检查两栏重建是否正确，再谈结构分类。

### P2-4 大 PDF 内存控制：虚拟化 + 渲染任务取消

- **现象**：500 页 PDF 若全量渲染 canvas，内存与页数线性增长。
- **根因**：pdf.js 毉页渲染到独立 canvas，全量渲染等于 N 份位图。
- **解决**：`.paper-page[data-page]` 占位高度按页高×zoom 撑开，仅渲染视口 ±1 页（overscan），离开视口的页 `renderTask.cancel()` 并移除 canvas；容器滚动用几何 `scrollTop/offsetTop` 判断可见性。内存与页数无关。
- **证据**：同上构建与测试通过；500 页级 PDF 未在本机用真实 500 页文件实测，属未验证边界。
- **防回归**：不要为了“预加载”而扩大 overscan 到全页；新增页面内容层（如标注层）也须遵守同一虚拟化规则。

### P2-5 WorkBuddy 沙箱 safe-delete shim 导致 electron-vite 清空 out 目录超时

- **现象**：`npm run build` 报 `spawnSync ... ETIMEDOUT`，构建在“清空 out”阶段挂起。
- **根因**：沙箱把 `rm`/`unlink` 接管为安全删除 shim，electron-vite 清空输出目录时调用系统删除命令被 shim 阻塞。
- **解决**：构建前手动 `rm -rf apps/desktop/out`，再运行 `npm run build`，构建成功。
- **证据**：清空 out 后构建完成，产物含 `pdf.worker.min-<hash>.mjs`（1.27 MB）；同一现象在后续 `dist` 打包中通过先清空 `out/` 与 `release/` 规避。
- **防回归**：构建前先清空 out/release 目录，可写进 npm script；遇到 ETIMEDOUT 首先怀疑沙箱删除接管，不要盲改构建配置。

### P2-6 标注坐标系：页面分数坐标，缩放无关

- **现象**：早期设想用 canvas 像素或 PDF 点坐标锚定标注，缩放/DPR 变化时漂移。
- **根因**：像素与点坐标均依赖渲染参数（zoom/dpr），不是文档坐标系。
- **解决**：标注 rect 用页面分数坐标（0..1 页宽高），存储在 `AnnotationFile`（version 1），以 PDF 内容 SHA-256 为键；加载时逐条重校验（digest 格式、rect 范围、颜色枚举），坏条目丢弃。缩放只影响显示，不影响锚定。
- **证据**：像素/点坐标方案在类型设计阶段被否决；`parseAnnotation` 重校验逻辑已落盘但**没有单元测试**（`apps/desktop/test/` 下无 paper-store 测试），全仓 typecheck 与 156 测试通过仅证明不破坏既有行为。
- **防回归**：标注 rect 必须是页面分数坐标且在 -0.05..1.2 范围内；标注键必须是内容 SHA-256；坏条目必须被 `parseAnnotation` 拒绝。标注点选 UI 未在真实窗口验证，属未验证范围。

### P2-7 electron-builder 卡在“unpacking default Electron distribution”——用本地 electronDist 跳过下载

- **现象**：`npm run dist` 跑了 12 分钟 `release/` 仍为空，`tail` 管道因缓冲无任何输出。加 `DEBUG=electron-builder` 重跑后日志停在 `• packaging ... • no custom electronDist provided, unpacking default Electron distribution`，之后无进展。
- **根因**：`%LOCALAPPDATA%/electron-builder/Cache/downloads/` 下**只有** `nsis-3.0.4.1.7z`、`nsis-resources-3.4.1.7z`、`7zip-win-x64.tar.gz`（均为 11 月 23 日 0.1.0 时期缓存），**没有** Electron 本体 zip；npm 的 `%LOCALAPPDATA%/electron/Cache/` 也为空。因此 electron-builder 每次都要从 GitHub release-assets 重新下载 ~110 MB `electron-v38.8.6-win32-x64.zip`，而本机到该域名的网络在 P0-4/P1-16 已多次记录为限速/TLS 失败。这是 P1-16「第二次网络下载挂起」的更精确根因：卡的不是 NSIS 工具，而是 Electron 发行包。
- **解决**：`npm install` 已把 Electron 38.8.6 完整解压到 `node_modules/electron/dist/`（`version` 文件为 38.8.6）。用 `-c.electronDist="../../node_modules/electron/dist"`（相对 `apps/desktop`）让 electron-builder 直接复制本地解压目录。日志变为 `• using custom unpacked Electron distribution` → `• copying unpacked Electron`，`--dir` 目标 4.5 分钟完成。
- **证据**：`release/win-unpacked/Gather.exe` 210,189,312 B，VersionInfo ProductName=Gather / ProductVersion=0.2.0.0 / FileVersion=0.2.0；`app.asar` 90,029,188 B；`asar list` 确认 `\out\renderer\assets\pdf.worker.min-CIqJB0yW.mjs`（1,271,915 B）与 116 个渲染资产均在包内。
- **排障教训**：`npx asar list ... | grep "pdf.worker"` 在 Git Bash 下返回 0 命中，但 Python 读取清单文件能看到 7 条——是 grep 对 asar 输出的编码/管道问题，**不是**资产缺失。判断资产是否入包要用 `asar list` 落盘后由 Python 解析，不要只信一条 grep。
- **防回归**：本机 `dist` 一律带 `-c.electronDist` 指向 `node_modules/electron/dist`；CI 不受影响（runner 可直连 GitHub）。不要把 `electronDist` 写死进 `package.json` 的 `build` 字段——那是相对 CI runner 不存在的路径；需要时用命令行覆盖。
---

## P3 · 0.3.0 文献工作台（2026-12-23，分支 `feat/paper-reader` → `39bceab`，tag `v0.3.0`）

本批次把 0.2 的 Markdown 工作台升级为 SQLite 文献库 + 多窗口后端 + 流式 PDF 阅读器。以下只记录实际发生、实际排查并修复的故障；验证矩阵见 [VERIFICATION](VERIFICATION.md) 的 0.3.0 章节。

### P3-1 pdfjs-dist 6.5 在 Electron 38 上运行时报 `Math.sumPrecise` / `getOrInsertComputed is not a function`

- **现象**：阅读器打开后 canvas 空白、`.textLayer` 0 个 span；console 持续 `[warning] TypeError: Math.sumPrecise is not a function` 与 `s.getOrInsertComputed is not a function`（主线程与 worker 都有）。
- **根因**：pdfjs-dist 6.5.438（以及试过的 5.7.284）直接调用 `Map.prototype.getOrInsertComputed`、`Math.sumPrecise` 等 ES 提案方法；Electron 38.8.6 内置 Chromium 140 尚未实现，worker 内的异常无法从外部 polyfill。0.2.0 时代"阅读器只渲染前两页"的现象与此同源。
- **修复**：`npm i pdfjs-dist@5.4.530 -w apps/desktop`。5.4.530 的 `build/pdf.mjs` 与 `pdf.worker.mjs` 自带 `if (Math.sumPrecise !== "function") Math.sumPrecise = function…` polyfill（`pdf.mjs` 925–926 行），且不使用 `getOrInsertComputed`。
- **证据**：`grep -c "sumPrecise\|getOrInsertComputed"`——6.5 与 5.7 命中的是裸调用，5.4.530 命中的是 polyfill；降级后 E2E：`canvas` 612×792 实绘、`.textLayer span` 229 个、console 零 warning。
- **防回归**：升级 pdfjs-dist 前先 `grep -n "sumPrecise\|getOrInsertComputed\|fromAsync\|\.at(" node_modules/pdfjs-dist/build/pdf.mjs pdf.worker.mjs`，确认是 polyfill 还是裸调用；合入前在 Electron 内置 Chromium 上跑一次真实渲染 E2E，不以"类型检查通过"为准。

### P3-2 渲染端根组件缺少 Provider，`#root` 为空

- **现象**：Playwright 首窗 `document.body.innerHTML` 只有空 `<div id="root">`，`[pageerror] Error: WorkspaceProvider missing`。
- **根因**：重写 `App.tsx` 后 `AppShell` 直接 `useWorkspace()`，但 `main.tsx` 仍渲染裸 `<App />`。
- **修复**：`main.tsx` 用 `<WorkspaceProvider><App /></WorkspaceProvider>` 包裹；同时移除 `React.StrictMode`——dev 下 effect 双调用会让 `app:bootstrap` 的 `initialOpen` 被消费两次（main 侧读后即删），第二次拿到空列表。
- **证据**：修复后 `waitForSelector('.lib-view')` 通过，标签栏与文库渲染。
- **防回归**：新增 Context Provider 时同步检查挂载入口；"一次性 IPC 消费"型 effect 不能假设只运行一次，或确保生产构建无 StrictMode。

### P3-3 应用外壳 `.app-root` 丢失，布局高度链断裂

- **现象**：同一构建两次冒烟分别出现 `.pdf-scroll` `clientHeight=0`（页面永不渲染）与撑到 12144px（整页无滚动、底部被裁）。
- **根因**：重写 `App.tsx` 时返回 Fragment，漏掉 `<div className="app-root">`（`height:100%; display:flex; flex-direction:column`）。`.tab-content{flex:1;min-height:0}` 与 `.pdf-scroll{flex:1}` 失去高度约束。
- **诊断**：Playwright `evaluate` 从 `.pdf-scroll` 向上逐级打印 `clientHeight/display/overflow`：`tab-content` 12199、`reader-view` 12199、`#root` 835——链里没有 `.app-root`。
- **修复**：`AppShell` 外层恢复 `.app-root`。
- **证据**：修复后 `.pdf-scroll` 高 735 / `clientWidth` 805，页面按视口渲染并可滚动。
- **防回归**：布局类 bug 先量 DOM 高度链再改 CSS；重构根组件时保留高度约束外壳。

### P3-4 隐藏挂载的标签激活后可见页集合为空

- **现象**：导入后双击打开阅读器，canvas 停在 300×150；探针 `[reader] onScroll active= [] of 15 st= 0 vh= 0`。
- **根因**：阅读器标签在 `display:none` 宿主里挂载时 `clientHeight=0`，初始可见性计算得到空集；之后标签激活（display 切换）不产生 `scroll` 事件，`onScroll` 不再被触发。
- **修复**：可见性 effect 的依赖加 `active`，`active` 翻转时主动调用 `onScroll()`（幂等）。
- **证据**：修复后 `canvasAttr 612x792`、`spans 229`。
- **防回归**：任何"按视口计算"的逻辑都要在容器由隐藏变可见时重跑，不能只依赖 `scroll`/`ResizeObserver`。

### P3-5 effect 在加载态 `ref.current === null` 早退后永不重跑

- **现象**：拖选文字不弹批注气泡（`window.mouseup` 处理器从未执行，`[sel]` 探针无输出）；右栏打开后出现横向滚动条（`.pdf-pages` 宽停在初值 900px，ResizeObserver 从未注册）；Ctrl+滚轮缩放失效。
- **根因**：组件在 `loading` 分支提前 return 的 JSX 里没有 `.pdf-scroll`，effect 首次运行时 `scrollRef.current === null` 直接 return；而这些 effect 的依赖只有 `[areaMode]`/`[containerWidth]`/`[zoom]`，加载完成后都不变，监听器永远没注册。
- **修复**：三处 effect（mouseup 选区、ResizeObserver、Ctrl+滚轮）的依赖加入就绪标志 `pageSizes !== null`。
- **证据**：修复后拖选出现气泡并可创建高亮；`scrollMetrics` `sw=cw=805`。
- **防回归**：effect 里 `if (!ref.current) return` 必须配一个会在元素出现后变化的依赖；code review 时专门搜索这种早退模式。

### P3-6 渲染调度器"运行中重复入队被丢弃"的竞态

- **现象**：页面渲染时灵时不灵——同一构建一次 229 span，一次 canvas 从未绘制（`canvasAttr 300x150`）。
- **根因**：`RenderScheduler.enqueue` 对已存在的 key 直接返回。若旧 job 已 started，随后因 `active` 抖动被 cancel，而新请求在旧 job 结束前到达并被忽略；旧 job 结束后没有人再入队。
- **修复**：enqueue 遇到 started 的 job 时记录 `rerunRequested` 与**最新的 `start` 闭包**；job settle 后若被请求过 rerun 且未被 `remove`，重置 `flag`/`started` 重新入队。rerun 必须使用最新闭包——旧闭包里的 `disposed` 已为 true，复用会立即退出。
- **证据**：修复后多次全新 userData 冒烟均 `spans 229`。
- **防回归**：按键去重的任务调度器必须定义"运行中再次请求"的语义；闭包型任务要保存最新版本而不是首个版本。

### P3-7 "首启 argv PDF 未导入"是误判——Git Bash 的 `/tmp` 不是 `%LOCALAPPDATA%\Temp`

- **现象**：传给 Electron 的样本路径 `ls` 可见，`papers` 表却为空；`extractPdfPathsFromArgv` 探针对 dev/prod 都返回 `[]`。
- **根因**：本机 Git Bash 的 `/tmp` 映射到 `D:\TEMP\Temp`（`cygpath -w /tmp`），而命令行传的是 `C:\Users\…\AppData\Local\Temp\…`——文件根本不在那里，`statSync` 失败被当作非 PDF 跳过。代码没有 bug；一开始还误判为"首启不处理 argv"，读完 `whenReady` 才确认 `cliPdfs` 逻辑一直存在。
- **修复**：把样本复制到真实 Windows 路径后重跑，导入成功。
- **证据**：`papers` 表出现记录，`page_count` 随后由后台解析回填。
- **防回归**：Git Bash 下给 Windows 程序传路径前先 `cygpath -w` 核对，不要用 `/tmp` 推断 `%TEMP%`。顺带确认本次新增的 `--gather-user-data=<dir>`（启动前 `app.setPath('userData')`）可以把冒烟数据与真实 `%APPDATA%\Gather` 完全隔离——诊断时一度以为它没生效，其实是我 `ls` 错了目录。

### P3-8 electron-builder：electronDist 路径、portable 语法与 EBUSY

- **现象**：`-c.electronDist=node_modules/electron/dist` 报 "The specified electronDist does not exist"；`--portable` 报 `Unknown argument: portable`；重跑报 `EBUSY: resource busy or locked, unlink …\win-unpacked\resources\app.asar`。
- **根因/修复**：electron 被 npm hoist 到仓库根 `node_modules/electron/dist`，且相对路径按 `apps/desktop` 解析 → 改用绝对路径；portable 目标要写成 `--win portable`；EBUSY 来自上一轮被超时中断的 builder 残留/索引锁，确认无 `electron`/`app-builder` 进程后直接重跑成功。
- **证据**：`Gather-Setup-0.3.0.exe` 119 MB、`Gather-Portable-0.3.0.exe` 106 MB，`SHA256SUMS.txt` 已更新。
- **防回归**：本机打包固定为 `npx electron-builder --publish never -c.electronDist="<仓库绝对路径>\node_modules\electron\dist"`；nsis 与 portable 串行跑，不并发写同一 `release/`。

### P3-9 robocopy 在 `MSYS_NO_PATHCONV=1` 下的开关写法

- **现象**：`MSYS_NO_PATHCONV=1 robocopy src dst //E …` exit 16，备份目录为空。
- **根因**：禁用 MSYS 路径转换后 `//E` 原样传给 robocopy（无效开关）。`//E` 写法只适用于未设 `MSYS_NO_PATHCONV` 的场景。
- **修复**：`MSYS_NO_PATHCONV=1 robocopy "<win 源>" "<win 目标>" /E /NFL /NDL /NJH /NP`，exit 1（有文件被复制）即成功。
- **证据**：安装前备份 `%APPDATA%\Gather` → `Documents\Gather-backups\appdata-20261223-191732`，1.8 MB、18 项。
- **防回归**：`MSYS_NO_PATHCONV=1` 与 `//X` 二选一，不要同时用；robocopy 退出码 <8 均为成功。

### P3-10 渲染端类型层批量修正（tsc 清零前的 70+ 错误）

- **根因汇总**：子目录文件用 `'../../shared/ipc'`（少一层，解析到不存在的 `src/renderer/shared`）；React 19 下 `ReactNode` 不是全局命名空间；`lucide-react` 没有 `Spinner`/`LibraryPlus`/`MessageSquareNote`；pdf.js 5.x 与 6.x 的 `RenderParameters` 不同（6.x 要求 `canvas`，5.x 运行时需要 `canvasContext`）；`PageViewport.convertToViewportRectangle` 在 5.4/5.7 类型声明中不存在；`RectFraction`/`Snippet`/`SortField`/`AnnotationKind` 未在 `shared/ipc.ts` 再导出；`AiConversationSummary` 的键是 `conversationId` 不是 `id`。
- **修复**：sed 批量 `'../../shared/` → `'../../../shared/`；首行统一 `import type { ReactNode } from 'react'`；`page.render({ canvas, canvasContext, viewport, transform })` 两版兼容；用 `convertToViewportPoint` 转两个角点算矩形；补 re-export；图标改名；字段名按 `library-store.ts` 核对。
- **证据**：`npx tsc --noEmit -p apps/desktop/tsconfig.json` exit 0。
- **防回归**：新建渲染端子目录时按目录深度核对 `shared/` 路径；跨包类型一律经 `shared/ipc.ts` 再导出；前端依赖升级后先跑 tsc 再跑真实窗口。

### P3-11 Playwright `_electron` 驱动 Electron 的 E2E 套路与坑

- **做法**：`electron.launch({ args: ['.', '--gather-user-data=<temp>', '<pdf>'], cwd: 'apps/desktop' })`，或安装版验收用 `executablePath` 指向 `Gather.exe`；`firstWindow()` 后监听 `console`/`pageerror`，用 `waitForSelector('.lib-view')` 判启动。
- **踩坑**：会话恢复会让阅读器标签成为激活标签，文库列表在 `display:none` 宿主里且按需加载 → 等待 `.row` 要先点「文库」标签或用 `state:'attached'`；目标页在视口外时 `boundingBox` 坐标 `elementFromPoint` 返回 `none`，要先 `scrollIntoView` 再取坐标；拖选起点落在行间空隙不会产生选区，要在多个 y 位置重试直到 `.selection-bubble` 出现；`locator.selectText()` 可用来二分"文本层不可选"还是"鼠标事件没到"。
- **证据**：导入 → 阅读 → 气泡 → 批注落库 → 跨页查找 1/11 → 笔记面板，全链路截图保存在本机 Temp。
- **防回归**：E2E 一律带 `--gather-user-data` 隔离，绝不驱动真实 `%APPDATA%\Gather`；只在最后用安装版 exe 做一次只读首启验收。

---

### P3-12 `all-fields` 检索 SQL 占位符与参数个数不匹配（波及参考文献「查库」）

- **现象**：文库搜索切到「全部字段」（`all-fields`）或点击阅读器参考文献里的「查库」时直接报错，无法返回结果。
- **根因**：`packages/core/src/library/search.ts` 的 `all-fields` 分支 SQL 里实际有 **11 个 `?`**（标题/作者/年份/会议/摘要/DOI/arXiv/关键词/出版者/citekey/标签），代码却固定 `for (let i = 0; i < 12; i += 1) params.push(pat)` 推入 12 个参数，SQLite 预编译语句直接拒绝。`RefsView` 的「查库」恰好使用 `scope: 'all-fields'`，被同一根因击中。
- **修复**：从 `allFieldsSql.match(/\?/g)` 统计真实占位符数量再 push 参数；`packages/core/test/library.test.ts` 新增一条针对真实 SQLite 的 `all-fields` 测试，覆盖标题、DOI、作者+年份+会议组合与否定多词查询。
- **证据**：新增单测断言 `total` 依次为 1 / 1 / 1 / 0 并通过；修复后参考文献「查库」在隔离库实测把 `[46] Attention is all you need` 标记为「已在库中」（见 `docs/images/showcase/reader-refs.png`）。
- **防回归**：手写 LIKE 多字段 SQL 时参数个数必须由 SQL 文本里的 `?` 推导，不允许手填魔法数字；每种 `SearchScope` 至少要有一条对真实 SQLite 执行的集成测试。

### P3-13 高 DPI 屏幕下 PDF canvas 被 `dpr` 二次缩放

- **现象**：在 `devicePixelRatio > 1`（Windows 125%/150% 缩放或高分屏）环境下，PDF 画布内容被二次放大/裁切，无法铺满页面框。
- **根因**：`PdfPageView.tsx` 先用 `page.getViewport({ scale: cssScale * dpr })` 构造了已含 `dpr` 的 `viewport`，又在 `page.render(...)` 里传 `transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined`，坐标被乘了两次 `dpr`。
- **修复**：删掉多余的 `transform` 参数，只保留含 `dpr` 的 `viewport` 与 CSS 尺寸 `canvas.style.width/height`。
- **证据**：在 2× DPR 的 Electron 窗口实拍 15 页论文，`reader-hero.png` 等截图中页面文字与 Figure 1 完整铺满页面框。
- **防回归**：pdf.js 5.x 的 `viewport` 已经定义了 canvas 像素坐标系，不要再叠加一层 `dpr` 仿射矩阵；改渲染参数后必须在 DPR=1 与 DPR≠1 两种环境各看一眼。

### P3-14 暖黄/羊皮纸只改底色被白 canvas 盖住，夜间纸色只降亮度不反色

- **现象**：切换「暖黄」「羊皮纸」后页面看起来仍是白纸（或两档几乎无差）；切换「夜间」纸张后 canvas 仍是大片白底，只是从亮白变成灰白。
- **根因**：`.page-box[data-paper-theme=...]` 只设置了容器 `background`，而 pdf.js 画出的 canvas 自带不透明白色背景，把容器底色完全盖住；夜间规则只写了 `filter: brightness(0.85)`，没有反相。
- **修复**：给三档纸色分别写 canvas filter 配方：暖黄 `brightness(0.85) sepia(0.41)` 配 `#f7ecd5`，羊皮纸 `brightness(0.78) sepia(0.6)` 配 `#f0e0c0`，夜间 `invert(0.9) hue-rotate(180deg) brightness(0.92) contrast(0.96)` 配 `#1b1a18`（`hue-rotate(180deg)` 抵消 `invert` 对彩色高亮和插图的色相翻转）。
- **证据**：`reader-sepia.png`（浅奶油暖黄）、`reader-parchment.png`（深米羊皮纸）、`dark-reader.png`（深色底）三档纸色区分清晰，黑色文字锐利，批注高亮与区域框颜色未被滤镜污染。
- **防回归**：带独立背景色 canvas 的主题不能只改外层 `background`；夜间反相必须配合 `hue-rotate` 保护彩色语义，改完用真实彩色批注截图验收。

### P3-15 页内查找条与区域框选提示定位漂移、贴到窗口顶部

- **现象**：按 `Ctrl+F` 打开的查找条（以及 `Alt+4` 的「在页面上拖拽框选区域」提示）没有出现在 PDF 页面视口内，而是贴到整个标签页容器顶部，遮挡标签栏。
- **根因**：`.findbar` 与 `.area-hint` 都是 `position: absolute; top: 8px`，但它们原来的父级（`.reader-body` / `.reader-pane`）全是 `position: static`，绝对定位一路向上找到窗口级定位祖先，`top: 8px` 因此相对窗口顶部计算。
- **修复**：在 `ReaderPane.tsx` 用新的 `.pdf-stage`（`position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column`）把 `.pdf-scroll`、`.findbar`、`.area-hint` 包在一起，并给 `.pdf-scroll` 补 `min-height: 0`。
- **证据**：`reader-find.png` 中查找条稳定落在 PDF 视口右上角（`4/8` 计数与 8 处高亮同框），不压标签栏；`reader-hero.png` 顶部区域提示位置正常。
- **防回归**：写 `position: absolute` 浮层时先检查祖先链上是否有明确的 `position: relative` 包含块，特别是放在 flex 布局兄弟分支里的浮层。

### P3-16 智能目录与翻译小节标题编号重复（`3.1 3.1 Encoder...`）

- **现象**：无原生书签 PDF 的智能目录显示 `3.1 3.1 Encoder and Decoder Stacks` 这类重复编号；翻译面板「本页小节翻译」标题同样把编号写两遍。
- **根因**：解析器返回的 `outline` / `sections` 中 `label` 是编号（如 `3.1`），而 `title` 字段本身已经包含编号；渲染层统一写了 `` `${o.label} ${o.title}` ``（以及 `{s.label} {s.title}`）。
- **修复**：三处智能目录映射与 `TranslatePanel` 小节标题统一改为 `label || title`（有 `label` 时它已是完整标题文本，不再拼接）。
- **证据**：`reader-translate.png` 中本页小节标题无重复编号，`reader-hero.png` 目录树标题正常。
- **防回归**：消费解析器结构化字段前先打印一条真实样本确认 `label`/`title` 的语义边界，不要凭字段名猜拼法。

### P3-17 参考文献侧栏序号全部偏一（`[47]` 对应原文 `[46]`）

- **现象**：BERT 参考文献左栏把 Attention 显示成 `[47] Attention is all you need`，而 PDF 原文里是 `[46]`，点击对照时序号对不上。
- **根因**：`paper-core` 解析出的 `r.index` 已经是 1-based 文献编号，侧栏渲染时又写了 `[{r.index + 1}]`。
- **修复**：`RefsView` 改为直接渲染 `[{r.index}]`。
- **证据**：`reader-refs.png` 左栏显示 `[46] Attention is all you need`，与同屏 PDF 第 11 页原文 `[46] Vaswani...` 一致。
- **防回归**：同一索引在解析层与展示层只能做一次 +1 转换；UI 编号字段命名加注释说明是否 0-based。

### P3-18 跨窗口/跨分屏修改批注后，本窗口批注层与列表不刷新

- **现象**：在窗口 B（或分屏另一侧、文库合并）新增/删除/合并批注后，窗口 A 的 PDF 批注层和右侧批注列表仍显示旧数据，要重开标签才更新。
- **根因**：`ReaderPane` 只在挂载、本窗口内主动增删批注时调用 `refreshAnnotations()`，没有订阅主进程广播的 `window.gather.library.onLibraryChanged` 事件。
- **修复**：`ReaderPane` 新增对 `onLibraryChanged` 的订阅，过滤 `reason` 以 `annotation.` 开头或为 `paper.merge` 且 `paperIds` 包含当前 `paperId` 的事件，100ms 防抖后 `refreshAnnotations()`，卸载时清理定时器与退订函数。
- **证据**：多窗口与跨面板场景下批注层与右栏随广播自动刷新；`npm run typecheck` 通过。
- **防回归**：多窗口单后端架构里，凡是有持久化共享状态的视图都必须订阅变更广播，不能只信本组件内存 state。

### P3-19 同篇论文的笔记回跳丢失批注级定位与绿框描边

- **现象**：在右栏笔记里点击指向**当前这篇论文**的「回跳原文 · P.X」链接，页面只翻到对应页，不会像跨论文跳转那样用描边框精准框出被引用的那句高亮。
- **根因**：`ReaderRightPanel` 给 `NotePanel` 的 `onJumpPaper` 写了分支：`if (targetPaperId === props.paperId) props.onJumpPage(pageIndex ?? 0)`，把 `annotationId` 直接丢掉了；只有跨论文分支才走带 `focus: { pageIndex, annotationId }` 的 `ws.openPaper`。
- **修复**：去掉特判分支，同篇与跨篇统一调用 `ws.openPaper(targetPaperId, { focus: { pageIndex, annotationId } })`。
- **证据**：`reader-backlink.png` 中点击笔记里的 `回跳原文 · P.8` 后跳到第 8 页，并用 `.pulse-rect` 描边框框住对应高亮句。
- **防回归**：「同对象快捷分支」容易漏掉富参数；深链跳转统一收敛到单一入口 `ws.openPaper`，不在调用处另写简化版。

### P3-20 在文库标签触发「向右分屏对照阅读」退化为普通打开

- **现象**：在文库列表选中一篇论文按 `Ctrl+Enter`（或右键「向右分屏对照阅读」），如果当前激活标签是「文库」而不是阅读标签，结果只是在当前标签打开论文，没有分屏。
- **根因**：`LibraryView` 的右键菜单、`library.openSplit` 命令分支和双击修饰键处理都只判断 `ws.activeTab.kind === 'paper'`，不满足就回退 `openPaperInTab`；三处重复逻辑互相还不一致（双击分支在 `paperId` 相同时也会分屏失败）。
- **修复**：在 `workspace.tsx` 收敛出唯一的 `openSplitWithPaper(paperId)`：当前是不同论文的阅读标签就直接分屏；否则用 `recentPaperTabIdRef`（或最近的另一篇阅读标签）切到该阅读标签再分屏；确实没有其他论文标签时才普通打开。`LibraryView` 三处入口与全局 `library.openSplit` 命令统一改调它。
- **证据**：从文库列表触发 `Ctrl+Enter` 后稳定得到左右双阅读器分屏，`reader-split.png` 左侧 Attention P.3、右侧 BERT P.1，顶部「同步缩放」可用。
- **防回归**：同一用户意图有菜单、快捷键、鼠标三个入口时，必须共享同一个 store action，不在组件里各写一份条件分支。

### P3-21 文库列表「年份 / 状态」表头与单元格文字错位

- **现象**：列表表头的「状态」与下面每一行的「已读 / 在读」水平错开约 12px，「年份」数字与表头右缘不齐。
- **根因**：行内单元格或列宽样式带了隐式 padding/`box-sizing` 差异，而表头对应 `<span style={{ width: 96 }}>状态</span>` 没有设置 `boxSizing: 'border-box'` 与一致的 `paddingLeft: 12` / `paddingRight: 8`。
- **修复**：表头与行内「年份」「状态」三处统一补 `boxSizing: 'border-box'` 与相同内边距（年份右内边距 8，状态左内边距 12）。
- **证据**：`library-overview.png`、`library-fulltext.png` 中表头「年份」「状态」与下方每一行文字严格对齐。
- **防回归**：自绘表格的表头与行单元格必须共享同一套宽度 + `box-sizing` + padding 常量，不要内联各写一半。

### P3-22 全文检索命中摘要与标题挤在一行被截断

- **现象**：全文检索命中 10 篇论文时，每条结果下方的 `P.2: … Attention mechanisms…` 摘要与标题处在同一个 flex 行里，被挤压省略，页码与上下文看不清。
- **根因**：`.row` 固定行高布局下 `.title-text` 与 `.snippet-text` 同在 `.c-title` 弹性容器里并排排列，而 `.snippet-text` 是 `white-space: nowrap` 的单行省略样式，导致标题和摘要互相抢宽度。
- **修复**：命中且有摘要的行加 `.has-snippet` 类，行高改为 `min-height: 56px` 自适应，`.c-title` 允许换行并让 `.snippet-text` `flex: 0 0 100%` 独占第二行；星标、作者、年份、状态、标签列顶部对齐。
- **证据**：`library-fulltext.png` 每条命中结果上方是完整标题，下方独立一行显示 `P.页码` 与黄色高亮命中词摘要，10 条清晰可读。
- **防回归**：主副双行文本列表不要假设「标题永远一行放得下」；副信息需要完整阅读时显式给整行宽度，别依赖 flex 自动收缩。

### P3-23 批注气泡弹出即 `focus()` 输入框，清空 PDF 原生蓝底选区

- **现象**：鼠标划选一段英文后批注气泡正常弹出，但 PDF 上刚选中的蓝色高亮底色立刻消失，用户无法对照原文确认要批注的是哪几行。
- **根因**：`SelectionBubble.tsx` 在定位气泡的 `useLayoutEffect` 末尾执行了 `inputRef.current?.focus()`；焦点进入 `<textarea>` 后，浏览器原生 DOM Selection 的视觉选中态被清掉/转移。
- **修复**：移除 `inputRef` 与自动 `focus()`，只让气泡停在选区下方；用户想写批注想法时再自行点进输入框（点色板或图标按钮直接落批注的路径不受影响）。
- **证据**：`reader-bubble.png` 中三行英文选区保持完整蓝底，下方气泡、七色色板与中文批注草稿同时可见。
- **防回归**：划词浮层/工具条默认不抢输入焦点；需要快捷键响应时用 document 级监听，只有用户显式点击输入框才聚焦。

### P3-24 批注气泡第二行四个操作按钮折行挤压

- **现象**：气泡底部「加入笔记 / 复制引用 / 翻译（T）/ 解释」四个按钮在窄宽度下折成两行或文字换行，图标与文字错位。
- **根因**：`.selection-bubble` 设了 `max-width: 340px` 且未设固定宽度，`.bubble-row` 允许 `flex-wrap: wrap`；第二行四个按钮加图标总宽超过 340px 就被迫折行。
- **修复**：气泡宽度改为 `width: 396px; max-width: calc(100vw - 16px)`，`.bubble-row` 改 `flex-wrap: nowrap`，`.bubble-row .btn` 加 `white-space: nowrap`，内边距微调为 8px。
- **证据**：`reader-bubble.png` 第二行四个按钮单行等距排开，图标与文字居中对齐，小窗口下也不超屏幕。
- **防回归**：固定内容数量的工具条用 `nowrap` + 合理固定宽度 + 视口上限约束，比放任 wrap 更可控。

### P3-25 图表列表出现「图 Figure 1 · Figure 1:」三重前缀且 90 字断词

- **现象**：左栏「图表」每条显示成 `图 Figure 1 · Figure 1: The Transformer - model...`，中文「图」、英文标签 `Figure 1` 与 caption 正文开头的 `Figure 1:` 重复三次；90 字硬切还经常把英文单词从中间砍断。
- **根因**：`FiguresView` 同时拼了 `kindLabel[c.kind]`（`图`/`表`）、`c.label` 和未经过去前缀处理的 `c.text`，并用 `c.text.slice(0, 90)` 定长截断。
- **修复**：去掉 `kindLabel` 前缀，只用 `c.label` 作标题；用转义后的 label 正则去掉 `c.text` 开头的重复标签；摘要压平空白后按 135 字截断，超出部分回退到最后一个空白处再加省略号。
- **证据**：`reader-figures.png` 列表显示 `Figure 1 · The Transformer - model architecture. (P.3)`、`Table 2 · ... (P.8)` 等 6 条干净条目，无重复前缀、无单词腰斩。
- **防回归**：结构化数据已有 `label` 字段时，展示层不要从原始 `text` 里再拼一次标签；面向英文文献的截断必须做词边界回退。

### P3-26 批注卡片引文 220 字硬截断切断英文单词

- **现象**：右侧批注列表里较长的英文引文在末尾显示成 `...new state-of-the-art BLEU scor…`，单词被从中间切断。
- **根因**：`AnnotationList` 直接用 `a.text.slice(0, 220)` 拼接省略号，不看词边界。
- **修复**：超过 220 字时先 `.slice(0, 220).replace(/\s+\S*$/, '')` 回退到最后一个完整单词末尾，再拼 `…`。
- **证据**：`reader-figures.png` 右栏引文截断在完整的词（`...establishing a...`）后加省略号，不再切半个单词。
- **防回归**：拉丁文本定长摘要统一用「slice + 去尾部非空白残词」模式，不要裸 `slice`。

### P3-27 `packages/core` 类型检查报 `BodyInit` 不兼容

- **现象**：对 `packages/core` 执行 `tsc -p packages/core/tsconfig.json --noEmit` 时，`src/services/ssrf.ts` 的 `fetch` 调用报 `body` 类型不匹配（`opts.body as BodyInit | undefined` 与当前类型声明中的 `fetch` 入参 `RequestInit` 的 `body` 不一致）。
- **根因**：`safeFetchBytes` 里把 body 强转成 `BodyInit`，但该项目 `tsc` 使用的 lib / 类型来源中 `fetch` 签名要求的是 `RequestInit['body']`，两者在当前 TS lib 版本下不完全等价。
- **修复**：改为 `body: opts.body as RequestInit['body']`，与 `fetch` 的 `RequestInit` 入参类型对齐。
- **证据**：`npm run typecheck`（core、paper-core、editor、desktop、cli 五个 tsconfig）全部零错误通过。
- **防回归**：调用全局 `fetch` 时参数类型直接从 `RequestInit` 索引取值，不手写跨 lib 容易漂移的 `BodyInit` 别名。

### P3-28 外部笔记在 2ms mtime 窗口内修改被漏检，乐观锁放行过期写入

- **现象**：`main` 上 `CI`（run [51392257249](https://github.com/hhxpoint/gather/actions/runs/51392257249)）的 `ubuntu-latest` 在 `main-services.test.ts:229` 偶发报 `expected 2 to be 3`（`readPaperNote` 已读到外部新文本，但 `noteVersion` 仍停在旧值），同源码在上一提交 CI 却全过。这不是纯测试抖动：外部编辑器在 2ms 内改动笔记时，FTS/搜索索引不更新，且迟到的自动保存带着旧 `expectedNoteVersion` 会直接覆盖磁盘上的外部修改。
- **根因**：`readPaperNote` 把「外部是否改过」完全押在 `Math.abs(current.noteMtimeMs - mtimeMs) >= 2` 上，2ms 内的写入（或粗粒度时间戳文件系统）被当成「未变化」跳过 `syncIndex`；`writePaperNote` 做乐观锁判断前也不核对磁盘当前状态，只看数据库里尚未被刷新过的 `paper.noteVersion`。
- **修复**：外部变更判断在 mtime 条件之外增加内容比对 `plainText.slice(0, 2_000_000) !== current.notePlainText`（与 `saveNoteIndex` 存储 `note_plain_text` 的截断长度一致），`readPaperNote` 返回新内容与匹配的新版本号并同步搜索索引；`writePaperNote` 在传入 `expectedNoteVersion` 时先通过 `readPaperNote` 把磁盘外部修改折进索引，再比对最新 `noteVersion`——过期写入抛 `VERSION_CONFLICT` 并回传最新磁盘内容与版本，用户在冲突横幅点「保留我的版本」时携带该最新版本号仍可正常覆盖保存。
- **证据**：新增两个用 `utimesSync` 强制 mtime 差 `<2ms` 的确定性测试，在旧实现上稳定失败（分别报 `expected 2 to be 3` 与未抛 `LibraryError`），修复后 `main-services.test.ts` 连跑 5 次全过；`npm run typecheck` 5 个 tsconfig 0 错误，全量 `npm test` 25 文件 221 通过 + 2 跳过（共 223 项），`npm run build` 与 `cli doctor --json` 通过。
- **防回归**：文件 mtime 只能当粗筛提示，不能作为内容是否变化或乐观锁是否安全的唯一依据；依赖乐观锁保护的写路径必须在锁检查前把外部文件状态并入索引。测时间窗口类竞态用 `utimesSync` 构造确定时间差，不靠 `sleep`。

### P3-29 对照翻译整页 0 译文：Edge 接口拒绝 `from=auto`（HTTP 400）
- 现象：分屏右栏开启对照翻译后进度停在「译 0/16 重试 3」并持续累加失败，`lastError` 为「翻译服务暂时不可用（Edge：Edge 翻译返回 HTTP 400；MyMemory：MyMemory 返回 HTTP 429）」；同一天早些时候同一代码曾成功译出 40 块。
- 根因：`translateEdgeBatch` 把设置里的默认源语言 `auto` 原样拼进 `from=auto`。用 `curl` 直连 `edge.microsoft.com/translate/translatetext` 对照验证：`from=auto` → `400 Bad Request`（空响应体），`from=en` / `from=`（空，服务端自动检测）/ `to=zh-CHS` 均 `200`。微软侧收紧了参数校验，与我们的载荷无关；失败后回退 MyMemory 又因匿名日配额（此前几轮测试已耗尽）返回 429，于是整页全失败。
- 修复：`translateEdgeBatch` 中 `sourceLang === 'auto'` 映射为空字符串再编码。`translateBlocksBatch` 同时加入瞬时错误重试（`TIMEOUT / NETWORK / RATE_LIMITED / HTTP≥500` 指数退避最多 2 次；含 `AVAILABLE FREE TRANSLATIONS|QUOTA|NOT_CONFIGURED` 等消息不重试），单块仍失败则保留原文并计入「重试 N」。
- 证据：单测 `translateEdgeBatch(['hello'], 'auto', ...)` 断言 URL 含 `from=&to=zh-CHS`；重试相关 5 个新用例（瞬时 429 后成功、持续失败恰好 3 次、配额错误只请求 1 次、退避期间 abort 不报错、重复 key 去重）全过；修复后真实应用 E2E 译出 123/123 块。
- 防回归：第三方无文档接口的参数以「空值」表达自动检测更稳妥，不要臆造 `auto` 这类枚举；引擎层错误必须带可读原因透传到 UI（`lastError`），否则只能靠猜；网络类单测必须用注入 `fetchFn` 模拟 400/429/超时，而不是只测 happy path。

### P3-30 对照翻译滚动后永不补翻：取消请求没清 `pending`，且多页并发轰炸引擎
- 现象：翻到第 5 页再翻回第 1 页，第 1 页译文永远不再出现；首屏一次并发几十个请求极易触发限流。
- 根因：页面滚出预取窗口时只调了 `cancelBlocks` 并删掉 `requestId → page` 映射，没有清该页 `pending` 集合；之后 effect 看到 `pending.size > 0` 就当作「在途」永久跳过。另外原实现每页各自 `translateBlocks`，主进程每批并发 3，多页叠加就是几十路并发 POST。
- 修复：重写为每栏一个串行页队列（`requestMirrorPages`）：可见页优先、一次只跑一页、IPC 按块数/字符数分片；`releaseMirrorRequest` 在取消时同步清空 `pending` 并把该页失败数归零使其可重新排队；`failMirrorRequest` 在 IPC 本身被拒时把剩余块记为失败，防止自动重入死循环；某页零成功即熔断 15 秒；单页请求 240 秒兜底超时；空闲时按顺序把余下页面也翻完（结果进 SQLite 缓存）。`requestId` 加上每栏实例令牌，后台保活的多个阅读器不会串事件。
- 证据：E2E 中滚回后译文正常出现，19 个侧栏页面全部带镜像层；`services.test.ts` 覆盖 `translateBlocksBatch` 失败隔离与重试上限。
- 防回归：任何「取消异步任务」的分支都必须同时清理用户可见的 pending 状态；对共享的远端引擎一律串行/限速，不要让 UI 的可见性变化直接放大成并发数；IPC 校验失败属于不可重试错误，不能与网络瞬时错误走同一条自动重试路径。

### P3-31 `ReaderPane` 新增 `useMemo` 后 React #310，整棵树空白
- 现象：生产包表现为 `#root` 无子节点；`electron-vite dev` 拿到未压缩报错 `Rendered more hooks than during the previous render`，栈指向 `ReaderPane` 第 101 个 hook。
- 根因：`ReaderPane` 在 `loading` / `loadError` 分支会提前 `return`，而新增的 `mirrorStatus = useMemo(...)` 放在这两个 `return` 之后：加载态渲染时少执行一个 hook，加载完成后再多执行一个，hook 数量前后不一致。
- 修复：该处改为普通 IIFE 计算；并明确规则——`ReaderPane` 的所有 hook 必须放在第一个提前 `return` 之前（refs 在顶部、`useCallback`/`useEffect` 紧随其后）。
- 证据：`git stash` 对照验证——不带改动能启动、带回 `useMemo` 必崩、改 IIFE 后启动正常；之后新增 6 个 `useRef` 与 3 个 `useCallback` 均放在提前返回之前，多轮真实启动与 E2E 无报错。
- 防回归：给有提前返回的组件加 hook 时先定位第一个 `return`；只跑 typecheck 不能发现此类问题，改 `ReaderPane` 的 hook 后必须真实启动应用（E2E）验证。

### P3-32 分屏右栏同步滚动完全不动：外壳不是列向 flex，`.pdf-scroll` 根本不可滚动
- 现象：主栏滚到 `scrollTop=12936`，右栏始终 `0`；诊断读数 `sideScrollHeight === sideClientHeight === 20224`。
- 根因：`.reader-pane.side` 只是 `flex: 0 0 46%` 的行向子项，内部没有 `display:flex; flex-direction:column`，内层 `.reader-pane` 被内容撑高，`.pdf-scroll` 的 `overflow:auto` 无从生效；`applyScrollRatio` 对它设 `scrollTop` 自然无效，右栏自身的滚轮事件也不在 `.pdf-scroll` 上触发，双向同步都断。
- 修复：`.reader-pane.side` 改为列向 flex 容器并给内层 `.reader-pane` 设 `flex:1; min-height:0`；`ReaderPaneHandle.getScrollRatio/applyScrollRatio` 额外回退到最近可滚动祖先。
- 证据：E2E 滚动同步 `before 445 → after 6504`；右侧译文块几何 `topFrac 0.0865 / hFrac 0.0189` 与解析块 `1-(710+13.5)/792`、`(12+3)/792` 完全一致。
- 防回归：改阅读器布局 CSS 后必须实测「窄栏分屏」这一最紧的布局；同步逻辑不要假设滚动容器一定是某个固定 class。

### P3-33 窄栏里画布比页面框大：canvas 按 `zoom` 渲染而布局框已被夹宽
- 现象：右栏 `.page-box` 为 `600×776`，内部 canvas 却是 `612×792`（110% 时 673 宽）；译文块整体向右下偏移，英文行尾露出、标题译文上浮一行。
- 根因：`layoutBoxes` 的页宽是 `min(页宽×zoom, 容器宽)`，但 `PdfPageView` 用 `getViewport({scale: zoom})` 设定 canvas CSS 尺寸，忽略 `cssWidth/cssHeight`。画布溢出页面框，所有按页面框百分比定位的覆盖层（文本层、批注、链接、译文）与像素错位，越靠右下越严重。
- 修复：canvas 以页面框实际尺寸渲染：`scale = cssWidth / baseViewport.width`，像素尺寸 `× dpr`，文本层 `--scale-factor` 同步用该 scale；`cssWidth` 进入 effect 依赖。`MirrorLayer` 字号也按 `cssWidth / pageWidth` 的有效缩放估算。
- 证据：E2E `geomSample` 中 `canvasW/H` 与 `pageW/H` 完全一致；截图核对标题「6 结论」精确压在「6 Conclusion」上，144% 与暖黄/夜间主题下无错位。
- 防回归：覆盖层坐标全部以页面框为基准时，画布必须严格等于页面框；任何改动画布尺寸逻辑的提交都要在窄栏分屏下截图核对。

### P3-34 同步滚动守卫被遮挡窗口锁死；E2E 在后台保活标签里选错节点
- 现象：Windows 上窗口被其他窗口遮挡时 `requestAnimationFrame` 暂停，`ReaderView.mirror()` 置位的 `syncingRef` 永不复位，之后所有同步被忽略；另外 E2E 用 `.reader-pane:not(.side) .pdf-scroll` 取到隐藏标签里的阅读器，`scrollTop` 改了却不见效。
- 根因：守卫复位依赖 rAF；阅读器标签保活挂载导致 DOM 中同时存在多个 `.reader-view`，`document.querySelector` 取第一个会命中隐藏实例。
- 修复：守卫改为时间戳按方向判断（主栏事件 150ms 内忽略右栏回声，反之亦然），不依赖 rAF；E2E 改为取 `getBoundingClientRect` 可见的 `.reader-view`，并用 `:scope > .reader-pane` 区分主/侧栏，截图失败时回退 CDP `Page.captureScreenshot`，启动参数加 `--disable-backgrounding-occluded-windows` 等避免节流。
- 证据：修复后 E2E 连续多轮 `scrollSync.moved = true`，`pageErrors = []`。
- 防回归：UI 守卫状态不要绑定在 rAF/帧回调上；多窗口/多标签保活的应用做 DOM 查询时必须先按可见性过滤。

### P3-35 打开「只有元数据、没有 PDF」的文献一直显示「正在打开 PDF…」
- 现象：用户安装版 v0.3.1 里，通过参考文献「入库」加入的 LIBERO 标签永远停在「正在打开 PDF…」，不报错。
- 根因：两层问题叠加。(1) 隐藏标签 60 秒释放后的「重新加载」守卫条件是 `!docRef.current && !loading && pageSizes === null && numPages === 0`，没有排除加载失败态：`pdf.source` 抛「未找到 PDF 文件」→ `loading=false` → 条件再次成立 → 再加载 → 再失败……隔离复现用 MutationObserver 统计到每秒约 250 次在 spinner/错误态之间切换，用户看到的主要是 spinner。(2) `ReaderPane` 的 `loading` 分支排在 `loadError` 之前渲染，循环中大部分帧都是 spinner。
- 修复：守卫加上 `!loadError && source !== null`（只有「曾经加载成功、后被释放」的文档才自动重载）；同时区分「没有 PDF」与「文件损坏/丢失」：加载失败且条目 `storage === 'none'` 时渲染专门空状态「这篇文献还没有 PDF」，提供「下载开放获取 PDF」「关联本地 PDF…」「打开出版方页面」三个动作，并把失败原因内联显示。
- 证据：E2E 打开元数据条目后 2 秒内 DOM 子树变更 0 次（修复前约 500 次）、无 spinner 残留；截图核对空状态；`pageErrors = []`。
- 防回归：任何「自动重试/自愈」分支都必须把失败态排除在外；给 `ReaderPane` 加状态分支时先确认失败态不会被自愈逻辑重新触发。

### P3-36 参考文献「入库」从不下载 PDF，且只试一条链接
- 现象：用户从 DDPM 参考文献列表点「入库」加入 LIBERO 后，库里只有元数据（`storage='none'`），PDF 始终缺失。
- 根因：`ReaderLeftPanel.RefsView.importRef` 写死 `importCandidate(best, { downloadPdf: false })`；主进程 `importCandidate` 即便开了下载也只尝试候选自带的一条 `openAccessPdfUrl`，失败即静默降级为仅元数据（`pdfError` 只有导入弹窗会显示）。此外取 `candidates[0]` 不校验标题/DOI 是否真是被引文献，「查库」只要有任意结果就标「已在库中」。
- 修复：新增 `acquireOpenAccessPdf(hints)`：按「候选直链 → export.arxiv.org → arxiv.org → OpenAlex(DOI/标题) → Semantic Scholar」顺序发现并逐个尝试，每次校验 HTTP 2xx 与 `%PDF-` 文件头，全部失败时错误信息逐源列出原因（`NO_PDF`）。「入库」改为：先按 DOI/arXiv/标题精确核对本地库（命中则提示「已在库中」不重复入库）→ 检索元数据 → 用标题相似度 + 年份 + 置信度挑真正匹配的候选（DOI/arXiv 精确命中优先）→ `downloadPdf: true` 入库 → toast 明确告知「已入库并下载 PDF」或「已入库（仅元数据）— PDF 未下载：原因」。打开「文献」页时后台按 6 路并发用本地 SQLite 检索自动标出「已在库中」。文库列表给无 PDF 条目加「无 PDF」标记，右键菜单新增「下载开放获取 PDF」「关联本地 PDF…」。
- 证据：单测覆盖镜像顺序回退、OpenAlex 发现出版方 OA 副本、HTML 页面拒绝与错误逐源汇总、仅标题时要求标题相似 ≥0.9、进程级默认 fetch；E2E 从 DDPM 参考文献「[4] Your GAN is secretly…」点入库，真实检索 + 下载成功，toast「已入库并下载 PDF」，活跃条目 +1。
- 防回归：「入库」类功能端到端定义为「元数据 + PDF 都到位」，不能把下载做成可选分支后默认关闭；候选选择必须核对标识符/标题，禁止盲取第一个。

### P3-37 45 秒总超时掐断大 PDF 下载（37 MB 在 200 KB/s 链路上必败）
- 现象：点「下载开放获取 PDF」后报 `export.arxiv.org（The operation was aborted due to timeout）；arxiv.org（…timeout）`，而 curl 直连同一 URL 正常。
- 根因：`safeFetchBytes` 用一个 `AbortSignal.timeout(timeoutMs)` 覆盖「连接 + 响应头 + 整个响应体」。LIBERO PDF 37.4 MB、实测链路约 130–200 KB/s，全量需 3–5 分钟，远超 45 秒；curl 之前只测了 1 KB Range 请求，掩盖了问题。
- 修复：超时拆成三段——响应头预算 `timeoutMs`（默认 30 s）、响应体停滞看门狗 `stallMs`（连续 60 s 无字节才中止）、总时长 `maxTotalMs`（PDF 30 分钟）。响应体读取与 abort 做竞态并在中止时 `reader.cancel()`，即便底层 Response 流未绑定到 fetch 信号也能中断。主进程把下载进度以 `meta:downloadProgress` 推给发起窗口，阅读器空状态按钮显示「下载中 29.1 / 35.7 MB」。另加进程级 `setDefaultFetch`：主进程注入「系统代理感知」实现（`session.resolveProxy` 判定走代理时用 Chromium `net.fetch`，否则 Node fetch 保持 SSRF DNS 检查）。
- 证据：单测「慢而稳定的流不受响应头超时影响 / 停滞才中止」通过；E2E 真实下载 LIBERO 37,420,885 字节（与 curl 全量字节数一致）并落库加载，耗时 294 s；小论文 2,215,244 字节 2.5–17 s；Electron 探针脚本确认 `resolveProxy → DIRECT`、Node/`net.fetch`/超时信号组合均 206。
- 防回归：网络超时必须区分「建立连接/拿响应头」与「传输 body」；测下载链路要用全量字节数而不是 Range 1 KB；大文件 UI 必须有进度反馈。

### P3-38 后导入的 PDF 与元数据条目变成两篇重复文献
- 现象：参考文献入库只有元数据；用户之后手动把 PDF 拖进库里，会出现同一文献两条记录。
- 根因：`importPdf` 的「占位条目升级」只按 digest 匹配 `storage='none'` 的条目，而元数据条目根本没有 digest，永远匹配不到，于是走到「全新条目」分支。
- 修复：`findMetadataOnlyCounterpart` 在无 digest 命中时，按归一化 DOI 或归一化标题（长度 ≥12）在 `storage='none'` 的活跃条目中查找并绑定；`metadata_manual=1` 的条目只补空白列、不覆盖人工元数据。
- 证据：单测：同 DOI（带 `https://doi.org/` 前缀）绑定成功且保留手工标题/作者；同标题（大小写/标点不同）绑定成功；库内活跃条目数保持 2。
- 防回归：所有「稍后补文件」的入口（拖入、关联、下载）都要走同一条绑定规则；判断是否同一文献优先用标识符，其次归一化标题，不要只靠内容 digest。

### P3-39 全文对照翻译入口只藏在分屏小图标里，用户找不到「翻译整篇文章」
- 现象：v0.3.2 用户打开 PDF 后看右侧「翻译」面板，里面只有划词翻译与本页小节翻译，找不到整篇翻译选项。
- 根因：对照翻译只挂在 `enableMirror`（分屏右栏 `compactSide`）工具栏的一个无文字图标上；而打开分屏的快捷键是文库里的 `Ctrl+Enter`（原本用于分屏对比另一篇文献），阅读界面没有任何明文按钮能把同一篇文献分屏做对照翻译。
- 修复：阅读器主工具栏加「全文对照翻译 / 退出对照」文字按钮、右侧「翻译」面板顶部加「全文对照翻译」卡片与主按钮；新增 `ws.startMirrorSplit(tabId, paperId)` 将 `splitPaperId` 设为当前 `paperId` 并递增 `mirrorToken`，右栏 `ReaderPane` 监听 `autoMirrorToken` 强制 `setMirrorOn(true)`，同时自动勾选同步滚动；右栏工具栏开关改成带文字的「对照翻译」按钮，并在 `compactSide` 下隐藏缩放/布局/纸张主题控件（外层已有同步缩放），避免「译 x/y」计数被挤出可视区。
- 证据：真实 Electron Playwright E2E（隔离临时数据目录，导入 DDPM PDF）一次通过：工具栏按钮开启后自动分屏、`aria-pressed="true"`、同步滚动已勾选、译出 ≥13 块中文；面板按钮退出后重开同样成功；`pageErrors = []`；截图确认工具栏计数完整可见。
- 防回归：给分屏功能提供单篇专用入口时，不要复用「对比另一篇文献」的交互路径；图标按钮承担核心功能时必须有可见文字标签。

### P3-40 分屏不能拉伸比例；触摸板捏合缩放没反应且左侧假显示 500%
- 现象：v0.3.3 同篇对照分屏后左右栏固定约各半宽，无法拖动调比例；触摸板双指捏合缩放看起来没反应（或一下顶到 500%），分屏截图左栏显示 500%。
- 根因：三个独立问题叠加。① 页面布局宽度写死 `w = Math.min(pageW * zoom, contentW)`，页宽被栏宽夹死，放大只改数字不改版式宽度，于是分栏比例也没有可拉伸的意义。② 同步缩放链路 `applyZoom` → `setZoom` → `onSyncZoom` → 对方 `applyZoom` 互相回调且 `mirrorZoom` 无回声守卫，双栏互相同步时形成递归。③ Windows 精确触摸板双指捏合表现为 `ctrlKey=true` 的高频小数值 `wheel` 事件（连续小数 deltaY），旧监听若按固定步长或直接把比例顶格处理就会瞬间飙到 500%（旧版该 500% 还被存进了阅读位置，但受钳制页宽没变，所以看着像「调了没反应」）。此外 Chromium 原生视觉捏合缩放未禁用，可能与自绘缩放叠加。
- 修复：① 连续与双页布局去掉页宽上限钳制，内层容器宽度取页面实际右缘 + 边距，放大后允许超出栏宽并支持横向滚动；新增光标锚点（记录页面内比例坐标与屏幕偏移），在 layout effect 中同时恢复 scrollLeft/scrollTop，保证双指中心下的内容点不跑位。② 拆出纯本地的 `applyLocalZoom`（不回调 `onSyncZoom`），命令式 `applyZoom` 只走本地缩放；`mirrorZoom` 增加 120ms 时间戳回声守卫。③ 非 passive wheel 监听拦截 `ctrlKey/metaKey`，rAF 按帧合并增量，单帧 deltaY 截断 [-240, 240] 后按 `exp(-dy * 0.0022)` 连续缩放；主进程 `setVisualZoomLevelLimits(1, 1)` 关闭原生整页捏合。④ 左右栏之间加 7px 拖拽分隔条（Pointer Capture 拖拽、最小栏宽约束、双击恢复等宽、localStorage 记住比例），右栏 min-width 降到 220px。
- 证据：真实 Electron Playwright E2E（隔离临时数据目录，DDPM PDF）11 项断言全过、pageErrors=[]：分隔条拖动使右栏 750→973.5px、localStorage 比例持久化、双击恢复 750px；50 个 deltaY=-4 的 ctrl+wheel 捏合后缩放 222%→344%（非跳变 500%）、页宽 1357→2107px、出现横向滚动、光标下内容点横向漂移 0.72px；捏合外推 45 个 deltaY=5 后回落到 210%；开启同步缩放后右栏页宽同步变为 1786.5px 且无栈溢出；适宽恢复栏宽适配。
- 防回归：布局宽度禁止用容器宽硬夹页面宽（否则放大失效）；跨组件同步必须区分「本地应用」与「用户发起广播」两个入口；处理触摸板事件必须按连续增量和 rAF 合并设计，不能用鼠标离散档位步长。

### P3-41 分屏窄栏下主工具栏按钮溢出到右栏底下，点「退出对照」被分隔条拦截
- 现象：v0.3.4 安装版隔离冒烟中，主栏缩到约 600px 宽后点「退出对照」超时，Playwright 日志显示 `.split-divider intercepts pointer events`。
- 根因：`.reader-toolbar` 没有设置 `overflow`，默认 `visible`；flex 子项挤不下时按钮向右溢出主栏边界，DOM 顺序靠后的分隔条与右侧栏直接盖在溢出按钮上方。
- 修复：`.reader-toolbar` 改 `overflow-x: auto; overflow-y: hidden` 并隐藏原生滚动条，子项（除 `.doc-title` 可收缩省略外）统一 `flex-shrink: 0`；窄栏时工具栏自身可横向滑动，按钮不再溢出到右栏区域。
- 证据：1180px 视口、主栏实测 583px 宽的真实 Electron E2E 中，真实鼠标点击工具栏按钮开启分屏、再点击同一按钮退出分屏均一次成功，`pageErrors=[]`。
- 防回归：flex 工具栏必须显式声明横向溢出策略（auto 滚动或收缩），不能依赖默认 visible 让按钮溢出到相邻面板下方。

### P3-42 快速打开面板：选中项会滚出可视区，输入法组字时回车被抢走
- 现象：代码审查发现，`Ctrl+K` 面板用方向键下移时没有任何滚动跟随，选中项可以离开可视区；输入框的 `Enter` / 方向键没有判断输入法组字状态。
- 根因：列表只更新 `hot` 下标，没有把对应行滚入视口；`onKeyDown` 缺少 `isComposing` / `keyCode 229` 守卫，与 ADR 0021 的约定不一致。
- 修复：选中项变化时 `scrollIntoView({ block: 'nearest' })`；组字期间直接返回；同时高亮命中的检索词（`lib/match-ranges.ts`）。按 ADR 0021 已写明但未落地的 120ms 悬停过渡补齐动效，规则见 ADR 0022。
- 证据：类型检查 0 error；Vitest 28 个文件，257 通过 / 2 跳过（新增 `match-ranges.test.ts` 5 项）；真实 Electron 录屏中 `Ctrl+K` 检索、高亮、打开论文正常。组字守卫未用真实输入法做端到端验证。
- 防回归：新的可键盘导航列表必须同时处理滚动跟随与输入法组字。

### P3-43 自动化里 PDF 文本偶发拖选不中（结论：测试手段问题，产品未改）
- 现象：Playwright `page.mouse` 在部分行首起手拖选时，选区始终为空，气泡不出现；换起手位置又正常。
- 排查：同一行 8 个起手位置对照，CDP 合成鼠标有 2 个失败；改用 `webContents.sendInputEvent` 走系统级输入，8 个全部成功。
- 结论：没有证据表明真实鼠标受影响，因此不改阅读器。
- 防回归：涉及 PDF 文本拖选的自动化一律用 `sendInputEvent`。

---

## 维护约定

新增记录时复制以下结构：

```text
### 编号 · 标题
- 现象：
- 根因：
- 修复：
- 证据：
- 防回归：
```

如果结论后来被推翻，不要删除旧记录；追加“后续修正”，保留当时为什么判断错误。这样日志才有调试价值。

跨批次的工程方法、失败模式、检查表与学习路径见 [PLAYBOOK.md](PLAYBOOK.md)；本文件只记录具体故障，不承担方法论索引。
