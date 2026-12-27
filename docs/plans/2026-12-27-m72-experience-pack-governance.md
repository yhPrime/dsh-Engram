# M7.2 经验包成效方案（待审 · V2）：系统观测回流与自成长

> **修订 V2（用户裁定 2026-12-27）｜经验包＝自成长机制**：本版取代 V1，**删除一切“需要用户采纳／人工批准”的表述与流程**。helped/hurt/supports 由系统观测自动回流——召回、使用结果、会话结局自动记录，**不经用户点击**；达到 `verify` 门槛由系统自动转正。用户保留**监督权**（手动 weaken/retire/supersede），不是批准权。遥测改为自动事件采集，验收标准同步改写。
>
> 本版修订点（7）：1）删除用户/模型手点反馈、人工 verify/activate 作为成长前置的流程与验收；2）新增 `experience-growth-v1` 自动转正策略（达门槛自动 verified→active）；3）补齐四类系统自动生产者（蒸馏取证、召回观察、会话结局观察、成长执行）；4）lesson 遥测改为自动事件账，取消 adopted/rejected 用户反馈事件与按钮依赖；5）新增候选“观察态试用召回”，不靠人工点击、也不把 candidate 当 active 来拆原死锁；6）337 存量聚类/取证/处置去除“用户确认/人工挑选”前置，按自动观测与门槛成长；7）验收、不做什么与指标同步改为自动、可审计、用户只监督。

> 日期：2026-12-27。角色：M7.2 三包整顿·经验包规划员。状态：**仅供审阅的方案**，不代表已获实施、改库、部署或发布授权；本轮仅修订本文件，不改代码、不改其他文件、不写活库。
>
> 依据：[M7.2 诊断报告](../../_tmp/reloc/m72-diag-report.md)；[蓝图 v5](../architecture/blueprint-v5.md)（§5.1 睡后整理、§5.2 图整理、§6 生命周期）；[换地交接 §3](../operations/2026-12-26-relocation-handover.md)（经验包从记忆素材蒸馏）；[经验包 README](../../packages/packs/experience/README.md)。规则包与技能包见[规则包治理方案](./2026-12-27-m72-rule-pack-governance.md)、[技能包治理方案](./2026-12-27-m72-skill-pack-governance.md)；规则包仍由用户最终确认，本包的系统自成长不适用于规则。
>
> 证据口径：诊断是 2026-12-27 约 10:18–10:24（Asia/Shanghai）的副本只读快照，不是活库实时值；源码用于定位落点，不代表本轮运行测试或验证了真实桌面。

## 现状与病根

### 数据现状：337 条不是“经验无效”，是“没有自动证据与结果回流”

- `experience.lesson` 共 **337 条，全部是 `candidate`**；`verified=0`、`active=0`、`weakened=0`、`stale=0`、`superseded=0`、`retired=0`。创建时间 2026-12-23 12:21Z 至 2026-12-27 02:13Z；12-23 11 条、12-24 85 条、12-25 122 条、12-26 118 条、12-27 1 条。全部由 `experience-pack` 写入。
- 337 条的 `data_json` 只有 `text`、`title` 两个键（各 337 次）；节点数据里没有 `helped`、`hurt`、`supports`。**这本身不是 schema 漏列**：`experience.lesson@1` 是封闭字段集（`experience-pack.js:24–55`），支持/结果按设计存治理侧。准确读法是：**治理侧也没有任何一条 lesson 的 evidence/feedback**——`governance_feedback` 全表 0 行；`governance_reviews` 43 条与 lesson 无关（0）；`governance_evidence` 53 条全是 rule（0 为 lesson）；`gam_edges` 0 行。不存在逐 lesson 的 usage/citation/adoption 事件。
- 因此“337 条没有成效”只能写成：**从未转正、从未有真实结果或使用记录，产品无法展示成效**。不能写成“337 条有效 0 条”“每条 helped=0”“全是垃圾”。缺遥测 ≠ 无效；但无法度量就无法判断优劣、也无从说明投入产出。
- 经验读起来更像**任务技术笔记**：如“Draft Release 不创建 tag”“Hash locked SQLite DB via read-only snapshot”“Hash locked active engram.db”等，含大量 DSH/Engram 工程细节。它们有潜在价值，但价值类型、普适性和验证状态都未被区分；不应当作已生效的“经验”自动注入。

### 契约要求与代码事实：门槛存在，但当前自动路径走不到

