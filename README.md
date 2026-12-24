<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/showcase/banner-dark.svg">
  <img src="docs/images/showcase/banner.svg" alt="Gather — 本地优先的文献阅读与管理工作台" width="100%">
</picture>

# Gather

**把文献库、PDF 阅读、批注笔记、翻译与 AI 伴读放在同一张桌面上，数据留在你自己的磁盘里。**

[![CI](https://github.com/hhxpoint/gather/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/hhxpoint/gather/actions/workflows/ci.yml)
[![Deploy website](https://github.com/hhxpoint/gather/actions/workflows/pages.yml/badge.svg?branch=main)](https://github.com/hhxpoint/gather/actions/workflows/pages.yml)

[项目主页](https://hhxpoint.github.io/gather/) · [下载 v0.3.2 安装包](#下载与校验) · [从源码构建](#从源码构建与运行) · [上手文档](docs/QUICKSTART.md) · [工程记录](docs/DEBUG_LOG.md)

</div>

Gather 是一个本地优先的文献阅读与管理工作台：用 SQLite（WAL + FTS5）管理文献库与元数据，用流式协议驱动高保真 PDF 阅读器，把七色批注、双链 Markdown 笔记、术语表翻译和可自带 Key 的 AI 伴读串成一条闭环。它不要求注册账号，不默认上传你的论文，原始 PDF 字节永远不会被改写。

---

## 版本与发布状态

先把版本说清楚，避免下载错：

| 版本 | 在哪里拿 | 包含什么 | 状态 |
| --- | --- | --- | --- |
| **v0.3.5**（当前公开安装包） | [GitHub Releases](https://github.com/hhxpoint/gather/releases/tag/v0.3.5) · [下载与校验](#下载与校验) · 源码 tag [`v0.3.5`](https://github.com/hhxpoint/gather/tree/v0.3.5) | 在 v0.3.4（分栏比例拖拽 + 触摸板捏合平滑缩放）之上修复窄分栏下主工具栏按钮溢出到右栏下方被分隔条遮挡的问题（工具栏可横向滚动、按钮不压缩） | 已发布 Windows NSIS / 便携版与 Linux AppImage / deb；**未签名、无自动更新** |
| **v0.3.4 / v0.3.3 / v0.3.2 / v0.3.1 / v0.3.0 / v0.1.0**（历史版本） | tag [`v0.3.4`](https://github.com/hhxpoint/gather/tree/v0.3.4) · [`v0.3.3`](https://github.com/hhxpoint/gather/tree/v0.3.3) · [`v0.3.2`](https://github.com/hhxpoint/gather/tree/v0.3.2) · [`v0.3.1`](https://github.com/hhxpoint/gather/tree/v0.3.1) · [`v0.3.0`](https://github.com/hhxpoint/gather/tree/v0.3.0)（`39bceab`）· [v0.1.0 Releases](https://github.com/hhxpoint/gather/releases/tag/v0.1.0) | `v0.3.4` 加入分栏比例拖拽与触摸板捏合缩放；`v0.3.3` 加入全文对照翻译一键入口；`v0.3.2` 加入分屏对照翻译与参考文献入库下载；`v0.3.1` 是首个完整文献工作台公开安装包 | 保留备查；新用户直接下 v0.3.5 |

本页 0.3.x 界面图均为 **真实运行截图**（3200×2000 PNG，非设计稿，摄于 v0.3.1 发布前的 Windows 构建；v0.3.5 在文献阅读主流程上与上述截图一致），拍摄于隔离文献库 `D:\GatherShowcase\userdata`，库内是 12 篇公开 arXiv 论文（Attention Is All You Need、BERT、LoRA、GPT-3、RAG、DDPM、ViT、CLIP、CoT、DPO、LLaMA 等），不含任何私有文稿。文末另有 4 张标明摄于 0.1.0 的写作底座截图。

---

## 目录

- [亮点速览](#亮点速览)
- [文库与检索引用](#文库与检索引用)
- [PDF 阅读与批注](#pdf-阅读与批注)
- [笔记翻译与 AI 伴读](#笔记翻译与-ai-伴读)
- [纸张主题与深色模式](#纸张主题与深色模式)
- [效率工具与快捷键](#效率工具与快捷键)
- [写作与文件安全底座](#写作与文件安全底座)
- [实测验证与边界](#实测验证与边界)
- [下载与校验](#下载与校验)
- [从源码构建与运行](#从源码构建与运行)
- [技术架构与目录](#技术架构与目录)
- [安全与隐私](#安全与隐私)
- [路线图](#路线图)
- [License](#license)

## 亮点速览

- **文献库内核**：`node:sqlite` + WAL + 乐观锁版本冲突检测 + FTS5（中文 trigram）全文/笔记/标签索引；软删除回收站、批处理撤销、0.2 JSON 存储自动迁移并备份。
- **流式 PDF 阅读**：自定义 `gather-pdf://` 协议按 HTTP Range 分段读取字节，原始 PDF 不过 IPC；`pdfjs-dist 5.4.530` 共享 worker + 并发 ≤2 渲染队列 + 离屏位图回收 + 隐藏标签 60 秒释放；损坏 xref 走「结构急救」缓存副本。
- **批注与结构解析**：高亮/下划线/删除线/便签/区域框选七色任选，跨页选区按页成组可整组撤销；行矩形防跨栏合并；纯 TS 几何解析重建双栏阅读顺序、章节、图表标题与参考文献。
- **笔记能跳回原文句子**：CodeMirror 6 Markdown 笔记支持 `[[双链]]` 与 `gather.internal/paper/...` 深链；点「回跳原文」会翻到对应页并描出引用句的脉冲高亮框，深链只在应用内解析、绝不逃逸到外部浏览器。
- **翻译与 AI 都讲边界**：划词/小节翻译支持术语表与保留原词；AI 面板未配 Key 时提供明确标注「非大模型生成」的本地规则速览，配置 BYOK（7 种预设）或本地 Ollama 后可流式问答，Key 经系统 `safeStorage` 加密。
- **分栏比例与触摸板缩放（v0.3.4）**：左右分屏（含全文对照）中间的分隔条可自由左右拖动，双击恢复等宽并自动记忆比例；阅读 PDF 时触摸板双指捏合（或 Ctrl+滚轮）以光标为中心连续平滑缩放，放大后可横向滚动查看，同步缩放开启时左右两栏同步且无递归。
- **全文对照翻译（v0.3.2 起，v0.3.3 起一键直达）**：阅读器工具栏点「全文对照翻译」（或右侧「翻译」面板顶部「开启全文对照翻译」），自动左右分屏、左原文右译文、同步滚动并开始逐页翻译；右栏「对照翻译」按钮（v0.3.3 起改为带文字的按钮）也可单独开关，页面与图表一比一不动，只把标题、正文、图题按原位置换成中文；公式、表格、参考文献、页眉页脚与作者邮箱保持原样。可见页先译、空闲时把全文翻完进 SQLite 缓存，失败块保留原文并可一键重试，瞬时网络错误自动退避重试。
- **参考文献「入库」真的把 PDF 带回来（v0.3.2 起）**：按 DOI / arXiv / 标题核对库里是否已有，检索元数据时用标题相似度 + 年份挑真正被引的那篇，再按「候选直链 → arXiv 镜像 → OpenAlex → Semantic Scholar」顺序找开放获取 PDF，逐源校验 `%PDF-` 文件头后落库；全部失败会逐源说明原因并保留为「无 PDF」条目，之后可在文库或阅读器里一键补下 / 关联本地文件。大文件按「连续 60 秒无数据」判停而不是掐总时长，带下载进度。
- **多窗口像浏览器一样顺手**：`Ctrl+N`、再次双击 exe 都新开独立窗口共享同一文献库；关闭主窗口驻留托盘；标签可向右分屏双论文对照，同步滚动/缩放可独立开关。

![Gather 0.3.0 PDF 阅读器主界面：左侧智能目录、中央 Figure 1 区域批注与正文高亮、右侧按页分组的批注列表](docs/images/showcase/reader-hero.png)

<sub>主界面实拍：第 3 页左栏智能目录（原生与解析目录可切换）、中央 Transformer Figure 1 区域虚线框与正文高亮、右栏按页分组的引文与中文批注。阅读器提供连续/单页/双页三种版式，0.5–4× 缩放与适宽，位置按论文记忆。</sub>

## 文库与检索引用

| 三栏文库与集合标签 | 全文检索直达页码 |
| --- | --- |
| <img src="docs/images/showcase/library-overview.png" alt="三栏文库：左侧智能视图/集合树/标签云，中间文献表格，右侧元数据与摘要详情栏" width="100%"> | <img src="docs/images/showcase/library-fulltext.png" alt="全文检索 attention：10 篇命中文献各自显示 P.页码 与黄色高亮命中上下文摘要" width="100%"> |
| 左侧智能视图（全部/星标/未读/最近/未分类/回收站）+ 层级集合树 + 标签云；中间列表带星标、彩色标签点、阅读状态；右侧详情栏展示 DOI/arXiv 链接、作者、卷期页、引用键与可折叠摘要。 | 全文检索 `attention` 命中 10 篇，每条结果在标题下方独立显示 `P.2`、`P.5` 等命中页码与高亮上下文摘要，点结果即可直接定位到对应页。 |
| 标签筛选与详情联动 | 国标引用与多格式导出 |
| <img src="docs/images/showcase/library-tagfilter.png" alt="点击标签自注意力后筛选出 3 篇文献，右栏显示 LoRA 的标签、GB/T 7714 引用与导出按钮" width="100%"> | <img src="docs/images/showcase/library-citation.png" alt="右栏引用与导出面板：GB/T 7714-2015 顺序编码格式预览，复制引用/复制文内、导出 BibTeX/RIS/CSL" width="100%"> |
| 标签支持筛选与多标签组合，底部状态栏显示「共 3 篇 · 标签筛选 1 个（或）」；集合树支持拖拽归类；列表提供紧凑 32px 与舒适行高，全文命中时自动展开摘要行。 | 内置 **GB/T 7714-2015（顺序编码）**、**APA 7**、**IEEE**；一键复制书目引用（`Ctrl+Shift+C`）或文内引用（`Ctrl+Shift+A`），批量导入/导出 **BibTeX / RIS / CSL JSON**。 |

**导入与元数据**：支持拖入 PDF、文件/文件夹导入、DOI/arXiv/标题检索入库（可勾选自动下载开放获取 PDF）、BibTeX/RIS/CSL 导入，以及 `Gather.exe a.pdf` 命令行直接导入。元数据补全走 Crossref / arXiv / Semantic Scholar / OpenAlex，手动编辑过的字段不会被自动覆盖，可去重（按内容指纹 SHA-256、DOI 等维度查重与合并）。联网元数据补全与 OA 下载已落盘，长时联网稳定性未做压测，见[实测验证与边界](#实测验证与边界)。

## PDF 阅读与批注

| 划词气泡与七色批注 | 页内跨页查找 |
| --- | --- |
| <img src="docs/images/showcase/reader-bubble.png" alt="选中三行英文弹出批注气泡：七色色板、高亮/下划线/删除线/便签/区域图标、批注输入框与加入笔记/复制引用/翻译/解释按钮，下方保留蓝色原生选区" width="100%"> | <img src="docs/images/showcase/reader-find.png" alt="页内查找 multi-head attention 显示 4/8，页面图表与标题中的命中项高亮显示" width="100%"> |
| 划词即弹气泡：七色色板（`#E0B44C` `#D47968` `#97B069` `#6CA3C4` `#A493C4` `#2B5C4F` `#8A857C`）、五种批注类型、`Ctrl+Enter` 快捷高亮；也可直接 `Alt+1` 高亮、`Alt+2` 下划线、`Alt+3` 便签、`Alt+4` 框选区域并自动提取框内文字。 | `Ctrl+F` 跨页查找，实时显示 `当前序号/总数`（图中 `multi-head attention` 共 8 处命中，当前第 4 处），`Enter` / `Shift+Enter` 前后跳转，命中词在正文与图内文字层同步高亮。 |
| 图表标题导航 | 参考文献解析与查库 |
| <img src="docs/images/showcase/reader-figures.png" alt="左栏图表标签列出 Figure 1/2 与 Table 1–4 的精简标题和页码，中央为 Table 2 区域框与高亮句" width="100%"> | <img src="docs/images/showcase/reader-refs.png" alt="BERT 论文左栏参考文献列表中 Attention is all you need 显示编号 46 与已在库中标记" width="100%"> |
| 左栏「图表」列出全部识别出的 Figure / Table 标题摘要与页码（`P.3`、`P.8`…），一键跳页；点击图表旁引用或批注列表项同样直达页码。 | 左栏「文献」切分参考文献、提取 DOI / arXiv / 年份；「入库」自动查元数据导入文库，「查库」检索本地库并标出 **已在库中**（图中 `[46]` 已匹配库内 Attention）。 |
| 懒渲染页面缩略图 | 向右分屏对照阅读 |
| <img src="docs/images/showcase/reader-thumbs.png" alt="左栏页面缩略图渲染第 1、2、3 页，第 3 页高亮选中，右侧批注栏同步显示当前页分组" width="100%"> | <img src="docs/images/showcase/reader-split.png" alt="左右分屏：左侧 Attention Is All You Need 第 3 页，右侧 BERT 第 1 页，顶部有同步滚动/同步缩放开关" width="100%"> |
| 缩略图按 `IntersectionObserver` 懒加载并走统一渲染队列，当前页蓝框标记；`[` 与 `]` 分别开关左右侧栏，右缘竖排图标栏随时切回批注/笔记/翻译/AI。 | 文库选中条目按 `Ctrl+Enter`、右键「向右分屏对照阅读」或阅读中打开第二篇即可分屏；顶部可独立开关「同步滚动」「同步缩放」，两篇论文并排做方法对照。 |

阅读器底座细节：

- **渲染与内存**：canvas 按 DPR 缩放渲染（修复了早期双重乘 `dpr` 的问题）；并发上限 2 的优先级渲染队列支持取消与重跑，远页 canvas 位图主动回收，隐藏标签 60 秒后释放资源。
- **选区与行矩形**：跨页拖选按页拆成多组批注，整组一次撤销；行矩形只在垂直重叠 >50% 且水平间距 ≤1.2× 行高时合并，避免双栏论文把左栏末尾与右栏开头连成一条。
- **链接与密码/急救**：PDF 内链与外链分开处理，外链只放行 `http/https`；加密 PDF 弹出密码输入；xref 损坏的 PDF 自动重建结构生成缓存副本打开，原文件永不改动（重建逻辑有 3 条单测覆盖）。

## 笔记翻译与 AI 伴读

| CodeMirror 双链笔记 | 深链回跳与描框定位 |
| --- | --- |
| <img src="docs/images/showcase/reader-notes.png" alt="右栏笔记面板预览精读笔记：一句话核心、方法拆解列表、代码样式 chip 与回跳原文链接，左侧 PDF 为摘要高亮" width="100%"> | <img src="docs/images/showcase/reader-backlink.png" alt="点击笔记中的回跳原文 P.8 后跳到 Table 2 所在页，三个绿色脉冲描边框精准框住对应的黄色高亮句" width="100%"> |
| 每篇文献配独立 Markdown 笔记（也支持文库级笔记），CodeMirror 6 源码 + 预览切换，支持 `[[双链]]`、`gather.internal` 深链、乐观锁版本控制与 800ms 防抖保存；外部修改冲突会弹横幅由你决定，不静默覆盖。 | 批注点「加入笔记」会把引文、你的评论和 `[回跳原文 · P.页码]` 链接一起写入笔记。点击链接（即使就是当前这篇论文）也会调用统一 `focus` 通道翻页，并用描边框标出原句（图中 `pulse` 动效在静态图里定格在可见帧）。 |
| 划词与小节翻译（术语表驱动） | AI 伴读面板（图示为本地规则速览） |
| <img src="docs/images/showcase/reader-translate.png" alt="翻译面板显示划词英文原文与 Edge 引擎中文译文，标注引擎 edge 缓存与术语命中，下方为本页小节翻译列表" width="100%"> | <img src="docs/images/showcase/reader-ai.png" alt="AI 面板未配置 Key 时显示未配置 AI 服务以下为本地规则速览非大模型生成提示，下方按研究背景与核心贡献列出带 P.页码 的原文摘录" width="100%"> |
| 选中文字按 `T` 或点气泡「翻译」即可划词翻译；下方「本页小节翻译」按解析出的章节逐段点「译」。图中引擎为 **Edge**，结果命中缓存（`引擎：edge 缓存`），并应用了术语 `attention mechanism → 注意力机制`；可设置保留原词（如 `Transformer BERT BLEU` 不翻）。引擎可选 `auto / edge / mymemory / openai`。 | **如实说明**：左图未配置任何大模型 Key，面板顶部明确提示「未配置 AI 服务，以下为本地规则速览（非大模型生成）」，按「研究背景与问题 / 核心贡献」抽取原文句子并标注 `P.页码`。配置 API Key 或本地 Ollama 后才开启真正的模型流式问答；模型引用以 `[p.X]` 标页码、可点击跳页，选文后点气泡「解释」会带选文进入 AI 面板。 |

AI 设置与 Key 保护：设置页内置 **DeepSeek、OpenAI、SiliconFlow、Moonshot、OpenRouter、Ollama、自定义** 7 种预设，可改 Base URL 与模型名（如 `deepseek-chat`）。API Key 不落明文配置，经 Electron `safeStorage` 用系统凭据（Windows DPAPI / Linux 密钥环）加密存储；不配置时不会向任何模型端点发送请求。

## 纸张主题与深色模式

纸张主题独立于界面深浅色，针对 PDF 的 canvas 像素分别调校滤镜，保证纸色差异明显、黑字锐利、彩色批注不被染色：

| 暖黄纸 | 羊皮纸 | 夜间纸 + 深色界面 |
| --- | --- | --- |
| <img src="docs/images/showcase/reader-sepia.png" alt="暖黄纸张主题：浅奶油色纸面配黑色正文与批注高亮" width="100%"> | <img src="docs/images/showcase/reader-parchment.png" alt="羊皮纸主题：暖米色纸面配 Figure 1 区域框与 Encoder 高亮" width="100%"> | <img src="docs/images/showcase/dark-reader.png" alt="深色界面加夜间纸张：深墨底色、反相后保留色相的图表与高亮、右侧批注栏" width="100%"> |
| 暖黄 `#f7ecd5` + 轻度 sepia，适合白天长读 | 羊皮纸 `#f0e0c0` + 更深 sepia，纸感更厚 | `invert(0.9) hue-rotate(180deg)` 反相纸面同时保住高亮与插图色相 |

## 效率工具与快捷键

| 查重与合并 | Ctrl+K 快速打开与命令面板 |
| --- | --- |
| <img src="docs/images/showcase/modal-duplicates.png" alt="查重与合并弹窗按相同 DOI 与相似标题分组列出候选条目，提供合并到所选条目按钮" width="100%"> | <img src="docs/images/showcase/modal-quickopen.png" alt="Ctrl+K 面板输入 attention 实时匹配 Attention Is All You Need 并列出相关命令" width="100%"> |
| 按内容指纹、相同 DOI、相似标题多维度分组候选，对比后选择保留主条目执行合并（合并会处理深链与标签关联）。 | `Ctrl+K` 输入论文标题/作者秒开，或切到命令执行常用操作；`Esc` 逐层关闭菜单、弹窗与气泡。 |
| 设置页（外观 · 翻译 · AI） | 快捷键速查（按 ? 呼出） |
| <img src="docs/images/showcase/settings-view.png" alt="设置页包含外观主题与默认引用样式、Edge 翻译与三条术语和保留原词、AI 伴读 DeepSeek 预设与模型名" width="100%"> | <img src="docs/images/showcase/modal-help.png" alt="快捷键速查弹窗双栏列出窗口标签、阅读器、文献库等分组快捷键，背景为文库" width="100%"> |
| 集中管理主题、列表密度、默认引用样式、翻译引擎/术语表/保留原词与 AI 服务配置；也可由文献详情栏单独覆盖引用样式。 | 所有快捷键集中在 `apps/desktop/src/shared/shortcuts.ts` 注册：自动检测冲突、拒绝 `Ctrl+Space`（避免抢输入法）、尊重输入法组合态（`isComposing`/`keyCode 229`），输入框内保护原生文本撤销。 |

多窗口与标签速查（全部来自 `SHORTCUT_DEFS` 真实注册表）：

| 操作 | 快捷键 | 操作 | 快捷键 |
| --- | --- | --- | --- |
| 新建独立窗口（共享同一文献库） | `Ctrl+N` / `Ctrl+Shift+N` | 新建文库标签 / 关闭 / 重开 | `Ctrl+T` / `Ctrl+W` / `Ctrl+Shift+T` |
| 切换标签 | `Ctrl+Tab` / `Ctrl+Shift+Tab` | 快速打开论文 / 命令面板 | `Ctrl+K` |
| 聚焦文库搜索 | `Ctrl+Shift+F` | 文献库内快速筛选 | `Ctrl+F` |
| 空格快览文献 | `Space` | 当前标签打开 / 新窗口打开 | `Enter` / `Shift+Enter` |
| 向右分屏对照 | `Ctrl+Enter` | 移入回收站（可撤销） | `Delete` |
| 撤销文献库操作 | `Ctrl+Z` | 高亮 / 下划线 / 便签 / 区域 | `Alt+1` / `Alt+2` / `Alt+3` / `Alt+4` |
| 划词翻译 | `T` | 开关左右侧栏 | `[` / `]` |
| 复制书目引用 / 文内引用 | `Ctrl+Shift+C` / `Ctrl+Shift+A` | 设置 / 快捷键速查 | `Ctrl+,` / `?` |

再次双击桌面 exe 会通过单实例锁的 `second-instance` 事件新开一个独立窗口，而不是把已有窗口切到前台；主窗口关闭时驻留系统托盘，托盘菜单「完全退出」才真正结束后端进程。多窗口并发编辑同一字段靠 SQLite WAL 与乐观锁版本号兜底；并发冲突 UI 与多窗口长时共存仍在走查矩阵中。

## 写作与文件安全底座

0.3.0 的文献笔记不是私有富文本格式，底层就是 0.1 打磨过的 Markdown 文件安全机制。下面 4 张截图**摄于 0.1.0 Windows 构建**（非 0.3.0 界面重拍），对应能力仍保留在 `@gather/editor`、`@gather/core` 与桌面写作视图中：

| Markdown 源码即真相（0.1.0 实拍） | 强杀进程后的恢复快照（0.1.0 实拍） |
| --- | --- |
| <img src="docs/images/gather-editor.png" alt="0.1.0 Markdown 编辑器实拍：标题、引用、列表与代码块装饰层预览" width="100%"> | <img src="docs/images/gather-recovery.png" alt="0.1.0 崩溃恢复快照横幅实拍" width="100%"> |
| CodeMirror 6 直接编辑 Markdown 字符串，实时预览只是装饰层，不产生第二份文档模型；LF/CRLF/BOM 可字节保真。 | 停止输入约 2.2 秒或持续编辑 15 秒原子写入恢复快照（最多 20 份）；强杀后重启显示恢复横幅，恢复后仍需主动保存。 |
| 外部修改拒绝静默覆盖（0.1.0 实拍） | 真实导出 A4 PDF 回读（0.1.0 实拍） |
| <img src="docs/images/gather-external-change.png" alt="0.1.0 外部修改冲突横幅实拍" width="100%"> | <img src="docs/images/gather-pdf-export.png" alt="0.1.0 导出的 A4 PDF 经 pdfjs 渲染回读实拍" width="100%"> |
| 保存前比对 SHA-256 与字节数、临时文件 `fsync` + `rename`，外部改过文件时拒绝覆盖，由你选择载入磁盘或另存为。 | 写作视图支持 A4 PDF 与含本地图片的独立 HTML 导出，目录外图片/SVG 拒绝内嵌，远程图片不自动请求。 |

## 实测验证与边界

这里只写**实际跑过并核对过**的结果，不把「代码已写」等同于「全场景已验证」。最近一次本地完整复核环境：Windows x64，Node `v24.24.0`。

| 项目 | 结果 | 证据 / 说明 |
| --- | --- | --- |
| TypeScript 类型检查 | **通过（0 错误）** | `npm run typecheck` 依次检查 `core`、`paper-core`、`editor`、`desktop`、`cli` 共 5 个 tsconfig |
| 单元测试 | **27 个测试文件全部通过；252 通过 + 2 跳过（共 254 项）** | `npm test`（Vitest）；2 个跳过为 POSIX 只读目录测试在 Windows 上按预期跳过 |
| GitHub Actions CI | **Ubuntu + Windows 双平台矩阵** | [`ci.yml`](https://github.com/hhxpoint/gather/actions/workflows/ci.yml)：Node 24，`npm ci` → `typecheck` → `test` → `build` → `cli doctor --json`（`ELECTRON_SKIP_BINARY_DOWNLOAD=1`），最新结果见 Actions 运行记录 |
| 真实 PDF E2E 与截图验收 | **已通过** | Playwright `_electron` 驱动真实 `Attention Is All You Need.pdf` 与 BERT 等 12 篇 arXiv PDF：导入 → 阅读 → 选区气泡 → 批注落库 → 跨页查找 → 笔记写入 → 深链回跳描框，全程 `--gather-user-data` 隔离 |
| 划词翻译（Edge 引擎） | **已实测联网跑通** | 返回真实中文译文，右栏显示 `引擎：edge`、缓存命中标记与 `attention mechanism→注意力机制` 术语命中（见 `reader-translate.png`） |
| 参考文献查库（`all-fields`） | **已实测跑通** | 修复 SQL 参数计数后，`查库` 正确把库内已有论文标为 `已在库中`；`all-fields` 有独立 SQLite 集成测试 |
| 页内查找 / 分屏 / 纸张主题 | **已实测跑通** | `multi-head attention` 8 处命中、双论文分屏缩放同步开关、暖黄/羊皮纸/夜间三档纸色均经真实窗口截图核对 |
| 全文对照翻译一键入口（v0.3.3） | **已实测联网跑通** | 真实 Electron E2E：单页阅读 → 点工具栏「全文对照翻译」→ 自动分屏、右栏自动开启、同步滚动勾选，前页译出 ≥8 块中文；右侧「翻译」面板按钮退出后再开启同样成功；右栏内层工具栏精简后「译 x/y」计数不再被挤出；0 页面错误；截图 `docs/images/showcase/fulltext-mirror-entry.png` |
| 分栏拖拽与触摸板捏合缩放（v0.3.4 / v0.3.5） | **已实测跑通** | 真实 Electron E2E：分隔条拖动改比例并持久化、双击恢复等宽；模拟触摸板捏合平滑缩放、解除页宽钳制、光标锚点漂移 < 1px、横向滚动可用；同步缩放无递归；窄栏（主栏 583px）工具栏横向滚动后真实鼠标点击开启/退出均成功；安装版冒烟同步通过 |
| 右栏对照翻译 | **已实测联网跑通** | Playwright 驱动真实 DDPM（25 页）+ CLIP（48 页）arXiv PDF：分屏 → 开启后右栏 123 块全部译出（105 块中文），图表/公式/参考文献原位不动，「6 Conclusion」译文块实测落在解析几何同一位置；同步滚动、关闭恢复原文层、暖黄/夜间底色、0 页面错误；详见 [VERIFICATION](docs/VERIFICATION.md) |
| 参考文献「入库 → 下载 PDF」与「无 PDF」空状态 | **已实测联网跑通** | 元数据条目打开显示空状态且不再出现重载循环（2 秒 0 次 DOM 变更）；一键下载 arXiv 论文 2.2 MB 落库并自动加载；37.4 MB 的 LIBERO 真实全量下载落库（294 s）；从 DDPM 参考文献点「入库」真实检索 + 下载成功（+1 篇） |
| `gather doctor --json` / `new` / `export` | **CLI 已验证** | `doctor` 进双平台 CI；`new`（`wx` 拒绝覆盖）与 `export`（仅 HTML）本地验证 |

**明确未完成、或未做完整验证的边界**：

- **Release 与安装包**：GitHub Releases 当前公开版为 `v0.3.2`（Windows NSIS/便携版、Linux AppImage/deb），上一版 `v0.3.1` 与历史 `v0.1.0` 写作版保留备查。所有安装包均**未做代码签名**，Windows SmartScreen 会提示「未知发布者」；**没有自动更新**，也没有签名证书链与干净 VM 升级/回滚矩阵；Linux 包由 CI 构建上传，尚未在 Linux 桌面实机做 GUI 验收。
- **AI 与联网长测**：AI 流式问答代码与预设已完成，但本轮未对真实付费模型端点做长时间多轮稳定性测试；元数据联网补全与 OA PDF 自动下载同理，受外部服务限流与网络状况影响。未配置 Key 时的本地规则速览是启发式抽取，不是大模型理解。
- **解析深度**：`paper-core` 是几何启发式解析（双栏切分、字号/编号/前缀规则），未接入 GROBID / CERMINE 语义模型；公式、表格单元格与图片内容未结构化。
- **对照翻译与入库下载的边界**：公式、参考文献、页眉页脚、作者与邮箱行不翻译，扫描版 PDF 无文本层时只提示不可用；免 Key 的 Edge 机器翻译在密集数学段落上偶有生硬表述，译文质量由所选引擎决定，配置 OpenAI 兼容引擎后的长文效果未做实测。开放获取下载只走公开来源（arXiv / OpenAlex / Semantic Scholar 指向的副本），需订阅的出版方页面不会绕过权限；「系统代理感知」下载分支只在系统设置了代理时启用，本机未在真实代理环境做长测。
- **未走完的长时矩阵**：Windows 微软拼音 / 搜狗与 Linux Fcitx5 / IBus 的 IME 丢字/候选框长测、Linux 图形会话（X11/Wayland）实机验收、200% 缩放与屏幕阅读器矩阵、500 页以上 PDF 数小时内存曲线、密码 PDF 与急救 PDF 的完整 UI 走查、多窗口同时改同一字段的冲突 UI 走查。
- **其他未实现项**：RAG 检索增强问答、AI 逐块 diff 改稿审阅、DOCX 导出、CLI 的 PDF 导出、全局 npm 安装包均未实现。

## 下载与校验

下面是 **v0.3.5** 公开安装包，包含本文展示的文献库、PDF 阅读、批注笔记、全文对照翻译一键入口、可拉伸分栏与触摸板捏合缩放、参考文献入库下载与 AI 伴读全部能力。历史 `v0.3.4`、`v0.3.3`、`v0.3.2`、`v0.3.1`、`v0.1.0` 仍在各自的 [Release 页面](https://github.com/hhxpoint/gather/releases) 备查。二进制只放在 GitHub Releases，不进入 Pages 或 npm。

GitHub [v0.3.5 正式版页面](https://github.com/hhxpoint/gather/releases/tag/v0.3.5) · 官方清单 [`SHA256SUMS.txt`](https://github.com/hhxpoint/gather/releases/download/v0.3.5/SHA256SUMS.txt)。下列大小与 SHA-256 已与 Release 资产 API 的 `size`/`digest` 及 `SHA256SUMS.txt` 交叉核对一致（构建自 tag `v0.3.5`，提交 `0187da9`）。

| 平台 | 文件 | 大小 | 说明 |
| --- | --- | --- | --- |
| Windows x64 | [Gather-Setup-0.3.5.exe](https://github.com/hhxpoint/gather/releases/download/v0.3.5/Gather-Setup-0.3.5.exe) | 124,162,385 B（约 118.4 MiB） | NSIS 安装版（推荐），可选安装目录，创建开始菜单/桌面快捷方式 |
| Windows x64 | [Gather-Portable-0.3.5.exe](https://github.com/hhxpoint/gather/releases/download/v0.3.5/Gather-Portable-0.3.5.exe) | 110,415,274 B（约 105.3 MiB） | 便携版，单文件直接运行 |
| Linux x86_64 | [Gather-0.3.5-linux-x86_64.AppImage](https://github.com/hhxpoint/gather/releases/download/v0.3.5/Gather-0.3.5-linux-x86_64.AppImage) | 148,923,066 B（约 142.0 MiB） | AppImage；需先 `chmod +x`；图形会话未实测 |
| Linux amd64 | [Gather-0.3.5-linux-amd64.deb](https://github.com/hhxpoint/gather/releases/download/v0.3.5/Gather-0.3.5-linux-amd64.deb) | 115,485,952 B（约 110.1 MiB） | Debian/Ubuntu 包；图形会话未实测 |
| 全部 | [SHA256SUMS.txt](https://github.com/hhxpoint/gather/releases/download/v0.3.5/SHA256SUMS.txt) | 377 B | 四个安装包的 SHA-256 官方清单 |

| 文件 | SHA-256 |
| --- | --- |
| `Gather-Setup-0.3.5.exe` | `bbb91c3b881ac5c9c365d86e1204dd5f38c63960cafd446673f12bd8214ffbe7` |
| `Gather-Portable-0.3.5.exe` | `cea3f0e3af2fdc2824cfb035490eff9d8cb240df63ddb189475fd37fa3ae59d6` |
| `Gather-0.3.5-linux-x86_64.AppImage` | `37ca924dc9337bb84792e2f211e52e9ec4abdb7c7b9f837371f961d6f39ff9ab` |
| `Gather-0.3.5-linux-amd64.deb` | `e24e4d4931764dfb0dc8b91d28e225d2fd38cc6845cc6c9a337977712f4d871c` |

本机已从该 Release 实下全部四个安装包并通过 SHA-256 三方核验；Gather-Setup-0.3.5.exe 已在本机覆盖安装（版本 0.3.5），安装版隔离冒烟通过：工具栏「全文对照翻译」一键自动分屏并开启对照与同步滚动，拖拽分隔条改变右栏宽度，捏合缩放页宽真实变大，窄分栏下真实鼠标点击主工具栏按钮可正常退出分屏，页面错误为 0，安装与冒烟前后用户数据目录零改动。
安装包**没有代码签名**：Windows SmartScreen 可能提示「未知发布者」，请确认哈希一致后再选「更多信息 → 仍要运行」。下载后先核对校验值：

```powershell
# Windows PowerShell（把输出与上表或 SHA256SUMS.txt 对比）
Get-FileHash .\Gather-Setup-0.3.2.exe -Algorithm SHA256
```

```bash
# Linux：把 SHA256SUMS.txt 与安装包放在同一目录
sha256sum -c SHA256SUMS.txt
chmod +x Gather-0.3.2-linux-x86_64.AppImage
# 或用 deb：
sudo apt install ./Gather-0.3.2-linux-amd64.deb
```

## 从源码构建与运行

### 1. 环境准备

- **Node.js 24.x**（仓库 `.nvmrc` 为 `24`，CI 也用 24；`engines` 写的 `>=22.13.0` 只是下限，但系统 Node 20 跑不动部分 ESM 依赖链）。
- **npm**（npm workspaces，不需要 pnpm/yarn）；Windows 10/11 或带 GTK3 的 Linux 桌面。
- 首次 `npm ci` 会下载 Electron 38.8.6 二进制；网络受限可配置 npm/Electron 镜像。

### 2. 获取代码与启动

```bash
git clone https://github.com/hhxpoint/gather.git
cd gather

# 推荐：main 最新修复；想要与 v0.3.2 安装包一致的源码可改为 git checkout v0.3.2
git checkout main

npm ci
npm run dev            # electron-vite dev：热更新启动桌面窗口
```

也可以先构建再直接跑产物：

```bash
npm run build -w @gather/desktop
npx electron apps/desktop
```

### 3. 隔离测试数据（强烈建议）

不想碰日常使用的文献库时，给 Electron 传 `--gather-user-data` 指定独立数据目录：

```bash
npx electron apps/desktop --gather-user-data=/path/to/temp-gather-profile
```

默认数据在系统 userData 下（Windows 为 `%APPDATA%\Gather`）：文献数据库是 `library\gather.sqlite`，复制模式管理的 PDF 在 `library\files\`，Markdown 笔记在 `library\notes\`，笔记修改前有备份/版本保护。从 0.2 JSON 存储升级时启动会自动迁移并备份原文件。

### 4. 本地打包 Windows 安装包（NSIS）

Electron 已被 npm hoist 到仓库根目录，`electronDist` 必须写**绝对路径**（且不要在 Linux 交叉打 Windows 包）：

```powershell
cd apps/desktop
npx electron-builder --publish never -c.electronDist="<仓库绝对路径>/node_modules/electron/dist" --win nsis
```

产物在 `apps/desktop/release/Gather-Setup-<版本>.exe`（本地未签名，当前版本 `0.3.5`）。如果想同时打便携版，把 `--win nsis` 改成 `--win nsis portable`；`nsis` 与 `portable` 不要并发跑同一输出目录（容易触发 `app.asar` EBUSY 锁）。完整上手指南见 [docs/QUICKSTART.md 第 9 节](docs/QUICKSTART.md#9-文献工作台v035-与源码构建)。

### 5. 测试与 CLI

```bash
npm run typecheck     # 5 个 tsconfig 的 tsc --noEmit
npm test              # vitest run（27 个文件，246 项测试）
npm run build         # 依次构建 desktop、site、cli
node packages/cli/dist/cli.js doctor --json

# CLI 属于写作工具链（未发布 npm 包）：
node packages/cli/dist/cli.js new notes/today.md          # wx 模式，已存在则拒绝覆盖
node packages/cli/dist/cli.js export notes/today.md --out notes/today.html
```

## 技术架构与目录

分层原则：**PDF 原文件与 Markdown 文件留在磁盘，SQLite 只存索引/元数据/批注/状态；核心逻辑不依赖 Electron；渲染进程没有 Node 权限。**

```text
多窗口 Electron Renderer（React 19，sandbox + contextIsolation，CSP）
  ├─ 文库三栏 / 查重 / 设置          ├─ PDF 阅读器（pdf.js 5.4 共享 worker）
  ├─ 笔记 CodeMirror 6               ├─ 批注 / 翻译 / AI 伴读面板
  └────────────── window.gather（最小 preload contextBridge API）──────────────┘
                                    ▼
Electron Main（单实例锁 + second-instance 新窗口 + 托盘驻留 + safeStorage）
  ├─ gather-pdf:// 协议：HTTP Range 流式读 PDF 字节，损坏 xref 走急救副本
  ├─ @gather/core：SQLite WAL store（乐观锁/回收站/撤销）+ FTS5 + 元数据/翻译/AI 服务 + SSRF 校验
  ├─ @gather/paper-core（Worker 中运行）：双栏几何重建、章节/图表/参考文献解析、xref 急救
  └─ @gather/editor + marked + sanitize-html：Markdown 装饰层、清洗与 A4 PDF/HTML 导出
```

| 目录 | 职责 | 不做什么 |
| --- | --- | --- |
| `packages/core` | SQLite 文献库 store、FTS5 检索、批注/标签/查重、元数据/翻译/AI 客户端、SSRF 防护、Markdown 清洗与文本格式 | 不依赖 React / DOM；不直接开窗口 |
| `packages/paper-core` | 纯 TS 论文几何解析（栏切分、阅读顺序、章节/图表/参考文献、断词修复）与 xref 重建 | 不联网、不调云端解析服务 |
| `packages/editor` | CodeMirror 6 编辑器封装、表格/图片/链接实时预览装饰、编辑命令 | 不直接读写文件、不持有文件路径 |
| `apps/desktop` | Electron main / preload / React renderer：多窗口、托盘、`gather-pdf://`、快捷键注册表、阅读器与文库 UI | 不把 `ipcRenderer` / `fs` 暴露给页面，不加载远程脚本 |
| `packages/cli` | Commander CLI：`doctor` / `new` / `export`（HTML） | 未发布 npm，不伪造 AI/PDF 导出能力 |
| `apps/site` | GitHub Pages 静态项目站（原生 HTML/CSS/JS + 纯代码 SVG） | 无框架运行时、无第三方追踪脚本 |

```text
gather/
├─ apps/
│  ├─ desktop/                 Electron 38 桌面应用（文献库 + 阅读器 + 写作）
│  │  └─ src/{main,preload,renderer,shared}
│  └─ site/                    项目站源码（index.html / styles.css / assets/site.js / build.mjs）
├─ packages/
│  ├─ core/                    SQLite store、检索、联网服务、Markdown 核心
│  ├─ paper-core/              论文几何解析与 PDF 结构急救
│  ├─ editor/                  CodeMirror 6 封装
│  └─ cli/                     gather CLI
├─ docs/
│  ├─ adr/                     21 篇架构决策记录（0001–0013 写作底座，0014–0016 阅读器解析，0017–0021 文献工作台）
│  ├─ images/                  0.1.0 真实截图
│  │  └─ showcase/             本页 0.3.x 高清实拍与深/浅 SVG 横幅
│  ├─ QUICKSTART.md / VERIFICATION.md / DEBUG_LOG.md / PLAYBOOK.md / ROADMAP.md
├─ .github/workflows/          ci.yml（双平台 CI）、pages.yml（项目站部署）、release.yml（仅 v* tag 触发）
└─ package.json                npm workspaces（version 0.3.5）
```

关键取舍记录在 ADR 中：[0001 桌面壳](docs/adr/0001-desktop-shell.md)、[0003 文件安全](docs/adr/0003-file-safety.md)、[0014 PDF 渲染管线](docs/adr/0014-paper-rendering-pipeline.md)、[0015 几何解析](docs/adr/0015-geometric-structure-parsing.md)、[0017 SQLite 内核](docs/adr/0017-sqlite-library-kernel.md)、[0018 多窗口单后端与深链](docs/adr/0018-multi-window-single-backend-deep-links.md)、[0019 阅读器渲染/选区/批注](docs/adr/0019-reader-rendering-selection-annotations.md)、[0020 格式/元数据/翻译/AI](docs/adr/0020-formats-metadata-translation-ai.md)、[0021 设计系统与快捷键](docs/adr/0021-design-system-and-shortcuts.md)。全部 21 篇见 [docs/adr](docs/adr)。

## 安全与隐私

- **默认不上传、无遥测**：没有账号系统、没有分析 SDK、没有远程字体或远程脚本；Markdown 笔记与 PDF 原文件只在本地读写。
- **联网边界显式可见**：只有当你触发对应功能时才会发出网络请求——导入/补全元数据（Crossref、arXiv、Semantic Scholar、OpenAlex）、下载开放获取 PDF、使用联网翻译引擎（Edge / MyMemory / OpenAI 兼容接口）以及调用你配置的云端 AI 端点。配置 Ollama（`http://127.0.0.1:11434` 等本地地址）时模型推理完全在本机进行。
- **密钥与链接安全**：AI Key 用 `safeStorage` 加密；出站请求经 `packages/core/src/services/ssrf.ts` 做协议与内网地址校验（防 SSRF 打本机服务），手动重定向（`redirect: 'manual'`）；外链只放行 `http/https` 并交系统浏览器，`gather.internal` 深链永不作为外部 URL 打开。
- **渲染进程加固**：`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`，生产加载注入 CSP 并拦截新窗口与跨页导航；Markdown 经 `marked` 解析后过 `sanitize-html` 白名单（拒绝 `javascript:` 链接）。
- **数据仍建议你备份**：SQLite 使用 WAL 与事务、软删除与撤销降低误操作风险，但 `%APPDATA%\Gather` 与文献目录仍应纳入你自己的备份或同步策略。发现安全漏洞请走 GitHub Security Advisories 私下报告，不要在公开 Issue 贴可利用细节。

<!-- project-chart:start -->

## Commit History

<a href="assets/commit-history.svg"><img src="assets/commit-history.svg" alt="Cumulative commit history of hhxpoint/gather" width="100%"></a>

<sub>Cumulative commits · generated from git history on 2026-12-02</sub>
<!-- project-chart:end -->

## 路线图

完整阶段与质量门槛见 [docs/ROADMAP.md](docs/ROADMAP.md)（估算顺序，不是日期承诺）：

| 版本 | 目标 | 状态 |
| --- | --- | --- |
| 0.1.0 | 本地 Markdown 写作、文件安全、工作区、搜索、阅读、导出、Windows/Linux 安装包 | 已发布（历史版本，未签名） |
| 0.2.0 | 论文阅读器：pdf.js 渲染、几何结构解析、标注 | 已完成并并入 0.3.x |
| 0.3.4 | 分栏分隔条自由拖拽调比例、触摸板双指捏合平滑缩放（光标锚点 + 解除页宽钳制 + 同步防递归） | **已发布到 GitHub Releases**（未签名、无自动更新） |
| 0.3.3 | 「全文对照翻译」工具栏与翻译面板一键入口（自动同篇分屏 + 开启对照 + 同步滚动），右栏文字按钮与精简工具栏 | **已发布到 GitHub Releases**（未签名、无自动更新） |
| 0.3.2 | 分屏右栏对照翻译、参考文献入库自动下载开放获取 PDF、「无 PDF」空状态与补下/关联、下载进度与停滞判停；修复无 PDF 条目无限重载、窄栏画布错位、侧栏同步滚动、Edge `from=auto` 400 | **已发布到 GitHub Releases**（未签名、无自动更新） |
| 0.3.1 | 文献工作台：SQLite 文献库、多窗口、流式 PDF 协议、批注/笔记/翻译/AI、三栏文库 + 验收修复 | **已发布到 GitHub Releases**（未签名、无自动更新） |
| 0.4 | AI 审阅深化：本地 RAG、逐块 diff 建议、逐块接受/拒绝、模型调用可审计 | 计划 |
| 0.5 | 分发与生态：Authenticode / GPG 签名、自动更新与回滚、DOCX、插件 SDK | 计划 |
| 1.0 | 长期稳定版：IME / Linux / 可访问性跨平台矩阵、30 天无 P0 数据事故 | 计划 |

## 贡献

欢迎提交 Issue 与 PR，规范见 [CONTRIBUTING.md](CONTRIBUTING.md)。当前最需要真实环境贡献的方向：

- Windows 不同缩放比例、中文输入法（微软拼音/搜狗）与 Linux X11/Wayland（Fcitx5/IBus）下的实机阅读与笔记测试；
- 500 页以上大 PDF 的内存曲线与长时滚动基准；
- 外部文献库元数据补全的命中率对比、参考文献切分 bad case（带公开 arXiv 链接即可，不要上传私有未发表论文）；
- 代码签名与自动更新方案的成本与 CI 实现讨论。

底线不变：不伪造测试结果、不用效果图冒充实机截图、不把未验证的平台矩阵写成通过、不提交真实 API Key。

## License

本仓库核心代码使用 **AGPL-3.0-only**（根目录 `LICENSE` 已附 GNU Affero General Public License v3 全文，根 `package.json` 与各 workspace `package.json` 均声明该许可）。AGPL-3.0 不禁止商用，但若基于本代码提供网络服务或分发修改版，需按同许可证开放对应源码；商业闭源授权不在默认许可范围内，需单独协商。第三方依赖遵循各自许可证（Electron、React、CodeMirror、pdf.js、lucide-react 等）。插件 SDK / 主题未来如独立成包，计划采用 MIT，当前尚未创建。

## Trademark 注意

**Gather 目前只是工作名称，未完成商标与域名清障。** `gather` 是常见英文单词，重名概率高；`@gather/*` 只是本仓库 npm workspace 作用域，不代表拥有 npm 组织名或注册商标。在商业化、上架应用商店或启用自定义域名前，应完成目标市场第 9 / 42 类商标检索、域名与包名检索。本段不构成法律意见。

---

相关文档：[下载后怎么用](docs/QUICKSTART.md) · [验证矩阵](docs/VERIFICATION.md) · [调试记录 DEBUG_LOG](docs/DEBUG_LOG.md) · [工程手册 PLAYBOOK](docs/PLAYBOOK.md) · [路线图](docs/ROADMAP.md) · [贡献指南](CONTRIBUTING.md) · [项目主页](https://hhxpoint.github.io/gather/)
