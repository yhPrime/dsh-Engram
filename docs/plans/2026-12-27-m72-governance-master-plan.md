# M7.2 三包治理总计划书

> 日期：2026-12-27。状态：**执行计划**（用户已批准三份 V2 方案全部执行）。本轮仅新建本文件，不改代码、配置、其他文件或活库。
>
> 依据：[规则包治理方案 V2](./2026-12-27-m72-rule-pack-governance.md)、[技能包治理方案 V2](./2026-12-27-m72-skill-pack-governance.md)、[经验包成效方案 V2](./2026-12-27-m72-experience-pack-governance.md)；[M7.1 规则确认方案](./2026-12-27-m71-rule-confirmation.md)；[换地交接 §3](../operations/2026-12-26-relocation-handover.md)；[蓝图 v5](../architecture/blueprint-v5.md)。
>
> 本文件是三包实施的排期、子项与统一验收入口，不重写三份 V2 的详细契约。三者如有表述差异，以已批 V2 的详细契约为准；范围、顺序、出口与纪律以本文件为准。

## 一、总纲

### 目标

把诊断中三个「不生效/只进不出/无法度量」的治理缺口，变成可验收的运转闭环：**规则**仍是用户宪法，由用户最终确认并只填写语义触发条件，统一语义召回在正确位置注入并在遗忘后再注入；**技能**保留人工批准，以 sleep 准入三关与批量审批出口恢复有进有出；**经验**改为系统观测自动回流的自成长，达到既有 evidence＋outcome 门槛即自动转正，用户保留监督权。

### 范围与边界

- **在本计划内：** 三包领域规则与契约、必要编排/披露/治理/遥测接入、功能开关、隔离服务测试与 fixture、只读存量清单与获授权的处置工具、统一验收证据。**UI 只做到验收必需的最小功能接线/共用组件契约；具体视觉、布局与交互设计留 m8。**
- **不在本计划内：** m8 整体 UI 重构；真实库写入、真实开关启用、部署、发版或推送（另开授权窗口）；修改蓝图 §5.1 的冲突口径；照搬旧归档代码。三包方案获批不等于本轮已跑测试、已改真实数据或已上线。
- **执行前置：** M7.1 A3 的「仅用户版本确认可 active」安全门与 M7.1 B 的规则可见入口先到位；开工前核对并记为基线。未到位不得用本计划绕过 M7.1，也不得把勾选 V2 当作已交付。

### 三包依赖关系与实施顺序

**固定顺序：M7.2a 规则包 → M7.2b 技能包 → M7.2c 经验包。** 串行验收、逐期解锁；可提前做只读设计和 fixture，不得并行合并写同一共享接线或提前开启下一包的写开关。

| 顺序 | 顶层 | 先做的理由 | 留给后包的稳定基础 |
|---|---|---|---|
| 1 | **M7.2a 规则包** | **规则是召回基础。** 先把 `recall{positions,text}` 触发契约、统一语义召回入口、等级只读派生与 epoch 遗忘再注入固定下来，后两包才不必各自再造召回通道或争抢披露/预算接线。规则最终确认权始终归用户，不能被经验自成长逻辑带偏。 | 统一语义召回位置与派生模型、规则注入账/epoch 可见面检测、共用表单契约、只读存量工具边界 |
| 2 | **M7.2b 技能包** | **技能准入是产出门。** 先关小 sleep 新技能产出并给出可用审批出口，存量池才能被消化；否则经验接入自动观测后，治理待办只会在另一类物料上继续膨胀。技能人工批准流程保持不动。 | `skill.admission` 三关与背压、批量审命令/UI 出口、只读存量与灰度门 |
| 3 | **M7.2c 经验包** | **经验成长依赖遥测先落地。** 自动证据、召回观察、使用/会话结局观察与 append-only 遥测账必须先写出可信事件，`experience-growth-v1` 才能在不靠用户点击的情况下自动 verified→active。 | 自动事件账、观察态试用、成长执行器、成效度量 |

### 总里程碑地图

| 顶层里程碑 | 子里程碑 | 主题 | 完成门（全部 V2 验收项通过后） |
|---|---|---|---|
| **M7.2a** | **4 个**（a1–a4） | 规则语义召回 schema 与等级派生、capture 手动/自动入口与确认流、统一语义召回＋epoch 遗忘再注入、29 条存量处置工具 | R-1 至 R-8 全部闭合、G2 复核通过、全量测试≥1228 |
| **M7.2b** | **3 个**（b1–b3） | admission 准入三关、批量审批出口与陈旧生命周期、20 条存量处置与灰度 | S-1 至 S-8 全部闭合、G2 复核通过、全量测试≥1228 |
| **M7.2c** | **4 个**（c1–c4） | 自动证据生产者与蒸馏闸门、自动遥测账与观察态试用、experience-growth 自动转正与监督、337 条存量聚类与成效度量 | E-1 至 E-8 全部闭合、G2 复核通过、全量测试≥1228 |

## 二、三包方案要点

### 1. 规则包（V2）

**现状病根（3 行）**

- **证据自证、零用户确认。** 29 条全是 draft、active=0、retired=24；D1 的 supports 是 auto-production 对正文的自动复述，D2 只有降级 context，历史 24 个 approve 全部来自 auto-governor；全库 `governance_feedback=0`，没有任何用户确认证据。
- **自动批准会改写规则。** `routeThreshold` 把 L1 的 `assessGate.active` 交给 `graph-organize.#applyDecision` 真正迁移为 active 并记机器 approve，还会把冲突的旧 active 自动 superseded；这不是建议，而是已经发生过的自动生效路径。
- **没有可执行召回条件与用户入口。** @1 无 `recall`，无规则开局/任务前装配与遗忘再注入；CommandApi 只有 activate/retire、无手动新增路由；另有 #2 vs #17–#20 的确认范围冲突、#15/#16、#19/#20、#23/#24/#26 重复、#1/#3/#7 与 memory 重叠，共 A=19/B=10。