- `ExperiencePack.verify` 要求：节点是 `candidate`；`governance.listEvidence({nodeId, stance:'supports'})` 的 `independenceKey` 去重后 **≥2**；`governance.listFeedback({nodeId})` 中 outcome 为 **`helped` 或 `hurt` ≥1**（`packages/packs/experience/src/experience-pack.js:396–411`，尤其 `:404–408`）；`neutral` 不作正向证明。`activate` 只接受 `verified → active`（`:412`）。
- 当前 `verify` **没有检查 `contradicts`**，而 README 的标准含“没有相互矛盾的证据”；`verify`/`activate` 的代码也没有 README 所说的必须 reviewer/写治理评审（输入只接受 `nodeId/expectedRevision/actor/reason`）。这是文档与实现的漂移：本方案以代码门槛为事实基线，并因 V2 自成长把“人工 reviewer”口径改为**自动策略 actor＋审计**；实施时须把矛盾证据检查/机器转正留痕补到同一契约上或同步收窄 README，不能只靠文档声称已有。
- sleep 生产链只做 capture：`sleep-runtime.#storeItem` 对 `kind='experience'` 调用 `this.#experience.capture(c.data)`（`packages/system/sleep-runtime/src/sleep-runtime.js:144–145`）；之后不调用 `attachEvidence`、`addSource`、`recordOutcome`，也不调用 `verify`。337 条就是这条链写的，所以 evidence/feedback 都是 0。
- `experiencePack.recordOutcome`（`:446–459`）会在**已是 active** 且 `outcome='hurt'` 时自动转 weakened（`:454–456`）；`attachEvidence`（`:433–438`）与 `addSource`（`:440–445`）本来存在。但生产代码里除经验包自身方法、CommandApi 的动态委派与界面按钮外，没有自动调用者——这正是 V2 要补的自动生产者。
- 模型侧并非完全没有显式反馈工具：`engram_feedback` 在 `ServerAdapter` 的 TOOL_SPECS 与调用表中（`packages/adapters/server-adapter/src/server-adapter.js:10`、`:23`、`:58`、`:121`），底层 `DisclosureGate.feedback` 会写 `governance.recordFeedback`（`disclosure-gate.js:825–832`）。但全库反馈为 0；而且这条路径**直接写 governance，不经过 `ExperiencePack.recordOutcome`**，即使调用也不会走 hurt→weakened。它是显式工具调用，不是系统观测自动回流，**不作为 V2 成长前置**。
- 用户/界面侧入口（`CommandApi` 的 experience.*、`inbox` 的 verify/activate/retire、客户端的 addSource/attachEvidence/recordOutcome 表单）：**有入口不等于发生过**，使用量是 0。V2 不再把用户点击作为成长来源；这些用户入口只保留监督性操作（见下），不再作为批准转正流程。
- 披露只认 active：`disclosure-gate.js:512` 的可用节点判断要求 `node.state === 'active'`；`:523` 对非 active 的 signed ref 直接报 `DISCLOSURE_REF_REVOKED`。337 条无 active → 无可召回 → 无使用 → 无 outcome。这个死锁必须由自动观测与候选试用/离线取证拆开（§1.3），不是等用户按钮。

### 数据断点：不是缺哪个人点击，是缺系统自动观测的生产者

| 应自动写回的系统环节 | 应自动写什么 | 实际断点 |
|---|---|---|
| 蒸馏/取证器（经验生产者） | 捕获候选的同时，自动附上原始来源（sourceRefs、逐条摘录、独立 independenceKey）与原始会话里真实发生的 helped/hurt 线索；至少先进 evidence 账，而不是只留下 text/title | `sleep-runtime.js:145` 只 `capture(c.data)`；`graph-organize.#attachGovernanceEvidence` 本来能挂 candidate.sourceRefs 与 `observedOutcome`（`graph-organize.js:1015–1058`，`:1045–1055`），但 sleep 经验路径不经过它。证据与结果的第一棒无人传，337 条证据/反馈都为 0 |
| 召回观察器（DisclosureGate/统一披露链） | 自动记录 lesson 被召回/打开/读取的曝光事件（含试用阶段）；把“谁被看见”写进遥测，不经用户点击 | 目前只有 rank/propose/披露；没有 lesson usage 表或事件写出。召回只对 active 开放（`disclosure-gate.js:512`），active=0，回路从源头空转 |
| 会话结局/使用观察器 | 在会话结束（或 sleep 的已完成批次）自动扫描原始事件：下文的动作、工具结果/退出码、产物、失败与用户纠正；自动记录是否用上、是否 helped/hurt/neutral/unknown，并附证据指针 | **当前没有这个观察器**；`engram_feedback` 需模型显式调用、0 次、且绕过 `recordOutcome`；用户表单 0 次。不能把这种缺失说成“模型或用户应当来点按钮” |
| 成长执行器 | 每次新证据/结果写入后自动重算；supports≥2 独立＋helped/hurt≥1＋无未决矛盾即自动 verify→activate；写入机器转正审计 | 非测试自动调用为 0；在零证据下人工调 `verify` 会抛 `EXPERIENCE_EVIDENCE_REQUIRED`。不是门槛错了，而是没有自动生产者与自动执行器 |

