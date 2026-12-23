# 竞品与标杆深度调研：小绿鲸、Zotero 及 ReadCube / Readwise Reader

> 调研日期：2026-12-23。证据分级：**【官】** 官方文档 / 官方日志 / 官方开源代码；**【评】** 应用商店评论、社区反馈、投诉个案（不外推为普遍缺陷）；**【推】** 基于证据对 Gather 的设计推断与建议。键位若未注明官方均指 Gather 建议键位。
>
> Zotero 现行稳定版为 11.0，但国内大量用户在 Zotero 7 / 8 基线上，下文同时列出 Z7/Z8 基线行为与 Z8–Z11 变化，避免抄错已废弃快捷键。

## 1. 小绿鲸

### 1.1 核心工作流与功能【官】

- **闭环**：多端客户端 + Word/WPS 插件；PDF/CAJ 免费单篇上限 50 MB、会员上限 200 MB。自动抓取 DOI 题录并标注期刊、影响因子（IF）、分区、被引次数；多级文件夹、色标、去重、Zotero 导入、离线阅读。SLA 明示"无法保证中文识别准确率"。
- **翻译**：免费划词翻译、跨页连翻、截图 OCR 翻译、左右/上下中英对照（对照结果可重译并导出 Word）、术语库（区分大小写、支持加入全文术语库）。
- **AI**：概要速读、文献/图/参考文献速读、文献问答、图表解读、引证相似分析与汇报 PPT 生成，并向综述/国自然写作工作台延伸。
- **笔记**：批注支持签名/图章与外部批注导出；批注入笔记支持**双向定位且删除原批注后笔记不断链**（V2.1.3 明确修复）；支持 Markdown、组会汇报模板、大纲↔思维导图互转。
- **同步与多端限制**：默认限 3 台设备、30 天重扫一次、记录阅读位置。FAQ 明确警示**多端同时阅读同一篇文献会互相覆盖批注**，仅"备注"字段有恢复机制。

### 1.2 会员墙、隐私与口碑边界

- **会员与配额**【官】：免费云盘 1 GB（未承诺免费全文翻译次数）。年费档 ¥199 / ¥299 / ¥688 / ¥1699。以 ¥199 档为例：全文翻译 30 次/月（月底清零）、单次 ≤200 页、仅英译中、不译图表、扫描件/加密件禁全文翻译（OCR 另计费），截图翻译 300 次/月（高档 50/500 不等）。DeepL 等第三方通道另按字符（含空格）扣费，AI 按 Token 扣费，写作按字数扣费。到期超容后禁止上传新文件但可读旧笔记；个人用户退费收 30% 违约金；学科内容生成超限可封号。
- **隐私**【官】/【推】：SLA 声称不投放广告、不将内容用于模型训练；但 2023 版隐私政策列明收集 MAC 地址与定位信息。**结论：未公开手稿、审稿稿件、未发表实验数据绝不上传第三方云或默认发送给云端 LLM；AI 必须显式发起且只发用户确认的片段。**
- **高效之处**【推】：真正留住用户的是"IF/分区快速筛选 → 母语翻译速通 → AI 概要/图表速读 → 组会导图与 PPT 汇报"这条闭环，而不是单一 PDF 渲染器。
- **官方自认的痛点与迭代日志**【官】：
  - 官方博客承认"缺少一键全文翻译"与"双栏全文翻译出错概率很高"、与某些插件冲突。
  - 版本日志反复修复：批注错位、文件重命名后打不开、阅读位置丢失、笔记丢失、白屏、内存占用过高、更新弹窗打扰。
- **用户吐槽**【评】：iPad 端评分 2.8/5，集中在闪退、切后台重开丢文件、翻译栏挤压 PDF 可读宽度、画笔工具用一次就自动取消、选词误触发下划线、缺少暗色模式、PC 端导图与移动端不同步；知乎讨论抱怨翻译卡顿、笔记难以完整导出、强迫填写联系方式，但也认可组会模板实用；另有评测提到批注与 WPS 不兼容、重开后模糊、黑猫投诉退款纠纷个案。**客户端桌面端弹窗广告未见实锤，仅官网有埋点【官】。**

## 2. Zotero（Z7/Z8 基线 → 现行 11.0）

### 2.1 文献组织、多窗口与标签【官】

