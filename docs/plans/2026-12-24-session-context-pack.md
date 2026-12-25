# dsh-engram（忆痕）会话上下文整理包

> 生成时间：2026-12-24（GMT+8）
> 用途：将本会话已有上下文完整整理为可直接保存、后续可直接作为上下文复用的 md 文档。
> 性质：**仅做整理与打包，不执行修改、不新增结论**。所有条目均来自本会话原始消息、源码核对与实测记录；缺失或不确定的信息标注「未提供/待确认」。
> 会话中曾出现两次模型限流（429）与一次用户打断，未造成产物丢失；本会话的源码、配置与真实记忆库均未改动。

---

## 1. 背景与目标

### 1.1 项目背景

- 分析对象：`C:/Users/yh/Documents/workSpace/Public AI Agent workspace/WorkDeepSeek/插件/dsh-engram`（忆痕 v5）。
- 项目自述：在 `docs/architecture/blueprint-v5.md`（重构总图 v5）上从空树重建的活动实现：自持内核、可替换的领域包、Server/Client 两个薄适配器，共享一张可追溯的 GAM 图谱；不再沿用 0.61.1 的目录、数据模型与代码。
- 当前仓库为单体仓库，共 21 个包，由 `dsh-engram/src/index.js` 中的 `createEngramRuntime` 按固定顺序一次性装齐；基线测试 **843/843**、client-shell **16/16**。
- 三处不在 `packages` 里但影响理解的内容：
  - `dsh-engram` 适配器混有 386 行宿主核心与 3556 行 `client.js`；
  - `.release/kernel/` 为旧版隐藏工作树，含可参考的排序与预算策略，新代码未使用它；
  - `docs/architecture/blueprint-v5.md` 中「睡后整理只产候选」「技能草案永不自动成为 active」等规定，与用户零人工目标存在冲突。
- 会话起点是用户提供的项目测试报告（原文要点见 §6.1）。

### 1.2 用户给出的目标

- 用户最初要求：分析测试报告与项目实现。
- 随后明确目标（原话）：「我需要的是零人工参与的，可用的。可靠的，不会塞满上下文的。」
- 理想召回时机（原话）：「任何时候，不管是我说完话之后，还是模型在思考的时候，只要是检测到了相应的语义就会触发」「就像人类在思考时记忆的关系一样」「不是用户说完话之后召回，不管是用户说完话之后，还是模型在思考的时候，都可以召回」。
- 用户指出大版本修改后召回不及时（原话）：「什么时候召回也是我一直纳闷的点。每次我做完大版本修改，它的召回都会很迷惑，没有其他记忆软件那么及时」。
- 用户给出架构宗旨（原话）：「一个功能，一个插件」「分清楚一个完整的功能，是一个插件」「插件之间互相独立，少了哪个都没有关系」。
- 用户提出引擎构想（原话）：「我想把这些核心功能插件统一起来，当然它们也还是插件，统一为引擎模块。引擎的内部还是由功能插件组成。如果引擎插件之间无法彻底解耦的，就合并成一个插件。其他普通的插件，围绕引擎去工作。」
- 用户对引擎的最终界定（原话）：「引擎就是写好了，就不要老动的东西啊」「把真正核心的不变的统一的共性的拆出来做引擎」「很多功能我觉得都可以算进引擎里啊，比如将L0层的记忆按照gam架构整理这种，所有的记忆都会用到的功能」。

### 1.3 会话演进主线

1. 测试报告对照源码 → 确认「索引不一致」与「全部候选未生效」两个问题。
2. 用户纠正方向（零人工）→ 收回「人工审核、批量 promote」建议，改为自动治理、统一索引、最小披露。
3. 召回时序讨论 → 从「每轮开始召回」推进到「无回合边界的持续语义联想」。
4. 上下文爆炸担忧 → 区分「高频联想」与「低频少量注入」，提出六道限制。
5. 用户提示旧版排序算法 → 只读分析 `.release/kernel/`，提取可继承的纯策略。
6. 写计划书 → 产出 `docs/plans/2026-12-24-zero-human-continuous-recall.md`（v2，430 行）。
7. 核实内核与插件独立性 → 真实内核拔插件实测，结论「不符合」。
8. 依据 v5 蓝图与 HTML 总图重梳功能清单 → 用户逐条修正依赖包归属、引擎边界与结构层次。
9. 本轮：将全部上下文整理为本文档（仅整理打包）。

---

## 2. 用户需求与约束

### 2.1 产品目标（用户原话归纳）

| 编号 | 需求 | 原文依据 |
|---|---|---|
| R1 | 零人工参与 | 「我需要的是零人工参与的，可用的。可靠的，不会塞满上下文的。」 |
| R2 | 可用、可靠 | 同上；「自动生效／拒绝／替代旧记忆」，不需要模型主动调用「记住」工具 |
| R3 | 不会塞满上下文 | 同上；「这样会不会造成上下文爆炸呀」 |
| R4 | 持续语义联想召回，无回合边界 | 「任何时候，不管是我说完话之后，还是模型在思考的时候，只要是检测到了相应的语义就会触发」「就像人类在思考时记忆的关系一样」 |
| R5 | 大版本修改后召回要及时 | 「每次我做完大版本修改，它的召回都会很迷惑，没有其他记忆软件那么及时」 |
| R6 | 参考旧版排序算法 | 「有藏起来的旧版排序算法，可以参考一下」 |