**旧死锁：** `candidate` 不被召回 → 无使用 → 无 helped/hurt → `verify` 不通过 → 不能 `verified`/`active`。**V2 的拆法是系统自动的：** ①优先从产生该经验的原始已完成会话自动抽取真实发生过的支持与结果证据；②若原始材料有支持但缺结果，候选可进入**明确标注的观察态试用召回**，由自动会话观察器获得真实使用结果；③两者都由同一条自动转正策略把达门槛的 candidate 送进 verified→active。**不把 candidate 当 active**，也不要求用户点击/采纳/批准。

## 目标与原则

用户对经验包的 V2 裁定（原文）：

> 【经验包】删除一切「需要用户采纳/人工批准」的表述与流程。经验包=自成长机制：helped/hurt/supports 由系统观测自动回流（召回、使用结果、会话结局自动记录，不经用户点击），达 verify 门槛自动转正；用户保留监督权（手动 weaken/retire/supersede），不是批准权。相应改写遥测设计（自动事件采集）与验收标准。

原则：

1. **经验包是自成长机制。** 系统观察真实会话、召回、使用与结局，自动写回 supports/outcome；达门槛自动 verified→active。**用户不需要采纳、点击、批准或逐条确认**；任何成长流程不得以用户点击为前置。
2. **用户是监督者，不是批准者。** 用户保留手动 weaken/retire/supersede 的权力，用于纠偏、叫停或替代；这些操作不是成长流水线的必需步骤，也不叫“审批”。
3. **标准不降、不绕过。** 保留 `supports≥2（独立）+ helped/hurt≥1` 及无未处理矛盾；不为了 0→N 的数字批量转正，不把 `neutral`/unknown/召回次数当支持，不用 LLM 自评当 outcome。自动观测不足就停在 candidate。
4. **真实结果与诚实归因。** helped/hurt 只来自可回指的真实使用及可观察结果（工具结果、退出码、测试、产物、会话结局、真实纠正）；归因不确定记 `neutral/unknown`，不算 helped/hurt。**不把“被召回”当作“有效”。**
5. **一个自动闭环，可审计。** 召回、使用观察、结局判定、证据登记、转正与 effect weakening 都以带 `policyVersion`、证据指针和幂等键的机器事件留痕；不以用户按钮或模型自述作为真相。
6. **诚实口径。** 没有数据就是“样本不足/无法判断”，不是“无效”；不把关联当因果，不用遥测的事后选择替代验证门槛；完整遥测不得因某项未观察就伪造观测值。

## 方案设计

### 1. 自动转正：把 verify 门槛交给系统观察，不再经批准

#### 1.1 规则不变，执行者改为自动策略

**门槛保留：** 只有 `supports` 的独立 `independenceKey` ≥2 且 `helped/hurt` ≥1、并无未处理矛盾时，才可 `verify` 为 `verified`；`activate` 只能从 `verified` 来。`verified`/`active` 只表示达到当前证据门槛、可参与常规召回，不保证对所有任务有效；上线后的自动观测才评价成效。

**新增 `experience-growth-v1`（自动成长策略）与 `ExperienceGrowthGovernor`：** 由 `ExperiencePack` 内/同事务调用（也可由治理批调度补跑）在每次自动 evidence/outcome 写入后重算节点。若节点是 `candidate` 且门槛达成，记录机器决策（`actor=experience-governor:experience-growth-v1`、证据/结果 ID 与计数、policyVersion、时间）后自动调用 `verify` → `activate`；不再等待任何非空人类 `reviewer`。若未达门槛、存在未决 `contradicts` 或数据不可读，则保持 candidate 并记原因；不得部分写入。对已经是 `active` 的 hurt，沿用 `recordOutcome` 的自动 weakened（`:454–456`）。重试/批处理须幂等，不重复记 evidence/outcome/转正事件。

**来源与留痕。** 自动转正不是人类批准，不写入人类 reviewer；用系统策略 actor 和治理审计区分。若复用 `governance_reviews`，其机器行必须显式标 `auto/experience-governor`，不得在 UI/报表中当作“用户批准”。V2 删除经验包中的人工 verify/activate 成长流程：现有命令/按钮可保留为内部诊断或退出用户流程，不得是转正前置；用户监督操作另列（§1.4）。

**证据与结果口径（`experience-evidence-v1`）：**

- `supports`：自动取证必须能回指原始用户话语/工具结果/已执行记录；`excerpt` 为真实摘录，`independenceKey` 按独立来源（不同会话/不同执行/不同原始来源）去重；**同一段话的模型摘要、三次转述、同一会话重复说法不增加独立支持**。由自动取证器调用 `ExperiencePack.attachEvidence` 写入。
- `helped/hurt`：必须对应一次**真实使用**及可观察结果（测试/退出码/产物/上下文中的真实纠正等）；`neutral` 可记但不作正/负证明；无使用结果只记“待观察/unknown”。`hurt` 且可信时，现有 active 路径自动 weakened；不凭模型“我觉得有用”写 helped。
- 反向证据：`contradicts` 同 `supports` 一样自动记录并在 `verify`/激活时阻挡（补上当前代码缺的检查）；若冲突未解决，保持 candidate 并显眼标注。
- 证据与结果由 `ExperiencePack.attachEvidence/recordOutcome`（受 `experience.evidence`/`experience.feedback` 开关）写入，不直接改 governance；节点 `data_json` 仍只存正文/条件等业务数据，**不加 helped/hurt/supports 字段**，避免与治理账双源。