- **三栏语义**：左侧集合树（Collections）+ 标签选择器（Tag Selector），中间条目列表（Zotero 8 起批注也作为子条目挂在附件下，可独立搜索和打标签），右侧 Info / Notes / Tags 等分页签。
- **集合不复制条目**：条目与集合是多对多关系；拖入集合默认添加成员，按住 `Shift` 拖入才是"移动"（从原集合移除）。
- **删除语义区分**：
  - 集合内按 `Delete`：仅从当前集合移除（仅限顶层选中态；选中了子条目时行为不同）。
  - `Shift+Delete`：移入回收站（Trash），回收站条目保留 30 天。
  - 删除集合本身：保留集合内条目在库中（进入 Unfiled Items"未归档条目"）。
- **Saved Searches（保存的搜索）**：存的是查询条件而非静态列表，新入库符合条件的条目自动出现。
- **标签选择器细节**：只列出当前中间列表可见条目对应的标签；多点标签是 **AND** 关系；按 `Esc` 清空标签过滤；右键标签可全局重命名（若新名字已存在则合并两个标签）。
- **彩色标签与快捷键漂移（典型文档滞后）**：彩色标签最多 9 个、可用数字键切换。官方快捷键页仍写 `1–6` 与 `Ctrl+Shift+T` 切标签选择器，但 **Zotero 11 已把 `Ctrl+Shift+T` 改成"重新打开已关闭的标签/窗口"**。Zotero 11 新快捷键：`Ctrl+N` 新建窗口、`Ctrl+T` 新建库标签页、`Ctrl+Shift+T` 重开关闭的标签页。
- **多窗口与标签页状态**：标签可跨窗口拖拽并保持位置与屏幕阅读器状态；重启后恢复全部窗口的标签页；每个窗口独立记忆列宽。笔记随元数据一起同步。

### 2.2 类型、引用、查重与批量编辑【官】

- **条目类型按引用习惯划宽类**：没有独立的 "Preprint" 顶层类型（预印本细信息放 `Type` 或 `Extra` 字段），避免用笼统的 `Document` 类型导致引用样式渲染错误。
- **引用与 CSL**：支持 1 万+ CSL 样式；导出 BibTeX / RIS。`Ctrl+Shift+C` 复制书目（Bibliography），`Ctrl+Shift+A` 复制文内引用（In-text Citation）；拖拽默认拖出书目，`Shift` 拖出引用。Zotero 11 中从当前 PDF 阅读器直接引当前页会自动带上页码；插件可把批注转成带引文的笔记。
- **重复检测（Duplicate Detection）**：按题名 / DOI / ISBN + 发表年份差 ≤1 + 作者姓氏首字母综合判定；只在当前库内查重，允许用户手动标记"不是重复项"（Not a duplicate）防止再次误报。
- **合并（Merge）**：选一个 master 主条目，逐个字段挑选保留值；合并后**保留所有副本所属的集合、标签与已有 Word 文档里的引文域关联**（Word 域内的 itemID 通过 redirect/alias 机制重定向到 master）。源码层面合并包在数据库事务中，支持 Undo，且重写附件 key 防冲突；若两个 PDF 各自内嵌了不同批注，两份批注都会保留。
- **批量编辑的坑**：Zotero 批量修改字段不改条目类型/作者列表/标签结构，且 Undo 并非覆盖所有批处理路径——提示我们：批量操作必须走统一事务并可逆，不能只改 UI 本地数组。

### 2.3 检索与全文索引【官】

- **快搜（Quick Search）**：三种范围模式（标题/作者/年份、所有字段含笔记、全文），默认边输边搜（输入引号或按回车触发完整匹配）。
- **Zotero 11 查询语法**：支持 `by:`、`tag:`、`year:` 等字段前缀和布尔括号，输入时有自动补全提示。
- **高级搜索/漏斗过滤**：Zotero 10 引入漏斗式高级过滤面板，支持嵌套条件组，支持按附件层级、批注层级及**批注颜色计数**过滤；通配符为 `%`（不是 `*`）。
- **全文索引**：索引 PDF / EPUB / HTML / txt（单文件默认上限 50 万字符或前 100 页，不索引 docx）；**中文无引号查询按短语（phrase）处理**，忽略拉丁字母重音符号；索引可随账号同步。
- **界面没有文本层时**：明确提示扫描件无文本层（需要 OCR），而不是让用户以为搜索坏了。

### 2.4 PDF 阅读器交互【官】

