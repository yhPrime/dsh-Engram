# M7.2 技能包治理方案（待审）：有进有出，先过门槛再由人放行

> **修订 V2（用户裁定 2026-12-27）**：**保留人工批准流程不动**——产出门槛、批量审批出口、生命周期/超龄清理、20 条存量处置与验收全部沿用 V1。本版只补注：技能注入目前是否有“遗忘检测再注入”机制，并引用与规则包同一处旧技能包研究（见方案设计 §2.1）。
>
> 本版修订点（2）：1）顶部记录用户裁定：技能人工批准流程不变，不采用经验包的自成长自动转正；2）新增 §2.1，给出技能注入现状结论与旧 pre-v5 技能目录补发机制的 git 归档定位，明确不改本方案其余条款。

> 日期：2026-12-27。角色：M7.2 三包整顿·技能包规划员。状态：**仅供审阅的方案**，不代表已获实施、改库、部署或发布授权；本轮仅修订本文件，不改代码、不改任何其他文件、不写活库。
>
> 依据：[M7.2 诊断报告](../../_tmp/reloc/m72-diag-report.md)与[技能来源全映射](../../_tmp/reloc/m72-diag/m72-skill-provenance-full.jsonl)、[技能标题/描述工件](../../_tmp/reloc/m72-diag/m72-skill-titles.txt)；[蓝图 v5](../architecture/blueprint-v5.md)（§5.1 睡后整理、§6 生命周期、§7 技能管理，对应 K4c/K6 口径）；[换地交接 §3](../operations/2026-12-26-relocation-handover.md)；[技能包 README](../../packages/packs/skill/README.md)。规则包与经验包分别见[规则包治理方案](./2026-12-27-m72-rule-pack-governance.md)、[经验包成效方案](./2026-12-27-m72-experience-pack-governance.md)。
>
> 证据口径：数量来自 2026-12-27 约 10:18–10:24 的副本只读快照，不是活库实时值。下文“源码有入口”不等于用户当前桌面实际加载可见；这一区分沿用 M7.1 B 的教训。

## 现状与病根

### 状态：不是产出洪水，而是待审池只进不出

| type_id / state | 数量 | 说明 |
|---|---:|---|
| skill.entry / draft | 20 | 全部待审批；没有任何审阅、批准或反馈记录 |
| skill.entry / active | 0 | 没有任何可被召回、可被技能提供方发现的已批准技能 |
| skill.entry / deprecated | 0 | — |
| skill.entry / retired | 0 | 从未清理过任何一条 |

- **来源全部是 sleep 管线。** 20 条节点都能与 `engram_sleep_items(kind=skill,status=created)` 20/20 对上，并能经 batch 归到某个 sleep run；其中 5 条 actor 标签是较早的 `skill-pack`，不是人类批准或另一条管线。
- **产出率并不高。** 近 7 天（也是现有全部运行史）sleep 671 run（664 succeeded、7 failed），20 条 draft；平均 **20/671 = 0.0298 条/sleep run**。有产出的只有 **18/671 = 2.68%** 的 run，单 run 最多 2 条，有产出的 run 平均 1.111 条。
- **真正刺眼的是积压与末日斜率。** 12-23 1 条、12-24 4 条、12-25 4 条、**12-26 11 条（约前一日的 2.75 倍）**；累计 20 条 draft，而 active/审阅/退役都是 0。待审批池 100% 积压，不是“每次跑都吐一堆”。
- **没有硬重复。** 20 个原始标题不同、规范化后仍 20 个不同，SKILL.md 的 SHA-256 各不相同；引擎 `duplicates=0`。但人工可见的**语义近重复至少 3 对**：#11 真实Provider端到端验收门禁 ≈ #12 real-provider-e2e-预算门禁与隔离验证；#16 DSH插件自包含离线Bundle构建 ≈ #17 dsh-engram 离线 bundle 发布与官方安装验收；#18 S4t 真实库降级执行 SOP ≈ #19 S4t rule demotion real execution SOP（中英同题、创建相隔约 6 分钟）。
- 20 条横跨原生模块评估、技能审阅 UI 复核、内核回归/复验、handoff 归档、M4 重放/召回过滤、负向变异、插件生命周期、发布打包、真实库接线、EigenFlux 维护等，是**会话任务经验或项目 SOP**，不是天然通用技能。