#### 1.2 四类系统自动生产者（不再由用户/模型手点驱动）

1. **蒸馏/取证器（第一责任人）。** 在 `sleep-runtime` 对 `kind='experience'` 的 `capture` 前后（或改走 `auto-production`→`graph-organize`）自动构造经验候选 envelope：`sourceRefs`、`excerpt`、每个独立来源的 `independenceKey`，以及仅在原始会话确实显示“采用后结果好坏”时带 `observedOutcome` 与证据指针。复用 `graph-organize.#attachGovernanceEvidence` 已有路径（`:1015–1058`）或自动调用 `experiencePack.addSource/attachEvidence/recordOutcome`。不写模型自评 outcome；没有真实证据就留 candidate。
2. **召回观察器（DisclosureGate/统一披露链）。** 在 `propose/open/read` 自动写 usage 事件；试用候选与 active 分开标记。它只记录曝光，不把召回本身当有效。
3. **会话结局观察器（`experience-observer-v1`，新增）。** 在会话结束/已完成批次自动读取原始会话事件；对本次暴露或使用过的 lesson 自动追踪其结果：测试结果、退出码、工具调用成功/失败、产物是否存在、会话最终是否完成、上下文里的真实纠正等；只把可回指的结果写为 helped/hurt/neutral/unknown，真实 outcome 通过 `ExperiencePack.recordOutcome` 写入（从而 active hurt 自动 weakened）。**没有用户点击，也不依赖模型调用 `engram_feedback`。** 无法可靠归因的会话记 unknown，不贡献 helped/hurt。
4. **成长执行器（§1.1）。** 每次新 evidence/outcome 后自动重算并转正，或维持 candidate；不用用户/UI 触发。

**`engram_feedback` 的位置（兼容，不承担必须）：** 该显式模型工具入口仍可留作补充信号；若它报告 lesson outcome，必须路由到 `ExperiencePack.recordOutcome`（不能在 `DisclosureGate` 直接绕回 governance）；但它**不是**成长前置、不替代自动观察、不计作必需反馈；用户/模型零调用不得阻断自成长。自动遥测缺失另行显式标出。

#### 1.3 候选观察态试用：自动拆死锁，不要求点击、也不先伪装 active

- **目的。** 若候选已有自动支持但缺真实使用结果；或原始会话无法回指结果，需要真实使用。自动观察器从 source session 已发生的事件里可直接补证；仍缺结果时，系统可把符合蒸馏质量/可回指/无冲突的 candidate 进入**观察态试用**（`experience.trial.policy`，仍为 `candidate`，不是 verified/active）。
- **试用不是生效。** 试用候选只能在统一披露链中经由专门的试用通道、以小预算、显式标“待验证经验/候选，不是已证实结论”的方式被召回；它不是常规 active 权威，不绕过 `verify` 门槛。若现有披露只认 active 的硬过滤（`disclosure-gate.js:512`）无法实现受控试用，须单独评审新增试用端口；不得直接把 state 改成 active 来拿遥测。
- **自动流转。** 试用曝光→召回观察器记 `recalled(stage=trial)`；模型侧 opened/read 自动记；使用观察器/会话结局观察器记使用与 outcome；达 verify 门槛后 `ExperienceGrowthGovernor` 自动 verified→active；之后转常规 active 召回。未达门槛则保持 candidate，可继续（在同一自动策略/预算内）观察直到陈旧策略处理，不要求用户批准或点击。
- **预算与隔离。** 试用有独立固定预算/频次与开关 `experience.trial`；不挤占已证实经验的常规召回，不把试用候选写进“已生效”统计。关闭该开关时只禁用试用通道，不从 source session 自动取证与自动转正的路径不受影响；状态读回必须显示试用关闭，不能把缺失曝光当作无价值。

#### 1.4 用户监督权（保留，不是批准权）

- `ExperiencePack.weaken`、`retire`、`supersede` 保留并作为用户监督出口；**不把 verify/activate 作为用户审批步骤**，不要求用户确认自动证据、自动 outcome 或自动转正。
- 监督入口可用现有经验详情/工作台；补齐缺失的 `CommandApi` 动作（现有列表只有 verify/activate/retire，没有 weaken/supersede 的显式命令；实现时按契约评审新增 experience.weaken/experience.supersede 并复用 ExperiencePack 方法）。用户监督操作写真实 actor 与审计，可随时叫停/退休/替代。用户不点任何按钮时，系统照常自成长。