**方案核心（7 行）**

- **一个统一语义召回系统。** 用户唯一新增填写 `recall{positions,text}`：固定选项是召回位置 `session-assembly`（会话组装）、`task-before`（任务前/做某事之前）、`topic-hit`（任务途中/主题命中）、`this-session`（仅本次会话），自由文本补充语义条件；开局装配不是独立机制，所有位置由同一个解析器评估。
- **等级由位置派生、不是独立 schema。** 不设 `tier/weight/stability` 字段、不要求用户选档；`session-assembly`→宪法级、`task-before`→大规则、`topic-hit`→小规则、`this-session`→单会话，等级只读派生并用于展示/保护（宪法级无系统主动替换提案）。
- **遗忘再注入是必备核心。** 任何已注入规则（不分首次位置/等级）在压缩或超长上下文后，复用/增强 S3b `contextEpoch` 并做可见面反扫：见证仍在不重复，见证不在再注入同一用户确认版本；退役/被新版本取代的旧版不复活，可见面不可用时按 epoch 保守重发一次并标 `visibility=unknown`。
- **自动只产候选、最终确认归用户。** 自动可给 `proposedRecall` 建议但不能当有效 `recall`；只有真实用户原话的独立摘录算 supports，自动复述只算 context；冲突/重复自动标记；仅 `RulePack.activate` 经 M7.1 A3 版本确认后 active，回执绑定正文、范围、用户 `recall`、派生等级摘要与 `expectedRevision`。
- **手动添加渠道。** 审批表单与手动添加表单共用同一套 UI 组件（具体 UI 留 m8）；新增 `CommandApi rule.capture` → `RulePack.capture` → `writeGate` 只落 draft，用户再对同一版本显式确认才 active；不直写 SQLite、不用 memory promotion 代替。
- **低频与去重。** 同主题只留一个 open draft/一个 canonical；统一系统提案冷却（不再按等级），active 是只读快照、不可自动改写或自动 supersede；被拒同主题无新的独立实质证据不自动重提；用户主动修订不受冷却限制。
- **记忆边界与存量。** #1/#3/#7 先确定唯一 owner 再批准，规范归规则、描述性偏好留 memory；29 条沿用 A19/B10 分诊（建议 12 批准/13 退役/4 再议），不强制分档，逐条由用户确认并填触发条件；退役/转文档不删历史。

**详细方案（相对路径）：** [docs/plans/2026-12-27-m72-rule-pack-governance.md](./2026-12-27-m72-rule-pack-governance.md)

### 2. 技能包（V2）

**现状病根（3 行）**

- **只进不出，不是产出洪水。** 20 条全 draft；active/deprecated/retired 均 0，技能 review/feedback 均 0；sleep 671 run 中仅 18 run 有产出（2.68%），平均 0.0298 条/run，但 12-26 单日 11 条（前日约 2.75 倍），100% 积压。
- **无真实准入门槛。** `sleep-runtime.#storeItem` 直接调 `SkillPack.draft`，只有精确 `dedupeKey`，没有质量/语义/最低证据；`SkillPack.activate` 只对文件 SHA-256/size 做 `#verifyAll`，没有调用 `assessSkillGate`；README 的开关名也与实际注册表有漂移。
- **没有有效审批闭环。** 源码有技能工作室单条 activate 与 reviewer 输入、`viewApi.skillManager` 返回 draft actions，但 inbox 明确不输出技能；实际治理记录 0、无批量审批/龄期/超龄出口；至少 3 对语义近重复 #11/#12、#16/#17、#18/#19，无硬重复。

**方案核心（7 行）**

- **人工批准流程不动。** 技能 active 的唯一出口仍是经审核人的 `SkillPack.activate`；sleep 永远不能自动 active；不采用经验包的自成长转正，也不把规则包的语义触发 schema 或规则确认机制硬搬给技能。
- **新产出门闸 `skill.admission`。** 新增开关初期默认 false，sleep 从直调 `draft` 改为拟新增 `SkillPack.admitCandidate`；关闭时 sleep 不新增任何 skill draft，人工 `skill.draft`/`importDraft` 不受影响；全局用 `sleep.runtime`/`skill.pack` 急停。
- **准入三关全过才入待审池。** ①质量/安全：现有 `assessSkillGate` structure/resources/security 全 PASS 且业务 rubric（触发、可操作步骤、可验证结果、无敏感/项目私有）通过，execution=NOT_RUN、不执行脚本；②语义去重：用 #11/#12、#16/#17、#18/#19 校准阈值，重复/灰带不新增同题 draft；③最低证据：至少一次真实执行成功或可回指证据，同一会话复述不膨胀独立来源。
- **背压与不补造。** 待审池清空前 `skill.admission` 保持关闭；开闸后限流、超上限记 parked/backpressure；候选卡显示证据与质量结论；20 条旧 draft 不被补造证据，不拿 sleep 产出数当成绩。
- **批量审批出口。** 在现有技能工作室草稿区做功能所需的批量审视图 + `CommandApi skill.reviewBatch`：一次勾选多条，审批卡展示全文/文件/证据/质量报告；请求逐条带 `nodeId+expectedRevision+revHash`，一次 reviewer 经受信上下文传入；换版/旧摘要单条失败并如实部分成功，不直接改库。
- **activate 补上静态硬门。** `SkillPack.activate` 需在 `#verifyAll` 同路径调用 `assessSkillGate`，非 PASS 的 draft 拒绝；结构 PASS 仍只表示可审，不自动等于安全/普适。
- **生命周期与存量。** draft 超龄（建议 30 天）只显示“建议退役”，不自动改状态；retired 可 restore 回 draft；active 不因无遥测被自动降级。20 条建议 13 退役、7 留 draft 标 `needs-rewrite`（0 条直接 active）；V2 补注已确认当前 v5 技能没有旧版自动遗忘再注入，不扩成新功能。