### 病根一：sleep 直落 draft，准入只有精确去重，没有质量门槛与语义去重

- `sleep-runtime.#storeItem` 对 `kind='skill'` 直接调用 `this.#skill.draft({...data, actor:'sleep-runtime', reason:'sleep:...'})`（`packages/system/sleep-runtime/src/sleep-runtime.js:129–149`，技能在 `:146`）。这里只有 `canonicalJson(kind+data)` 的精确 `dedupeKey` 查表（`:135–142`），没有语义比较、质量结论、最低证据或待审上限。
- `SkillPack.draft` 只经 `#buildVersion` 做字段形状/非空校验（`packages/packs/skill/src/skill-pack.js:166–194`），然后 `writeGate.submit(kind:'node.create')` 生成 `draft`（`:209–223`）。`draft` 既没有调用 `assessSkillGate`，也没有证据摘要或质量报告。
- `SkillPack.activate` 只检查 `draft` 状态、非空 `reviewer` 与 `#verifyAll` 的逐文件 SHA-256/size 对账（`:199–204`、`:303–316`）。它**没有调用** `assessSkillGate`；而 README 承诺的结构/资源/安全静态检查并没有接在启用动作上。`assessSkillGate` 确实存在（`packages/packs/skill/src/skill-gate.js:214`；经 `skill-pack.js:137–144` 的只读 own-property `assessGate` 暴露），但只是只读自查；适配器的 `routeThreshold` 只路由 memory/experience/rule，skill 明确走 `no-threshold-provider`（`packages/adapters/dsh-engram/src/index.js:92–118`）。
- 文档漂移提醒：README 的开关段提到 `skill.capture`，实际 `SKILL_SWITCHES` 是 `skill.pack/skill.draft/skill.activate/skill.lifecycle/skill.external/...`（`skill-pack.js:95–104`）。本方案以代码实际开关为准，不新增一个同名但未注册的伪开关。

### 病根二：不是完全没有单条出口，而是单条出口从未形成有效的审批流程

- 数据上：技能节点的 `governance_reviews=0`、`governance_feedback=0`、`active=0`，20 条从未进入批准/反馈。
- 源码上不能写成“没有 activate”：`SkillPack.activate`（`skill-pack.js:303–316`）、`CommandApi` 的 `skill.draft/import/activate/deprecate/retire/restore/revise`（`packages/system/command-api/src/command-api.js:17–23`）、`ui-shell` 的 reviewer 输入与 `skill.activate` 按钮（`packages/ui/ui-shell/src/panels.js:18–19`、`:76–79`）、`client.js` 的 `SkillStudioPanel`（`:3046` 起，草稿默认在 drafts 列表，`:3147–3151` 调 `skill.activate`）都存在。
- 但复核台 `viewApi.inbox()` 明确**不输出技能**：`INBOX_ACTIONS` 注释“Skill drafts are reviewed only in the skill studio; the inbox never exposes skill commands.”（`packages/system/view-api/src/view-api.js:17–23`，技能由 `skillManager()` 返回，`:188–204`）。现有的是技能工作室里的**单条**批准：没有批量勾选、批量确认、待审批数/龄期视图，也没有证据/质量结论可看；是否在本次真实加载的 DSH 中可见未被本轮验证。
- 结论：**“无审批出口”应精确表述为“无经使用验证的有效审批出口/无批量出口”，不是源码没有任何单条实现。** 不能靠宣称“按钮已存在”就验收；要看用户实际能打开、看到完整内容、批量处理且治理回读有 reviewer 记录。

### 病根三：生命周期有方法，没有退出动作；没有超龄规则