### 2. lesson 级自动遥测：召回即记录，所有事件由系统写出

**事件模型（append-only，治理侧；不是节点字段，也不是证据）：**

| 事件 | 何时自动写 | 关键字段 | 不是什么 |
|---|---|---|---|
| `recalled` | `DisclosureGate.propose` 把 lesson 放进模型可见的 T1 注入、候选返回或试用注入时；`stage` 区分 `active`/`trial`；按 lesson×session×epoch×stage 去重 | lessonId、sessionId、turn/epoch、tier/通道、ref/digest、createdAt | 不等于打开、使用或有效 |
| `opened` | T2 显式 `open(ref)` 返回该 lesson 元数据时自动写（只记模型侧网关，不记用户浏览 UI） | lessonId、ref/session、createdAt | 不等于读正文或有效 |
| `read` | T3 显式 `read(ref)` 返回正文时自动写（若分节，记录所读 section 计数/范围，不存正文） | lessonId、ref/session、sections 计数 | 不等于 helped |
| `used` | 会话结局/使用观察器自动从暴露后的会话事件识别“实际用上了”：出现与 lesson 的动作/命令/路径/步骤锚点相符的后续动作或工具调用；无确定信号则记 `unknown` | lessonId、sessionId、事件/工具调用指针、confidence 仅可为枚举、createdAt | 不等于有效；不是用户点击/自报 |
| `outcome_observed` | 观察器从真实结果自动判定：`helped`/`hurt`/`neutral`/`unknown`；仅真实可回指结果写 helped/hurt；写 `ExperiencePack.recordOutcome` | outcome、evidence pointers（工具结果/退出码/产物/测试）、session/turn、policyVersion | 不是召回次数；unknown/neutral 不作正负证明 |
| `session_ended` | 会话结束/完成批次自动写：sessionId、结尾状态、观察窗口 | sessionId、endedAt、batch/sourceRef、观测状态 | 不是 outcome；没有可归因结果就不写 helped/hurt |

> **V2 删除：** V1 的 `adopted/rejected` 用户采纳/拒绝事件、用户“帮了/有害”按钮、模型/用户显式反馈作为成长前置，以及要求用户点击的任何入口。保留的只有系统自动事件与用户监督操作（weaken/retire/supersede），后者不进成长证据账。

**写入落点与接口：**

- 在 `governance` 新增 append-only 的 lesson usage 事件账（建议表 `engram_lesson_usage`，字段概念：`id, node_id, session_id, turn_id, context_epoch, stage, event_type, ref_digest, actor_kind, created_at, dedupe_key`；只记引用元数据，不存 prompt/回答全文，不存正文），提供 `recordUsage` / `listUsage` 只读查询；由 `DisclosureGate.propose/open/read` 和 `ExperienceObserver` 自动调用。`recalled` 的“召回即记录”不依赖 UI 点击。
- `outcome_observed` 只经 `ExperiencePack.recordOutcome` 进入 `governance_feedback`（不双写两套结果真相）；usage 账只记录观察事件与引用。自动证据经 `ExperiencePack.attachEvidence` 进入 evidence 账；state 仍由 `ExperiencePack` 状态机变。
- 新增/明确开关：`experience.growth`（自动转正策略，owner `experience-pack`，依赖 `experience.pack`，建设期默认 false，验收通过后按授权开启）、`experience.telemetry`（自动 usage 事件，同理）、`experience.trial`（候选观察态试用，同理）。关闭时不得把缺失数据当“无召回/无效”；读回必须显示关闭/未观测。全局急停可用 `experience.pack` 或 `sleep.runtime`（与既有一致）。
- **自动观察器实现边界。** 只读取系统已有的已完成会话/事件与工具结果；不更改用户会话、不注入反馈问题、不向用户提问、不调用模型“自评是否有效”。判定用版本化的确定性规则/可审计分类器（`experience-observer-v1`、`experience-growth-v1`）；所有 helped/hurt 必须带可回指证据指针；不确定即 unknown，不产生成长计数。

**读法：** 被 recalled 是曝光；opened/read 是阅读；used 是自动观察到实际采用；outcome 是真实结果。**曝光/使用/结果分开，不把曝光当成效，不把使用当有效。** 小样本不下结论。

### 3. 成效度量指标（先建自动尺，再谈成绩）