### 2.2 架构约束（用户原话，按时间顺序）

| 编号 | 约束 | 原文 |
|---|---|---|
| C1 | 一个完整功能 = 一个插件 | 「宗旨是一个功能，一个插件」 |
| C2 | 插件互相独立，可缺席 | 「分清楚一个完整的功能，是一个插件；插件之间互相独立，少了哪个都没有关系」 |
| C3 | 核心不支持时后续再谈核心怎么改 | 「如果当前的核心不支持这么做的话，就核心该怎么改，我们后续再交谈」 |
| C4 | 依赖包除外，不适用独立性标准 | 「依赖包除外，这个没有办法，无法避免」 |
| C5 | 界面合并为一个插件 | 「1合并成一个『界面』插件」 |
| C6 | 模型工具入口与宿主接入是两个功能 | 「2两个」 |
| C7 | 其他功能与未来功能以 v5 计划书（含 HTML 版）为准 | 「然后关于其他功能，以及未来会有的功能，你都可以从v5计划书中找到，还有一个HTML计划书呢」 |
| C8 | 依赖包按核心层插件包理解，不必合并成一个包 | 「这些算是核心层的插件包了吧？」（后续提出「依赖包合成一个依赖插件吧……以后如果有单独的修改也不能干扰到其他依赖」，随即叫停并问「等等，依赖，也分功能吗？」；核对后建议不合并、装配清单编为一组，用户未再反对，随后称其为「核心层的插件包」；**是否最终不合并：待确认**） |
| C9 | 核心功能插件统一为引擎模块 | 「我想把这些核心功能插件统一起来，当然它们也还是插件，统一为引擎模块。引擎的内部还是由功能插件组成。如果引擎插件之间无法彻底解耦的，就合并成一个插件。其他普通的插件，围绕引擎去工作。」 |
| C10 | 引擎 = 写好后不常动的东西，只收不变、统一、共性 | 「不能这么算啊？引擎就是写好了，就不要老动的东西啊。拆，要拆，记忆、经验、技能还有以后可预测的新功能，v5里有写。把真正核心的不变的统一的共性的拆出来做引擎。」 |
| C11 | 8 个依赖包应计入引擎 | 「那8个依赖不算引擎吗？还只是游离在外的依赖？」 |
| C12 | 「所有记忆都会用到的功能」也应算进引擎 | 「很多功能我觉得都可以算进引擎里啊，比如将L0层的记忆按照gam架构整理这种，所有的记忆都会用到的功能。我不是说过了『把真正核心的不变的统一的共性的拆出来做引擎。』」 |

### 2.3 用户自定义工作规则（本会话中实际执行的）

- 开场先查工作区根 `项目信息.md` 的「主线／现状／当前交接」三节；回复正文含「项目信息：已建／已存在／不适用（附路径）」，收场回复含交接体量行。
- 项目信息主文件不超 25KB，交接段不超 4KB；超限时整段搬入 `归档/项目信息-YYYY-MM.md`，原位留指针。
- 每次修改 Git 提交（本会话未做提交，因仓库已有二十多个遗留未提交改动，不只在本次范围内）。
- 用户手改过的内容未经要求不动；备份落工作区内独立目录。

---

## 3. 关键技术信息

### 3.1 当前项目结构（21 个包）

| 层 | 包 | 作用 |
|---|---|---|
| 内核 | `engram-kernel`、`contracts` | 内核管插件启动、隔离和健康；契约包只定义各服务名称与方法清单 |
| 基础依赖（8 个） | `sqlite-store`、`content-fs`、`schema-registry`、`gam-graph`、`write-gate`、`governance`、`feature-switch-hub`、`embedding-local` | 存储、文件、校验、图、写入门禁、治理、开关、向量计算 |
| 领域包 | `memory-pack`、`experience-pack`、`skill-pack` | 三类记忆各自的生命周期 |
| 功能 | `index-engine`、`disclosure-gate`、`sleep-runtime` | 检索索引、按引用读取正文、会话结束后提取候选 |
| 接口 | `view-api`、`ui-shell`、`command-api` | 界面数据、界面外壳、界面发出的命令 |
| 适配 | `server-adapter`、`client-adapter`、`dsh-engram` | 把上面的能力接给模型和 DSH 宿主 |

### 3.2 8 个依赖包的职责与依赖范围（本会话核对）