- 状态链已有 `deprecate`、`retire`、`restore` 方法（`retire` 也接受 draft；`skill-pack.js:327–329`），需要 `skill.lifecycle`；但 20 条 draft 上从未有人退役，系统也没有“draft 超龄→建议退役”或待审池上限。
- 现行状态机 `draft → active → deprecated → retired → draft`，`revise` 对非 draft 会产生新修订并回 draft（`skill-pack.js:280–301`）；内容与脚本是不可变内容仓，退役不物理删除，`restore` 可回到 draft。这是可用的清理基础，缺的是治理策略与操作面，不是再建一套状态机。

## 目标与原则

本轮任务对技能包的要求（原文摘录）：**“产出门槛（质量校验+语义去重+最低证据）”“审批出口（批量审 UI 或命令）”“生命周期与陈旧清理（draft 超龄建议退役）”“20 条存量处置建议”“验收标准”**；诊断的原话是：**“不是洪水，是只进不出＋末日加速”**、**“无审批出口”**。

方案原则：

1. **先止血再开闸。** 待审池清空前不新增 sleep draft；开闸后每个候选也须同时通过质量、去重、最低证据三关。
2. **门槛只决定“够不够资格被审”，不是自动转正。** 自动系统可以拒收不合格候选，但不能替人批准 active；批准一次只对所见的那一个 revision/revHash 生效。
3. **有进有出，按批操作。** 审批与退役都要有顺手可用的批量入口；不删除历史，退役可 restore；超龄只建议、不自动处置。
4. **保留用户最终解释权。** 技能的去留、是否够格是用户的事；提示词/LLM 只做质量检查的辅助证据，不冒充用户决定。规则包的四条硬性要求不搬到技能包；规则的最终确认不进技能治理。

> **需要用户/lead 先裁的口径冲突 D-S1：** [蓝图 v5](../architecture/blueprint-v5.md)头部 2026-12-24 修订与 §5.1 写“睡后整理按各包门槛自动生效，技能草案按技能包门槛自动转正，不设人工审核关卡”。本轮任务要求设置“审批出口”。本方案按本轮要求设计为**门槛通过→待审→用户批量批准**，并建议人工确认是 active 的唯一入口；若用户要保留蓝图“自动转正”，必须先改本方案与蓝图，不能边做边暗改。旧蓝图不是绕过用户确认的授权。

## 方案设计

### 1. 产出门槛：`skill-admission-v1`（新增 sleep 候选准入，不阻塞人工创作）

**接线位置。** `sleep-runtime` 对 `kind='skill'` 不再直调 `SkillPack.draft`，改为调用拟新增的 `SkillPack.admitCandidate(input)`（或等价受控方法）；若未过门，不创建 `skill.entry`，只在 sleep 台账写拒绝/待补原因与 policyVersion，便于统计。人工在技能工作室新建/导入仍走 `draft`/`importDraft`（它们不是自动产出）；`revise` 同理，不被 sleep 门槛误伤。

**开关。** 新增并登记到前端 manifest 的 `skill.admission`（owner `skill-pack`，依赖 `skill.pack`，**建设期默认 false**；在存量清理与门槛验收前关闭不产新 draft）。全局急停仍可用 `sleep.runtime` master 或 `skill.pack`。`skill.draft`/`skill.activate`/`skill.lifecycle` 沿用实际开关；不要使用 README 中不存在于注册表的 `skill.capture`。

**三关全过才入待审池（任一不过：拒收/待补，不产 active，不默默创建 draft）：**