| 指标 | 定义（建议） | 用途 / 读法 |
|---|---|---|
| 曝光量 / 覆盖率 | `recalled` 的 lesson×session 去重数（含 trial 单列）；有 telemetry 的 active 占比 | 判断是否真的被看到；不等于有效 |
| 打开率 / 阅读率 | `opened/recalled`、`read/recalled`（按 session 去重） | 定位是“没暴露”还是“看到了没读” |
| 自动观察使用率 | 有 `used` 的 lesson×session / 有曝光且可观察的 lesson×session；`unknown` 单列 | 是否被实际用于后续动作；不是用户点击率，也不是成效 |
| 结果率 | `(helped+hurt)/(used)`（仅自动使用观察可归因的会话；unknown 不计分子分母） | 是否走到可评价结果；缺结果只记“待观察” |
| 有帮助占比 / 有害占比 | `helped/(helped+hurt)`、`hurt/(helped+hurt)` | 有效性方向；hurt 触发 weaken 回顾 |
| 自动转正漏斗 | 自动 attachEvidence 数、auto verify 数、auto verified→active 数、从 candidate 到达门槛的中位时间 | 判断自成长闭环是否可达，而非被人工或伪造绕过 |
| 复用与跨会话 | 同一 active 在 ≥2 个独立会话出现自动 helped；跨项目复用（仅 global scope） | 区分偶然一次与可复用成效 |
| 数据健康 | 有证据/结果引用的比例、未决矛盾数、重复事件数、遥测关闭/unknown 时长、自动观察器失败/降级数 | 防止假数据、漏记与混入用户/模型自报 |

**初始读数：** 以上几乎全为 0/无数据，**不能把 0 当“无效”**；先建立自动事件与证据链。第一期只验收“自动事件与证据链真实、可回读、可去重、无需用户点击”；不预设 helped 率目标。最低样本阈值作为策略配置由实现/复审确定，不要求用户逐条批准或点击；样本过少只报“不足”。

### 4. 蒸馏质量门槛：`experience-distill-v1` 的普适性判定

**落点与开关。** 新建 `experience.distill` 开关（owner `experience-pack`，依赖 `experience.pack`，登记前端；建设/清存量期默认 false）。在 sleep `kind='experience'` 的 `capture` 之前，调拟新增的 `ExperiencePack.assessDistillCandidate(input)`（只读、返回 `{decision,reasons,policyVersion}`）或同义纯函数门；`experience.capture` 留给用户手动记录（不是成长审批），不被自动闸门误关。过门才 `capture`+自动挂来源；不过门只在 sleep 台账记原因，不创建 `experience.lesson`。

**普适性/准入判定（全部是机器可复核的检查或版本化自动规则；无“模型信心分”）：**

| 检查 | 通过条件 | 不过时去向 |
|---|---|---|
| 是“做法”不是“事件转播” | 写清触发条件/上下文（`conditions` 等）、可迁移的行动或判断原则、边界/反例；换一个任务仍能理解和使用。单次事件流水、某次命令结果、新闻/状态不是经验 | 一次性事实→记忆候选/项目文档；纯事件→不产经验 |
| 普适域清楚 | 去掉特定项目/路径/版本/会话日期后仍成立 → 可 global 候选；只在某项目成立 → 必须标 `scope`/`environment` 为该域，不能伪装通用；完全不可迁移 → 拒绝 | 明确 scope 的项目候选可留但不可冒充通用；无普适性的拒收 |
| 来源可回指、独立 | 至少一条来自原始事件/会话的 sourceRef + 真实摘录；不得只留“模型第三次转述”作支持；同一会话复述不膨胀 support 数 | `needs-evidence`，不 capture；不补造证据；后续由自动取证器从 source session 补 |
| 结果不冒称 | 原始会话里没有真实使用结果就不要写 helped/hurt；可标“假设/待验证”，但不得过 verify 或宣称有效 | 留 candidate，等待真实结果；自动观察器/试用获得真实 outcome |
| 去重 | canonical 文本 + embedding 近重（复用已有阈值思路、以现有近似对校准）；同一主题只留一个候选或把新证据并入已有候选 | 重复候选不建新节点；灰带只标“可能重复”，不自动当支持；不靠人工点击才有下一步 |
| 别的包更合适 | 规范句（必须/不得/以后都）→规则候选；可执行步骤/脚本流程→技能候选；纯事实/偏好→记忆；不属于经验不抢 | 路由说明记录，交对应包走各自治理；**不自动成 rule/skill active** |

过门经验写入候选时，尽量补齐 schema 已有但当前为空的条件/范围等字段；不增加 `helped/hurt/supports` 数据字段。**既有 337 条不重新过新闸门、不自动改写正文**；新闸门只管以后。自动取证/试用可回溯已有条目的证据与结果，但不改正文；达到门槛的由自动成长策略转正。

## 存量处置

### 337 条能读出什么、不能读出什么

这一节对诊断副本做了只读聚合，只为排期/抽检，不当作成效结论：