**详细方案（相对路径）：** [docs/plans/2026-12-27-m72-skill-pack-governance.md](./2026-12-27-m72-skill-pack-governance.md)

### 3. 经验包（V2）

**现状病根（3 行）**

- **337 条全停在候选。** `experience.lesson` 337 全 candidate，verified/active/weakened/stale/superseded/retired 全 0；数据只有 text/title，治理侧 lesson 的 evidence/review/feedback 都是 0、`gam_edges=0`，无 usage 遥测；缺遥测≠无效，但无法度量。
- **门槛存在但自动路径走不到。** `verify` 要求独立 supports≥2 且 helped/hurt≥1；sleep-runtime 仅 `experience.capture`，不 attachEvidence/recordOutcome/verify；`recordOutcome` 主要为显式入口，active hurt→weakened 才自动化；`verify` 未检查 `contradicts`，README 的 reviewer 口径与代码漂移。
- **旧回路死锁。** candidate 不被召回→无使用→无 outcome→verify 不过→不能 active；没有系统自动证据/结果生产者。V2 改为系统自动观测回流（不用用户点击/人工批准），用户保留 weaken/retire/supersede 监督权。

**方案核心（7 行）**

- **经验包＝自成长机制。** 删除一切需要用户采纳/人工批准的前置与流程；`helped/hurt/supports` 由系统观测自动回流（召回、使用结果、会话结局自动记录），达 `verify` 门槛（独立 supports≥2＋helped/hurt≥1＋无未决矛盾）由 `experience-growth-v1` 自动 verified→active；用户不是批准者，只保留手动 weaken/retire/supersede 监督权。
- **四类自动生产者。** ①蒸馏/取证器在同路径自动挂 sourceRefs/摘录/独立 keys/supports，只有真实的观察结果才写 outcome；②DisclosureGate 自动记召回/打开/读取；③会话结局/使用观察器自动调 `ExperiencePack.recordOutcome` 并识别 helped/hurt/neutral/unknown；④`ExperienceGrowthGovernor` 自动重算、verify、activate。
- **自动转正不是人类批准。** 不要求/不伪装人类 reviewer；用机器策略 actor 与治理审计留痕。保留 `verify` 门槛并补 `contradicts` 检查；自动观察不确定记 unknown，不拿模型自信、召回次数或伪造结果凑数；active 的 hurt 可自动 weakened。
- **候选观察态试用拆死锁。** 优先从原始已完成会话自动取证；有支持但缺结果的候选可进入明确标注的观察态试用召回（仍是 candidate、不是 active 权威，active/trial 分开计），由自动使用/结局观察取得真实 outcome 后达标自动转正，不再要求用户点击/采纳。
- **自动遥测账。** append-only usage 账记录 `recalled/opened/read/used/outcome_observed/session_ended`，并带 stage=active/trial；T1 召回即记，T2/T3 分别记 opened/read；`experience.telemetry` 关闭则停写并在读回显示“遥测关闭”；只存引用/事件元数据，不存 prompt/回答/正文全文。
- **蒸馏质量门槛。** `experience.distill` 控制 sleep 新经验入池：普适性判定（可迁移做法而非事件转播、scope 清楚、来源可回指、无结果不冒称、去重、按形态分流规则/技能/记忆），合格才 capture；既有 337 条正文不被闸门改写。
- **337 存量自动聚类与成效度量。** 全部有聚类/去重/自动取证/自动处置台账（含 2 组精确同题与多组近重复簇），不再等用户逐条确认；达门槛按自动策略成长，用户可随时监督介入；指标含曝光/打开/自动观察使用/结果/帮助占比/自动转正漏斗/数据健康，空数据报“样本不足”、不给 337 全量硬转正。

**详细方案（相对路径）：** [docs/plans/2026-12-27-m72-experience-pack-governance.md](./2026-12-27-m72-experience-pack-governance.md)

## 三、实施里程碑

**统一出口（适用于下列每一个子里程碑）：** 先 G1 意图清单、实现后跑定向测试、独立复核 P0/P1=0、最后跑全量测试且总数不得低于 **1228** 基线；未满足不得合并/开启下一步。所有子里程碑的「测试面」栏均指新增/加强的定向测试面；现有全量测试不得删除、跳过或降标。

### M7.2a｜规则包（4 个子里程碑）

**前置：** M7.1 A3/B 已验收；本包只按规则 V2 的「一个统一语义召回系统＋位置派生等级＋任何已注入规则必备遗忘再注入」实施，不恢复 V1 的强制四级分档。