| 关 | 检查 | 落点/证据 | 失败时 |
|---|---|---|---|
| ① 质量校验 | 复用现有 `assessSkillGate` 的 structure/resources/security 三项；**execution 只标 NOT_RUN，绝不执行脚本**（`skill-gate.js:146`、`:214–341`）。另加可读的业务质量 rubric：有明确触发（whenToUse）、可操作步骤、预期结果/验证方法；不写会话私有 ID、绝对个人路径、密钥、临时预算/版本数字，不把一次操作流水账当教程 | 新 `skill-quality-v1` 报告：每条 pass/fail 原因、policyVersion；`assessSkillGate` 原本需读出节点，可先建候选草稿后立即评定，不通过则转退回收站/拒绝记录，或把纯检查抽为不落节点前置校验（实现评审定） | 不入待审池；已建 draft 的用 `retire` + 原因留档，`restore` 可回，不删除内容 |
| ② 语义去重 | 标题+描述+whenToUse+正文做 embedding，与 draft/active/deprecated 技能比对；也可按 `canonical` 文本先做硬精确去重。已有整理线的 `SEMANTIC_DUPLICATE_THRESHOLD=0.97`（`graph-organize.js:50`、`:602–641`）仅作起点：必须用 #11/#12、#16/#17、#18/#19 作回归夹具校准；≥阈值自动块/并入已有候选，灰带只标“可能同题”交人合并。 | 同一主题只保留一份入池候选；新证据挂到已有候选/新修订，不再产生第二个同题 draft；若 embedding 不可用，保守不进自动队列（`semantic-unavailable`） | 精确重复直接丢入 `duplicate` 台账；灰带标人工处理；README 所说“语义去重”不能只靠现有精确 `dedupeKey` 冒充 |
| ③ 最低证据 | **至少 1 次真实执行成功的原始记录**（工具调用/结果、退出码、产物或用户确认，能回到 sourceRef）；只是计划、提议、复述、模型自称“有效”不算。至少 1 条独立来源摘录与候选关联。同一会话内重复叙述只算一个独立性 key；脚本类技能若未实际隔离测试过则不认为有执行证据（且系统不代跑脚本） | 证据写 `governance_sources/evidence`（方法对应经验包的附件；状态只作候选/审阅参考，**不**把 evidence 数改写成节点字段）；候选卡显示证据与来源摘要，供用户判断 | 无证据→`needs-evidence`，不进待审队列；不为了凑数自动编证据 |

**待审池背压。** 待审批 draft 未清零前 `skill.admission` 保持关闭。开闸后建议同一 sleep run 技能候选最多 1 条；若待审批数超过用户设定上限，系统停止新增入池并只记 `parked/backpressure`，由审批出口消化后再恢复。产能控制是防再积压，不是给 reviewer 制造更多待办。

### 2. 审批出口：复用技能工作室的“批量审” UI ＋ 一个命令路由

- **UI 位置。** 不新建管理站：在现有 [技能管理/工作室](../../packages/adapters/dsh-engram/client.js) 的草稿区加“待审队列（批量审）”视图（`SkillStudioPanel` 的 drafts 模式已有数据与 `reviewer` 输入；`viewApi.skillManager()` 已返回 `items + actions`，draft 的 `actions` 含 `activate/revise/retire`，`view-api.js:30`、`:188–204`）。顶部显示“待审 N 条 / 超龄 M 条 / 可能重复 K 组”；每条可勾选，展开看 SKILL.md 正文、whenToUse、文件、证据、质量报告与 why stale。
- **批量操作。** 一次可勾多条，批量“批准所选”“退役所选”“稍后再议”。确认弹窗列出每条标题、`revision`、`revHash`、目标动作；审核人只填一次（受信上下文附带 actor/reason，不使用浏览器自报 actor）。所见即所批准：请求必须带每条的 `nodeId + expectedRevision + revHash`；后端逐条重读，若该条已换版/摘要不符，只该条失败并返回明确错误，其他已成功条目保留真实结果。**部分失败不能整批报成功，也不能整批悄悄回滚已成功的审批**。
- **命令路由（可选/自动化等价入口）。** 新增 `CommandApi` 动作 `skill.reviewBatch`（建议 `group:'skill-manager'`、`uiSwitch:'ui.skill-manager'`、required `items:[{nodeId,expectedRevision,revHash}], decision:'activate'|'retire', reviewer`）。它只做批量编排：逐条重新校验当前状态，调用现有 `SkillPack.activate` / `SkillPack.retire`（`skill-pack.js:303–329`）；不另写状态机，不直接改表，不绕过 `skill.activate`/`skill.lifecycle` 开关、`ui.shell` 与 `ui.skill-manager` 的既有门。CLI/宿主若要命令式批审，走同一个 `execute('skill.reviewBatch', ...)` 动作，不再造第二个逻辑。
- **activate 必须补上静态门。** `SkillPack.activate` 在 `#verifyAll` 之前/同时调用 `assessSkillGate`，只有 structure/resources/security 全 PASS 才可批准；失败明确报 `SKILL_GATE_FAILED`（或等价具名错误），不把摘要完整当成安全合格。结构检查通过的旧草稿也仍需人工判断普适性与证据；批准条目不自动获得召回权重或成效保证。
- **批准后行为。** 只有 active 才能被技能提供方/披露层按需发现；仍按 T1–T3、无全目录常驻注入。Sleep 无权调用 `skill.activate`；`skill.admission` 只准入到 draft，active 唯一出口是上述受审动作（当前任务口径，D-S1 见上）。