- **精确标题重复很少。** 用 Unicode 小写、去空白/标点后：335 个不同标题分布在 337 行；只有 2 组各 2 条同题：`去重规范化保留技术符号`、`adopted 的证据边界`。规范化不同不代表语义不同。
- **按关键词粗分的主题家族**（在标题+正文上按固定优先级命中；会互相遮蔽，仅作排期，不是产品 taxonomy）：验收/测试/复核证据 **≈214**；契约/实现/类型与边界 **≈31**；规则/记忆/经验/技能与召回 **≈26**；发布/安装/打包/环境 **≈19**；文档/UI/课件与呈现 **≈10**；协作/流程/交接/成本 **≈8**；未命中、待自动分类复核 **≈29**。合计 337。最大族说明绝大多数是项目验收/复核经验，不等于 214 条都该成为通用经验。
- **扫标题可见的近重复簇（示例，非完整列表）：** #333/#335/#336 的“Hash locked SQLite DB / engram.db / active engram.db”；#185–#190 的 detach/remount 生命周期守护；#221–#225 的 README/文档 pin 处理；#236–#258 一带的真实 provider E2E 与 token 预算；#249/#255/#259/#265/#272/#279 的 adopted/delivered 证据边界；#107/#109/#111/#112 的去重规范化。需要用聚类去重，不能靠 335 个标题中只有 2 组精确同题就说不重复。
- **没有证据与结果，不等于这类经验无价值。** 它说明 337 条目前是“待验证的实践线索”；最大的问题是自动取证/观察器没有把原始会话中的证据与结果写回来，而不是产得不够多。

### 自动聚类与处置路径（本轮不改任何状态；实施后按自动策略运行，不等用户确认）

| 家族/类型（粗分） | 建议处置（系统自动） | 说明 |
|---|---|---|
| 全量 337：先冻结新增蒸馏（`experience.distill=false`） | 保留 candidate；不批量 verify/activate/retire；自动取证器/观察器从原始已完成会话回溯证据；达门槛由 `ExperienceGrowthGovernor` 自动转正 | 停止滚大未验证池；已有内容不删。恢复条件见里程碑；用户无需逐条批准 |
| 精确同题/近重复簇 | 自动聚类标 canonical/`possible-duplicate`（优先条件清楚、证据可回指、有普适边界的版本）；重复副本不增加独立 supports；正文不改写、不自动合并正文；后续退场由自动策略或用户 manual retirement/supersede | 同题副本不产生新 active；retire/supersede 保留历史；用户监督可随时介入 |
| 验收/测试/复核证据 ≈214 | 自动分层抽样/回放评分（版本化规则）；有普适骨架且可回指真实执行结果的，自动进入取证、试用与达标转正；只属于项目/某次复核的，保留项目 scope/作为项目线索 | 这批是项目质量记录，不整体“转正”；“有教训”不是“有 outcome” |
| 契约/实现/类型与边界 ≈31 | 默认项目 scope；自动判定可通用化且可复现的再做候选；纯具体 bug 留在项目文档/经验线索 | 不能自动声称“已验证有效”；证据不足留 candidate |
| 规则/记忆/经验/技能及召回 ≈26 | 自动按形态分流：规范性→规则候选（另走用户最终确认）；可执行步骤→技能候选（仍人工批准）；事实/偏好→记忆；真正“可迁移做法”才留经验 | 不能借经验 auto-growth 给规则/技能背书，也不能把规则/技能混进 active 经验 |
| 发布/安装/环境 ≈19、文档/UI/课件 ≈10、协作/流程 ≈8、未命中 ≈29 | 自动聚类后进入统一取证/试用/成长；多为项目 SOP、工作偏好或跨主题条目；按 owner 分流；没有普适做法或证据的留 candidate/项目文档线索 | 不靠粗分自动处决；粗分类只决定自动抽检/处理顺序；无需用户逐条勾选 |

**建议的操作顺序（实施后系统自动，不是等待用户审批）：** ①在副本/只读报表上做完整聚类（embedding/标题规范化/自动抽检；不写活库），校准 `experience-distill-v1`/`experience-observer-v1` 的规则；②自动取证器从原始已完成会话抽取 sourceRefs、独立支持与已发生的 outcome，能回指的先写 evidence/feedback；③对已有支持但缺结果的候选启用观察态试用（受 `experience.trial` 预算）；自动会话结局观察器在会话结束记录真实使用结果；④每次写入后自动成长执行器重算；达门槛自动 verified→active，未达保持 candidate；⑤上线后靠自动指标看成效，不为 337→0 的 KPI 硬转。**没有任何一条会因“盘出来值钱”就直接 active；也没有任何一条等待用户批准才可能成长。** 用户可随时手动 weaken/retire/supersede 监督。

## 里程碑与验收标准

**M7.2-E1｜把系统自动证据/结果的第一棒接上（先消死锁，再谈 KPI）。** 以隔离/副本验证为主；所有真实库、真实开关的变更另行授权。