| 类别 | 包（`package.json` name） | 职责 | 自身依赖 | 使用方数量 |
|---|---|---|---|---|
| 纯存储 | `engram-sqlite-store`（`packages/system/sqlite-store`） | SQLite 结构化存储，WAL、迁移、事务、备份 | `engram-contracts` | 9 |
| 纯存储 | `engram-content-fs`（`packages/system/content-fs`） | 不可变 SHA-256 内容寻址 blob 存储 | `engram-contracts` | 4 |
| 纯存储 | `engram-schema-registry`（`packages/system/schema-registry`） | 运行时类型化 GAM 数据校验 | `engram-contracts` | 5 |
| 记忆数据基础 | `engram-gam-graph`（`packages/system/gam-graph`） | GAM 节点、修订、边与 outbox 存储 | `engram-contracts`、`engram-sqlite-store` | 8 |
| 记忆数据基础 | `engram-governance`（`packages/system/governance`） | 来源、证据、评审、反馈、运行记录 | `engram-contracts`、`engram-sqlite-store` | 7 |
| 记忆数据基础 | `engram-write-gate`（`packages/system/write-gate`） | GAM 写命令的唯一入口 | `engram-contracts`、`engram-gam-graph`、`engram-schema-registry` | 4 |
| 横切设施 | `engram-feature-switch-hub`（`packages/system/feature-switch-hub`） | 持久化功能开关与依赖感知生效值 | `engram-contracts`、`engram-sqlite-store` | 11 |
| 横切设施 | `engram-embedding-local`（`packages/system/embedding-local`） | 本地确定性多语言向量 | `engram-contracts`、`engram-feature-switch-hub` | 2 |

层级关系：三个纯存储包只依赖契约；`gam-graph`、`governance`、`feature-switch-hub` 建在 `sqlite-store` 上；`write-gate` 和 `embedding-local` 建在更上一层。

### 3.3 各功能插件的实际 `inject` 声明（本会话核对）

```text
system/index-engine/src/plugin.js:12
  inject: ['sqliteStore', 'gamGraph', 'embeddingLocal', 'featureSwitches', 'contentFs']
system/disclosure-gate/src/plugin.js:12
  inject: ['featureSwitches', 'gamGraph', 'indexEngine', 'governance', 'contentFs']
system/sleep-runtime/src/plugin.js:12
  inject: ['sqliteStore', 'governance', 'featureSwitches', 'memoryPack', 'experiencePack', 'skillPack', 'indexEngine']
system/view-api/src/plugin.js:7
  inject: ['gamGraph', 'governance', 'featureSwitches']
system/command-api/src/plugin.js:7
  inject: ['memoryPack', 'experiencePack', 'skillPack', 'featureSwitches']
packs/experience/src/plugin.js:16
  inject: ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore']
packs/memory/src/plugin.js:19
  inject: ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore']
packs/skill/src/plugin.js:16
  inject: ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore', 'contentFs']
adapters/client-adapter/src/plugin.js:7
  inject: ['uiShell', 'commandApi']
adapters/server-adapter/src/plugin.js:7
  inject: ['disclosureGate', 'sleepRuntime']
```

关键结论：三个领域包只依赖核心底座、彼此不依赖；`disclosure-gate` 把 `indexEngine` 列为必需；`sleep-runtime` 把三个领域包和 `indexEngine` 列为必需；`command-api` 把三个领域包列为必需；`server-adapter` 把 `disclosureGate` 与 `sleepRuntime` 列为必需。

### 3.4 内核当前能力（实测）

- `inject` 只有必需依赖；`required: false` 探测仍停在 pending。
- 等待依赖不受 `timeoutMs` 约束：设 200ms 启动超时、等依赖 900ms 后仍是等待状态且无报错。
- 内核自带 `capabilities` 能力槽和 `contracts` 契约登记，但生产代码中登记数为 0。
- `createEngramRuntime` 写死 19 个插件，按固定顺序逐个等待全部启动，任何一个失败就整体关闭。
- 功能开关只能让功能在运行时关闭，插件仍必须全部装齐才能启动，不能替代插件缺席。
- 运行环境需 Node ≥24（系统另有 `C:/Program Files/nodejs` 的 v24.22.0）。

### 3.5 根因：GAM 与派生索引缺少统一投影

```text
会话完成 → sleep 提取 → candidate / draft
                         ↓ 人工审核
                    GAM 中变为 active
                         ↓
                 写入 gam_outbox
                         ↓
                 没有生产消费者
                         ↓
              索引仍是旧版本，find 查不到
                         ↓
             下一次成功 sleep 全量 rebuild
                         ↓
                      才能召回
```

- 蓝图要求「每次状态变化追加事件并写 outbox 更新索引」「sleep 阶段执行索引增量」；GAM 确实写入 `node.created/node.revised/node.transitioned` 等 outbox 事件，但**当前没有对应的索引消费与确认机制**。
- `find/open/read` 会按 GAM 当前状态再过滤，因此旧事实立即消失、旧引用立即失效，但新记录尚不在旧索引里。
- 现有 843 条测试全绿仍未发现：Command API 测试主要断言状态；Disclosure 测试在检索前显式调用 `index.rebuild()`；`host-wiring.test.js:17` 手工重建索引后再验证。均绕过了「写入后不再手工重建」路径。
- `sleep-runtime.js:237-239` 捕获索引重建异常后放进 `stats.index`，仍返回 `status:'succeeded'`，使索引过期更隐蔽。

### 3.6 召回时序与上下文控制

当前实际时间顺序（大版本修改被放大）：

```text
第 N 轮开始：用「最后一条用户消息」搜索旧索引，命中只注入引用
第 N 轮执行：不根据修改的文件、工具结果、最新决定更新记忆或重新召回
第 N 轮结束：异步 sleep 提取，只生成 candidate / draft；重建索引但候选不可召回
第 N+1 轮开始：不等待第 N 轮 sleep 完成，可能继续搜索旧索引
```