- **多标签 + 视图模式**：支持纵向连续滚动 / 横向换行滚动、奇偶对开（书页模式）、水平/垂直分屏对照；缩放 `Ctrl++` / `Ctrl+-` / `Ctrl+0`（注意 `Ctrl+0` 是实际大小/重置，不是适宽唯一态）；支持全局多主题（含暗色）；密码 PDF 弹出密码输入框；左侧缩略图栏支持删除/旋转页面。
- **批注工具与键位**：
  - `Alt+1` 到 `Alt+7` 依次为：**高亮、下划线、便签、文本框、区域（框选）、墨迹（手绘）、橡皮**。
  - `S` 切回选择指针、`H` 切抓手（Hand，平移画布）。
  - 工具激活时按 `1–8` 选颜色、`Alt+8` 循环换色；`Ctrl+Alt+1` 到 `Ctrl+Alt+5` **选中文字后直接创建**前五类批注（不弹气泡、不打断阅读流）。
  - 共 8 种标准颜色（墨迹与文本框额外提供黑色）。
  - **锁定（Lock）/ 解锁模式**：锁定时连续划线批注不切回选择工具；高亮与下划线可互相转换、相邻同色批注可合并。
  - 批注侧栏可搜索批注文字，并按颜色、标签、作者过滤。
- **批注存储位置（最重要的一条架构经验）**：批注默认存在 **SQLite 数据库**里，**不写回用户原始 PDF**；PDF 文件里自带的嵌入批注默认只读展示，用户可显式"导入到数据库"，导出 PDF 时才可选把批注嵌入导出的副本。

### 2.5 笔记、回跳、阅读状态与重排【官】

- **批注转笔记**：批注可创建为子笔记或独立笔记，也可直接拖进笔记编辑器，自动附带页码引文和出处链接。
- **回跳**：`Show on Page` 跳回 PDF 对应页并闪烁原高亮框（内置路径最稳定）；`Show Item` 跳回文献库中间栏选中该条目。笔记模板支持按批注颜色生成条件模板，但有一个真实坑：`quotes="false"` 时高亮文本必须放在 `<blockquote>` 内才能保留活动回跳链接——对应到 Gather 的 Markdown 笔记：**回跳必须靠持久化的批注 ID/深链节点，不能依赖用户可改写的模板文字**。
- **阅读状态持久化**：写入 `.zotero-reader-state`（页码、滚动比例、缩放、侧栏宽度）并另存最后阅读页索引；源码实现是 **5 秒防抖 + 原子写 JSON + 关标签/退出时强制 flush**；后台隐藏的标签页 60 秒后释放已渲染页面位图以省内存；`Last Read`（最近阅读）跨端同步。

### 2.6 导入、文件命名与数据安全【官】

- **Connector 与魔术棒**：浏览器 Connector 支持四大浏览器（可按 translator 定制抓取）；客户端魔术棒（Retrieve Metadata）支持批量识别 DOI / ISBN / PMID / arXiv ID，也支持纯手输 DOI。
- **从 PDF 抓题录**：把 PDF 前几页文本发给 Crossref 匹配（官方说明声称不保留日志）。识别失败时**保留为独立 PDF 附件**，允许用户手动补建父条目或"撤销本次抓取"。
- **文件命名**：默认命名模板为"作者 - 年份 - 标题（截断 100 字符）"。Zotero 8 起元数据修改后会自动重命名**受管（managed）存储**的附件文件名（链入 linked 附件默认不改名，且显示名与磁盘文件名解耦）。
- **库目录结构**：`zotero.sqlite`（含 `-wal` / `-shm` 文件！只拷 `.sqlite` 会丢未 checkpoint 数据或损坏）、附件存储目录、可重建的搜索索引目录、每日自动 `.bak` 备份（保留最近两份轮换）。
- **同步**：元数据与笔记同步免费；文件同步用官方存储（免费 300 MB）或 WebDAV（仅个人库，支持按需下载）。冲突时弹窗让用户选保留哪个版本。API Key 等凭据放系统钥匙串。
- **红线**：官方明确写专文警告**严禁把活跃数据库目录放进 Dropbox/OneDrive 等网盘同步目录**（锁文件与 WAL 半同步会导致数据库损坏）；笔记内容禁止触发危险内部协议或自动执行附件脚本。

## 3. 其他标杆补充（各取四点）

### ReadCube Papers【官】