| 子项 | 交付内容（验收映射） | 涉及包 | 测试面（另加全量≥1228） |
|---|---|---|---|
| **M7.2a1** 语义召回 schema 与等级派生 | `rule.directive@2`：`recall{positions,text}` 四种固定位置、`this-session` 的 sessionId 系统绑定；无 `tier/weight/stability` 独立字段，不要求选档；等级由位置只读派生（宪法级/大规则/小规则/单会话，宪法级不可自动改写）；缺 recall 仅可 draft；@1 只读兼容；`proposedRecall` 仅候选建议；读模型/契约白名单同步（**R-1**）。 | `engram-rule-pack`、`engram-contracts`、`engram-view-api`、`engram-feature-switch-hub`、`dsh-engram`（适配器最小接线）、schema-registry | 规则 schema/校验/边界；四位置与 `this-session` 优先派生表；缺 recall 不可 active；@1 兼容不原地改；view-api 投影与包边界。 |
| **M7.2a2** capture 手动/自动入口、确认与冲突去重流 | 只由自动路径产 draft，`proposedRecall` 不当有效 recall；supports 仅独立原始用户摘录、自动复述只 context；冲突/重复自动标记（#2/#17–#20 等夹具）不改状态；新增 `CommandApi.rule.capture`→`RulePack.capture`→`writeGate` 仅 draft；审批/手动共用同一表单组件契约（固定选项＋自由文本；视觉留 m8）；`RulePack.activate` 版本绑定正文/范围/recall/派生等级摘要＋expectedRevision；统一冷却、active 只读、禁止自动 supersede（**R-2/R-3/R-4/R-5**）。 | `engram-rule-pack`、`engram-command-api`、`engram-graph-organize`、`engram-auto-production`、`engram-governance`、`engram-view-api`、`engram-ui-shell`、`dsh-engram`、`engram-contracts` | rule-pack/rule-gate/rule-pipeline；graph-organize auto-governor 与重放回归（自动 approve/supersede=0）；command-api 新动作/受信上下文；view-api 复核 DTO；ui-shell 最小表单契约（不评视觉）；M7.1 A3 旧摘要/换版/重试/缺 recall 负例；冲突夹具。 |
| **M7.2a3** 统一语义召回运行时与必备遗忘再注入 | 同一解析器按 `recall.positions/text` 在四种位置评估（会话组装/任务前/主题命中/仅本会话；多位置不重复）；每个会话维护规则注入账；复用并增强 S3b `createCompactionEpochTracker`/`contextEpoch` 与可见面反扫（`session.surface.nodes`/等价物）；任何已注入规则在压缩/超长上下文后见证不在才再注入同版；见证在跳过；退役/被取代旧版不复活；可见面不可用按 epoch 保守重发一次并标 `visibility=unknown`；预算/跳过/再注入审计；不新增第二检索器/独立开局机制（**R-6**，并闭合 R-5 会话约束）。 | `engram-disclosure-gate`、`engram-rule-pack`、`engram-contracts`、`engram-governance`、`dsh-engram`（host-hooks）、`engram-index-engine`、`engram-feature-switch-hub` | 现有 `m7-s3b-context-epoch.test.js`、`m7-rule-disclosure.test.js`、`host-hooks.test.js`、semantic-card/context-budget；新增可见面（见证在/不在）、压缩与超长裁剪、退役/新版本、多位置去重、`visibility=unknown`、预算与审计回归。 |
| **M7.2a4** 29 条存量处置工具与记忆唯一 owner | 只读盘点 29（A19/B10；建议 12 批准/13 退役/4 再议）；用户逐条确认时在共用表单填 `recall{positions,text}`，等级自动派生而非另选；@1→@2 只按用户确认逐条形成草稿，不自动迁移/批量改 state；#1/#3/#7 记忆 owner 去重与批准阻塞预检；旧 auto-governor approve 不算用户确认；审计与可回查台账（**R-7/R-8**）。 | `engram-rule-pack`、`engram-memory-pack`、`engram-command-api`、`engram-view-api`、`engram-governance`、`dsh-engram`、存量处置脚本/工具 | 29 条完整 fixture 只读 dry-run（零写入证明）、用户确认路径、@1 兼容/回滚、#1/#3/#7 唯一 owner 夹具、冲突组、状态回读；无自动批量确认/无真实库写入。 |

### M7.2b｜技能包（3 个子里程碑）

**前置：** M7.2a 全验收；技能人工批准流程不动，不引入经验自成长或规则 `recall` schema。

| 子项 | 交付内容（验收映射） | 涉及包 | 测试面（另加全量≥1228） |
|---|---|---|---|
| **M7.2b1** admission 准入三关 | 新登记 `skill.admission`（前端可见、依赖 `skill.pack`、初期默认 false）；sleep 的 skill 改走拟新增 `SkillPack.admitCandidate`，关闭时不新增 draft、人工 `skill.draft`/`importDraft` 不受影响；三关：`assessSkillGate` structure/resources/security 全 PASS＋业务 rubric、语义去重（#11/#12、#16/#17、#18/#19 校准）、最低一次真实执行/可回指证据；拒绝记原因/policyVersion；背压/每 run 限流；不执行脚本（**S-1/S-2/S-3/S-4**）。 | `engram-skill-pack`、`engram-sleep-runtime`、`engram-feature-switch-hub`、`engram-contracts`、`engram-graph-organize`、`engram-embedding-local`、`engram-index-engine` | `skill-gate`/skill-gate-adversarial、`skill-pack`/adversarial、sleep-runtime、feature-switch-hub；三关正反例、灰带/embedding 不可用、same-run 上限、execution=NOT_RUN、不执行脚本、20 旧条不补证。 |
| **M7.2b2** 批量审批出口与陈旧生命周期 | 在现有技能工作室草稿区增加功能所需批量审视图（不做视觉重构）＋ `CommandApi skill.reviewBatch`：勾选多条、逐条带 `nodeId+expectedRevision+revHash`、reviewer 受信上下文、部分失败如实；`SkillPack.activate` 必须调用 `assessSkillGate` 并拒绝非 PASS（补上旧“摘要对账即启用”缺口）；`ageDays`/`staleAdvice` 仅建议，超龄默认 30 天不自动改状态；retired→restore→draft；不因无遥测自动降级 active（**收口 S-2/S-5/S-6**）。 | `engram-skill-pack`、`engram-command-api`、`engram-view-api`、`engram-ui-shell`、`dsh-engram`、`engram-governance`、`engram-feature-switch-hub` | command-api 批审/受信 reviewer、view-api skillManager 动作与超龄字段、ui-shell 面板与 dsh-engram 接线；换版/取消/只读/开关关闭/部分失败；activate 静态门负例；retire/restore 与状态审计；不自动退役。 |
| **M7.2b3** 20 条存量处置与灰度签收 | 只读盘点 20 及来源；建议组：#12/#17/#19 重复副本退役（保留 #11/#16 canonical 与 #19 canonical 待议）+ 10 条项目专项退役 + 7 条留 draft 待改写（合计 13 退役、7 留）；按用户确认的批量审执行；退役可 restore；存量未清/门槛未验收前保持 `skill.admission=false`；仅在另授权窗口、缺省满足后小流量开启并观察新增/待审/批准/退役曲线（**S-7/S-8**）。 | `engram-skill-pack`、`engram-command-api`、`engram-view-api`、`engram-governance`、`engram-feature-switch-hub`、`dsh-engram`、处置工具 | 20 条 fixture、13/7 计数核对、无用户确认前不改状态、restore、entry 可见性、开关/灰度/回退；无真实库写入；全量回归≥1228。 |