### 2.1 V2 补注：技能注入是否有“遗忘检测再注入”（不改审批流程）

**当前 v5 工作树的结论。** 技能**没有**旧 pre-v5 那套自动的“遗忘检测→再注入目录/正文”机制。现有技能仅通过通用披露链按需提供 T1–T3；`contextEpoch` 的 S3b 去重基础仍存在（`host-hooks.js:32–79`、`disclosure-gate/src/context-budget.js:131–133`），但它是通用召回预算代际去重，不是对技能可见面的检测，不会在压缩/超长上下文后自动补发已读技能正文或完整目录。当前 `packages/` 中未找到 `createSkillCatalogHook`/`session.surface`/`catalogHistoryOf` 等旧实现（只有一条默认关闭的官方技能目录注释）。因此本方案不声称技能已有遗忘再注入，也不在本轮把技能改成常驻注入；审批仍按 §1–§3 由人批准。

**旧版研究/实现定位（git 归档，不是当前树）。** 旧 pre-v5 把“会话技能目录”当投影维护，按可见面判断是否还在，不按历史日志；目录被压缩遮罩或内容变化时，在 `agent/pre-step` 追加一份整份替换目录。出处：归档分支 `origin/archive/pre-v5/main`（本机 commit caab71d）`kernel/skills.js`：口径 `:1120–1130`（目录是投影、按可见面判在不在、不在就整份重发）；`catalogDigestOf` `:1749`、`catalogHistoryOf` `:1775–1850`（`surface.nodes`、`visible.has(event.seq)` `:1814`）；`createSkillCatalogHook` `:1897–1985`（pre-step 监听 `:1983`、digest 相同才跳过 `:1944`）。归档分支 `origin/archive/pre-v5/dev` 的研究文档：`归档/计划书-2026-12-11/计划书/计划书-技能变种与渐进式披露-2026-11-21.md` `:65`（L2 压缩恢复：会话目录、bodyHash、可见面、锚点、`load:true`）、`:77`、`:152`；`docs/差距分析-对标优秀记忆插件-2026-12-03.md` `:66`（pre-step 只用于“会话技能目录被压缩后补发”）、`:170`（技能三态回执：首次全文／复用短回执／压缩后重给全文）。

**准确边界。** 旧技能自动重发的是**目录/摘要消息**；正文被压缩遮罩后由模型用 `exp_recall({skill, load:true})` 显式重取（旧 main `kernel/skills.js:1124–1129`、`:1294–1297`），并不是自动重发技能全文。它可作规则包 V2 统一语义召回/遗忘再注入的参考（来源已在规则方案 §4.3 注明），但**不是本技能包当前实现的依据**。若未来要给技能引入遗忘检测再注入或常驻装配，须另立方案并先确认宿主可见面/会话组装挂载点、预算、技能内容安全与审批后行为；不得绕过本方案的人工批准，也不得把经验包的自动转正复制到技能。

### 3. 生命周期与陈旧清理：draft 超龄建议退役，不自动删