- 值得借鉴：① 参考文献列表和引用它的文献可点击互查，自动识别并挂载补充材料（Supplementary）；② 误删文献在列表中保留可撤销窗口极长（6 个月，Zotero 为 30 天）；③ 支持从 Mendeley/EndNote/Zotero 等一键迁移与共享权限管理；④ 文献条目直接展示版权许可/AI 使用权限徽标（能不能合法喂给 AI 一目了然）。
- 商业模式边界：无免费档，年付 $95/$185/$295（学术 4 折）；PDF 问答每日限 5/20 次，库级问答限 20 篇且高级模型锁企业报价版。

### Readwise Reader【官】

- 值得借鉴：① **纯键盘流批注**：`↑`/`↓` 在段落间移动、`H` 高亮当前段、`T` 加标签、`N` 写批注、`Ctrl+K` 命令面板（注意它只在重排文本视图生效，PDF 原版视图用不了——我们要在 PDF 视图也提供等价键盘流）；② Snapshot 框选图片作为图片高亮存进 Notebook；③ 导出模板用 Jinja2 自定义、支持导出带批注 PDF 和全库打包；④ **Action Tags**（如 `.h1` 把高亮变成多级目录、`.c1` 把相邻两段拼接跨页合并、`.qa` 生成问答闪卡）；⑤ AI（Ghostreader）只发送用户指定的文本、可查词仅 1 词、可完全退出训练且提示词可改，全库问答带出处引用（高阶模型要求用户自备 OpenAI Key，订阅费不含 API 费）。
- **反面教材**【官】：重排文本高亮与 PDF 原版高亮不叠加（两套数据！）；不支持多色高亮、不导入外部 PDF 高亮；换行符原样混进高亮文本、跨页高亮经常断；暗色模式简单反色导致图表颜色失真；文档内笔记不进入 Highlights 汇总。**这五条全是 Gather 必须避开的设计陷阱。**

## 4. 对 Gather 的落地清单与优先级

> 通用兜底原则：所有快捷键集中注册、可改键并自动查重；输入框聚焦或中文输入法合成态（`e.isComposing || keyCode === 229`）屏蔽一切单字母快捷键；`Esc` 永远回到指针工具或关闭最上层浮层；撤销/重做统一 `Ctrl+Z` / `Ctrl+Y`；绝不搞会员到期锁死本地数据的逻辑。

### P0（0.3.0 核心必做）

