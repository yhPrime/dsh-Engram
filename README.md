<div align="center">
  <img src="docs/images/hero.svg" alt="忆痕 Engram：GAM 记忆图谱 · 记忆是主体，经验是其中一类" width="100%">
</div>

<h3 align="center">Engram（记忆痕迹）· 面向 DSH 的本地长期记忆图谱，经验与技能是应用层之一</h3>

<p align="center">
  <img alt="version" src="https://img.shields.io/badge/version-0.61.1-6f5bd6">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-3fa46a">
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D22-339933">
  <img alt="platform" src="https://img.shields.io/badge/DSH-plugin-4f7fc4">
</p>

> 让 agent 把每轮对话沉淀为可追溯的 GAM 记忆图谱，下次带着来源、时效与可信度被召回 —— 记忆是主体，经验是其中一类。

> **2026-12-22 定位更新（dev）**：技能渐进式披露成为主线。Engram 现扫描全机多 Agent 技能目录（DSH 官方 `~/.dsh/skills` 为统一主库），经独立 pre-step 技能卡与 `engram_recall({skill})` 分节/全文披露，不再依赖记忆召回。记忆线默认封口（`memoryLine: false`）；旧记忆图谱/经验能力与数据保留，可在「设置 → 核参数 → 记忆线总开关」开回。技能管理面板已移植自 `@michengai/dsh-skills-manager` v1.5.19（Apache-2.0，见 `vendor/dsh-skills-manager/PROVENANCE.md`）。

### 30 秒看懂