- [ ] **E-1 自动证据回流：** 蒸馏/取证器在写入候选的同一路径自动挂出可回指原始事件的 sourceRefs/摘录/独立 keys/supports；同一会话复述不增加独立支持；没有真实支持就保持 `needs-evidence`；规则“≥2 独立 supports”不变；全程没有要求用户点击。
- [ ] **E-2 自动结果与转正：** 会话结局/使用观察器自动调用 `ExperiencePack.recordOutcome`；只有真实可回指结果的 helped/hurt 才计数；`verify` 在 supports<2、outcome=0、存在未处理 contradicts 或非 candidate 时都拒绝；达门槛后 `ExperienceGrowthGovernor` 自动 verified→active 并写机器策略 actor/审计；auto promote 不要求人类 reviewer、不冒充用户批准；`activate` 只能从 verified；没有任何候选因清积压绕过门槛或伪造结果。
- [ ] **E-3 自动路由与监督分离：** 自动 observer 的 outcome 经 ExperiencePack 语义处理，active 的 hurt 确实触发 weakened；任何保留的 `engram_feedback` 显式调用若对 lesson 报 outcome 也必须经 ExperiencePack，不能旁路生命周期，且不充当成长前置；V1 的 adopted/rejected 用户反馈事件与按钮依赖已删除；用户 manual weaken/retire/supersede 可独立执行/审计，不是每次转正必需。
- [ ] **E-4 自动遥测（召回即记录）：** 隔离服务测试中，T1 召回自动写 `recalled` 一次（按 lesson×session×epoch×stage 去重；active/trial 分离）；T2/T3 自动记 opened/read；`used`/`outcome_observed`/`session_ended` 由自动观察器写出，零用户点击；`experience.telemetry` 关闭后不再写且显示“遥测关闭”；不存 prompt/回答/正文全文。
- [ ] **E-5 蒸馏普适性闸门：** `experience.distill` 关闭时 sleep 不新建任何 experience.lesson；开启后，事件流水/无普适性/无来源/重复候选被拒或并入/不产节点，只有合格候选进池并带范围与条件；规则型/技能型正确分流但不自动成 rule/skill active；已有 337 条正文不被该门改写。
- [ ] **E-6 零点击自成长闭环 fixture：** 合成候选从原始证据自动得 2 独立 supports＋1 条自动 helped → 自动 verify → 自动 activate → 常规召回产生 recalled → 自动使用/结局观察 → active 的 hurt 可自动 weakened。整个路径用户点击/批准数为 0；若原始缺结果，候选经受控**观察态试用**（仍为 candidate，不是 active 权威）获得真实 outcome 后达标自动转正；缺任一门槛时状态保持 candidate/verified 不前推且错误可解释。
- [ ] **E-7 存量聚类与自动处置：** 337 条全部有聚类/去重/自动取证/处置台账（含 2 组精确同题与 3 个以上近重复簇、粗分家族与待复核项）；无“先等用户确认”阻断；自动从原始会话补证据，达门槛自动成长；试点不预设用户挑选；不把 337 全量无证据转正、也不把 0 active 当失败硬凑；用户监督操作可随时介入。
- [ ] **E-8 度量与签收：** 自动指标定义已落地到可回读报表（曝光/打开/自动观察使用/结果/帮助占比/自动转正漏斗/数据健康），空数据明确显示“样本不足”，unknown/遥测关闭单列；无任何用户点击/批准前置；用户可见监督入口（weaken/retire/supersede）可用并区别于批准；隔离与真实入口复核无 P0/P1；实际启用遥测/成长/试用/蒸馏/改真实库另行授权。

## 不做什么

- 本轮不改实现、不运行测试/迁移、不改现有文件或配置、不写活库、不用 `plugin_manager`、不执行 git 写命令；本方案不是改动授权。
- **不设任何需要用户采纳/点击/人工批准/逐条确认的经验成长流程**；不把用户按钮当证据，不把“用户没点”当经验无效，不用人工审核作为自动转正前置；用户只是监督者（weaken/retire/supersede），不是批准者。
- 不批量 verify/activate/retire 337 条来凑数，不为提高 active 数放宽或绕过门槛，不用 LLM 置信度、召回次数、使用次数或模型自评冒充 helped/hurt；不伪造、不补造反馈；不先激活拿遥测（试用候选保持 candidate，不是 active）。
- 不在 `experience.lesson` 的 `data_json` 加 helped/hurt/supports 字段；治理侧已有 evidence/feedback 账，不建第二套真相；不把 prompt/回答原文写入遥测；不把缺失遥测当无效。
- 不改规则包最终解释权、不把经验自动成长当规则批准；不替技能包废除其人工批准/审批流程（技能仍保留用户批准，见技能方案）；不混合三包的 active 与召回。
- 不重启旧蒸馏、不自动改写 337 条正文、不自动合并近重复正文；不让未经验证的 LLM 自评替代可回指证据；自动观察器只采可复核信号，policyVersion/审计不可缺。
- 不启动 m8、不新建独立后台或仪表盘站（沿用现有复核台/经验详情），不改部署/真实 profile、不发版或推送；真正新增遥测表、改 `engram_feedback` 契约与开关需单独评审与授权。