1. **会话恢复与多窗口**：文献库标签 `Ctrl+T`、新窗口 `Ctrl+N` / `Ctrl+Shift+N`（含第二实例双击 exe）、重开关闭标签 `Ctrl+Shift+T`；阅读状态（页码 + 页内偏移比例 + 缩放 + 滚动模式 + 分屏）防抖 + 关标签强制 flush + 原子写/事务落 SQLite；崩溃后可恢复打开标签；文件改名后按 SHA-256 哈希重绑；隐藏标签页延迟释放位图。
2. **导入与题录治理**：魔术棒批量识别 DOI/arXiv（纯文本粘贴或拖拽），支持手输 DOI 建父条目；受管复制与链接原文件两种模式；显示标题独立存储、改题录不破坏链接原文件；识别失败保留独立 PDF 附件并支持撤销抓取；按内容哈希查重与受管文件去重。
3. **集合、标签与查重合并**：多级集合树与多对多成员表；集合内 `Delete` 移出集合、`Shift+Delete` 进回收站（软删 `deleted_at`，回收站保留可配置默认 30 天，**不动外链原文件**），删集合保留条目；标签多选 AND 过滤、`Esc` 清空、右键重命名自动合并同名标签、彩色标签色点与数字键切换（输入框外、非合成态）；查重候选合并走单事务可撤销、合并后旧 ID 重定向到 master（保证笔记回跳与已存深链不失效）、可标"非重复"。
4. **检索与过滤**：快搜（全部字段 / 仅题录 / 仅全文）边输边搜（120–180ms 防抖）；FTS5 `trigram` 支持中文子串与 `"..."` 短语；支持 `title:` / `author:` / `year:` / `tag:` / `doi:` 前缀与补全；高级过滤面板支持嵌套条件与按标签/年份/有无批注筛选；无文本层的扫描件明确显示"扫描件（无文本层）"徽标而不是静默搜不到。
5. **批注底座**：SQLite 为唯一主存储（不写回原 PDF），字段含 `page_index`、`positions_json`（每行/每 quad 一组矩形，同组共享 `group_id`）、`exact`/`prefix`/`suffix`（各 32 字上下文）、`color`、`type`、`note`、`tags`、`origin`（internal / imported-pdf）、`pdf_ref_id`、`anchor_status`（exact / relocated / ambiguous / orphaned）、`version`；跨行选区逐行拆矩形（单水平线绝不跨越双栏 gutter）；外部嵌入 PDF 批注只读展示、支持一键去重导入；导出 PDF 只写副本。
6. **工具切换与键盘流**：`Alt+1` 高亮、`Alt+2` 下划线、`Alt+3` 便签、`Alt+4` 区域框选（文本框/墨迹受限于 PDF 矢量墨迹复杂度放 P1，先保证高亮/下划线/便签/区域/删除线扎实）、`V`/`Esc` 回指针、`H` 抓手（非合成态且画布聚焦时）；选词后按 `1–8` 或点气泡色点直接高亮；**划词默认只弹轻量气泡供选择，绝不松手 10ms 就擅自打高亮**（规避小绿鲸"误加下划线"痛点）。
7. **笔记回跳**：批注一键插入笔记（普通 `.md` 文件存于 `library/notes/`，可直接用 Obsidian 打开），生成带 `paperId` + `annotationId` + `page` + 原文快照的深链卡片；单击回跳到页并脉冲高亮框；`Ctrl+Z` 撤销删除批注不断链；源批注软删后笔记里的快照文本依然可读，并提示"原批注已移入回收站，可恢复"。
8. **划词与段落翻译**：划词气泡一键翻译（默认快捷键 `T`），`Ctrl+Enter` 重译；术语表区分大小写、公式/变量用占位符（`__GTERM0__`）保护后回填；SQLite 缓存命中 0 网络请求，网络失败明确报错、不静默吞错。
9. **数据安全**：`safeStorage` 加密 API Key；SQLite WAL + `foreign_keys` + `busy_timeout` + 单写者队列；备份包含 WAL checkpoint；识别到用户把库目录放进 OneDrive/网盘同步目录时给出明确警告（不强制阻止但说明风险）；渲染进程严格 CSP、`sandbox: true`，禁止 PDF 内嵌脚本执行。

### P1（0.3.x 紧随迭代，架构预留接口）

- **中英对照视图**：先按 paper-core 双栏几何分块再送翻译，跨页段落合并对齐；原图保留 + 悬浮译文卡；左侧页码与右侧译文段双向滚动同步可开关。
- **可溯源 AI 伴读**：答案中 `[p.3]` 页码徽章可点击跳回原文页；只把检索到的相关段落与页码发给模型（RAG-lite，非全文盲塞），未配 Key 时提供明确标注"本地规则提取，非大模型生成"的结构速览；绝不默认上传整本 PDF。
- **参考文献联动与 OA 获取**：点击正文 `[12]` 或右侧参考文献列表条目，弹出文献卡（题名/作者/年份/DOI 一键复制 BibTeX），有合法 OA 链接时显示"获取 OA PDF"流式下载入库。
- **引用与组会输出**：一键复制 GB/T 7714-2015（国内毕业论文刚需）、APA 7、IEEE、BibTeX、CSL JSON；`Ctrl+Shift+C` 复制当前选中条目书目、`Ctrl+Shift+A` 复制文内引用；组会速览模板（问题/方法/实验/局限）一键生成 Markdown。

### P2（后续增强）

- 朗读（Web Speech API 本地引擎优先）、生词本/术语本跨篇汇总导出。

## 5. 最容易做砸的 15 个细节与 Gather 规避方案