四个不同时间点：`记忆写入 → 进入可检索索引 → 自动命中引用 → 模型读取正文`。

已讨论的六道上下文限制：命中不等于注入；按「记忆 ID＋版本」只注入增量；请求级临时工作记忆（非永久追加会话历史）；T0–T3 共享累计 token 硬预算；默认只浮现极简短记忆卡；防止联想链自我放大（忆痕自己注入的内容不得再作为触发语义，图遍历层数、激活次数、候选数均需限制）。

工程边界：不能读取模型隐藏的思考过程，只能在可观察的思考步骤、工具调用与结果之间触发；已发出的请求不能中途改写，必须在下一次请求发出前完成召回和注入。

### 3.7 v5 蓝图与 HTML 总图核对要点

两份文档：`docs/architecture/blueprint-v5.md`（132 行，文字版）与 `docs/architecture/assets/blueprint-v5.html`（HTML 总图），内容一致。

- §3：内核不认识 memory、experience、skill；未来包只设计封存不实现：Persona、Image、Video、Emotion、Social、第三方；独占能力槽 `engram.memory`、`engram.experience`、`engram.skill`、`engram.skill.host`，未来类型使用开放命名空间；数据归属按 `typeId + schemaVersion`，停包后数据保留为 dormant；每个插件独立 Fiber，失败隔离。
- §5：「三者共享图、索引和披露契约，不是三套独立系统。」§5.1 睡后整理：`抽取 → 去重/冲突 → 各包判门槛 → 知识写 GAM → 索引增量`；单飞锁、幂等、失败不丢游标、单条隔离、审计模型与花费。§5.2 检索：`本轮输入加有界工作上下文`，本地多语言语义为主、精确词法辅助、沿 GAM 走一层、阈值校准，只返回 CandidateRef。§5.3 注入与披露 T0–T3（记忆/经验/技能共用）：T0 零注入；T1 固定预算普通来源消息加短期引用；T2 记忆只给主题/条数、经验给条件标签、技能给名称/一句话/章节标题/资源路径；T3 显式读取正文，预算不足整次拒绝不截断。
- §6：记忆 `candidate → active → contested / superseded / expired → retired`（另有 rejected）；经验需多条独立证据和真实成败；自管技能草案永不自动 active；外部技能不改源文件；「每次状态变化追加事件并写 outbox 更新索引；冲突不覆盖旧条，历史不抹。**门槛由各包定义，内核只记录通用状态、版本和审计。**」
- §9：人格是未来包，核心不建 persona 表或状态机；内核只预留常驻投影端口 `ContextProjector`（固定预算、来源、开关、政策）；图片为 asset 节点＋原图 sha256；视频为 asset＋time-indexed segment 节点；情感为带 TTL、主体、来源的观察节点；社交为 person/group/relation/norm/obligation 类型化节点与边；「都通过 extension manifest / ports 接入，不改核心」。
- §10：五个工作面＝知识地图/星图（只读）、沉淀台（复核）、技能管理（CRUD/启停）、运行轨迹、控制台。蓝图写的是「界面外壳加六个各自独立的界面插件」，与用户决定的「合并成一个界面插件」有出入，重写计划书时需同步修改蓝图。
- 「只产候选」「技能草案永不自动 active」与零人工目标有出入，需同步修改蓝图。

### 3.8 旧版排序算法（`.release/kernel/`，只读分析）

旧版不是单一排序公式，而是「查询规划 → 候选召回 → 相关性校准 → 图关联 → 注入预算」的分层策略：

| 旧版文件 | 可继承的思想 |
|---|---|
| `continuity/query-planner.js` | 先判断是否值得检索；过滤客套话和无信息量输入；查询文本有长度、通道、超时和数量限制 |
| `continuity/relevance-calibration.js` | 原始向量相似度和 RRF 排名不等于可信相关度；不确定就弃权；第一名与竞争者拉不开差距也不注入 |
| `retrieval-graph/retriever.js` | 主题锚定后沿图扩展，按关联深度衰减，再结合时间、关系角色和置信度排序 |
| `m4/heat.js` | 使用与反馈形成记忆热度，按半衰期衰减；模型自我反馈降权，纠正和错误反馈提高负权重 |
| `continuity/budget.js` | 真实 token 预算、材料完整接纳、关联内容最多两条、不同内容分槽控制 |
| `passive-recall.js` | 多查询合流、已出现内容去重、冷却、负反馈降权、低分保持沉默 |

不能直接照搬：`query-planner.js` 会把「继续、接着做、下一步」直接判为不检索；`memory-association.js` 部分路径仍按词面覆盖率排序；旧记忆卡含大量 ID/哈希/来源/权限元数据；热度算法与校准阈值在源码中标为未校准参数；多套旧排序不能全部叠加。

继承方式（已讨论）：抽纯策略形成统一管线 `当前语义快照 → 查询规划与无意义触发抑制 → 词法／语义候选 → GAM 图关联扩散与衰减 → 校准后的相关性裁决（不确定则弃权） → 已浮现内容去重与反馈降权 → 统一 token 预算 → 少量临时注入`；不让新系统反向依赖 `.release`。

---

## 4. 已讨论的方案与决策

### 4.1 用户已明确拍板的决定