- **龄期。** 用现有 `updatedAt`/`createdAt` 计算 `draftAgeDays`，不新增一个会漂移的重复时间戳；`viewApi.skillManager()` 输出 `ageDays` 与 `staleAdvice`（只读派生，不改节点状态）。建议默认 **30 天**（先作为用户可确认的默认阈值，不把它硬编码成不可见魔法数；如需调整列前端/策略说明），当 draft 连续 30 天没有批准/修订/退役决策，标“超龄，建议退役”，并可通过 `skill.retention` 开关整体关闭该建议。
- **只建议不执行。** 超龄不改状态、不自动发 `retire`、不自动 deprecate active；用户可在批量审里勾选超龄项并确认退役。Retired 是回收站语义：内容还在、可 `restore` 回 draft，再经审核才能 active；绝不物理删除。
- **生命周期出口。** active 不因无遥测被自动降级/退役（技能本轮不做成效遥测，避免照搬经验包设计）；`deprecate`/`retire` 只由人触发，重大修订走 `revise`→新 draft→重新批准。若要按使用情况自动淘汰 active，另立方案并补技能遥测，不在本轮偷做。
- **配套观测。** 运行轨迹/技能管理显示待审批数、最老 draft 年龄、近 7 天新增/批准/退役数、`skill.admission` 拒绝原因 Top；用“待审池净变化≤0”和“有审批通过”判断是否真的恢复流动，不用 sleep 产出条数单独报喜。

## 存量处置

### 20 条的成组建议（待用户批量确认，不在本轮写状态）

基于[诊断清单](../../_tmp/reloc/m72-diag/m72-skill-titles.txt)与来源，建议**本批 0 条直接 active**；先退役 13、留 7 条标 `needs-rewrite` 继续待审，再由人工决定是否批准。没有“必须凑够 active”的指标。

| 组 | 条目 | 建议 | 理由 |
|---|---|---|---|
| A. 语义近重复→合并退役 | **#11 + #12 → 以 #11 为底稿**；**#16 + #17 → 以 #16 为底稿**；**#18 + #19 → 同题成组** | #12、#17、#19 退役（reason `duplicate-of:<canonical>`），把其中有用的预算/安装步骤并入 canonical 草稿；#18/#19 两篇项目 SOP 合并后也不予激活 | #11/#12 同题两写；#16/#17 同一离线发布链路；#18/#19 中英同题隔约 6 分钟。先保留一份文本，避免重复占审批位 |
| B. 项目专项/一次性 SOP→退役回文档或经验 | #2、#3、#4、#6、#7、#10、#13、#14、#18、#20 | 10 条建议退役（`project-sop`/`one-off`）；如需保留操作步骤，先由人搬到对应项目文档或经验包，再从技能草稿退役 | 绑定 dsh-engram M4/S4t/技能审阅页、EigenFlux 角色卡、特定文件维护、真实库接线等；部分涉及敏感真实库操作，出错成本高，不适合作为自管技能直接转正 |
| C. 有可迁移骨架→留 draft 待补证/改写 | #1、#5、#8、#9、#11、#15、#16 | 仅保留为 **draft / needs-rewrite**：补 whenToUse、步骤边界、通用化措辞与至少一次真实执行证据；不能补齐就走 B 退役 | #1 原生模块“先测量再引入”、#5 handoff 超限归档、#8 负向变异、#9 detach/remount 回归、#11 真实 provider E2E 门禁、#15 跨工作区回顾、#16 离线 bundle 构建——这些有跨任务骨架，但现有草稿仍偏项目上下文，不代表已经够格 |

计数核对：A 中 3 条副本（#12/#17/#19）+ B 中 10 条（其中 #18 是 #19 的 canonical，二者同组整体退役）= **13 条退役**；C 的 7 条留 draft（含 A 的 #11/#16 canonical）。合计 20。建议中 A 的 #11/#16 与 C 重叠，表格是处置路径不是二次计数。

执行顺序：①先关 sleep 新 skill 入池（`skill.admission=false`，或 `sleep.runtime` 急停），防止清理时又添新条；②用户在批量审 UI 逐组确认上述 13 退役/7 保留；③对 7 条 `needs-rewrite` 补证与改写后，再按批量审批准或退役；④待审池降到可管理/为零后，先验收门槛，再开 `skill.admission` 小流量试跑。任何“先批几条冲 active”的建议都违反先补证据的口径。