| # | 做砸点（实证来源） | Gather 的具体工程规避 |
|---|---|---|
| 1 | 用屏幕/CSS 像素存高亮坐标，缩放/换 DPI 后漂移 | 只存 PDF user-space 点坐标或页比例坐标（0..1），渲染时乘当前 viewport scale，并记录 page rotation / cropBox 变换 |
| 2 | 跨行选区画一个包络大矩形，双栏左右两行被连成横跨整页的长条，或斜体盖掉邻行（Zotero 10.0.2 官方修复） | `mergeLineRects` 设水平间距阈值（相邻矩形 gap > 1.2 倍字高即拆开），每行独立 quad/rect 分组共享同一 `annotationId` |
| 3 | 文本层 `<span>` 与 canvas 渲染差半行导致批注框错位 | 文本层与 canvas 严格共用同一 `page.getViewport({scale})`，禁止 CSS 二次拉伸高度；等 `document.fonts.ready` 后再量选区矩形 |
| 4 | 双栏按全局 y 排序串行、断词换行混入批注与复制文本（Readwise 官方痛点） | `paper-core` 已按栏切分阅读顺序与 `state-of-` 复合连字符保护；批注的 `exact` 快照保存清洗后文本、`positions` 保存几何矩形，两份数据分离 |
| 5 | 重排文本与 PDF 原版批注互不相通（Readwise 官方缺陷） | Gather 不做割裂的两套高亮：Markdown/摘要/速览视图若引用正文，也统一引用同一 `annotationId` |
| 6 | 扫描件无文本层却静默无结果、加密件直接报"文件损坏" | 统计每页字符密度识别扫描件给出明确提示；捕获 pdf.js `PasswordException` 弹密码输入框（仅内存持有），绝不走 xref 修复 |
| 7 | 用户用外部编辑器改了 PDF 页序或内容，旧批注错位（Zotero 官方 FAQ 警告） | 同时存文件 SHA-256 与页内容指纹（该页文本归一化哈希）；文件哈希变化时触发 TextQuote 重定位打分，低置信度进"待确认批注"列表保留原文快照，不硬画错位框 |
| 8 | 关标签/切后台丢阅读位置、文件改名后打不开（小绿鲸日志/评论实证） | 阅读状态同时存"页索引 + 页内 scrollTop 比例 + 缩放"，500ms 防抖 + `visibilitychange`/关标签立即 flush；文件名只做显示缓存，定位靠 `digest` 与文献 ID |
| 9 | 笔记回跳靠模板文字匹配而失效、源批注删除后死链（Zotero 模板坑、小绿鲸断链修复史） | 深链写死 `https://gather.internal/paper/<id>?page=<p>&ann=<annId>`，由应用拦截解析，与模板文字解耦；批注软删不物理删，笔记永远能打开对应页并展示快照 |
| 10 | 批注直接写回 PDF，云同步或多窗口互相覆盖（小绿鲸 FAQ、Zotero 设计） | 批注只写 SQLite（单写者事务 + `version` 乐观锁 + `library:changed` 广播同步各窗口）；导出带批注 PDF 只写新副本 |
| 11 | 把库目录放进网盘同步导致 SQLite 损坏（Zotero 专文警告） | 默认库放 `%APPDATA%\Gather\library`；设置里自选目录时检测路径是否包含 `OneDrive`、`Dropbox`、`百度网盘` 等并弹出警告；备份走 SQLite `backup`/checkpoint 而非裸拷 `.sqlite` |
| 12 | 中文输入法候选词 `1`、`2`、`H` 误触发工具切换；`Ctrl+Shift+T` 与重开标签撞车（Zotero Z7 真实崩溃与 Z11 键位冲突史） | 所有单键快捷键检查 `!e.isComposing && e.keyCode !== 229 && e.key !== 'Process' && !isEditableTarget(e.target)`；快捷键表全局唯一注册，启动时断言无重复绑定 |
| 13 | 锁定批注工具误伤正文选择、选词即自动加下划线、画笔一次就取消（小绿鲸评论） | 指针工具与批注工具有明确光标样式和模式角标；划词只出气泡不自动写批注；`Esc` 一键回指针；锁定模式需在工具栏显式点亮并显示状态 |
| 14 | 合并重复文献/批量改标签后无法撤销、吞掉附件或 Word 引文 | 合并与批量编辑全部在 SQLite 事务内执行，写 `change_log` 支持 `Ctrl+Z` 撤销；保留 `merged_into` 旧 ID 重定向表，所有查询与深链解析自动跟随重定向 |
| 15 | 启动白屏、弹窗轰炸、配额扣费黑箱（小绿鲸高频投诉） | 首页不等网络请求，本地 SQLite 直出 <500ms；零广告零更新弹窗（更新只在设置页手动检查）；AI/翻译只走用户自己配置的 Key 或免费通道，每次请求前展示用量估算，失败不产生费用 |

## 6. 参考来源