| 决定 | 内容 |
|---|---|
| 目标口径 | 零人工参与、可用、可靠、不塞满上下文；「自动治理、写读一致性、有效且受限的上下文披露」三条主链闭合，不看人工审核管理台 |
| 召回口径 | 无回合边界的持续语义联想；用户说话与模型思考是平级触发来源；「高频联想、按需浮现、只给增量、请求级临时注入、全过程硬预算」 |
| 独立性范围 | 基础依赖包除外，不适用「插件互相独立、少了哪个都没有关系」标准 |
| 界面 | `view-api`、`ui-shell`、`client-adapter` 合并成一个「界面」插件，五个工作面作为内部面板 |
| 模型工具入口与宿主接入 | 分成两个独立功能插件 |
| 功能与未来功能来源 | 以 v5 蓝图（文字版与 HTML 总图）为准 |
| 引擎定义 | 引擎是写好后不常动的部分，只收「真正核心、不变、统一、共性」、所有记忆都会用到的功能；引擎内部仍由插件组成；引擎插件之间无法彻底解耦的合并成一个插件；普通插件围绕引擎工作 |
| 记忆类型归属 | 记忆、经验、技能以及 v5 里可预测的新功能不算引擎，要拆出去做独立插件 |
| 8 个依赖包归属 | 用户追问「那8个依赖不算引擎吗？」后，助手提案：算进引擎；**用户尚未回复确认** |
| L0 整理归属 | 用户指出「将L0层的记忆按照gam架构整理」这类所有记忆都会用到的功能应算进引擎；助手据此提出新增「图整理」插件；**用户尚未回复确认** |

### 4.2 已收回或被用户纠正的提案（保留记录，避免重复提出）

1. **「候选必须人工审核，批量 promote 处理 151 条」** —— 与零人工目标冲突，助手已明确收回；151 条应视为自动治理缺失造成的积压，不应交给人批量审核。
2. **「引擎 = 记忆、经验、技能＋自动记忆生产＋召回引擎（5 个插件）」** —— 用户纠正：引擎是写好后不常动的东西，记忆类型不该算进去。
3. **「新的记忆类型插件算进引擎」** —— 同上，已纠正。
4. **「引擎只含 2 个机制插件，8 个依赖包留在外面」** —— 用户纠正：依赖包应算进引擎。
5. **「引擎 10 个插件＝8 依赖＋2 机制」** —— 用户纠正：「将L0层的记忆按照gam架构整理」这类所有记忆都会用到的功能也应算进引擎。
6. **「8 个依赖包合成一个依赖插件」** —— 用户提出后随即打断并自问「等等，依赖，也分功能吗？」；助手核对后建议不合并、装配清单编为一组，用户随后将其称为「核心层的插件包」。**最终是否不合并：待确认**。

### 4.3 已落盘的计划书（v2，早于引擎讨论，尚未按最新引擎结构重写）

文件：`dsh-engram/docs/plans/2026-12-24-zero-human-continuous-recall.md`（430 行，未提交 Git）。

- 功能归属（v2 口径）：`index-engine` 内部加索引同步；新包 `packages/system/memory-autopilot` 取代 `sleep-runtime`；新包 `packages/system/association-recall` 承接持续联想召回（迁移旧版排序和预算策略）；`disclosure-gate` 保留并补极简语义卡；三个领域包各自独立；`dsh-engram` 为薄适配层；内核只管插件生命周期与可选能力发现。
- 内核四项不支持：依赖只能是必需；组合壳等全部插件就绪；`sleep-runtime` 硬性依赖三个领域包；没有「功能不可用但插件本身健康」的统一状态。
- 实施顺序：**M0** 定核心方案＋实测宿主能否在下一次模型请求前临时注入；**M1** 索引同步；**M2** 自动记忆即时路径；**M3** 持续联想最小闭环；**M4** 完整自动治理＋重放真实库 151 条未生效记录；**M5** 长回合与大版本修改后的项目状态更新；**M6** 召回质量、官方技能入口替换、发布硬化。
- 第 3 节有「拔掉任一插件后哪些能力必须继续、哪些允许降级」的表；第 4 节列核心改造议题，未替用户定方案。
- 注意：该计划书成文于用户重新界定引擎之前，其包划分与最新引擎讨论**不一致**，重写时需同步。

### 4.4 最新引擎提案（11 个插件，待用户确认是否有遗漏）

助手按「所有记忆都会用到」列出，引擎从 10 个插件变成 11 个＝8 个底座＋3 个机制：

| 引擎内功能 | 做什么 | 现在在哪里 |
|---|---|---|
| 存储 | 数据库事务、迁移、备份；按内容存放正文 | `sqlite-store`、`content-fs` |
| 数据校验 | 检查写入数据格式 | `schema-registry` |
| 图结构 | 记忆节点、版本、关系、事件 | `gam-graph` |
| 写入入口 | 所有写入的统一入口，历史不覆盖 | `write-gate` |
| 来源、证据与反馈记录 | 记录来源、证据、反馈 | `governance` |
| 功能开关、向量计算 | 开关和本地向量化 | `feature-switch-hub`、`embedding-local` |
| 自动生产 | 在合适时机从会话提取原始记忆 | `sleep-runtime`，需改写 |
| **图整理** | 把原始记忆整理进图：归入主题、判重判冲突、建立关系、挂来源与证据、确定状态 | **现在没有独立这一块**，分散在自动整理和三个记忆包里，需新建 |
| 召回引擎 | 建索引、检索、联想、排序、控制注入量、按引用读取正文 | `index-engine`、`disclosure-gate`＋待新增的持续联想召回 |