### M7.2c｜经验包（4 个子里程碑）

**前置：** M7.2a 与 M7.2b 全验收；按「先自动证据/遥测 → 再自动转正 → 后存量与度量」顺序，所有成长路径零用户点击。

| 子项 | 交付内容（验收映射） | 涉及包 | 测试面（另加全量≥1228） |
|---|---|---|---|
| **M7.2c1** 自动证据生产者与蒸馏普适性闸门 | 新增 `experience.distill`（默认 false 的灰度/清存量期策略）与 `experience-distill-v1`；sleep/auto-production 的 experience 改走前置评估：可迁移做法、scope 清楚、来源可回指、去重、按形态分流；合格候选同路径自动挂 sourceRefs/摘录/独立 independenceKey/supports；只有真实观察到的结果才进 outcome；不靠模型自评/用户点击；已有 337 正文不改写（**E-1/E-5**）。 | `engram-experience-pack`、`engram-sleep-runtime`、`engram-auto-production`、`engram-graph-organize`、`engram-governance`、`engram-feature-switch-hub`、`engram-contracts` | experience-pack/gate/adversarial；sleep-runtime/auto-production；普适性 rubric、重复/无来源/事件流水负例、规则/技能/记忆分流、独立 supports 计数、无模型自称 outcome、337 不变。 |
| **M7.2c2** 自动遥测账与观察态试用 | 新增 append-only lesson usage 遥测账与 `experience.telemetry` 开关；DisclosureGate 自动写 `recalled/opened/read`，会话结局/使用观察器自动写 `used/outcome_observed/session_ended`，带 `stage=active/trial`，按 lesson×session×epoch×stage 去重；T1 召回即记；候选观察态试用通道（仍 candidate，不是 active 权威）；outcome 经 `ExperiencePack.recordOutcome`；不存 prompt/回答/正文全文；关闭时停写并读回显示“遥测关闭”（**E-4**）。 | `engram-experience-pack`、`engram-disclosure-gate`、`engram-governance`、`engram-contracts`、`engram-feature-switch-hub`、`dsh-engram`（host-hooks/结局源）、`engram-auto-production`/`sleep-runtime` | disclosure-gate 与 context-budget/epoch 回归、host-hooks、session-end/observer；recalled 去重、active/trial 分离、opened/read/used/outcome/session_ended 自动写出、零用户点击、关闭显示、隐私无全文、试用不成为 active 权威。 |
| **M7.2c3** `experience-growth-v1` 自动转正与用户监督 | 新增长成执行器：证据/outcome 写入后自动重算；只有独立 supports≥2＋helped/hurt≥1＋无未决 `contradicts` 的 candidate 自动 verify→activate；机器策略 actor＋审计，不写人类 reviewer；active hurt 自动 weakened；移除人工 verify/activate 作为成长前置（内部诊断可留但不得当批准），保留/补齐用户手动 `experience.weaken`/`retire`/`supersede` 监督命令与审计；`engram_feedback` 若保留为显式补充，对 lesson 仍必须经 ExperiencePack 且不作成长前置（**收口 E-2/E-3/E-6**）。 | `engram-experience-pack`、`engram-governance`、`engram-command-api`、`engram-server-adapter`、`engram-disclosure-gate`（hurt 路由）、`engram-view-api`、`engram-ui-shell`、`dsh-engram` | experience verify/adversarial；command-api 与 server-adapter；zero-click 闭环 fixture（自动 2 supports＋1 helped→auto verify→active→recalled→outcome→hurt weakened）；门槛负例/矛盾检查/重试去重；机器 actor 非人类；用户监督三操作独立可用且审计。 |
| **M7.2c4** 337 存量聚类、自动取证与成效度量签收 | 对 337 只读副本做全量聚类/去重（含 2 组精确同题及至少 3 个近重复簇）；自动从原始已完成会话补证据/结果；不设“等用户确认/挑选”阻断，达门槛交由 c3 自动成长；未达门槛保留 candidate，无证据不转正、不硬凑 0→N；用户可随时监督介入；落地成效报表（曝光/打开/自动观察使用/结果/帮助占比/转正漏斗/数据健康），空数据“样本不足”、unknown/遥测关闭单列（**E-7/E-8**）。 | `engram-experience-pack`、`engram-governance`、`engram-view-api`、`engram-command-api`、`engram-disclosure-gate`、`dsh-engram`、存量处置/报表工具 | 337 fixture 聚类/近重/分流台账；自动补证与门槛；无用户确认阻断；body 不改写；报表定义与空数据/unknown/关闭；用户监督可用；独立复核与真实入口复核（真实库仍只读）。 |

## 四、统一验收标准（24 项）

优先级定义：**P0**＝未过则该子里程碑不得签收、不得开启对应上级开关或合并到主线；**P1**＝同属必过验收，不得最终签收前遗漏，但可在 P0 锁住风险后于同子里程碑/灰度前补齐。下列 24 项＝规则 R-1–R-8、技能 S-1–S-8、经验 E-1–E-8 的合并总表；所有项都要证据，P1 不是可选项。