- **是什么**：一个标准 DSH 插件——写入侧把每轮对话的原文页、事件、主题、原子与关系边组织成 GAM 记忆图谱，经验是其中 `kind='experience'` 的一类原子；读出侧是被动记忆卡、主动召回与经验/技能沉淀，外加一个能看、能筛、能审、能改的本地控制台。
- **解决什么**：会话换了就忘，记下来的东西不知道来自哪、何时过期、可信几分；经验记在库里不回流，同类任务仍从零开始；主题与原子散在磁盘上没人看得见。
- **怎么用**：每轮对话自动采集原文页/事件（L0），回合收尾由 GAM 异步巩固成主题 / 原子 / 关系边。下一次相关任务，被动召回默认带 1–2 条相关经验 + 1–2 条 GAM 图记忆摘要；要主动查用 `engram_recall`，用后 `engram_feedback` 回一句实话；同族经验攒够了 `engram_consolidate` 沉淀成带脚本的技能包。要手动记一条经验，用 `engram_record`。
- **怎么看**：控制台「记忆图谱」页直接进入 GAM 三维关系图——根 → 主题 → 原子，原子之间的边不画；KPI、主题卡片、原子清单、关系边筛选与来源页/事件计数放在同页的「清单视图」。
- **不做什么**：不把对话原文塞进上下文、不额外调模型做检索、不替 agent 自动注册全局技能；被动召回默认注入 1–2 条相关经验 + 1–2 条 GAM 图记忆摘要（`passiveRecall: on`、`passiveRecallMemory: on`，可各自切 `shadow` / `off`；见[被动召回](#passive)）。

> **定位**：面向 DSH 的本地长期记忆插件——**记忆是主体，经验与技能是应用层之一**。写入侧先可靠采集每轮对话的原文页 / 事件，再由 GAM（Graph-Augmented Memory）异步巩固成主题 / 原子 / 关系边；读出侧由被动记忆卡、主动召回与经验提醒组成，目标是让被召回的记忆说清来源、作用域、时效与可信程度。经验召回的打分沿用 JitRL 论文《Just-In-Time Reinforcement Learning: Continual Learning in LLM Agents Without Gradient Updates》（[arXiv:2601.18510](https://arxiv.org/abs/2601.18510)）的思路：以「像不像当前任务」为主序，有成败对照时再用后回报（Â = Q̂ − V̂）作次序，没有对照时退回相似度 × 证据强度。0.55 起写入侧换成 GAM 图存储，0.58 起自动摄入会话原文，0.59 起默认开 GAM 巩固与图记忆卡被动注入，0.60 起加入可信记忆治理（写入准入、生命周期、评测）。**目前仍在探索阶段**，机制、接口与磁盘格式都可能调整。

一条记忆 = **事件 + 来源页 + 主题 / 原子**；一条经验 = **做法 + 结果 + 适用范围 + 标签**。它们不像聊天记录那样随会话消失，也不是把文档堆进一个文件夹：写进库里之后，会被检索、被打分、被复核，攒够了还会长成技能。

| 常见做法 | 忆痕的做法 |
|---|---|
| 记忆存在上下文里，换个会话说没就没 | 落盘成记忆图谱与经验、技能，跨会话、跨项目都还在 |
| 关键词命中就算相关 | 四因子相似度打分，再叠加回报与时效 |
| 记完就烂在库里 | 半衰期降权、到期复核、退休或标记被取代 |
| 知识只是一段文字 | 同族经验沉淀成带脚本的技能包 |
| 只有模型自己知道 | 控制台里人能看、能筛、能审、能改 |
| 每次都得想起来「该翻旧账」 | 默认被动召回：每轮自动带 1–2 条相关经验 + 1–2 条 GAM 图记忆摘要（可切 `shadow` / `off`） |

---

## 目录

- **上手**：[安装](#install) · [快速上手](#quickstart)
- **是什么**：[一条闭环](#loop) · [召回](#recall) · [经验会过时](#lifecycle) · [被动召回](#passive)
- **看与用**：[控制台](#console) · [记忆图谱](#graph) · [检索与图路径](#recall)
- **沉淀**：[技能](#skills) · [技能命中](#skill-hit)
- **细节**：[存储、备份与设置](#storage) · [目录结构](#layout) · [版本记录](#changelog) · [借鉴与致谢](#credits) · [许可](#license)

---

<a id="install"></a>
## 安装

```bash
npm pack
dsh plugin --profile <profile> add ./dsh-engram-0.61.1.tgz
```

重启 DSH 后只会出现**一个**插件行「dsh-engram」：左侧栏多出「Engram 记忆图谱」，工具面 `engram_*` 与控制台 API `/exp-ui/api` 同包同入口。

**0.61.1 是界面更正版**：0.61.0 为隔离验收临时放在输入框下方的测试坞（规则审查、普通保护记忆、自动软记忆、任务续接等入口）不属于成品设计，已连同组件、样式与仅供测试的导出从正式包撤下。对话输入区下方不再出现忆痕工具条；侧栏「Engram 记忆图谱」是既有产品入口，其原有视图不变。撤下的是界面，不是内核能力：v1.4 自动软记忆、确定性在场与任务续接仍是默认关闭的受控后端原型，通过显式配置和 API 试用，目前没有为它们提供正式管理界面。启用方式与边界见发布记录，旧 M3/M4/M5 的未过终门项仍是独立遗留。

要求 Node ≥ 22、DSH 客户端模块可用；`@deepseek-ai/dsh-client-ui-primitives`、`@deepseek-ai/dsh-tools` 都是可选 peer，拿不到会退化成自绘图标。

<a id="quickstart"></a>
## 快速上手

```text
① 做完一件事，记下来
   engram_record(intent="给研学课 PPT 插一页", action="用 16:9 母版重排 + 统一字号",
              outcome="accepted", labels=["课件","PPT","布局"])

② 下次同类任务，先翻旧账
   engram_recall(intent="给课件 PPT 加一页过渡页（深蓝色调）")

③ 用过之后回一句实话
   engram_feedback(id="<候选 id>", result="helped")
```

跑几轮之后去控制台「记忆图谱」看：关系图能看到主题与原子，清单视图能看原子属性和关系边；同族攒够了，`engram_consolidate` 就会提示可以沉淀成技能。

**快捷键**：`Ctrl/Cmd+K` 命令面板 · `?` 快捷键表 · `g` + 首字母跳页（映射以命令面板为准）· `Shift+R` 刷新 · `j/k` 列表上下移动。

---

<a id="loop"></a>
## 一条闭环

<div align="center">
  <img src="docs/images/loop.svg" alt="记忆闭环：采集与巩固、召回、反馈与治理" width="100%">
</div>

主线是**记忆的闭环**：对话可靠入图，需要时被召回，用过之后能纠错、降权、复核；经验与技能是这条主线上的一类应用。

| 阶段 | 谁来做 | 关键点 |
|---|---|---|
| **采集** | 宿主钩子自动 | 每轮对话落原文页 / 事件（L0）；回合收尾补采，失败有状态和错误码；要手动补记一条经验用 `engram_record` |
| **巩固** | GAM 异步 | 原文页 → 事件 → 原子 → 主题 / 关系边；宿主 LLM 可选用、失败规则降级；写前校验与回滚，毒丸作业隔离 |
| **召回** | 被动 + 主动 | 默认被动带 1–2 条相关经验 + 1–2 条 GAM 图记忆摘要；`engram_recall` 主动按任务意图找记忆或经验候选；治理开启后回执带来源、作用域、时效与可信标签 |
| **反馈与治理** | 人 + agent | `engram_feedback` 回用后结果或无关 / 过时信号，`engram_review` 复核时效；纠正、撤回、被取代保留历史；同族经验攒够后 `engram_consolidate` 沉淀成带脚本的技能包 |

### 经验与技能工具面（应用层）

经验与技能这条应用线配套九个 `engram_*` 工具，都挂在同一个插件的工具面上：

| 工具 | 干什么 | 关键点 |
|---|---|---|
| `engram_record` | 把一次做法写成经验 | 同一做法就地更新，近似的新做法会把旧条标成「被取代」；标签凑「对象 + 动作」 |
| `engram_recall` | 按任务意图召回旧经验 | 打分 → 排序，只回一小段简报，默认 3 条 |
| `engram_feedback` | 回报用后结果 | `helped / hurt / neutral` 按 EMA 修正回报 G，下次排序就按新 G |
| `engram_consolidate` | 同族经验沉淀成技能 | 同族 ≥3 条且正负都有才允许，生成 `SKILL.md` + `skill.json` 账本 |
| `engram_skill_attach` | 给已有技能补正文 / 挂脚本 | 脚本进 `scripts/`，并在 `SKILL.md` 维护「## 脚本」清单 |
| `engram_type` | 管理主分类与标签词表 | list / create / rename / merge / delete / assign / labels |
| `engram_family` | 管理动作族 | list / create / rename / merge / assign / delete；族名 `<动词><对象>`，1–12 字 |
| `engram_object` | 记一件具体工作按什么顺序做完 | 对象名 + 1..n 条链（每条 1..n 步）；某步失败可挂分支换动作，同一步可挂多条；不参与召回排序 |
| `engram_review` | 复核经验时效 | due 到期清单、verify、stale、retire、revive |

---

<a id="console"></a>
## 控制台：8 个导航 + 4 条保留路由

<div align="center">
  <img src="docs/images/console.svg" alt="Engram 记忆图谱控制台结构示意" width="100%">
</div>

左侧栏多出「Engram 记忆图谱」入口，打开就是一个独立控制台 —— 既看数据，也发动作，不用回聊天窗口敲命令。

外壳在 0.48.0 换成**顶部品牌行 + 浮动横向页签**：插件名、版本与库况在一条品牌行里，页签浮在内容上方；窗口窄下来页签可横向滑动，正文仍保持「填满高度 + 内部滚动」。

一级导航留八项（前六项按「记忆 → 行动」排，运行记录与设置归系统区）：

| 导航 | 看什么 / 做什么 |
|---|---|
| **首页** | 工作台四块：待我处理（到期复核）、库况（可见经验 / 技能 / 对象 + 7 日调用曲线 + 族分布前 6）、记忆图谱计数（主题 / 原子 / 关系边 / 未解析 / 来源页 / 事件，来自 `gam/graph/*.jsonl` 实际行数）、快捷动作（记录 / 检索 / 沉淀技能） |
| **记忆图谱** | 三维关系图（根 → 主题 → 原子，原子之间不画边），拖拽旋转、滚轮推拉；同页「清单视图」看 KPI、配置状态（gamStore / consolidation）、主题卡、原子清单、关系边角色筛选、来源页/事件计数与未解析边 |
| **检索** | 输入意图看召回：`mode` 徽标（`graph-memory` 会话记忆 / `graph` 经验候选 / legacy）、会话记忆节点（主题 / 原子、来源页、时间、节选与「原文不可用」）、经验候选及其图分数与深度 |
| **记录** | 记一条经验；GAM 开启时回执额外显示图坐标（`seq` / `pageId` / `nodeId`）与写入告警 |
| **经验** | 旧经验数据（回退）的列表 / 族 / 对象 / 冷档四个视图；筛选、排序、单条详情与反馈历史 |
| **技能** | 技能包列表、目录树、正文与脚本、导入、注册到全局、遗忘 |
| **运行记录** | `engram_*` 调用流水（`usage.jsonl`）与命中统计 |
| **设置** | 存储位置 / 备份与账号 / 内核参数 / 界面与记忆图谱 / 分类与标签 / 维护；内核参数页顶部是 GAM 只读状态卡（不提供可写开关） |

另外四条路由保留、但不占导航位置：`#families` / `#objects` / `#cold` 落到经验页的对应视图，`#tags` 落到设置的「分类与标签」。12 条路由一条没删，深链、书签、命令面板都还能到。`#recall` / `#record` 在 GAM 适配后升为一级导航。

**术语表**：族 / 对象 / G（可靠度）/ 技能 / 冷档 / 分类与标签这些内核词，第一次出现在导航、视图条、详情里的 G 值和设置页时，旁边挂一句人话（悬停可见）。GAM 词另有一层：**主题**（theme，一批原子的上位概括）、**原子**（atomic，单条可检索记忆）、**关系边**（pointer，来源 / 提及 / 因果 / 主题 / 跨域 / 支持 / 相斥）、**覆盖率**（coverage，检索打分里意图被候选覆盖的比例，属召回算法词，不在图谱页展示）、**来源页**（page，记忆落在哪个会话页）。不铺满全站，免得每个数字都挂一条说明反而更吵。

> 记忆图谱页的三维关系画布之外，页面都做了「填满高度 + 内部滚动」，窗口窄到 1180px 以下会自动回落整页滚动；表格表头在滚动时吸顶。关系图与清单视图的切换固定在画布左上。窄屏（≤720px）时列表与卡片改单列。

---

<a id="recall"></a>
## 召回：不靠关键词，也不靠热度

<div align="center">
  <img src="docs/images/recall.svg" alt="召回流程：粗筛、打分、排序、输出" width="100%">
</div>

一次 `engram_recall` 走四步，全程确定性计算，不额外调模型：

1. **簇路由（可选，默认关闭）**：按素材类型和产物先收窄到「同族」。`routing` 三档 `on / shadow / off`，默认 `off` —— 0.30.0 用 120 条同词金标做过离线 A/B，`off` 的 Recall@5 0.75 高于 `on` 的 0.7333，想把「按族收窄」当显式调试手段时再开；`shadow` 只记录路由结果、不实际收窄。手动 `engram_record` **不自动归族**（主分类由模型自己判断，没给就落「未分类」并在回执里提示补）；只有回合收尾的自动记录才走更松的门槛（`autoRouteMinScore`，默认 0.08）归族。
2. **打分**：相似度由四个因子组成，覆盖率占大头，保证短意图也召得回：

   | 因子 | 权重 | 说明 |
   |---|---|---|
   | coverage | 0.40 | 意图里的词被候选覆盖多少 |
   | jaccard | 0.25 | 两边词集的交并比 |
   | artifact | 0.20 | 产物语义组命中（PPT / 文档 / 表格 / 代码 / 网页 / 机器人 / Git …） |
   | bigram | 0.15 | 中文二元组重合 |

   相似度低于 `0.12` 的直接不参与估计。

3. **排序**：先按「像不像当前任务」算平均相似度，有成败对照时再算 JitRL 的 Â = Q̂ − V̂ 与置信度。档位由 `retrievalMode` 决定：

   | 档位 | 怎么排 |
   |---|---|
   | `auto`（默认） | 同类样本回报几乎相同（Â 区分不出好坏）→ `evidence`；能混排 → `blend`；查询带情境线索时按 `advantage` 排 |
   | `blend` | `0.6 × 相似度 + 0.4 × (Â × 置信度)` |
   | `advantage` | `Â × 置信度`，只看回报、不看相似度（测公式本身时用） |
   | `evidence` | 没有成败对照时按「相似度 × 支持度 × 证据质量」排 |

   时效也进排序：`rank = base × (0.70 + 0.30 × freshness)`。回执里的 `mode` 是**实际生效**档位，`rankMode` 是请求档位（含 `auto`）—— 日志据此能看出公式到底有没有参与排序。

   `criticUnknownMode` 默认 `filter`：结果为 `unknown` 的经验不进 critic，避免没有对照的样本把 Â 拉偏；要回退旧行为用 `legacy`。

4. **输出**：返回 `brief`（简报）+ `route`（路由结果）+ `candidates`（候选做法）。默认瘦身档，`detail: true` 才给全字段。

还有几条防踩坑的设计：

- **适用范围门控**：经验声明了 `appliesTo`（模型 / 工具版本 / 环境）时，当前环境不匹配就默认不召回；要看得传 `includeMismatched: true`，命中会标 `applicability=mismatch`。
- **命中词自查**：返回里带 `matchedTerms`，词面碰巧重合的假匹配（比如「页面动画」撞上「PPT 页面」）模型自己就能看出来，换个更具体的意图重试。
- **标签进查询**（`tagRank`，默认 `shadow`）：从意图里抽动作 / 主题 / 对象标签（权重 0.55 / 0.30 / 0.15）。`shadow` 只抽、只记账，不改召回；`on` 才并进情境加分；`off` 完全不抽。

---

<a id="lifecycle"></a>
## 经验会过时，但不会被悄悄删掉

<div align="center">
  <img src="docs/images/lifecycle.svg" alt="经验生命周期：active、stale、retired、superseded" width="100%">
</div>

| 状态 | 含义 | 对召回的影响 |
|---|---|---|
| `active` | 默认状态 | 正常参与，权重 1.0 |
| `stale` | 到期未复核（半衰期到了） | 仍在库里，排序降权 ×0.55 |
| `retired` | 主动退休 | 不参与召回，可 `revive` 恢复 |
| `superseded` | 被更准的新做法取代 | 只留历史，不参与召回 |

时效是**读的时候现算**的，不写回库：读到缺字段的旧记录就当默认值，所以升级插件不会把老库改坏。

| 易腐层 | 半衰期 |
|---|---|
| `stable`（偏好、硬约束） | 1095 天 |
| `semi`（判断原则，默认） | 180 天 |
| `perishable`（具体步骤、命令、API） | 45 天 |

`freshness = 0.5 ^ (年龄 / 半衰期)`。到期了不是删掉，而是进 `engram_review` 的 `due` 清单，由人或模型决定 `verify`（仍然有效）还是 `retire`（退休）—— 历史一律保留。

---

<a id="graph"></a>
## 记忆图谱：一个 GAM 三维关系图，卡片墙在清单视图

<div align="center">
  <img src="docs/images/graph.svg" alt="记忆图谱示意：GAM 三维关系图与清单视图" width="100%">
</div>

**关系图（默认）**读 `<dataDir>/gam/graph/nodes.jsonl` 与 `pointers.jsonl`，只读不写：

- **关系图**：画 `root → 主题 → 原子` 的顶层投影，原子之间的因果 / 支持 / 相斥边不画，避免高密度连线糊成毛线球；主题按 kind 分色，原子挂在所属主题下，未挂主题的归入「未归类」。拖拽轨道旋转、滚轮推拉、按深度排序遮挡；右侧详情显示主题 / 原子的陈述与属性，原子能回链经验时可「在经验里打开」。
- **清单视图**：同一批数据切成 KPI、主题卡、原子列表与关系边角色筛选；KPI 为 主题 / 原子 / 关系边 / 未解析边 / 来源页 / 事件，全部按图日志实际行数统计，不做 mock 估算；主题卡显示标题、陈述、原子数、最近时间，原子列表可按标题 / 陈述 / 属性搜索。
- **关系边细目**：清单视图里按 role 筛选（来源 / 提及 / 因果 / 主题 / 跨域 / 支持 / 相斥），展示 from → to、目标 kind 与 confidence；未解析边单独计数。
- **配置状态**：只读显示 `gamStore` / `consolidation` / `autoRecord`。旧「沉淀候选」开关与 GAM 流水线共用 `consolidation` 键，已从设置页移除，避免误关生产摄入。
- **空态三态**：空库（暂无记忆）/ 图未构建（目录或日志不存在）/ 图损坏（日志尾行不完整等），各有独立文案与下一步提示。

### 关系图外观与交互：三维星海

关系图是三维星海：真三维透视，拖拽轨道旋转、滚轮推拉、按深度排序遮挡。主题是主星，原子绕着各自的主题；原子之间不画边。左上角固定「关系图」标识与「清单视图」入口。

- **配色**：默认直接读当前 DSH 主题的渐变 token（跟随主题），也可以自选 10 套预设 —— 蓝紫星辰（默认）/ 超能量体 / 宇宙 / 赛博朋克 / 极光空灵 / 黑金科幻 / 蒸汽复古 / 青墨国风 / 极简冷科技 / 熔岩炽热。
- **背景**：跟随主题 / 浅色 / 深色三档，画布左下角有胶囊可以直接切（切背景时会同步改节点明暗补偿，不然颜色会算错）。
- **交互**：悬停只亮邻居、其余压暗；越新的原子越亮；拖拽有惯性，空转时有呼吸感，主题主星有差速漂移与深度视差。
- **性能开关**：自动旋转速度、泛光 bloom、色散毛刺、浮尘数量都能单独关，机器吃力就调低。

---

<a id="skills"></a>
## 技能：沉淀出来的是完整技能包

同族经验攒够（≥3 条，且正负结果都有），`engram_consolidate` 会给出一个技能 —— 不是一篇散文，是能直接用的包：

```
<dataDir>/skills/<slug>/
├── SKILL.md          # frontmatter + 正文（步骤、常见例外、已内化）
├── skill.json        # 账本：分类、便签、置信度、障碍计数、脚本清单
└── scripts/          # 脚本附件，登记在 skill.json 的 files
```

- 沉淀时可带 `body`（手写正文）和 `files`（脚本路径）；已有技能用 `engram_skill_attach` 补料。
- 召回时**技能与经验并列返回**：技能给正文，旁边最多附 3 条同类经验做参照，不会互相遮住。
- 技能**不会**偷偷写进 `$DSH_HOME/skills/`。要它变成 DSH 全局技能，得在控制台技能详情里手动点「注册技能到全局」（junction 到 DSH skills，建不了链接才复制）；注册后记忆图谱的召回不再排序它，按钮变「取消注册」。
- 「忘记技能」是两步确认删目录，注册中的会先取消注册。

---

<a id="skill-hit"></a>
## 技能命中：首给全文，再命中给短回执，压缩后重取

技能正文不再「每次命中都按原价重发」。同一次会话里命中同一个技能，回执分三态：

| 情形 | 回执 | 体量 |
|---|---|---|
| **首给**：本会话没给过，或正文改过（`bodyHash` 变了） | 全文 + `runtime` + `matchedTerms` | 4–7k token |
| **复用**：给过、且那条结果还在可见上下文里 | ≤400 字短回执：`reused` 元信息 + 3 条正文二级标题锚点 + 重取入口 | 几百字 |
| **重给**：给过、但正文已被压缩遮掉 | 全文 + 「上文版本可能已被压缩，以此为准」 | 4–7k token |

- **正文不复原，只重取**：复用回执里写着 3 条锚点（正文里的二级标题原文）。拿锚点对不上当前任务、或者需要具体步骤和脚本时，调 `engram_recall({ skill: '<slug>', load: true })` 现读文件重取正文 —— 拿到的永远是当前这一版，不是压缩前的旧版。
- **会话技能目录**：本会话命中过的技能会发一条清单（条目名带 `engram:` 前缀，只有名字 + 截断描述，不含正文和路径）。清单被压缩遮掉时，下一步自动补发一份替换版并声明旧清单作废，模型照清单里的名字重新 `engram_recall` 即可，不用凭印象硬做。
- **两个开关**：设置 → 内核参数里有「会话技能目录」（`skillCatalog`）和「复用短回执」（`reuseReceipt`），默认都开。关掉「会话技能目录」就完全退回旧行为（每次命中都给全文、不发清单也不补发）；排障时可关掉「复用短回执」强制每次看全文。目录条数上限（`catalogMaxSkills`，默认 5）与描述截断长度（`catalogDescriptionChars`，默认 300）只在 `~/.dsh/engram/settings.json` 里改，不在设置页。
- **在哪里看**：控制台「运行记录」页的「命中」列直接显示首给 / 复用 / 重给，KPI 有「复用命中 / 重给全文」两格，展开某一行还能看到对应的 `skill` 与 `bodyHash`（正文版本）。

---

<a id="passive"></a>
## 被动召回：不必先想起「该翻旧账」（0.49.0）

`engram_recall` 要模型主动想起来才有用；被动召回把这件事挪到每轮回答之前：在 `agent/pre-step` 阶段按当前请求挑 1–2 条最相关的经验，作为一条普通 user 消息挂到会话里。0.59.0 起还从 GAM 图里挑 1–2 条主题 / 原子记忆摘要，一起拼进这条消息。

- **不碰系统提示**：只在消息列表追加一条 `source.kind = "engram-passive-recall"`、`form = "inject"` 的普通消息，不改 system prompt，避免打断宿主缓存。
- **消息长什么样**：首行「【忆痕·经验提醒】以下是与当前请求可能相关的历史做法，仅供参考，不必照搬：」，随后每条「【族】场景 → 做法（成功/失败）」；图记忆卡首行「【忆痕·记忆提醒】与当前请求相关的历史记忆（自动检索，仅供参考）：」，随后每条是主题 / 原子摘要。
- **三档开关** `passiveRecall`：`off` 不读库、不记账；`on`（0.50.0 起默认）真正注入；`shadow` 照算、记账、不注入，想先用真实流量验证精度就切它，同时把每轮提示段压到 ≤200 字符，避免索引与注入双份开销。
- **体积与条数**：经验最多 2 条（`passiveRecallMaxItems`）、经验块 ≤600 字符（`passiveRecallMaxChars`）、相似度低于 0.20 不注入（`passiveRecallMinScore`）；默认阈值不变。**整条取舍**：先去掉字段级与整卡硬截断——完整条放得下就整条输出；超预算时只在完整句边界（。！？；.!?; 与换行）取前缀，保留「族 / 做法 / 成败」并附「（摘要，来源 id）」，正文没有任何句界可压就跳过，不切半句、不制造悬空引号；放不下就跳下一条，一条都放不下时返回空串、不输出空头。
- **图记忆卡（0.59.0，GAM）**：同一轮从图里按词面相似度取 1–2 条主题 / 原子摘要（`passiveRecallMemory: on`，条数 `passiveRecallMemoryLimit`、整卡 ≤400 字符 `passiveRecallMemoryMaxChars`、门槛 0.4 `passiveRecallMemoryMinScore`）。只读图、只给摘要、不调模型；`off` 即完全不查图。超预算同样只按完整句压缩并附「（摘要，来源 nodeId）」，无句界的长串整条跳过。
- **开箱即用的前提（0.59.0）**：`gamStore` / `graphRetrieval` / `consolidation` 默认开，装完就会自动写事件与原文页、每回合巩固封口页、有图时召回走图路径；记忆卡要图里有数据，通常从下一轮开始出现。
- **记忆卡取当前轮（0.59.1）**：检索意图优先取本步从 inbox 领取的批次（`agent/pre-step` 的 `payload.messages`），不再只扫会话事件——回合首个 pre-step 时当前消息还没落成 `user/message`，旧实现会拿上一轮意图检索，记忆卡晚一轮。
- **内容完整性闸门（dev，未发版）**：读侧在进 `items` 之前检查经验意图 / 做法 / 族与图摘要；命中明确空洞（如「（版本号当时未留存）」「（名称未记录）」）、碎片（未闭合代码围栏 / 反引号 / 成对引号括号，或悬空结尾连接符）与非法空值就不注入，继续往后取候选补位，并为候选池留至少 8 条余量。`<path>` / `<version>` 等有意泛化占位、「结果未留存」这类正常叙述、省略号、长文本与正常短句放行；不按字数判质量，也不因负分（失败经验）直接丢弃。
- **只给能用的**：`superseded` / `retired` / 已过期 / 适用范围 `mismatch` 一律不进。**会话去重**：同一会话按已注入经验主 id 与图 nodeId 分别记入有界 FIFO（各 100 个），在 `maxItems` 截取前过滤；只有 `on` 真正追加成功才记已读并累加 `retrievals`，`shadow`、被拒、超预算、追加失败都不记；保留「意图 + 命中 id 集」指纹兜底，最小间隔 1 轮（`passiveRecallCooldownTurns`），不同会话互不影响。
- **账本**：`usage.jsonl` 写 `event: "inject"`（shadow 为 `shadow`），保留 `mode` / `sessionId` / `ids` / `scores`（仍是 `rank_score`）/ `chars` / `latencyMs` / `skipped`（`repeat | low-score | weak | empty | over-budget | error`），新增 `similarities`（真实 `mean_similarity`，与 ids 对齐）、`outcomes`、`memoryIds` / `memorySimilarities`、`topSimilarity` / `topMemorySimilarity`（由候选实算的最大相似度）、`rejected`（最多 20 条，每条只有 `kind` / `id` / `reason`：`hole | fragment | invalid | low-score | seen | over-budget`）与 `rejectedTotal`；只计实际入选条目的 ids / chars，不写经验正文。轮转规则不变。
- **写侧同闸门（dev，未发版）**：GAM 回合巩固落图前检查主题标题 / 摘要与每个原子陈述，prime-import 建页 / 事件 / 节点前检查导入标题与正文；命中空洞、碎片或非法值就不入图，仍在返回结果里给出 `rejected` / `rejectedCount`（巩固另有 `qualityQuarantine` 隔离记录），健康条目照常落图、`graph.verify` 与 job 完成；存量图节点不回改。
- **出问题不拖垮会话**：读库、排序、追加消息任一步失败，只写审计，本轮回答照常进行。

> 版本说明：被动召回 0.49.0 才进主线（默认 `shadow`），0.48.1 及更早没有这个开关。0.50.0 起默认 `on`；若想先只观察精度与体积，可在设置 → 内核参数里切回 `shadow`（只记账、不注入），看完账本再切回 `on`。

---

<a id="storage"></a>
## 存储、备份与设置

- **数据目录**：`manifest.json` + `buckets/` 分片存储（老库 `exp-lib.json` 直接兼容）；GAM 图另存于 `<dataDir>/gam/graph/nodes.jsonl` 与 `pointers.jsonl`（只追加，控制台只读展示）。超出容量上限的老经验下沉到「冷档」，是安全阀，不是删除。整理时归档的隐藏行落在 `archive/*.jsonl`，`usage-summary.jsonl` 是折叠后的用法账本，两者都不进召回热路径。
- **Git 备份**：库本身就是一个普通 git 仓库（`<dataDir>/.git`），控制台「设置 → 备份与账号」里填远端即可 init / 提交推送 / 拉取。
  - 推送策略三档：**检测到远端有新提交时问我**（默认）/ 直接本地覆盖云端（覆盖前先把旧远端 HEAD 存进 `refs/engram/overwritten/*`）/ 只允许快进。
  - GitHub 用**设备码登录**，不用手贴 PAT：浏览器打开验证页、输入一次性代码，令牌**只在本机用 Windows DPAPI 加密保存**（`settings.json` 里只有密文与首尾掩码；0.55 起不写系统凭据库、不调 `git credential approve`）。每次推送 / 拉取临时写一个一次性 git credential store 文件，先用 `-c credential.helper=` 清空继承的 helper 链（不再触发 GCM 的账号选择框），调用完即删。设置页只显示「凭据档位 + 掩码」，日志永不打印令牌。机器有 TLS 拦截代理时会自动导出系统根证书重试。
  - 可以设自动备份间隔（最小 15 分钟，没有改动就跳过）。
- **设置**：写在 `~/.dsh/engram/settings.json`，控制台分六组 —— 存储位置 / 备份与账号 / 内核参数 / 界面与记忆图谱 / 分类与标签 / 维护。保存后有明确的成功 / 失败提示，不用猜有没有生效。
- **提示段**：每轮系统提示里会多一段「记忆图谱」说明（含主题 / 原子与图检索入口）。瘦身档默认约 360 字符（该记什么 + 怎么搜 + 条数 + 技能与族索引，索引合计再受 260 字符约束），可以整体关掉，也可以换成完整档（≤900 字符，列出全部分类与技能）；被动召回 `on` 时瘦身档自动压到 ≤200 字符。
- **自动记录**：回合收尾自动落一条经验（`autoRecord`，**0.51 起默认开启**），带三道闸——只记有交付动作的回合、同会话 intent 相似 ≥0.9 只把旧条 hits+1、每会话最多 30 条（阈值与上限都可改）。不想记就在设置页关掉，关掉后完全静默。
- **版本自检**：启动时对齐「运行中 / 已装 / 宿主依赖」三处版本，`/health` 与设置 → 维护「运行信息」给出运行中版本、被动召回档位、已注册工具名单、缺件与启动耗时；不一致在设置页红字提示，不用猜升级有没有生效。
- **数据保留**：设置 → 维护「数据体积与整理」先出只读清单，再一键整理——30 天前的用法日志折叠进 `usage-summary.jsonl`、90 天前的已取代/已删除行移进 `archive/`（可逐条还原）、每个技能历史只留最近 3 份。活跃经验一条不删；有 git 仓库时整理前先自动提交一次，失败就不动手。
- **会话里随手存**：助手消息下方的「存经验」按钮，直接从会话记录里挑内容写成经验，不用手工复制。

### 记录链路可靠性（P0-A，dev 线）

> 这部分是 2026-12-15 记录链路抢修的开发线能力，需重新构建并安装后才会在运行中的 DSH 生效；真实库的修复/重放另需授权，见[记录链路健康与恢复](docs/运维/记录链路健康与恢复.md)。

- **收尾补采不靠下一轮碰巧**：回合收尾先走单写者串行队列；宿主会话文件对 live 事件有约 200ms 批刷，因此先读一遍，再按 200/500/1000/2000ms 有界复核，读到本回合 `turn/end`（代表最终 assistant 已落盘）即停。幂等重读不会重复写入同一 sourceSeq；始终未落盘时审计 `capture unpersisted`，提供 `catchUpSession()` 立即补读入口。
- **作业状态说真话**：巩固 job 有 `status`（pending/retry/complete/quarantined）、`attempts`、`lastError`、`nextRetryAt` 与 `deadLetter` 回执；默认瞬时失败最多尝试 3 次，退避 60s→300s→1800s，`CONSOLIDATION_JOB_INVALID/PAGE_MISSING/GRAPH_INVALID` 与 `NODE_IDEMPOTENCY_CONFLICT` 直接隔离。毒丸 job 不阻塞其它会话/后续 job。
- **失败不留半张图**：巩固前先 `verify()` 既有图，写入前取图存储检查点；任一写入/校验/写入磁盘失败会回滚 nodes/pointers 的文件字节与内存索引，再按错误码记账。回滚自身失败显式报 `CONSOLIDATION_ROLLBACK_FAILED`。图与事件目录锁改为：本机存活 pid 持有的锁无论多旧都不回收，只有死进程或残锁才回收，避免多写者并发断链。
- **审计计数**：`gam pipeline:` 行输出 `previousPending / attempted / completed / failed / retried / quarantined / pendingAfter` 与 `errors=<失败错误码>`；LLM 失败后规则兜底仍算 completed，但会追加 `fallbacks=<n> fallbackErrors=<底层错误码>`，不让欠费/超时被静默吞掉。错误只输出稳定错误码，不输出 message、原话或页面正文。
- **只读健康与重放预演**：`node tools/gam-health.mjs --data-dir <库>` 只读汇总原文页/缓冲/游标/队列/图更新时间和图链校验；`node tools/gam-replay.mjs --data-dir <副本> --apply --confirm-copy <副本>` 只允许在显式确认的副本上演练，自动备份并逐 job 输出成功/重试/隔离回执；`rollback --apply` 可还原。真实数据根还需同时提供 `--authorize-real-replay --confirm-real-replay <路径>`，未经明确授权禁止执行。**先健康检查：图链校验失败或存在幂等冲突时不得直接重放。**

### 记忆可信准入（P1，dev 线）

> 默认 `trustGovernance: "shadow"`：保持现有注入/召回行为不变，只落治理字段和统计；切到 `on` 请在 P3 评测数据出来后由用户确认。设计细节见[P1 可信准入设计](docs/设计/P1-可信准入设计.md)，入口清点见[P1 记忆入口清点](docs/过程/P1-记忆入口清点.md)。

- **每条记忆说清来历**：新经验、GAM 巩固原子/主题与 prime-import 节点只增 `governance`（种类、`trusted/candidate/context`、稳定原因码、来源坐标、`scope`、观察/评估时间、缺失证据项与确认人），不改写 L0 原话页与旧事件；旧节点无字段按 `legacy`「旧数据/未验证」兼容读，不伪造来源。
- **经验可信需证据**：显式记录且具备适用范围、复核说明和有效未来复核期，或人工复核、或达标反馈（helped≥3 且比例≥0.8）才可信；自动记录默认候选。用户明确第一人称声明（偏好/承诺/纠正/fact）经确定性规则核对词面后可升为 `trusted`；转述、否定、引用不升级；LLM 只当线索，失败走规则降级。
- **读侧开关**：`off` 旧回执；`shadow` 只写 `usage.jsonl` 的治理分布与「若强制会滤多少」；`on` 时被动注入只接受可信/上下文/旧数据，候选继续跳过并在注入条目附来源、范围、观察时间与标签；主动召回仍可查候选并标 `candidate`/`legacy`。`engram_feedback` / `engram_review` 更新治理后如有 GAM 节点，追加同 nodeId 新版本事件同步，不改历史。

### 生命周期治理与成本账本（P2，dev 线）

> 新增开关默认都不改变现有注入行为：`trustGovernance: "shadow"`（P1）、`scopeIsolation: "shadow"`、`coldStart: "shadow"`（只观察、只记判定，`coldStartTurns: 10`）。切 `on` 需先看 P3 评测并由用户确认。设计见[P2 生命周期治理设计](docs/设计/P2-生命周期治理设计.md)。

- **作用域隔离**：`scopeIsolation: "on"` 时被动经验/记忆卡/图召回只接受当前工作区（按会话 cwd 归一成 `ws_` 短键）与 `global`，旧库/无 key 的 legacy 节点兼容保留；`unknown` 或跨工作区被动不注入，记 `rejected` 原因（`workspace-mismatch` / `workspace-unknown` / `session-mismatch` / `scope-unknown`）。主动召回默认同样过滤，`engram_recall` 可显式传 `includeCrossScope: true` 查看跨区条目（回执标 `governance.crossScope`）。`off` 旧行为；`shadow` 账本记 `scope` 分布与「若强制会滤多少」。信任准入关掉不能绕过作用域过滤。
- **注入负反馈分账**：`engram_feedback` 新增可选 `signal: "irrelevant" | "outdated"`（`result` 可省），只记 `injectionFeedback`，不改 G/outcome/hits/helped/hurt。一次 `irrelevant` 被动排序乘 0.5；同一经验累计两次 `irrelevant` 或一次 `outdated` 后不再被动注入（`injection-negative` / `injection-outdated`）。`engram_feedback` 带 `result` 仍是旧用后回报；两者同时给则两账都记。
- **会话生命周期**：被动去重状态在 `compaction/end`（无 error）后重置，让被压缩挤出的已读经验可重新召回；`session/disposed` 清理该会话状态；状态表有上限。`shadow` 仍不记已读。
- **纠正、撤回与时效**：Store API `correctExperience(store, { fromId, toId, reason })` 把旧项标为被取代并保留正文，新项优先召回；`withdrawExperience(store, id, { reason })` 撤回后不召回但保留历史行；既有 `engram_review` 过期/待复核与反馈治理继续生效。未新增 `engram_correct/withdraw` 工具。
- **冷启动**：`coldStart: "shadow"`（默认）只把判定写入 `usage.jsonl` 的 `coldStart` 字段，照常注入；`on` 时经验库为空的新库前 `coldStartTurns` 轮强制按 `shadow` 记账（`skipped: "cold-start"`）不注入，窗口过后恢复；`off` 明确停用。
- **成本可见**：`usage.jsonl` 被动注入/影子行保留 `chars`，另记 `estimatedTokens`（CJK 约 1 字 1 token、其他约 4 字符 1 token 的本地启发式 `tokenEstimateOf`，非 provider 实测）、`tokenEstimateMethod`、有配置时的 `provider`/`model` 与按 `llmPricing` 估的 `costEstimate`（无费率不伪造金额）。`summarizeUsage` 给出注入/影子 token 与按 provider/model 的分组。
- **LLM 调用账本**：GAM 异步巩固调用宿主 LLM 时另写 `<dataDir>/llm-usage.jsonl`（与注入账本分账、1MiB 轮转）：`usage`、`source`、`jobKey`、`provider`、`model`、`inputTokens`/`outputTokens`/`totalTokens`、`durationMs`、`degraded`、`fallbackReason`、`budgetHit`（finish 为 length/max_tokens）。失败/规则降级记 `degraded:true` 与错误码，不记 prompt、正文、密钥或错误 message；账本写失败不影响巩固。无 LLM 的纯规则路径不写账。`summarizeLlmCosts` 汇总 token、耗时、降级率与估算费用（无费率为 null）。

### 评测与默认切换评审（P3，dev 线）

- **只读评测**：`node tools/governance-eval.mjs --data-dir <库> [--feedback-labels labels.json] [--out report.json] [--json]` 汇总 A 记录完整性（复用 `gam-health`）、B 注入精度（需带标签评测集；无标签记 n/a，不用自评分冒充）/重复率/作废泄漏率/空注入率、C 可信供给与提升率、D 注入 token 估算与 LLM 账本。
- **切换门只建议不执行**：`evaluateSwitchGate` 永远 `advisoryOnly:true`、`mutatesConfig:false`、`autoSwitch:false`；记录完整性不通过、无有效注入、存在作废泄漏/重复超标、标注不足 30 条等硬条件只给 `keep`/`shadow`，不会自动把默认改成 `on`。
- **合成基准**：`node eval/p3/governance-benchmark.mjs --out-dir eval/p3` 生成固定种子合成库与报告（[基线](eval/p3/governance-baseline.md)、[方法与局限](docs/过程/P3-评测方法与基线-2026-12-15.md)）。合成数字仅验证指标与门控能区分，不代表真实库效果；真实效果需带标注的流量与用户确认。验收见[P2 验收记录](docs/过程/P2-验收记录-2026-12-15.md)与[P3 验收记录](docs/过程/P3-验收记录-2026-12-15.md)。

---

<a id="layout"></a>
## 目录结构

| 路径 | 作用 |
|---|---|
| `plugin.js` | 唯一入口：内核工具面 + 控制台 API |
| `cordis.patch.yml` | 只插一条 `engram` 行（裸包名） |
| `kernel/` | 引擎：存储分片、检索与排序、簇路由、沉淀、反馈、技能、时效、Git 同步、被动召回 |
| `ui/shell.js` | 控制台 API 外壳 |
| `ui/live.js` / `ui/mock.js` | 数据源：真实库 / 内置示例数据（mock 只用于看界面） |
| `client/` | 控制台界面源码（按模块拆分的客户端 bundle） |
| `client.js` | 客户端 bundle 构建产物（DSH 模块加载器入口） |
| `docs/images/` | README 配图（SVG） |
| `tools/` | 构建、发布与评测脚本：`build-release.mjs` / `publish-release.mjs` / `run-tests.mjs` / `eval-*.mjs` / `migrate-*.mjs` |

<a id="changelog"></a>
## 版本记录

README 只讲当前能力，不再逐版罗列。当前版本以包根 `package.json` 为准；每个版本具体改了什么，唯一发布记录在同仓 `main` 发布线工作树的 `.release/RELEASES.md`。开发线 `dev` 上的 `RELEASES.md` 只是历史快照，不再追加版本记录。

---

<a id="credits"></a>
## 借鉴与致谢

这个插件是长期迭代出来的，不少设计来自公开项目与 DSH 生态。写清楚借了什么，免得以后当成原创；完整清单（含论文与方法来源、许可证）在 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

| 来源 | 借了什么 | 体现在哪 |
|---|---|---|
| [asdfd3/3d-memory-sea](https://github.com/asdfd3/3d-memory-sea) | 星海式关系图：球面簇布局、真三维透视投影、轨道旋转 / 滚轮推拉、按深度遮挡、流光与景深 | 控制台「记忆图谱」三维关系图（0.9.0 起） |
| [Yuuyuko-uu/dsh-xingxi](https://github.com/Yuuyuko-uu/dsh-xingxi) | 悬停只亮邻居其余压暗、越新越亮的新近度表达、镜头自动适配 | 记忆图谱星海交互（0.10.0 起） |
| [DeepSeek Harness](https://github.com/deepseek-ai) | 插件双半结构、`dsh.client` bundle 约定、`sidebar.panellist` 只返回图标本体的契约 | `plugin.js` / `client.js` 的整体形态 |
| dsh-superAgent-yh（同作者） | 控制台外壳：顶部品牌行 + 浮动横向页签、页签与内容的留白体系 | 控制台外壳（0.48.0 起） |
| [omdsh-dev/dsh-mnemon](https://github.com/omdsh-dev/dsh-mnemon) | 本插件早期是它的记忆空间 Provider；分类型、按簇召回、经验与技能分层都从这套思路长出来 | kernel 的类型 / 簇 / 技能模型（0.11.0 起解耦，不再依赖） |
| [libiwolve/dsh-experience-library](https://github.com/libiwolve/dsh-experience-library) | 「程序性经验」与「陈述性记忆」分层的定位；三层检验（清单可见 → 触发翻书 → 抽样验证）与「空闲派活」思路（本包未实现空闲派活，只作调研对照） | 经验分层与召回口径 |
| [creativedswork/dsh-expmem](https://github.com/creativedswork/dsh-expmem) | 经验记录的信任状态与「取代」关系只追加不改写；recency / importance / relevance 三因子思路（本包用 JitRL 的 Â 排序，未采用其打分） | `superseded` 语义与召回对照 |
| [pk14742952-AD/dsh-host-rsi](https://github.com/pk14742952-AD/dsh-host-rsi) | L1 / L2 / L3 信号阶梯与「未验证进隔离区」的取舍（本包 `engram_feedback` 只取「用后回报」这一层） | 反馈与置信度 |
| [GIT121995/dsh-memory-gate](https://github.com/GIT121995/dsh-memory-gate) | 「检索到 ≠ 注入」的裁决立场；用后 helped / harmful 反馈修正置信度的思路（本包用 EMA 修正回报 G，实现自写） | `engram_feedback` 与注入边界 |
| [superSizzzz/dsh-pitfalls](https://github.com/superSizzzz/dsh-pitfalls) | 负样本档案例（现象 / 根因 / 解法）的结构；「宁可空手也不给错答案」的检索阈值口径 | 召回阈值与失败经验记录 |
| [zilliztech/memsearch](https://github.com/zilliztech/memsearch) | memory → skill 自进化路线的方向对照 | 沉淀技能的整体方向 |
| [EvoMap/evolver-dsh-plugin](https://github.com/EvoMap/evolver-dsh-plugin) | 按证据分级（L1 检查通过 / L2 改动保留 / L3 用户纠正）给策略打分的做法（本包只保留 outcome 与用后反馈两层） | 回报 G 的分级思路 |
| [babushkai/jitrl-skill](https://github.com/babushkai/jitrl-skill) | 同一 JitRL 算法在 Claude Code 上的实现形态（双索引 / episode 加权 / 动态阈值）与「用上下文注入近似 logit 调整」的说明 | 被动召回与 kernel 对照（kernel 为独立实现） |
| [Phant0Meow/dsh-meow-memory](https://github.com/Phant0Meow/dsh-meow-memory) | 七层记忆与 lesson 层的分层方式；dream 整理调度思路（本包未实现调度） | 分层与时效治理参考 |
| [bugtakue/dsh-ronge-adaptive-skill-archive](https://github.com/bugtakue/dsh-ronge-adaptive-skill-archive) | 技能推荐 + 经验权重学习 + 探索配额的方向对照（本包未实现探索配额） | 技能推荐方向 |
| JitRL：Just-in-Time Reinforcement Learning | `kernel.js` 的数学映射：状态抽象、折扣回报、非参数 critic、Â = Q̂ − V̂（[arXiv:2601.18510](https://arxiv.org/abs/2601.18510)） | `engram_recall` 的排序依据 |
| 前身 `dsh-exp-lib-provider`（同作者） | `exp-lib.json` 存储格式、反馈学习率、退休 / 取代语义 | `kernel/store.js` 兼容路径，源码用 `@legacy-provider` 标注 |

表里标「本包未实现」的只是方向对照，不当作能力宣称。

记忆图谱关系图的**配色不借任何预设主题**：默认直接读 DSH 运行时的主题 token，跟随当前主题变化；预设配色只在手动选择时接管。

### 历史沿革

1. `dsh-exp-lib-provider`：作为 dsh-mnemon 的记忆空间 Provider，只提供数据面。
2. `dsh-engram` 0.1–0.10：独立成「引擎」+「控制台外壳」两个插件。
3. `dsh-engram` 0.11 起：合并为**一个插件**（工具面 + 控制台同包同入口），与记忆插件彻底解耦。

<a id="license"></a>
## 许可

MIT，第三方声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