前六行对应 8 个底座插件，后三行对应 3 个机制插件。

「图整理」单独成插件的理由（已讨论）：所有写入方式（自动提取、模型工具写入、界面录入）都要经过同样的整理过程，而当前自动整理只处理自动提取；三个记忆包各自重复实现了生效、拒绝、替代、过期、退休等相似操作，通用操作应收到引擎，各记忆类型只保留自己的规则（例如什么条件可以生效）。

引擎外插件（提案）：
- 记忆类型插件：记忆、经验、技能及以后新类型，每种只提供自己的规则（数据格式、生效条件、展示内容）。
- 普通插件：界面、模型工具入口、宿主接入、第三方。

助手对「L0」的说明：蓝图和代码里都没有「L0」这个词，按「刚提取出来、还没整理的原始记忆」理解；用户未确认该理解。

### 4.5 内核改造方向（已讨论，未定方案）

1. 依赖分必需和可选；可选依赖缺席时插件照常启动，只是对应能力关闭。
2. 等待依赖要有上限和明确状态；超时后标记「功能不可用」，不能无声等待。
3. 组合壳按清单装配；允许省略插件，只有关键插件（存储）失败才整体拒绝启动。
4. 拆开三个捆绑包：`command-api` 按领域拆开注册；`server-adapter` 检索和读取工具不再依赖 sleep；`sleep-runtime` 三个领域包和索引改为可选依赖。
5. 引擎做到「不用常改」的前提（本会话指出）：自动记忆生产与召回引擎不得写死「记忆、经验、技能」清单，要自动发现当前装了哪些记忆类型；现在自动整理写死了这三种，少任何一个都不启动，这是重写时的主要工作量。
6. 蓝图两处需同步修改：界面合并成一个插件；睡后整理只产候选与零人工目标冲突。

---

## 5. 涉及的文件 / 模块

### 5.1 本会话新建或修改的文件

| 路径 | 性质 | 说明 |
|---|---|---|
| `dsh-engram/docs/plans/2026-12-24-zero-human-continuous-recall.md` | 新建（未提交 Git） | 零人工持续联想改造计划书 v2，430 行；成文早于引擎讨论，待按最新结构重写 |
| `dsh-engram/项目信息.md` | 多次更新交接段 | 记下用户决定、内核独立性实测结论、重新梳理进度、引擎提案；交接段上限 4KB，期间按规则整段搬移旧记录 |
| `C:/Users/yh/Documents/workSpace/Public AI Agent workspace/WorkDeepSeek/插件/归档/项目信息-2026-12-dsh-engram.md` | 新建并追加 | 从 `dsh-engram/项目信息.md` 交接段整段搬入的两条 K8c-14 星图移植记录、及一条 2026-12-24 界面复核记录；原位留指针 |

本会话**未修改**源码、配置、蓝图、真实记忆库；未做 Git 提交；实测临时数据目录均在系统临时目录创建并已删除。

### 5.2 本会话读取或核对过的关键文件

| 文件 | 用途 |
|---|---|
| `dsh-engram/README.md`、`package.json` | 项目定位、里程碑分组、工作区与脚本 |
| `dsh-engram/项目信息.md`、`项目清单.md`、工作区根 `_索引.md` | 项目状态与索引 |
| `dsh-engram/docs/architecture/blueprint-v5.md`、`docs/architecture/assets/blueprint-v5.html` | 功能清单、三机制、生命周期、未来记忆类型、五个工作面的依据 |
| `dsh-engram/docs/operations/k5b-disclosure-acceptance.md`、`k6-sleep-acceptance.md`、`k7c-command-api-acceptance.md`、`k8c2-integration-gaps.md`、`k8a-skill-consumer-precheck.md`、`docs/plans/2026-12-23-k6-sleep-runtime.md` | 验收口径与已知缺口 |
| `dsh-engram/packages/engram-kernel/src/kernel.js`、`capability.js`、`switch-manifest.js`、`vendor/cordis-core.js` | 内核依赖、能力槽、超时机制 |
| `dsh-engram/packages/adapters/dsh-engram/src/index.js`、`host-plugin-core.js`、`host-hooks.js`、`test/host-wiring.test.js` | 装配壳、宿主钩子、测试夹具 |
| `dsh-engram/packages/adapters/server-adapter/src/server-adapter.js`、`packages/adapters/client-adapter/src/plugin.js` | 工具注册、适配器依赖 |
| `dsh-engram/packages/system/{index-engine,disclosure-gate,sleep-runtime,command-api,gam-graph,write-gate,governance,view-api,feature-switch-hub,embedding-local,sqlite-store,content-fs,schema-registry}/src/*` | 索引重建、披露、sleep、命令、图、写入门禁、治理、核心依赖能力与 `inject` 声明 |
| `dsh-engram/packages/packs/{memory,experience,skill}/src/*` | 三类记忆的生命周期与 `inject` 声明 |
| `dsh-engram/.release/kernel/continuity/{query-planner,relevance-calibration,delivery-policy,budget,memory-association,assembler}.js`、`.release/kernel/{passive-recall,m4/heat,retrieval-graph/graph-recall}.js`、`.release/index.js`、`.release/package.json` | 旧版排序、校准、预算与热度策略 |
| `git worktree list`、`git ls-tree archive/pre-v5-0.61.1` | 定位旧版归档标签与工作树 |