| 编号 | 优先级 | 验收项（合并自三份 V2） | 收口子里程碑 |
|---|---|---|---|
| **R-1** | P0 | Schema 与触发条件：`rule.directive@2` 有用户唯一新增填写的 `recall{positions,text}`（四种固定位置，`this-session` 的 sessionId 系统绑定）；无 `tier/weight/stability` 独立字段/无需用户选档；缺 recall 只能 draft；@1 只读兼容；`proposedRecall` 无效；等级仅由位置只读派生、不持久化为独立字段。 | M7.2a1 |
| **R-2** | P0 | 自动只产候选与用户确认：任何 auto-governor/重放/定时/纠错/遗忘路径不产生 active 或自动 supersede；只有可回指原始用户消息的独立摘录算 supports，自动复述只 context；批准回执绑定正文/范围/用户 recall/派生等级摘要与 expectedRevision；旧摘要、缺 reviewer、缺 recall、关闭、仅通知、重试均拒绝/冲突且不重复 review。 | M7.2a2 |
| **R-3** | P1 | 冲突/重复自动标记：#2/#17/#18/#19、#15/#16、#19/#20、#23/#24/#26 夹具得到冲突/重复关系与同主题卡，但不改任何状态；未裁冲突阻断批准；active 集不变。 | M7.2a2 |
| **R-4** | P0 | 手动新增与共用表单：已加载规则工作面可打开同一组件新增/审批；用户只填语义触发条件（固定选项＋自由文本），等级只读派生；保存经 `CommandApi` 新动作→`RulePack.capture`→`writeGate` 只落 draft，同一卡版本确认后才 active；只读/开关关闭/写门拒绝有反馈；无直写 SQLite 后门；具体视觉留 m8。 | M7.2a2 |
| **R-5** | P0 | 频率与 active 只读：同主题最多 1 open draft；统一冷却（不按等级）与合并留审计；自动改 active 正文/recall/位置或自动 supersede 被拒；用户主动修订不受冷却；`session-assembly` 派生的宪法级无系统主动替换提案；所有 active 不可自动改写；`this-session` 不跨会话召回、过期不召回。 | M7.2a2 |
| **R-6** | P0 | 统一语义召回与必备再注入：同一解析器按用户 `recall.positions/text` 在会话组装、任务前/做某事之前、任务途中/主题命中评估并注入；`this-session` 仅当前会话，多位置不重复。任何已注入规则在压缩/超长上下文后：见证在→不重复，见证不在→再注入同一确认版；退役/被取代旧版不复活；可见面不可用按 epoch 只保守重发一次并标 `visibility=unknown`；预算/跳过/再注入审计；开局装配不是第二检索器。 | M7.2a3 |
| **R-7** | P1 | 记忆边界：#1/#3/#7 隔离夹具完成“先唯一 owner 后批准”；同语义 active memory 与规则不双 active；未处理重叠时规则批准阻塞；`memory-gate-v1` 不把规范句自动变 active preference。 | M7.2a4 |
| **R-8** | P1 | 存量与签收：29 条逐条有用户可查最终处置与理由、用户 recall 与自动派生等级（非另选）；无自动脚本替用户批量勾选；无强制分档；独立复核实现/测试、真实加载入口与旧机制引用证据无 P0/P1；实际改库/启用新 schema 另授权。 | M7.2a4 |
| **S-1** | P0 | 闸门可用：`skill.admission` 已登记（前端可见、依赖 `skill.pack`、初期默认 false）；关闭时 sleep 不新增任何 skill draft、其他 kind 不受影响；人工 `skill.draft`/`importDraft` 仍可用；全局 `sleep.runtime`/`skill.pack` 急停有明确状态。 | M7.2b1 |
| **S-2** | P0 | 质量与安全：只有 `assessSkillGate` structure/resources/security 全 PASS 且业务 rubric 通过的候选入待审池；不合格给具体 reason/policyVersion 不入池；任何路径不执行脚本（execution=NOT_RUN）；`SkillPack.activate` 拒绝非 PASS draft。 | M7.2b2 |
| **S-3** | P1 | 语义去重：以 #11/#12、#16/#17、#18/#19 为夹具，不形成新同题副本；阈值经夹具校准，灰带仅标人工合并；embedding 不可用保守不自动入池；精确同题不重复创建。 | M7.2b1 |
| **S-4** | P0 | 最低证据：至少一次真实执行成功或可回指证据才入待审队列；无证据/仅计划/仅模型自称不入池；同会话复述不膨胀独立性；候选卡可显示证据来源；20 条旧 draft 不被补造证据。 | M7.2b1 |
| **S-5** | P0 | 批量审出口：已加载技能工作面能勾选多条、看到正文/文件/证据/质量报告；一次确认仅批准勾选且未换版条目，逐条写正确 reviewer 的治理 review；换版/重试/部分失败/取消/只读/开关关闭有可理解回显；`skill.reviewBatch` 与 UI 同口径、不直接改库。 | M7.2b2 |
| **S-6** | P1 | 生命周期：超龄 draft 仅显示“建议退役”、不自动改状态；批量退役经确认且 `retire` 记原因，retired 可 `restore` 回 draft；active 不因无遥测自动 deprecate/retire；待审池净变化可见。 | M7.2b2 |
| **S-7** | P1 | 存量处置：20 条各有用户确认后的最终去处（退役/保留改写/合并 canonical）；预期 13 退役、7 留 draft 可逐条回读；无批量脚本在用户确认前改状态；退役后可回滚；无一因“怕 0 active”免证据门槛。 | M7.2b3 |
| **S-8** | P1 | 签收与灰度：隔离测试覆盖 S-1–S-7；真实打开入口经用户确认可见可用；复核无 P0/P1；先完成存量/门槛验收，再由另授权窗口开启 `skill.admission` 小流量观察新增/待审/批准/退役曲线；实际改真实库另授权。 | M7.2b3 |
| **E-1** | P0 | 自动证据回流：蒸馏/取证器在写候选同路径自动挂可回指原始事件的 sourceRefs/摘录/独立 keys/supports；同会话复述不增独立支持；无真实支持留 `needs-evidence`；独立 supports≥2 门槛不变；全程无用户点击要求。 | M7.2c1 |
| **E-2** | P0 | 自动结果与转正：会话结局/使用观察器自动调 `ExperiencePack.recordOutcome`；只有真实可回指结果的 helped/hurt 计数；verify 对 supports<2、outcome=0、未决 contradicts、非 candidate 都拒绝；达门槛后 `ExperienceGrowthGovernor` 自动 verified→active 并写机器策略 actor/审计；auto promote 不需人类 reviewer、不冒充用户批准；activate 只能从 verified；无清积压绕过或伪造结果。 | M7.2c3 |
| **E-3** | P0 | 自动路由与监督分离：自动 observer 的 outcome 经 ExperiencePack 语义处理，active hurt 触发 weakened；保留的 `engram_feedback` 若对 lesson 报 outcome 也经 ExperiencePack、不旁路生命周期且不成长前置；删除 adopted/rejected 用户反馈事件与按钮依赖；用户 manual weaken/retire/supersede 独立执行/审计，不是转正必需。 | M7.2c3 |
| **E-4** | P0 | 自动遥测：隔离测试中 T1 召回自动写 recalled 一次（按 lesson×session×epoch×stage 去重，active/trial 分离）；T2/T3 自动记 opened/read；used/outcome_observed/session_ended 由自动观察器写出、零用户点击；`experience.telemetry` 关闭后不再写并显示“遥测关闭”；不存 prompt/回答/正文全文。 | M7.2c2 |
| **E-5** | P1 | 蒸馏普适性闸门：`experience.distill` 关闭时 sleep 不新建任何 experience.lesson；开启后事件流水/无普适性/无来源/重复候选被拒、并入或不产节点，只有合格候选入池带范围条件；规则型/技能型正确分流但不自动成 rule/skill active；337 条正文不被该门改写。 | M7.2c1 |
| **E-6** | P0 | 零点击自成长闭环 fixture：合成候选从原始证据自动得 2 独立 supports＋1 自动 helped→自动 verify→自动 activate→常规召回产生 recalled→自动使用/结局观察→active hurt 自动 weakened；全路径用户点击/批准数 0；若原始缺结果，候选经受控观察态试用（仍 candidate，不是 active 权威）获得真实 outcome 后达标自动转正；缺门槛时状态保持/错误可解释。 | M7.2c3 |
| **E-7** | P1 | 存量聚类与自动处置：337 条全部有聚类/去重/自动取证/处置台账（含 2 组精确同题与≥3 近重复簇、粗分家族与待复核项）；无“先等用户确认”阻断；自动从原始会话补证据，达门槛自动成长；试点不预设用户挑选；不把 337 全量无证据转正、不因 0 active 硬凑；用户监督可随时介入。 | M7.2c4 |
| **E-8** | P1 | 度量与签收：自动指标落成可回读报表（曝光/打开/自动观察使用/结果/帮助占比/自动转正漏斗/数据健康）；空数据报“样本不足”，unknown/遥测关闭单列；无任何用户点击/批准前置；用户可见监督入口 weaken/retire/supersede 可用且区别于批准；隔离与真实入口复核无 P0/P1；实际启用遥测/成长/试用/蒸馏/改库另授权。 | M7.2c4 |