### 小绿鲸
- [官网首页](https://www.xljsci.com/)
- [官方 FAQ](https://www.xljsci.com/faq)
- [官方版本更新日志](https://www.xljsci.com/version)
- [会员价格与配额](https://www.xljsci.com/vip)
- [服务等级协议 SLA](https://www.xljsci.com/sla)
- [用户协议与隐私条款](https://www.xljsci.com/agreement)
- [官方博客：双栏全文翻译问题说明](https://www.xljsci.com/blog/269.html)
- [App Store 用户评价](https://apps.apple.com/cn/app/id6450911529?see-all=reviews)
- [知乎讨论一](https://www.zhihu.com/question/528304705)
- [知乎讨论二](https://www.zhihu.com/question/476644109)
- [第三方评测转载](https://mbd.baidu.com/newspage/data/dtlandingsuper?from=2001k&nid=dt_3589137027046345430)
- [黑猫投诉个案](https://tousu.sina.cn/complaint/view/17378012205/)

### Zotero 官方文档与博客
- [Zotero 11 发布说明](https://www.zotero.org/blog/zotero-11/)
- [官方更新日志](https://www.zotero.org/support/changelog)
- [Zotero 10 发布说明](https://www.zotero.org/blog/zotero-10/)
- [Zotero 10.0 详细变更](https://www.zotero.org/support/10.0_changelog)
- [Zotero 9.0 变更记录](https://www.zotero.org/support/9.0_changelog)
- [Zotero 8 发布说明](https://www.zotero.org/blog/zotero-8/)
- [Zotero 7 变更记录](https://www.zotero.org/support/7.0_changelog)
- [键盘快捷键文档](https://www.zotero.org/support/kb/keyboard_shortcuts)
- [集合与标签](https://www.zotero.org/support/collections_and_tags)
- [搜索语法与全文索引](https://www.zotero.org/support/searching)
- [重复条目检测与合并](https://www.zotero.org/support/duplicate_detection)
- [条目类型与字段](https://www.zotero.org/support/kb/item_types_and_fields)
- [内置 PDF 阅读器](https://www.zotero.org/support/pdf_reader)
- [笔记功能](https://www.zotero.org/support/notes)
- [笔记模板](https://www.zotero.org/support/note_templates)
- [数据库存储批注说明](https://www.zotero.org/support/kb/annotations_in_database)
- [添加文献方式](https://www.zotero.org/support/adding_items_to_zotero)
- [从 PDF 提取题录](https://www.zotero.org/support/retrieve_pdf_metadata)
- [文件自动重命名](https://www.zotero.org/support/file_renaming)
- [书目与引用导出](https://www.zotero.org/support/creating_bibliographies)
- [CSL 引用样式](https://www.zotero.org/support/styles)
- [数据同步](https://www.zotero.org/support/sync)
- [同步偏好设置](https://www.zotero.org/support/preferences/sync)
- [Zotero 数据目录结构](https://www.zotero.org/support/zotero_data)
- [为什么不能把数据库放在网盘同步目录](https://www.zotero.org/support/kb/data_directory_in_cloud_storage_folder)

### Zotero 官方源码（仅阅读其交互与状态管理思想，未复制代码）
- [reader.js 阅读状态读写与防抖](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/reader.js)
- [zotero/reader defines.js](https://github.com/zotero/reader/blob/master/src/common/defines.js)
- [zotero/reader reader.js](https://github.com/zotero/reader/blob/master/src/common/reader.js)
- [mergeItems.mjs 合并事务与 ID 重定向](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/mergeItems.mjs)
- [zoteroPane.xhtml 三栏布局](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/zoteroPane.xhtml)
- [reader.ftl 阅读器文案与快捷键](https://github.com/zotero/zotero/blob/main/chrome/locale/en-US/zotero/reader.ftl)

### ReadCube Papers / Readwise Reader
- [ReadCube 定价](https://about.readcube.com/pricing/)
- [ReadCube 2026 功能回顾](https://about.readcube.com/2026-readcube-wrapped/)
- [ReadCube iOS 评分](https://apps.apple.com/cn/app/readcube/id864042981)
- [Readwise Reader FAQ: PDF](https://docs.readwise.io/reader/docs/faqs/pdfs)
- [Readwise Reader FAQ: Highlights, Tags, Notes](https://docs.readwise.io/reader/docs/faqs/highlights-tags-notes)
- [Readwise Reader FAQ: Exporting](https://docs.readwise.io/reader/docs/faqs/exporting)
- [Readwise Reader Action Tags](https://docs.readwise.io/reader/docs/faqs/action-tags)
- [Readwise Ghostreader](https://docs.readwise.io/reader/docs/faqs/ghostreader)
- [Readwise 定价](https://readwise.io/pricing)