---

## 6. 已有代码与报错信息

### 6.1 用户提供的测试报告（原始要点，逐项保留）

结论：**目前还不能算完善的记忆插件。** 忆痕已经能做到检索、读取、反馈、整理和持久化，但当前工作流还差两个关键环节：**新记忆不会自动生效，而且晋升后不能马上被召回**。

| 能力 | 结果 | 证据 |
|---|---|---|
| 工具注册 | 通过 | 当前会话实际可调用 `engram_find`、`open`、`read`、`feedback`、`sleep` 五个工具 |
| 检索与读取 | 正路径通过 | 隔离库中，对已生效记忆，按中文原句和改写问法都能找到；`read` 能读回正文，`find` 不会带出正文 |
| 多类型记忆 | 通过 | 生效后的 memory、experience、skill 都能被检索；技能正文和清单内脚本可读，清单外路径被拒 |
| 安全边界 | 通过 | 候选/草稿不可检索；伪造引用被拒；引用过期、替代后旧引用失效；新 dataRoot 看不到旧库 |
| 持久化 | 通过 | 重启运行时后三类生效记录仍可检索；旧签名引用失效 |
| 反馈与 sleep | 基本通过 | 反馈成功记录，非法 outcome 被拒；重复 sleep 不重复生成，并发第二轮返回 `SLEEP_BUSY` |
| 新记忆生效后即时可召回 | **失败** | 晋升返回 `state=active`，紧接着 `engram_find` 结果仍为 0；跑完下一次成功 sleep 后才变成 1。UI 使用的 `memory.promote` 命令路径同样复现 |
| 更正后即时召回 | **部分失败** | 被替代的旧事实立即消失、旧引用立即失效，但替代它的新事实也要等下一次 sleep 才能被找到 |
| 主动记忆与维护工具 | **缺口** | 模型没有「记住、更新、删除、合并冲突」的工具；UI 命令里 memory 也只有 promote/reject/retire，没有新增或编辑动作 |
| 检索结果可辨识度 | **不足** | memory 的 `find/open` 元数据只有 `kind/theme/count`，没有标题或摘要；同一主题多条时只能逐条读正文分辨 |

最关键的两个问题（报告原文）：
1. **当前真实库里的忆痕内容读不出来。** 验收末次只读复扫：**151 条全部未生效**——110 条 memory 候选、39 条 experience 候选、2 条 skill 草稿。真实会话调用 `engram_find` 返回空结果，与源码「只返回 active」一致，不是接口故障，而是没有内容走过审核生效。
2. **晋升后索引是旧的。** 测试中记录已经 active，但 `engram_find` 仍为空；只有成功完成一轮 `engram_sleep`，索引才重建并召回。生产代码里索引重建只挂在 sleep 收尾处，晋升命令本身不更新索引。

报告另记：真实后台自动整理在工作，测试期间真实库从 145 条增到 151 条，最近一轮 `deepseek-flash` 提取成功并产出 6 条候选；这些仍只是候选，不会自动进入可召回状态。临时测试脚本和隔离库已清理，未修改源码、配置或真实记忆库。报告建议：先修「晋升、替代、退场后索引即时更新」，再决定是否补模型可调用的显式记住/更正/删除工具和更可辨识的 memory 元数据。

### 6.2 源码定位与行号（本会话核对）

| 位置 | 观察到的行为 |
|---|---|
| `server-adapter.js:13-19` | 只注册 `find/open/read/feedback/sleep` 五个工具 |
| `disclosure-gate.js:126-136` | 只接受 `active` |
| `disclosure-gate.js:252-258` | memory 元数据只返回 `kind/theme/count` |
| `index-engine.js:289` | 默认也只查 `active` |
| `sleep-runtime.js:144-146` | 只调用 `capture/capture/draft` |
| `sleep-runtime.js:237` | 成功收尾时执行 `indexEngine.rebuild()` |
| `sleep-runtime.js:237-239` | 捕获索引重建异常放入 `stats.index`，仍返回 `status:'succeeded'` |
| `memory-pack.js:160-163` | 只完成评审与状态迁移 |
| `command-api.js:59-65` | 只透传领域方法 |
| `command-api.js:8-10` | memory 命令只有 `promote/reject/retire` |
| `host-wiring.test.js:17` | 手工重建索引后再启动验证 |
| `governance/src/governance.js` | 声明依赖 `gamGraph`，但代码里没有用到 |
| `gam-graph/src/graph.js` | 方法：`getNode`、`listNodes`、`listRevisions`、`listEdges`、`listOutbox`、`createNode`、`reviseNode`、`transitionNode`、`addEdge` |
| `write-gate/src/gate.js` | 方法：`submit`、`getCommand`、`listCommands` |
| `governance/src/governance.js` | 方法：`addSource`、`getSource`、`listSources`、`addEvidence`、`listEvidence`、`recordReview`、`listReviews`、`recordFeedback`、`listFeedback`、`startRun`、`finishRun`、`getRun`、`listRuns` |
| `memory/src/memory-pack.js` | 方法：`capture`、`get`、`list`、`promote`、`reject`、`resolveContest`、`contest`、`supersede`、`expire`、`retire`、`attachEvidence`、`recordFeedback` |
| `sleep-runtime/src/sleep-runtime.js` | 方法：`status`、`getCursor`、`skillProvenance`、`run` |