## 五、实施纪律

- **G1 意图清单先行。** 每个子里程碑开工前先落盘一份可回查的意图清单：对应 V2 验收编号、改动/不改的包与文件、契约/开关/数据形状、预期测试与回滚边界；经 lead/受影响负责人核对后才动代码。没有清单、清单外扩范围或做出与 V2 相反的改动，一律停手回到评审。
- **G2 独立复核 P0/P1=0 才提交。** 自测全绿、mock DTO、静态导出、单方自报都不能当签收；由独立 reviewer 复核 diff、契约、定向测试与证据，确认无 P0/P1（P2 登记台账）后才可进入提交。复核包含回归证明：规则自动 active/自动 supersede=0、技能无自动 active、经验零点击闭环可达。
- **分笔 git add/commit。** 每个子里程碑的改动与测试分行提交：`git add -- <本子项文件>` 后提交，不 `git add -A`、不把下一包或无关 P2 混进同一笔；未通过 G1/G2/全量的代码不提交。复核意见和修复各自可追溯，摘要/提交说明注明子里程碑 ID 与验收编号。
- **全量测试门禁。** 每个子里程碑完成后跑全量测试，**总数不得低于 1228 基线**；不得删除、跳过、弱化既有断言或用新增小测试换总数。定向测试覆盖本子项新增面，全量测试覆盖所有既有包/契约/边界回归；不达 baseline 或出现 P0/P1 即阻断进入下一子里程碑。
- **真实库只读。** 实施与复验阶段只读诊断副本（`queryOnly`/只读连接/内存快照），不写活 `engram.db`、不改真实 profile、不启用真实能力开关、不重启 DSH、不部署/发版。存量处置工具只在隔离 fixture/获授权的只读窗口验证；真实改库必须在另行授权的停写窗口，带备份、幂等、回读、独立复核后才可执行——不把本计划批准当作真实写入授权。
- **UI 重构不属本计划。** 不做 m8 整体改版、不重画现有工作台、不新建第二后台或独立管理站；只做已批 V2 验收必需的最小功能接线、共用表单组件契约/字段校验与批量审行为，具体视觉、布局、交互细节留 m8 另行评审。不得因“顺手设计 UI”改变范围或延误 G2。
- **蓝图 §5.1 冲突改动待用户裁定。** 蓝图 v5 头部 2026-12-24 修订及 §5.1 写“睡后整理按各包门槛自动生效，技能草案按门槛自动转正，不设人工审核关卡”，与已批技能 V2“保留人工批准”口径冲突（技能方案 D-S1）。本计划按已批 V2 执行人工批准，**不擅改蓝图、不擅自把 §5.1 改成另一口径**；任何会改动蓝图 §5.1 的同步/描述变更，必须先取得用户裁定并另行评审。