## 里程碑与验收标准

**M7.2-S1｜先止血、再上门槛（依赖现有单条审批与真实 UI 入口定位，同 M7.1 B 的“实际打开验证”）。** 不预先承诺 active 数。

- [ ] **S-1 闸门可用：** 新登记 `skill.admission`（前端可见、依赖 `skill.pack`，初期默认 false）；关闭时 sleep 不新增任何 skill draft，其他 kind 不受影响；人工 `skill.draft`/`importDraft` 仍可用；全局 `sleep.runtime`/`skill.pack` 急停有明确状态。
- [ ] **S-2 质量与安全：** 只有 `assessSkillGate` structure/resources/security 全 PASS 且业务 rubric 通过的候选能入待审池；不合格给出具体 reason/policyVersion 不入池；任何路径都不执行技能脚本（execution=NOT_RUN）；`SkillPack.activate` 对非 PASS 的 draft 拒绝，旧“摘要对账即启用”不再成立。
- [ ] **S-3 语义去重：** 以 #11/#12、#16/#17、#18/#19 作夹具，候选不会形成新的同题副本；阈值需用夹具校准，灰带只标记人工合并；embedding 不可用时保守不自动入池；精确同题也不会重复创建。
- [ ] **S-4 最低证据：** 至少一次真实执行成功或可回指证据才会进入待审队列；无证据/只有计划/只有模型自称不入池；同一会话复述不膨胀独立性；候选卡能显示证据来源；20 条旧 draft 不被补造证据。
- [ ] **S-5 批量审出口：** 在已实际加载的技能工作面可勾选多条，看到正文/文件/证据/质量报告；一次确认仅批准勾选且未换版的条目，逐条写正确 reviewer 的治理 review；换版、重试、部分失败、取消、只读、开关关闭各有可理解的拒绝/部分成功回显；命令 `skill.reviewBatch` 与 UI 同口径，不直接改库。
- [ ] **S-6 生命周期：** 超龄 draft 只显示“建议退役”，不自动改状态；批量退役经确认且 `retire` 记原因，retired 可 `restore` 回到 draft；active 不因无遥测被自动 deprecate/retire；待审池净变化可见。
- [ ] **S-7 存量处置：** 20 条每条有用户确认后的最终去处（退役/保留改写/合并 canonical）；预期 13 退役、7 留 draft 待补证的结果可逐条回读；没有批量脚本在用户确认前改状态；退役后可回滚；没有任何一条因“怕 0 active 难看”被免除证据门槛。
- [ ] **S-8 签收与灰度：** 隔离服务测试覆盖上述，真实打开的入口经用户确认可见可用；复核无 P0/P1；先完成存量处置与门槛验收，再由授权窗口开启 `skill.admission` 小流量观察（新增/待审/批准/退役曲线），实际部署/改真实库另行授权。

## 不做什么

- 本轮不写实现、不跑测试或迁移、不改现有文件/配置、不写活库、不用 `plugin_manager`、不执行 git 写命令；勾选项不等于已生效。
- 不自动转正技能、不把“有草稿/有按钮/有测试绿灯”当审批已发生；不越过 D-S1 的分歧偷用旧蓝图自动转正；不设“0 active 必须清零”的 KPI。
- 不自动合并近重复、不自动改写用户草稿、不自动退役或删除任何技能；模板与语义阈值只是建议/门，最后由人决定。
- 不让 sleep 或任何后台路径调用 `skill.activate`；不把 `skill.draft`（人工也可用）直接关掉来当自动闸门；不新增不存在的 `skill.capture` 伪开关。
- 不执行技能脚本、不安装外部技能、不改外部技能源文件、不给技能做使用成效遥测或按遥测自动淘汰（那是另立方案）；不重做技能检索/披露或引入 T0。
- 不改规则包确认机制、不混用规则批准；经验包成效与 337 条处置不在本方案重复；不扩张 m8 改版、不新建独立控制台/第二个审核后台。