主要源码行数：`index-engine.js` 315、`disclosure-gate.js` 411、`sleep-runtime.js` 248、`memory-pack.js` 242、`experience-pack.js` 203、`skill-pack.js` 381；`dsh-engram/client.js` 3556 行、宿主核心 386 行。

### 6.3 实测记录与报错

1. **Node 版本问题**：首次拔插件实测基线未跑通，`sqlite-store` 报 `db.setAuthorizer is not a function`，导致后续插件连锁等待。改用 `C:/Program Files/nodejs/node`（v24.22.0）重跑后，基线 19/19 active。
2. **拔插件实测矩阵**（Node 24，系统临时目录跑完即删，基线 19/19 active）：

| 拔掉的插件 | 其余正常启动 | 受影响的插件 |
|---|---|---|
| `memory-pack`、`experience-pack` 或 `skill-pack` | 14 / 18 | sleep、command-api、server-adapter、client-adapter 停在等待 |
| `index-engine` | 15 / 18 | 披露、sleep、server-adapter 停在等待 |
| `embedding-local` | 14 / 18 | 索引、披露、sleep、server-adapter 停在等待 |
| `disclosure-gate` 或 `sleep-runtime` | 17 / 18 | server-adapter 停在等待，五个模型工具全部不可用 |
| `sqlite-store` | 2 / 18 | 16 个插件停在等待 |
| `feature-switch-hub` | 6 / 18 | 12 个插件停在等待 |
| `server-adapter` 或 `client-adapter` | 18 / 18 | 无影响 |

3. **卸载场景**：全部启动后停掉 `skill-pack` 或 `memory-pack`，依赖它的四个插件回到等待，`command-api` 的 `whenReady` 800ms 后仍未返回。
4. **内核探测**：`required:false` 探测仍 pending；`timeout-probe`（200ms 超时、等不存在的依赖 900ms）仍 pending 且无 error；`kernel.capabilities.listSlots().length = 0`、`kernel.contracts.size = 0`。
5. **脚本自身错误**：卸载场景脚本首轮写错一个键名导致中断，修正后单独重跑成功；临时目录已清理。
6. **429 限流**：两次回复被限流中断（提示重置时间 2026-12-24 20:50:11 UTC+8）；随后「继续」确认计划书与项目信息已落盘，无丢失。
7. **用户打断**：用户打断过一次助手回复（提出依赖包合并后随即叫停），并明确「等等，依赖，也分功能吗？」。

---

## 7. 待确认事项

| # | 待确认事项 | 当前状态 |
|---|---|---|
| 1 | 最新 11 个插件的引擎功能表「还有没有遗漏」 | 待确认（助手在上一轮直接提问，用户尚未回答） |
| 2 | 「L0 层的记忆」的定义 | 未提供 / 待确认：蓝图和代码里均无「L0」一词，助手按「刚提取出来、还没整理的原始记忆」理解，用户未确认 |
| 3 | 8 个依赖包最终是否全部计入引擎、是否仍保持 8 个独立插件而不合并成一个包 | 待确认（助手已提案「计入引擎＋保持独立、装配清单编为一组」，用户未明确回复） |
| 4 | 引擎内部是否拆成「自动生产」「图整理」「召回引擎」三个插件，以及是否还有别的共性功能需要并入 | 待确认 |
| 5 | 内核该怎么改（必需/可选依赖、等待超时与状态、按清单装配、能力槽/契约登记） | 未提供 / 待确认：计划书第 4 节只列议题，用户此前明确「核心该怎么改，我们后续再交谈」 |
| 6 | 宿主能否在下一次模型请求前临时注入内容、且自动注入内容不永久累积在会话历史中 | 未提供 / 待确认：M0 的前置实测尚未进行 |
| 7 | 引擎如何自动发现已安装的记忆类型，而不写死「记忆、经验、技能」 | 待确认（助手已指出这是重写时主要工作量，方案未定） |
| 8 | 蓝图两处冲突如何同步修改（界面合并为一个插件；睡后整理只产候选与零人工冲突） | 待确认 |
| 9 | 真实库现有 151 条未生效记录（110 memory 候选、39 experience 候选、2 skill 草稿）如何处理 | 待确认（助手明确不应人工批量审核，应视为自动治理缺失的积压，按 M4 重放；具体处理规则未提供） |
| 10 | 是否补模型侧主动维护工具与更可辨识的 memory 元数据 | 待确认：用户零人工目标后，助手已收回早期「先补工具」的建议，未再定论 |
| 11 | 计划书是否按最新引擎结构重写、何时重写 | 待确认：用户最新要求是「仅做整理与打包」，未授权重写计划书 |
| 12 | 本会话整理的上下文包后续保存位置与是否纳入项目文档体系 | 待确认（本文档为按用户要求生成的独立整理包） |