## 六、风险与不做什么

### 风险与应对（每条 4 行）

1. **规则自动激活回归（P0 风险）。**
   - 风险：capture/手动入口、重放、旧 auto-governor 或误复用 M7.1 旧测试，把未确认候选重新送上 active。
   - 早期信号：自动 approve、自动 supersede、auto active 计数非 0；旧摘要/缺 recall 仍激活；reviewer 为机器却显示生效。
   - 应对：R-2/R-5 负向回归与 P0 阻断；自动路径只留 draft/审计，历史机器 approve 不复活。
   - 底线：不以“先给 active 再造测试”推进；无法证明用户确认就保持 draft。
2. **语义召回错配与再注入风暴/漏注（P0 风险）。**
   - 风险：固定召回位置被误读成分级第二通道；语义误命中/多位置重复；可见面不可用时错误宣称检测成功或每轮盲发；旧版本假复活。
   - 早期信号：同会话重复注入、budget 溢出、`visibility=unknown` 被当成功、开局装配/任务前召回出现第二检索路径。
   - 应对：R-1/R-6 统一解析器与见证/epoch 负向测试；可见面不可用仅 epoch 后保守一次并标降级；全量回归。
   - 底线：不伪造遗忘检测；无法拿到可见面或裁剪事件就记录未验证，回退到安全、可解释的行为。
3. **技能误收与批量审批误操作（P1 为主，门是 P0）。**
   - 风险：`assessSkillGate` 静态 PASS 被误当安全/普适；语义阈值误杀/漏去重；批量审出现换版、部分成功、重复点到或 reviewer 误填。
   - 早期信号：sleep 绕开 admitCandidate、灰度前 admission 不是 false、失败回显整批成功、超龄 draft 自动消失。
   - 应对：S-1/S-2/S-5 的开关默认关闭、逐条 version 绑定、部分失败如实；脚本永不执行；S-4/S-3 证据/语义门先于入池。
   - 底线：不自动转正技能、不把按钮/绿灯当审批；人类未确认就不改任何 skill state。
4. **经验自动观察假归因、遥测污染与隐私（P0 风险）。**
   - 风险：`used`/helped 的自动启发式把相关当因果；会话结局判断不稳；遥测表存了 prompt/回答全文；关闭遥测却显示无曝光。
   - 早期信号：unknown 被并入 helped、无 tool/exit 证据的 outcome、同会话重复膨胀支持数、停写开关状态不清。
   - 应对：E-1/E-2/E-4/E-6 门槛与去重不降；不确定只记 unknown/neutral，不伪造 outcome；只存引用元数据；遥测 off 强制标示。
   - 底线：不为 337 或 active KPI 凑数；没有真实独立证据就留 candidate。
5. **范围、授权与蓝图漂移（管理风险）。**
   - 风险：把已批方案当真实库写入/部署授权；upstream UI 需求膨胀为 m8；私自改蓝图 §5.1 或把旧归档代码整段搬入当前实现。
   - 早期信号：非计划文件被改、真实 DB/profile 变更、新后台/视觉稿、蓝图 §5.1 出现未授权改动、开工前无 G1 清单。
   - 应对：§五纪律逐条卡门；真实写入另开窗口；UI 留 m8；蓝图 §5.1 冲突列待用户裁定；旧研究只引用不改源。
   - 底线：范围不明或需更多授权时停手报告，不自行扩权、不拿本总计划书替代授权。

### 不做什么（每条 3 行）

1. **不写活库、不部署、不启用真实生产开关。**
   - 只读副本/隔离服务与 fixture 验收；真实改库、切默认、灰度、重启 DSH、发版/推送另开授权窗口。
   - 不把“用户已批准三份方案”误解为“现在可写 `engram.db`”或可改真实 profile/开关。
2. **不恢复 V1 的否决内容或改已批 V2 的核心口径。**
   - 规则不恢复强制四级分档/选档/独立 tier；不把经验自成长搬到规则或技能；技能人工批准不动、不自动化。
   - 不重讨论已裁定的经验零点击自成长，也不在本计划设计 m8 UI 重构或新独立控制台。
3. **不让旧机制/旧归档变成新代码依赖或默认路径。**
   - 旧 pre-v5 目录补发源码仅作研究参考；不整段 copy 旧 kernel、不改归档分支、不宣称旧技能已自动重发全文。
   - 规则/技能/经验的召回或成长通道不互相混用，不把 old auto-governor 或全量重放当合法确认。
4. **不降测试/验收门槛，不绕过复核与授权。**
   - 不删/不跳过测试，不以新增小测试抵消全量总数低于 1228，不用自报“全绿”替代 G2 独立复核。
   - 不批量替用户确认 29 条、不以没有 active 为由绕过证据验证；不伪造 helped/hurt/supports 或遥测事件。
5. **不改 337/20/29 的既有正文或历史。**
   - 无证据不批量转正、不删历史、不重写既有正文；退役/恢复/监督操作按各自 V2 规则留痕。
   - 对蓝图 §5.1、真实库、生产开关与 UI 视觉的待裁定/另授权项，一律不在本计划中自行处理。
