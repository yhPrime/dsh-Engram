# K12 断链 D：legacy 候选回填与自动转正送审稿

> **状态：送审稿（2026-12-27）。** 方案先审后做，待用户批准 §11 五项确认后实施；本文不表示已获准改代码或写真实库。
>
> **数据基线：** 文内所有“真实库”数字均为 **2026-12-27 19:56 CST 的文件系统只读副本基线**（`_tmp/k10/replay/`），真实库仍在持续 live 写入；实施前必须重新取快照复核。
>
> **调查纪律：** 真实库从未被 SQLite 打开；只读查询均在 `_tmp/k10/replay/engram.db`（arm-A 副本，WAL=0）与 `_tmp/k10/replay/baseline/`（19:56 CST 基线快照）副本上以 `readOnly:true` 执行。本文落库未改任何代码、版本号或真实库。

- 方案编号：k12（k10 断链 A 修复、k11 采集范围之后的下一项）
- 产出：k12-proposal（方案队员，只读调查 + 方案）
- 关联基线：K10/K11 独立复核报告 `_tmp/k11-review/review-report.md`；K10 回放台账 `_tmp/k10/replay/ledger-report.md`

## 0. 结论摘要

1. **断链 D 事实**：真实库副本 `gam_nodes` 有 **2007 条 `state=candidate` 的 legacy 候选**（`memory.fact` 1522 + `experience.lesson` 485），不在 `engram_auto_candidates` 表（该表仅 29 条 `rule`）；K10 的 `organize-due` 只读 `engram_auto_candidates`（`graph-organize.js:463-477,524-527,569-600`），因此这 2007 条永远不会被判定。它们仍在增长（2026-12-27 当天新增 804 条；19:38→19:56 快照间又 +5）。
2. **根因**：legacy 候选由 `sleep-runtime` 直接调用 `memoryPack.capture` / `experiencePack.capture` 写入 GAM（`packages/system/sleep-runtime/src/sleep-runtime.js:280,283,301`），绕过 `engram_auto_candidates` 队列；全仓 `INSERT INTO engram_auto_candidates` 仅 `packages/system/auto-production/src/event-journal.js:359` 与 `packages/system/auto-production/src/capture-runtime.js:393`，无任何 legacy→auto 的 backfill/导入/迁移。
3. **推荐路径 A（回填导入到 auto_candidates）**：auto-production 增加一个幂等的 `enqueueLegacyCandidate`（只写自有队列表、复用现有归一化），graph-organize 增加 `legacy-adopt` 开关/模块/后台任务，把 `gam_nodes` candidate 节点（仅 memory.fact / experience.lesson）映射为 `engram_auto_candidates` 行（连带合成 `engram_auto_events` / `engram_auto_batches` 行），随后交回既有 `organize-due` 判定。判定仍走现有 threshold/rule draft-only 护栏，不改 gate 判定逻辑；不碰真实库。
4. **关键事实**：2007/2007 候选可在 `engram_sleep_items` 回溯到 source_id / batch_id / item_index（真实 provenance，非不可考证）；2007 条中同类型正文重复仅 1 组/2 条（标题不同），与 retired `memory.fact` 同类型正文相等 0 条、仅标题相等 2 条；回放台账“异常 5”的 29/29 是 **rule 候选与 retired memory.fact 的跨类型标题相等**，不能证明同类型判重失效，但暴露 organizer 对 retired/终态节点不可见。
5. **实时增量**：A 另有按周期回填的增量兜底（`graph-organize.legacy-adopt` 任务），但 `sleep-runtime` 直写根因仍须单列（建议 DEF-22），K12 不改写路径。
6. **两个新开关默认值待用户确认**（纪律：全功能开关 + 默认值待用户确认）：`graph-organize.legacy-adopt`、`graph-organize.legacy-retire-source`，建议均默认 `false`。

## 1. 只读调查结论

### 1.1 副本基线与 legacy 候选数据形状

- 副本：`_tmp/k10/replay/engram.db`（fs 复制三件套，WAL=0）；`baseline/` 为 2026-12-27 19:56 CST 快照。`schema_migrations` 版本 1–6，无缺号；应用表 35 张。
- 真实库 live 漂移：19:38 早期副本为 2123 节点 / candidate 2002；19:56 最终基线为 2128 / candidate 2007（期间新增 5：4 memory.fact + 1 experience.lesson，2026-12-27T11:54:41–42Z）；`engram_auto_candidates` 与 organizer 台账/审计两次复制间未变化（均 29/111）。**本文所有数字取 19:56 基线，实施须重取快照。**

**`gam_nodes` 字段（`PRAGMA table_info`）**：`id TEXT PK`、`type_id TEXT NOT NULL`、`schema_version INTEGER NOT NULL`、`revision INTEGER NOT NULL`、`state TEXT NOT NULL`、`created_at TEXT NOT NULL`、`updated_at TEXT NOT NULL`（共 7 列；**没有** data / source / provenance / session 列，内容在 revisions 表）。

**`gam_node_revisions` 字段**：`node_id TEXT NOT NULL`、`revision INTEGER NOT NULL`（复合 PK(node_id, revision)）、`type_id TEXT`、`schema_version INTEGER`、`state TEXT`、`data_json TEXT NOT NULL`、`actor TEXT`、`reason TEXT`、`created_at TEXT NOT NULL`；共 2219 行。

**`gam_nodes` 状态分布（2128）**：

| state | type_id | 数量 |
|---|---|---:|
| active | memory.fact | 14 |
| candidate | memory.fact | 1522 |
| candidate | experience.lesson | 485 |
| draft | rule.directive | 29 |
| draft | skill.entry | 25 |
| retired | memory.fact | 29 |
| retired | rule.directive | 24 |

**legacy candidate（2007）按创建日**：2026-12-23：35；12-24：400；12-25：396；12-26：372；12-27：804。最早 `2026-12-23T12:21:17.737Z`，最晚 `2026-12-27T11:54:42.021Z`。

**2007 条候选的 revision 形状（只读实测）**：

- 每个候选节点恰好 1 个 revision（`revision=1`；memory.fact 1522 个节点/1522 行，experience.lesson 485 个节点/485 行；无多 revision 历史）；`schema_version=1`；`state=candidate`。
- `actor`：memory.fact 全为 `memory-pack`，experience.lesson 全为 `experience-pack`；`reason` 全为 `NULL`。
- 节点 id 为 UUID（如 `efe49506-be6c-49bf-9a61-5a213925773e`、`9a1a5f1f-c9b2-49d4-a2d2-aea305f4d683`），**无 `auto:` 前缀**，与 organizer 生成节点 id 空间不相交。
- `data_json` 的键集合：两类候选**全部仅 `text,title` 两个键**（`SELECT DISTINCT key FROM json_each(data_json)` 结果均为 `text,title`）；`title` 4–51 字符，`text` 23–756 字符。示例 memory：`{"text":"Real database snapshot at k10 replay checkpoint …","title":"Real DB snapshot at k10 replay"}`；示例 experience：`{"text":"When verifying a fix against a copy of a real database, …","title":"Replay can be a no-op when queue drained"}`。**无 source / provenance / session / run 字段**。
- 关系/其他表：`gam_edges` 0、`governance_sources` 53、`governance_reviews` 43、`write_commands` 53、`engram_auto_candidates` 29（全 kind=rule、operation=remember、extractor=`m7-s4r-apply-extractor`、policy_version=`m7-s4r-apply-v2`、created_at 2026-12-26T11:14:08.989Z–11:14:11.515Z）、`engram_auto_events` 134、`engram_graph_organize_items` 29（24 active + 5 dormant，均 rule.directive / rule-gate-v1）、`engram_graph_organize_audit` 111。

**真实 provenance 可从 `engram_sleep_items` 关联（2007/2007）**：副本 `engram_sleep_items` 含 `source_id, batch_id, item_index, node_id, dedupe_key, created_at …`；与 legacy candidate 按 `node_id` 联接得 **2007/2007 命中**，无重复 item、无缺行；来源 `source_id` 1928 个 dsh-session + 79 个 session，`batch_id` 784 个。由此每条候选可还原到具体 sleep 批次条目（`sleep:<source_id>:<batch_id>:<item_index>`），**不是不可考证**；同时说明这些候选是 sleep-runtime 直写 GAM 的产物（§1.6）。

### 1.2 engram_auto_candidates 必需字段清单

表结构见 `packages/system/auto-production/src/event-journal.js:191-207`（`CREATE TABLE IF NOT EXISTS engram_auto_candidates`）；实际 INSERT 列清单见 `:359-362`。共 15 列，**14 列 NOT NULL，仅 `observed_outcome` 可空**：

| # | 列 | 约束 | 说明/来源 |
|---:|---|---|---|
| 1 | candidate_id | TEXT PRIMARY KEY | 候选唯一 id |
| 2 | batch_id | TEXT NOT NULL | 所属 batch |
| 3 | event_id | TEXT NOT NULL | 所属 event |
| 4 | session_id | TEXT NOT NULL | 会话（seq 的唯一域） |
| 5 | seq | INTEGER NOT NULL | 会话内事件序号 |
| 6 | kind | TEXT NOT NULL | 候选类型（organizer 按 kind/type 解析） |
| 7 | data_json | TEXT NOT NULL | 规范化候选数据（organizer 据此校验 schema） |
| 8 | operation | TEXT NOT NULL | 操作词（决定 duplicate/retire 等分支） |
| 9 | canonical_key | TEXT NOT NULL | 内容键（organizer 判重/冲突分组） |
| 10 | source_refs_json | TEXT NOT NULL | 来源引用 JSON 数组；organizer 校验必须来自 event 的 payload_ref/eventId |
| 11 | independence_key | TEXT NOT NULL | 独立性键 |
| 12 | observed_outcome | TEXT（可空） | helped/hurt/neutral 或 NULL |
| 13 | extractor | TEXT NOT NULL | 产出部件 |
| 14 | policy_version | TEXT NOT NULL | 策略版本 |
| 15 | created_at | TEXT NOT NULL | 入队时间 |

**同时必须存在的上游表（organizer `#prepareCandidate` 会校验）**：

- `engram_auto_events`（`event-journal.js:145-161`）：`event_id` PK、`session_id`、`seq`、`occurred_at`、`kind`、`actor_role`、`payload_ref`、`source_kind`、`event_hash`、`ingested_at` 为 NOT NULL；`event_text`、`project_id`、`task_id`、`turn_id` 可空；`UNIQUE(session_id, seq)`。
- `engram_auto_batches`（`:162-180`）：`batch_id` PK、`event_id`、`session_id`、`seq`、`status`（pending/leased/done/retry_wait/dead_letter）、`hot`、`attempts`、`available_at`、`created_at`、`updated_at`；`lease_owner`/`lease_expires_at`/`error_code`/`error_message`/`last_error_at` 可空；`completed_at` 可空；`UNIQUE(session_id, seq)`。
- `engram_auto_cursors`（`:186-190`）：`session_id` PK、`last_seq`、`updated_at`。

候选若在 `engram_auto_events` 找不到对应 event，organizer 预备阶段会以来源校验失败（`#prepareCandidate` 的 allowedRefs 只能取 event.eventId / event.payloadRef，`auto-production/capture-runtime.js:455-466`），所以导入必须 **event + batch + candidate + cursor 同一事务** 写入（§3.1）。

`#normalizeCandidate`（`capture-runtime.js:428-482`）的约束：`candidateId` 非空 ≤512 字符；`kind` 非空 ≤200；`operation` 非空 ≤200；`data` 必须是普通对象并 canonicalJson（`:444-446`）；显式 `canonicalKey` 非空 ≤512（`:451-454`）；`sourceRefs` 每项 ≤4096 且必须 ⊆ `{event.eventId, event.payloadRef}`（`:455-466`）；`independenceKey` ≤512；`observedOutcome` ∈ {helped, hurt, neutral, null}；`extractor`/`policyVersion` 由 runtime 参数盖章（`:477-481`）不允许 extractor 输出伪造。

现有 `enqueueCandidate`（`:356-399`）只接受 `kind=memory`、`operation ∈ {remember, correct, forget}`、`data.kind=preference`、data 仅 `text,kind`，**不能直接用于 legacy**（legacy 是 memory.fact / experience.lesson，operation 非偏好操作词）；需要新方法（§3.1）。

### 1.3 映射缺口（缺什么、可推导什么）

| 缺口/字段 | legacy 侧是否有 | 能否推导/补齐 |
|---|---|---|
| candidate_id | 无，仅有 gam_nodes.id（UUID） | 可推导：`legacy:<gam_nodes.id>`（稳定、可回链、无碰撞） |
| kind | 有：`type_id` | 可直接映射（仅 memory.fact / experience.lesson） |
| data_json | 有：revision.data_json（仅 text,title） | 可原样 canonicalJson；不得改写标题/正文、不得添加 schema 不允许字段（memory/experience schema additionalProperties:false） |
| created_at | 有（节点创建时间） | 保留原创建时间；入队时刻另由 event.ingested_at/batch 时间表达 |
| batch_id / event_id / session_id / seq | 无 | 需合成且确定性：`batch:legacy-event:<id>`、`legacy-event:<id>`、session=`legacy-import`、seq=事务内 MAX+1（固定 session 隔离） |
| operation | 无（legacy 无操作语义） | 不能写成 remember/correct/forget/retire（会改变 gate/判重分支）；新增诚实的 `import-legacy` |
| canonical_key | 无 | 可推导：`legacy:<sha256(typeId + '\0' + normalizeValueText(text))>`（不使用 auto 默认的 dataJson 键，见 §4） |
| source_refs_json | 无 | 可还原：sleep 关联命中 → `['sleep:<source_id>:<batch_id>:<item_index>']`；未命中 → `['gam-node:<id>']`（不伪造） |
| independence_key | 无 | 可推导：`legacy-node:<id>`（不虚构独立性分组） |
| extractor / policy_version | 无（原 actor 是 memory-pack/experience-pack） | 如实标 `legacy-import` / `legacy-import-v1`；不冒充原部件 |
| observed_outcome | 无 | 保持 NULL（不可恢复，不伪造） |
| event / batch / cursor 状态 | 无 | 合成 event（kind=`legacy.candidate.import`、actor_role=system、payload_ref=provenance）、batch（status=done、hot=0、attempts=0）、cursor UPSERT |
| session/turn/project/task 等用户上下文 | 无（GAM 无这些列；sleep source_id 是哈希） | 不伪造；event.session_id 用合成 `legacy-import`，真实来源仅在 payload_ref/source_refs 与报告 |

**缺口合计**：15 列中，`candidate_id/batch_id/event_id/session_id/seq/operation/canonical_key/source_refs_json/independence_key/extractor/policy_version` 共 11 列需合成或推导；`observed_outcome` 留空；只有 `kind/data_json/created_at` 3 个字段可直接取自既有数据（另有 `created_at` 既可直接取也可在合成事件时间中表达）。不可恢复项不编造，见 §5。

### 1.4 为什么必须走 auto-production 队列与既有判定链

- organizer 的 `#pendingCount` / `#pendingCountReadOnly` / `#organize` / `#organizeDue` 全部只读 `engram_auto_candidates` 与 `engram_graph_organize_items`（`graph-organize.js:463-477,524-527,569-600`）；`#organizeCandidateInternal` 先查 ledger（`:620-627`）再从 `engram_auto_candidates` 取行（`:628-630`）。
- 判定链：`#prepareCandidate`（`:725-960`；校验/schema/unsafe/scope/validity，`kind` → 类型定义）→ 通过 `thresholdProvider`（`packages/adapters/dsh-engram/src/index.js:105-118`，路由至 `memoryPack/experiencePack/rulePack.assessGate`）→ 写节点/ledger/audit/治理（同一 SQLite 事务 + writeGate 索引投影）。
- 因此要让 2007 条“被消化”，必须把它们变成 organizer 能读到的候选行（且带上合法的 event 来源）；直接改 organizer 读 GAM 会绕过 auto-production 的归一化/来源/批次不变量（见 §2 B）。

### 1.5 去重与异常 5 事实（只读实测）

- organizer 的判重/冲突只基于 ledger：`#prepareCandidate` 查 `engram_graph_organize_items` 中 `is_fact=1 AND type_id=? AND canonical_key=? AND scope/environment 相同` 的行（`graph-organize.js:897-903`），再取节点并过滤 `!node || TERMINAL_STATES.has(node.state) || node.typeId !== type`（`:907-914`；`TERMINAL_STATES` 见 `:54`）；精确重复要求 `dedupe_key` 与 `value_hash` 都相等（`:935-940`）；语义重复同样只看 `liveRows`（`:941-948`，`#semanticDuplicate` `:684-723`）；冲突只看 `liveRows`（`:949-957`）。
- 异常 5：29 条 auto 候选（全 rule）与 29 个已 retired `memory.fact` 节点标题 29/29 相同、与 24 个 retired 旧 `auto:rule-claim` 节点标题 24/29 相同；但 29 条 rule 候选类型为 `rule.directive`，type 过滤（`:912`）排除 memory.fact；对同类型 retired rule 节点，节点 state=retired 触发终态过滤（`:911`）。所以“29/29 命中 retired 但 0 冲突/重复”**主要来自类型不同或节点已 retired，不能证明同类型去重失效**，但确证 organizer 看不到 retired/终态节点。
- 2007 条 legacy 集内（只读实测）：
  - 同类型 `normalizeValueText(text)` 相等：**1 组 / 2 条**：`b3f3b1c4-…-a15a801f4076`（标题“汇报偏好”）与 `e1e0b375-…-cacfe3678bea`（标题“汇报节奏偏好”），正文一字不差，创建时间相差约 5 分钟；
  - 标题相等但正文不同：**48 组 / 107 条**（同类型）；
  - 与 retired memory.fact：同类型正文相等 **0**，仅标题相等 **2**；与 active memory.fact：同类型正文相等 **0**；
  - title+text 完全相等：**0**；空正文 0；不安全内容扫描 0/2007。
- 结论：K12 的预筛必须覆盖“对既有 active/draft/retired **所有状态**的同类型正文重复/标题重叠”；legacy 集内正文重复则由 §4 的 legacy canonicalKey 交回 organizer 判定，不新增判定逻辑。

### 1.6 根因与影响面

- `sleep-runtime` 对提取出的 memory/experience 直接调用 `this.#memory.capture(c.data)` / `this.#experience.capture(...)`（`packages/system/sleep-runtime/src/sleep-runtime.js:280,283,301`），写入 GAM candidate 节点，**不经过** `engram_auto_candidates`。
- 全仓 grep `INSERT INTO engram_auto_candidates` 只有 `event-journal.js:359`（completeBatch，批处理）与 `capture-runtime.js:393`（enqueueCandidate，模型工具偏好）；不存在任何 legacy→auto 的导入/回填/迁移脚本或代码。
- 结果：`organize-due` 的 pending 只按 auto 队列计算（副本为 0，因为 29 条已有 ledger）；2007 条 legacy 永远不被判定，活跃记忆/经验为 0，仍以约 29/天峰值（12-27 单日 804 条）增长。
- K11 采集的 `host-hooks` 事件走 `engram_auto_events` → auto-production 队列，并不自动把 `gam_nodes` 的 legacy 候选接回；K12 不改 host-hooks，也不改 sleep-runtime 写路径。

## 2. 三条技术路径对比

| 维度 | A 回填导入到 auto_candidates（推荐） | B 扩展 organizer 直接消费 gam_nodes candidate | C 一次性迁移任务 |
|---|---|---|---|
| 改动文件 | `auto-production/src/capture-runtime.js`（+1 方法，复用归一化）；`graph-organize/src/legacy-adopt.js`（新）、`graph-organize.js`/`plugin.js`（开关+job+方法）；两包 README/boundary 测试；新增 k12 测试；docs | `graph-organize.js`（pending SQL、候选加载、source 字段、ledger 路径）、`graph-organize/README`、测试；可能涉及 auto-production README 说明；边界测试 | `scripts/`（或运行脚本）+ 测试 + docs；不改运行时 |
| 工作量（Flash，人日） | **6.5（6–7）** | 9–12 | 2–3（仅存量 2007；增量需重跑/另调度） |
| 风险 | 中低：新方法写自有表；合成 event/batch 需保持不变量；需要开关与源节点退役决策；不动判定逻辑；可全量在副本回放 | 高：绕过 auto-production 归一化/事件/来源不变量与所有权边界，破坏 organizer 状态机/幂等/审计语义；需自建第二套来源与失败语义；retire 后来源不可回链 | 中：必须真实库授权写入（备份/停写/回滚）；不解决未来增量；一次性脚本自管游标/重跑，可能和 organizer 抢 pending；难以完整测试 |
| 幂等性 | candidate_id=`legacy:<nodeId>`、event/batch id 确定性；事务查重（已存在即 duplicate），organizer 已有 ledger 幂等（`graph-organize.js:620-627`）；重复运行 0 新增（VC-K12-3） | 需自定义 candidateId 与 ledger 幂等；无 auto 记录导致失败/重试/批次状态不完整，需另造幂等/审计路径 | 确定 id + INSERT OR IGNORE 可幂等，但需自管游标、重跑、并发；脚本重复运行易产生不一致 |
| 开关如何配 | 新增 `graph-organize.legacy-adopt`（建议 default=false，待用户确认）+ `graph-organize.legacy-retire-source`（建议 default=false，待用户确认）；既有 `graph.organize`/`graph-organize.organize-due` 保持 | 新增单一 `graph-organize.legacy-candidates`（default=false，待用户确认），需改 organizer 主循环/SQL | 无运行时开关；env/CLI + 用户授权窗口；不可长期开启 |
| 是否改 gate 判定/阈值/rule 护栏 | 否 | 否（但改候选准备/加载路径，测试面大） | 否（但真实库写操作的审计/回滚成本） |
| 适用面 | 长期方案，覆盖存量 + 增量（周期回填）+ 单条可追踪/幂等/可回放 | 理论上彻底但跨包边界；作为反事实对比 | 真实库一次性执行/回放驱动；可复用 A 的导入器但不应替代运行时 |

### 2.1 路径 A（推荐）要点

- auto-production 只新增 `enqueueLegacyCandidate`，复用 `#normalizeCandidate` 校验与 attribution；写入 `engram_auto_events`/`engram_auto_batches`/`engram_auto_candidates`/`engram_auto_cursors` 同一事务，batch 直接 `done`、`hot=0`、`attempts=0`（不进入冷/热 worker 领取路径）。
- graph-organize 只读 GAM（`graph.listNodes`）找 legacy candidate，做 sleep 来源查询与预筛，调用 `autoProduction.enqueueLegacyCandidate`；不调用阈值 provider，不写 GAM 判定结果；随后由既有 `organize-due` 判定。
- 两个新开关（默认 false 待确认）；关闭时 `legacyAdopt` 零 store I/O；新增后台任务周期低吞吐回填（如 200/60s），不改 `organize-due` 的 15s/20 条节奏。
- 可选 `legacy-retire-source`（默认 false）仅在源节点仍 candidate 且已有 ledger（dormant/draft/duplicate）时经 writeGate 退役源节点（附 reason）；真实库中是否开此开关由用户决定。
- 预期 2007 副本回放：imported=2007；pending 2007→0；新增 ledger 2007（预计 2006 dormant + 1 duplicate）；failed 0；active rule 0；active 节点仍 14；新增节点 2006；可选 retire-source 后源节点 2007 全部 retired。

### 2.2 路径 B 要点（不推荐）

- 需要把 organizer 的 pending SQL 改成 `engram_auto_candidates UNION gam_nodes.candidate`，并为无 candidate 行的 GAM 节点构造伪 candidate、sourceRefs、event 逻辑；会修改 `#prepareCandidate` 输入来源、ledger 主键空间（candidate_id 用节点 id）与幂等语义。
- 违反 `graph-organize` 的既有契约（候选只来自 auto-production 持久队列，`graph-organize.js:1-2` 注释与 pending SQL）；需重新论证 event/hash/来源审计、失败重试、租约、并发、索引投影和 rule 护栏。改面大、风险高，且与“不改 gate 判定逻辑”的边界冲突（虽然可只改候选加载，但测试/维护面大）。

### 2.3 路径 C 要点（降级为真实库授权执行/回放驱动）

- 一次性脚本可处理存量 2007，但不解决持续增长（sleep-runtime 继续直写）；脚本自身需授权写真实库、备份、停写窗口、回滚；不能在禁止真实库的阶段执行。
- 建议把 C 降级为“真实库授权窗口内的执行方式”：用 A 提供的 `legacyAdopt`/CLI 或副本回放驱动，先副本验证再授权写真实库；不在 K12 代码交付内直接操作真实库。

### 2.4 推荐与理由（路径 A）

1. **所有权与边界清晰**：auto-production 拥有 `engram_auto_*` 队列与归一化；graph-organize 拥有判定/ledger/审计。A 不改任何阈值、gate、rule draft-only 逻辑（`graph-organize.js:1453-1457` 等完全不动），只补“legacy→队列”的入口与增量回填。
2. **幂等与可回放**：确定性 candidate/event/batch id + 事务查重 + organizer 既有 ledger 幂等（`:620-627`）；可在 `_tmp/k12` 副本上用真实 runtime/真实 provider 验证 2007 全量。
3. **覆盖存量+增量**：周期任务能兜住 sleep-runtime 继续产生的候选；不依赖用户手动运行脚本。
4. **可开关、可降级**：两个新开关默认 false（待确认）；关掉即零写入；即使只做存量，也可开一次后关闭。
5. **诚实 provenance**：sleep 来源可回链 2007/2007；无来源时显式 `gam-node:<id>` + provenanceRecovered=false，不伪造 session/操作/outcome。

### 2.5 开关纪律

- 所有新功能均为独立 feature switch（注册进 feature-switch-hub）：`graph-organize.legacy-adopt`、`graph-organize.legacy-retire-source`；默认值暂定 **false**，**默认值待用户确认**（批准前不得擅自设为 true）。
- `graph.organize` 总开关、`graph-organize.organize-due` 开关语义不变；auto.production 总开关若关，则 `enqueueLegacyCandidate` 返回 paused/零写入（继承 `#isEnabled` :309 / `#paused` :325-331 的 fail-closed 语义）。
- 所有功能需可在控制台 `controls` 看到（feature-switch-hub 自动列举，VC-K12-1 断言）。

## 3. 推荐路径 A 的详细设计

### 3.1 auto-production：只增一个幂等写入方法（自有表）

- 落点：`packages/system/auto-production/src/capture-runtime.js`。按 `enqueueCandidate` 的公开方式（`Object.defineProperties`，`:298-306`）新增 non-enumerable own method `enqueueLegacyCandidate({ sourceNodeId, typeId, data, createdAt, provenanceRef, canonicalKey })`。不改包依赖（仍 sqliteStore+featureSwitches+optional backgroundJobs）；不在 src 里引用 gamGraph/sleep/memory-pack/experience-pack 等词（其 package-boundary.test 禁止）。不新增 src 文件（避免改 auto-production boundary 的 src 文件清单）。
- 门控：第一行 `#isEnabled()`（同 `:309`）关 auto.production 时返回 `{accepted:false, code:'AUTO_PRODUCTION_PAUSED'}`，零写库。
- 输入校验：typeId 仅允许 memory.fact/experience.lesson（见 §6 白名单）；sourceNodeId 非空、control-free、长度有界（UUID 36）；data 为普通对象，canonicalJson（同 `:444-446`）；createdAt 为 ISO 字符串；provenanceRef 非空、≤4096、无控制字符；canonicalKey 可选（由 graph-organize 传入 `legacy:<64hex>`，`:451-454` 校验）。
- 复用 `#normalizeCandidate`（`:428-482`）：
  `raw = { candidateId:'legacy:'+sourceNodeId, kind:typeId, operation:'import-legacy', data, sourceRefs:[provenanceRef], independenceKey:'legacy-node:'+sourceNodeId, observedOutcome:null }`；显式 attribution `{extractor:'legacy-import', policyVersion:'legacy-import-v1'}`（`:477-481` 的 runtime-stamped 规则保留）。→ candidateId/kind/operation/dataJson/canonicalKey（无显式时 = `auto:`+sha256(kind+'\0'+dataJson)，`:451`）/sourceRefs（必须 ⊆{eventId,payloadRef}，`:455-466`）/independenceKey/observedOutcome 一次性通过同一校验。
- 合成 event（与 EventJournal 列一致 `:145-161`）：
  `eventId='legacy-event:'+sourceNodeId`；`sessionId='legacy-import'`；`seq=该 session MAX(seq)+1`（事务内）；`occurredAt=createdAt`；`kind='legacy.candidate.import'`；`actorRole='system'`；`payloadRef=provenanceRef`；`event_text=null`；`projectId/taskId/turnId=null`；`sourceKind='legacy-import'`；`event_hash=sha256(canonicalJson(event))`；`ingested_at=now`。
  batch（`:162-180`）：`batch_id=batchIdFor(eventId)='batch:legacy-event:'+sourceNodeId`（`:101-103`）；`status='done'`；`hot=0`；`attempts=0`；`available_at=nowMs`；`created/updated/completed_at=now`。→ 不会被 `claimNext` 取走（其只取 pending/retry_wait，`:329-332`），也不进冷路径。
  candidate（`:191-207`）：按 §3.2 映射写入全部 NOT NULL 列。cursor：UPSERT `engram_auto_cursors(session_id='legacy-import', last_seq=max)`（同 `:310-313`）。
- 一个 store.transaction 内完成“查重→插 event/batch/candidate/cursor”：若 candidate_id 已存在直接返回 `{duplicate:true, candidateId}` 且不写任何行；若 event_id 已存在但 hash 不同 → `AUTO_EVENT_CONFLICT`（同 `:241-245`）；event 存在且 candidate 不存在这种半成品 → 报错不改写（保持事务原子性）。并发靠 SQLite 写事务串行；调度侧 background-jobs lease 单飞。
- 不新建表/列、不发 schema migration（schema_migrations 保持 1–6），不改 package.json/版本/lockfile。

### 3.2 graph-organize：legacy-adopt 前置导入器 + 开关 + 后台任务

- 新增 `packages/system/graph-organize/src/legacy-adopt.js`（纯函数/辅助；不引用禁词，只 import node:crypto + 本地模块）；GraphOrganizer 在 constructor 的 `Object.defineProperties`（`:366-373`）新增 `legacyAdopt` 方法；内部实现可放 graph-organize.js 或该模块（新 src 文件需同步 boundary.test 的 srcFiles 列表）。
- 新开关（`GRAPH_ORGANIZE_SWITCHES` `:18-33` 注册；boundary.test 的 id/default/frozen 断言同步）：
  · `graph-organize.legacy-adopt`，owner graph-organize，default **false（建议，待用户确认）**；
  · `graph-organize.legacy-retire-source`，owner graph-organize，default **false（待用户确认）**。
  读开关 fail-closed：SWITCH_UNKNOWN/读取异常按关处理（仿 `#isDueEnabled` `:385-393`；总开关 graph.organize 关闭 → paused）。
- 新后台任务（plugin.js 的 registerOptionalJob 模式 `:47-116`）：id=`graph-organize.legacy-adopt`，intervalMs=60000，leaseMs=120000，maxAttempts=100，handler 调 `organizer.legacyAdopt({limit:200})`。与 organize-due 并存：导入器只负责“造队列”，判定仍由 organize-due（20 条/15s）完成。
- `legacyAdopt` 流程（每次）：
  1) 开关 off → `{status:'idle', code:'GRAPH_ORGANIZE_LEGACY_ADOPT_DISABLED'}`，**零 store I/O**；autoProduction 服务不可用/enqueueLegacyCandidate 不存在 → noSource（仿 `#sourceState`）。
  2) nodes = `graph.listNodes({})`（`gam-graph.js:171-186`，返回最新 revision 的 data+state）过滤：`state==='candidate' && typeId∈{memory.fact,experience.lesson} && !id.startsWith('auto:') && 不存在 candidate_id='legacy:'+id 于 engram_auto_candidates`；按 created_at asc,id asc 取 limit=200。绝不导入 rule.directive/skill.entry。
  3) 查 provenance（只读、best-effort）：`SELECT source_id,batch_id,item_index FROM engram_sleep_items WHERE node_id=? ORDER BY created_at LIMIT 1`；命中 → `provenanceRef='sleep:'+source_id+':'+batch_id+':'+item_index`（校验长度/控制字符，失败回退）；未命中/无表 → `provenanceRef='gam-node:'+node.id`，报告 provenanceRecovered=false。
  4) 计算 `canonicalKey='legacy:'+sha256(typeId+'\0'+normalizeValueText(data.text))`（normalizeValueText 同 policy.js:24-36；这样“正文相同标题不同”的 legacy 重复会被 organizer 同键识别为 duplicate，见 §4）；若 data.text 为空仍用 auto-production 默认 `auto:` 公式并报告。
  5) 预筛（§4）→ 对通过的节点调用 `autoProduction.enqueueLegacyCandidate({...})`；逐个 try/catch，失败入 errors（含 sourceNodeId+code+脱敏 message）继续，不因单条失败丢整批；单条 auto 写事务失败自动回滚，下轮重试（候选未入队即 pending 不变）。
  6) 可选收尾阶段（仅 `graph-organize.legacy-retire-source=true`）：对“源节点仍 candidate 且 `candidate_id='legacy:'+id` 已有 ledger 行且 ledger.status∈{dormant,draft,duplicate}”的节点，writeGate.submit node.transition（commandId=`graph-organize:legacy-source-retire:`+id，expectedRevision=当前 revision，toState='retired'，actor='graph-organize'，reason=`legacy-adopted:`+candidateId）。memory/experience 的 candidate→retired 均合法（memory states 见 memory-pack.js；experience-pack.js:52-62）。命令幂等；rejected/skipped/noop/failed 的源节点不退役。此阶段不含任何阈值/gate 判定改动，仅状态收尾。
  7) 返回 report：`{status, switchedOff?, scanned, imported, duplicatesPreScreen, titleOverlaps, blocked, provenanceRecovered, provenanceFallback, errors, remainingLegacy, retiredSources}`；脚本落盘 `_tmp/k12/`，后台任务由 stats 观察。

### 3.3 字段映射表（落库值）

| 表.列 | 取值 |
|---|---|
| auto_candidates.candidate_id | `'legacy:'+gam_nodes.id`（例 `legacy:efe49506-…`；稳定主键） |
| batch_id / event_id | `'batch:legacy-event:'+id` / `'legacy-event:'+id` |
| session_id / seq | `'legacy-import'` / 该 session MAX(seq)+1（事务内） |
| kind | `gam_nodes.type_id`（memory.fact / experience.lesson；organizer `#resolveType` 精确命中；threshold router `index.js:105-118` 路由到 memoryPack/experiencePack.assessGate） |
| data_json | `canonicalJson(revision.data_json)`：仅 text,title，原样不改；不新增/删改字段（schema additionalProperties:false） |
| operation | `'import-legacy'`（既非 remember/correct/forget，也非 retire 正则 `:921`；memory gate 不会判 active） |
| canonical_key | `'legacy:'+sha256(typeId+'\0'+normalizeValueText(data.text))`；同正文 legacy 重复由 organizer `:935-940` 判 duplicate（见 §4） |
| source_refs_json | `JSON.stringify([provenanceRef])`（organizer `:839-844` 允许 event.payload_ref；governance source URI 即真实来源） |
| independence_key | `'legacy-node:'+id`（不虚构独立性分组） |
| observed_outcome | NULL（无法从 legacy 恢复，不伪造） |
| extractor / policy_version | `'legacy-import'` / `'legacy-import-v1'`（不冒充 memory-pack/experience-pack） |
| created_at | `gam_nodes.created_at`（保留原创建时间与顺序；导入时刻在 event.ingested_at/batch 时间） |
| auto_events | event_id/session/seq 同上；occurred_at=created_at；kind=`legacy.candidate.import`；actor_role=`system`；payload_ref=provenanceRef；source_kind=`legacy-import`；event_hash=sha256(canonicalJson(event)) |
| auto_batches | status=`done`、hot=0、attempts=0、available_at=nowMs、completed_at=now |

### 3.4 吞吐与体量

- 导入 200/轮×60s（新 job）≈11 轮覆盖 2007；判定 20/15s ≈ 101 轮（2007/20 向上取整）≈ 25.3 分钟完成（不含 bot 等外部延迟；用注入时钟回放时无真实等待）。
- 每候选约 +6,355.86 B 页面口径（K10 探针，ledger-report §3.5）；2007 约 +12.2 MiB，另加原节点（不删）与可选 retire revision；与 K10 “导入 2007 +29/天×30 天 → 30.74 MiB”量级一致。
- 不改版本、不加包、不改 lockfile；副本回放不需真实库。

## 4. 去重映射策略与“异常 5”的处置

**结论：并入 k12 的只是“导入侧预筛 + legacy 稳定内容键”，不改 organizer 的判定/阈值/冲突/rule draft-only 代码。** 通用 retired 感知判定缺口另登记（见 §7 DEF 建议）。

只读事实（§1.5）：异常 5 的 29/29 是 rule 候选 vs retired memory.fact 的跨类型标题相等；organizer 本来就会按 type 过滤（`:912`）且 liveRows 仅取 ledger 非终态（`:897-920`、`:54`）。所以 29/29 不能证明同类型去重失守；真正的局限是 retired 节点（尤其没有 ledger 行的 29 个 retired memory.fact）对 organizer 去重/冲突完全不可见。
针对 k12 的 2007：同类型精确正文重复仅 1 组/2 条（`b3f3b1c4…` 标题“汇报偏好”，`e1e0b375…` 标题“汇报节奏偏好”，正文一字不差，创建时间相差约 5 分钟）；同类型标题相等但正文不同 = 48 组/107 条；与 retired memory.fact 同类型仅标题相等 = 2 条（正文不同）；与 active/retired 同类型正文相等 = 0；title+text 完全相同 = 0（都在 legacy 集内）。

k12 三层策略：
1. **legacy 内部正文重复 → 交给 organizer（不改判定）**：legacy canonicalKey 用“typeId+normalizeValueText(text)”而非完整 dataJson；同正文/不同标题的两条共享 canonicalKey 与 valueHash，organizer 既有去重键（`:896, :935-940`）自然把第二条判 duplicate（duplicate_of=第一条新节点），并写 ledger（is_fact=0）。→ 快照预期 2007 全部入队、2007 全部有 ledger（2006 dormant + 1 duplicate），不会漏判。
2. **对既有 GAM 节点（含 active/draft/retired）的预筛（新增在 legacy-adopt，不改 organizer）**：用 `graph.listNodes({})` 取所有同类型节点最新 revision，`normalizeValueText(text)` 相等（排除自身）→ 分类 blocked，报告 `{sourceNodeId, typeId, reason:'duplicate-of-'+state, duplicateOf:nodeId}`，**不导入**（防止把 active/retired 内容重新造一份候选；快照中为 0 条）；标题相等但正文不同 → 仅 flag titleOverlap（不阻断；快照 2 条 retired 命中）。先建全量文本哈希索引，再对 legacy 集按 created_at 升序处理；同一源批次内不做“同一节点第二次导入”（candidate_id 已存在即 skip）。
3. **organizer 本身的 retired 盲区不并入 k12 判定**：不在 k12 修改 `#prepareCandidate` 的 `liveRows`（`:897-920`）或 `#semanticDuplicate`（`:684-723`）或 `TERMINAL_STATES`（`:54`）。建议新登记 DEF（见 §7）：未来若要通用修复，需选定“把 retired/终态节点纳入只读冲突/重复检查”的产品语义（含 ledger 缺失的 retired memory.fact 如何取指纹、何时允许复现、是否只标记不阻止），并补同类型 retired 冲突/重复测试；当前“29/29 标题相等但 0 冲突”中跨类型部分属预期，不应写成缺陷定论。

结论：k12 的 pre-screen 覆盖“导入前与既有（含 retired）的近重复/重复”，legacy 内正文重复由 organizer 稳定 canonicalKey 正常判 duplicate；通用判定层退休可见性留 DEF；VC-K12-6 同时断言“organizer 单独跑仍 0 conflict”与“legacy-adopt 预筛报告/内重判 duplicate”。不改 gate 判定逻辑。

## 5. provenance 补齐方案（如实，不伪造）

- 可利用的真实来源：`engram_sleep_items` 与 2007/2007 一一关联（source_id/batch_id/item_index/dedupe_key/created_at；见 §1.1）；原始 gam_nodes/gam_node_revisions 保留（actor=memory-pack/experience-pack、reason=NULL、created_at、data_json、revision）；原节点即使后续 retired，revision 历史仍在。
- 写入规则（每次导入）：
  · candidate_id=`legacy:`+原 gam_nodes.id（原节点 id 永久可回链）；event.payload_ref 与 source_refs_json[0] = `sleep:`+source_id+`:`+batch_id+`:`+item_index（命中时）或 `gam-node:`+id（未命中时，明确标记不可考证来源）；
  · extractor=`legacy-import`、policy_version=`legacy-import-v1`、independence_key=`legacy-node:`+id；不伪造成 memory-pack/experience-pack/m7-s4r-apply；
  · observed_outcome=null；不虚构 session/turn/project/task；不把 sleep batch 的 cursor 猜成用户消息 id；event.session_id 固定 `legacy-import`（合成），真实来源在 payload_ref/source_refs；
  · 报告字段 provenanceRecovered/provenanceFallback + 每条 `{sourceNodeId, provenanceRef, originalActor, originalReason, sourceId,batchId,itemIndex}`（原 actor/reason 只做报告，不写进 data_json 也不改 revision）；
  · 若来源缺失：payload_ref=`gam-node:`+id 并在报告标 provenanceRecovered=false（=“不可考证”，不是伪造）；绝不因为缺来源而阻断导入，也不编造来源。
- 快照结果：2007/2007 命中 sleep 关联（dsh-session 1928 / session 79），fallback 0；即所有导入都有真实 batch/item 来源可回溯。另附 provenance 说明：sleep 关联表本身属于 sleep-runtime 拥有，legacy-adopt 只读它；无表时回退 `gam-node:<id>`。

## 6. 护栏（rule draft-only 与不越权）

- 白名单：legacy-adopt 只读取/导入 memory.fact、experience.lesson 的 state='candidate' 节点；rule.directive 与 skill.entry 永不导入（即使未来出现 legacy rule candidate 也只计数/报告并跳过）。同步对 engram_sleep_items 里的 rule 类不做任何 claim；tool 的 engram_sleep 只产生 memory/experience。
- 判定仍走既有阈值：导入的 candidate 必须经 organize-due → `#prepareCandidate`（校验/schema/unsafe/scope/validity）→ routeThreshold（`dsh-engram/src/index.js:105-118`）→ memoryPack/experiencePack assessGate；导入器不调用 pack 判定、不写 GAM 判定结果。
- rule 候选即使被误导入也不会越过 draft-only：`#applyDecision` 的强制 draft（`graph-organize.js:1453-1457`）、rule suppression（`:1476-1479`）与 rule-pack v2 规则不变；新增回归测试（强制 active provider、rule 候选仍 draft、active 规则 0）。
- memory 不因导入自动 active：operation=`import-legacy` 不是 'remember'，memory gate 只在 explicit remember+preference 时 active（memory-pack.js:210-227）；experience gate 的 supports/outcome 不足 → dormant（experience-pack.js:221+）；新节点初始 state=candidate。**不允许**把 legacy data.kind 猜成 preference 或把 operation 写成 remember/correct/forget。
- unsafe content：auto-production normalizeCandidate 的 assertCandidateDataSafe（`:447-449` 及辅助函数）与 organizer findUnsafeContent（`graph-organize.js:807-818`）都保留；被拒节点报告不静默丢（快照 0 条命中）。
- ledger/GAM 写仍全部经既有 graph-organize 事务与 writeGate；导入只写 auto-production 三表+游标；可选 retire-source 只通过 writeGate node.transition，commandId 确定、幂等、有审计。

## 7. DEF-17 / DEF-18 收尾与真实库历史 24 条

### 7.1 关闭条件（必须先满足，再改文档）
1) 独立复核第二轮 P0=0、P1=0，VC-K10-1..7 与 VC-K11-1..7 全部通过——`_tmp/k11-review/review-report.md` §7.1-7.4 已给出（全量 1819/1819、graph-organize 60/60、k10 臂 B 29→0、P1-1 已修；仅 P2-6 范围外未跟踪文件提示）。
2) 全量测试可复现。
3) lead 按治理在 `release-known-gaps.md` 登记；文档措辞必须区分“代码/测试/回放层关闭”与“真实库效果待授权回读”，不能写“真实库已修复”。
4) 若 lead/用户把“真实库效果”作为关闭前置，则 DEF-17/18 保持“待真实库回读”；本次只做零接触真实库的复核。

### 7.2 release-known-gaps.md 具体改法（现行行号：`:111` 标题、`:113` 状态段、`:117` DEF-17 行、`:118` DEF-18 行）

- `:111` 标题建议改为：`## 9. 召回链新增 DEF（2026-12-27，修复已实现并经独立复核；真实库效果待授权回读）`
- `:113` 状态段建议替换为：
  “状态：以下两项 DEF 的修复已实现，K10/K11 的 VC 全部经独立复核第二轮通过（P0=0、P1=0；全量测试 1819/1819；见 `_tmp/k11-review/review-report.md` §7）。按代码/测试/回放层可关闭；真实库效果仍以用户授权后的回读对账为准，不宣称真实库已修复。真实库历史 24 条 active ledger 未在本批自愈（见新增 DEF-19）；断链 D（2007 legacy candidate 不入自动队列，仍在增长）转 K12（见新增 DEF-20）。”
- `:117` DEF-17 行替换为：
  `| DEF-17（k10） | 召回诊断（2026-12-27），断链 A | **已关闭（代码/测试/回放层，2026-12-27；待 lead 登记）**。修复：新增 graph-organize.organize-due 自动转正调度（graph-organize.js:569-600；plugin.js:47-60,62-116）：每 15s、每轮≤20 条、失败不写 ledger 下轮重试（:547-565）、独立开关 graph-organize.organize-due（:17-33，默认 true）、幂等（:620-627）。证据：独立复核第二轮 P0=0/P1=0，VC-K10-1..7 全通过，全量 1819/1819；隔离副本臂 B 29→0（24 draft+5 dormant+0 active+0 error，_tmp/k10/replay/ledger-report.md）。保留边界：真实库效果以授权后的回读对账为准；真实库历史 ledger 仍 24 条 active（DEF-19）；断链 D 转 K12（DEF-20）。 |`
- `:118` DEF-18 行替换为：
  `| DEF-18（k11） | 召回诊断（2026-12-27） | **已关闭（代码/测试/回放层，2026-12-27；待 lead 登记）**。修复：5 个按类别 capture.* 开关（event-journal.js:31-44；plugin.js:15-19；工具调用/命令/工具结果/任务状态默认 false、assistant 默认 true）；host-hooks 按类别采集/8KB 截断/24 条窗口/自身注入过滤，并修复 task-state 对真实 DSH payload 的字段投影（P1-1，第二轮复核闭合）。证据：独立复核第二轮 P0=0/P1=0，VC-K11-1..7 全通过，全量 1819/1819。保留边界：30 天稳态 200MB 仍只是“8KB 截断+assistant 默认开+工具类默认关”的推算，滚动清理与水位观测未立项；真实库采集效果以授权后回读为准。 |`
- 建议新增 §9 行（编号请 lead 确认）：
  · DEF-19（真实库历史 ledger）：真实库 engram_graph_organize_items 仍有 24 条 status=decision=active 的 rule.directive（对应节点已 retired；另有 24 个 m7-rule-demote draft 节点）。K10 调度不会自愈（已存在 ledger 的候选直接返回，`:620-627`）。建议单列授权窗口处理，K12 代码不改真实库历史台账。
  · DEF-20（断链 D）：gam_nodes 中 2007 条 state=candidate 的 memory.fact/experience.lesson（持续增长；来源 sleep-runtime 直写，sleep-runtime.js:280,283,301）不入 engram_auto_candidates，K10 修复后仍不被判定。K12 以路径 A 回填+增量导入兜底；K12 未实现前保持 OPEN。
  · DEF-21（organizer 去重/冲突不看 retired）：liveRows 仅取 ledger 中非终态（graph-organize.js:897-920；TERMINAL_STATES :54；语义判重 :684-723 同样只看 ledger），retired 节点对判重不可见；异常 5 中 29/29 是 rule vs retired memory.fact 的跨类型标题相等，同类型 24/29 已由历史 ledger 覆盖，不能据此定罪；K12 仅做导入侧预筛（含 retired 的正文/标题），未改判定逻辑；未来单独切片明确“终态是否参与判重”的产品语义。
  · DEF-22（写路径根因，可选）：engram_sleep→sleepRuntime.run 直接 memoryPack/experiencePack.capture 写 gam_nodes candidate，绕过 auto-production 队列；K12 以周期增量导入兜底（分钟级滞后），统一写路径留后续立项。

### 7.3 历史 24 条 active ledger 是否纳入 k12？
**建议：不纳入 K12 代码交付，单列“K12b 真实库历史台账收敛”并等待用户授权窗口。** 方案只提建议不执行：
- 现状（副本只读）：24 条 rule.directive ledger active/dormant 5，节点 retired 24；24 个 m7-rule-demote draft 仍在。K10 的 organize-due 不会改写此 24 条（已有 ledger → `#organizeCandidateInternal` `:620-627` 直接返回）。
- 建议路径（推荐 b）：授权后，先对真实库做一致备份（含 WAL，停写窗口+校验），**先副本演练**：删除这 24 条 active ledger 行（保留 audit/history/节点不动）→ 让 organize-due 重新判定这 24 条规则候选（其 threshold 仍 draft；cooldown 抑制 `:1476-1479`；K10 臂 B 已证 24 draft+无新节点）→ 回读确认 ledger 24 draft/5 dormant、active 0、active rule 节点 0、rule.draft 不增；写操作只涉及 `engram_graph_organize_items` 的 24 行删除（需事务/备份/回滚脚本/前后计数报告）。若担心删除历史，备选 (c) 把 24 行 status/decision 直接 UPDATE 为 draft（无重新判定审计，不如 b 干净）；备选 (a) 仅登记文档不改数据（读台账会继续看到 24 active，需在审计口径说明“节点已 retired”）。三者都需用户/lead 裁定，K12 不执行。
- 同样：真实库 24 个 retired 旧 auto:rule-claim 节点、24 个 m7 demote draft 节点是否清理/保留，也归 K12b 决策；K12 不删任何真实节点。
- 注意：若做 K12b，这与 K12 的 legacy 导入无依赖；建议 K12 先落代码+副本回放，K12b 独立授权执行。

## 8. 验证计划

### 8.1 VC-K12 验证合约（可测试断言；编号继续）
- **VC-K12-1 开关与零写入**：graph-organize.legacy-adopt / graph-organize.legacy-retire-source 注册且默认值符合用户确认（建议 false）、owner graph-organize、frozen、经真实 ViewApi.controls()/featureSwitchHub 可见；开关 off（或 graph.organize off）调用 legacyAdopt 返回 idle/disabled，且 auto_events/batches/candidates 与 ledger/audit 行数零变化。
- **VC-K12-2 确定性映射**：对每个 legacy candidate 读取其最新 revision，调用导入后断言 engram_auto_candidates 出现且仅出现一条 candidate_id='legacy:'+id：kind=type_id、data_json=canonicalJson(revision.data_json)（文本不变）、operation='import-legacy'、canonical_key='legacy:'+sha256(type_id+'\0'+normalizeValueText(text))、source_refs_json=[payload_ref]、independence_key='legacy-node:'+id、extractor='legacy-import'、policy_version='legacy-import-v1'、observed_outcome IS NULL、created_at=node.created_at；且 engram_auto_events/engram_auto_batches 存在对应行（event.payload_ref 与 source_refs[0] 相同；batch status='done' hot=0 attempts=0）；15 列全部满足 NOT NULL 与格式；候选通过 organizer #prepareCandidate 校验（无 VALIDATION/SOURCE/SCHEMA 错误）。
- **VC-K12-3 幂等**：同一副本连续跑 2 次导入，第二次 imported=0、无新增 events/batches/candidates/cursors；对同一 candidate 再运行 organizeCandidate 返回 alreadyOrganized=true 且 ledger/audit/节点 revision 不变；再跑 organize-due 空转 processed=0 pending=0 且零写库。
- **VC-K12-4 来源与不可考证**：2007/2007 sleep 关联命中时 payload_ref='sleep:<source_id>:<batch_id>:<item_index>'，报告 provenanceRecovered=2007；构造无 sleep 关联 fixture 时 payload_ref='gam-node:<id>'、provenanceRecovered=false，且不得出现伪造的 session/turn/project/task 或原批次；原节点 revision 的 actor/reason/created_at 不被改写。
- **VC-K12-5 白名单/安全/防环**：仅 memory.fact/experience.lesson 的 candidate 被导入；legacy rule.directive/skill.entry fixture 只跳过并报告；id 以 auto: 开头的节点从不导入；不安全内容 fixture 被 normalizeCandidate/organizer 拒绝且报告含原因（不静默）；data 超长/缺 title 等非法 fixture 不入队并报错；重复运行不产生 auto:legacy:* 的二次导入环。
- **VC-K12-6 去重预筛与异常 5**：fixture 中同类型、正文与 retired/active 节点相同的 legacy 候选 → 预筛 blocked（duplicateOf + state），不产生自动队列行；仅标题相同正文不同 → 照常导入并报告 titleOverlap；legacy 内部同正文不同标题 fixture（真实 1 组）→ 两条均入队，第二条 ledger status=duplicate、node_id/duplicate_of 指向第一条的新节点；独立用 organizer 单测复现“retired 标题相等仍 0 conflict”（证明确实未改判定逻辑）。
- **VC-K12-7 rule draft-only 回归**：强制 threshold provider 对 rule 返回 active，经 organizeDue 后 ledger/node 仍 draft、rulePack active 规则数 0；K12 流程任何情况下不导入 rule/skill；memory 导入不因 data 无 kind 或操作词被自动 active。
- **VC-K12-8 2007 副本全量**：在 `_tmp/k12` 的副本（来自 `_tmp/k10/replay/engram.db` 的 fs 副本，绝不打开真实库）上：启用两开关 → 导入 → 连续 organizeDue 至 pending=0。断言 pending 0；imported=2007；organizer 处理数=2007；新增 ledger 行=2007；failed=0、errors=0；按预估 ledger 新行=2006 dormant + 1 duplicate（active/draft/rejected/skip 0；此为预估，实际以跑出为准并逐条解释偏差）；active rule.directive=0；active 节点仍 14（全部 memory.fact）；新节点=2006（memory 1521 + experience 485，初始 state=candidate）；retire-source=on 时 2007 个源节点全部 retired（revision+1，reason=legacy-adopted:*），retire-source=off 时源节点保持 candidate；gam_nodes/gam_node_revisions/gam_outbox/engram_index_docs/ledger/audit/write_commands/governance 计数闭合；`PRAGMA quick_check=ok`、`foreign_key_check=ok`、无重复 candidate_id/event_id。
- **VC-K12-9 开关 fail-closed 与调度健康**：featureSwitches 读取异常 → legacyAdopt 返回 idle/受控错误、零写库；auto.production off → enqueueLegacyCandidate 返回 paused 零写库；导入后的 batches 全部 done 不被 runCold/claimNext 领走；backgroundJobs 状态无 dead_letter/lease 卡死；关掉开关后不再导入。
- **VC-K12-10 测试与纪律**：根 npm test 全绿；只改计划内文件；无 package.json 版本/lockfile 变更；无新包/新表/迁移；无真实库访问；docs 同步（README/release-known-gaps，CHANGELOG 按 lead 要求）；`_tmp` 不入 git。

### 8.2 副本回放（_tmp/k12/）与 2007 全量消化台账指标
- 快照来源：**复制 `_tmp/k10/replay/engram.db`（arm A 副本，WAL=0）到 `_tmp/k12/baseline` 与运行副本**，不从真实库重新打开；脚本带路径 guard（复制源/写入目标必须在 `_tmp/k12` 且拒绝真实库路径）、注入时钟、真实 createEngramRuntime + 手动 backgroundJobs(autoStart:false)、scheduler.drain 驱动 ['graph-organize.legacy-adopt','graph-organize.organize-due']。三臂：arm-off（开关默认关，验证零写）、arm-retire-off、arm-retire-on。
- 预估指标（待回放确认；来自只读快照+代码推算）：
  - 起始：gam_nodes 2128（active 14 / candidate 2007 / draft 54 / retired 53）；engram_auto_candidates 29；engram_auto_events 134；ledger 29（active 24 + dormant 5）。
  - 导入后：candidates 2036（+2007）；events 2141（+2007）；batches +2007 且全 done；待判定候选（LEFT JOIN ledger 为空）=2007。
  - 判定后：pending 0；organize-due 轮数 101（20×100+7）；processed=2007；新增 ledger=2007：**dormant 2006 + duplicate 1**，active/draft/rejected/skipped/noop/failed=0（所有数值以实际回放为准）；ledger 合计 2036（含历史 24 active+5 dormant）；active 节点仍 14（全 memory.fact）；active rule=0；新节点 2006（memory 1521 + experience 485）；源节点：retire-off 仍 candidate 2007、retire-on 全部 retired 2007（retired 总数 2060）；总计 gam_nodes 4134（2128+2006）；标题重叠 flag 2；预筛 blocked（对既有 active/retired 正文重复）0；provenanceRecovered 2007/2007。
  - 对照：K10 “导入 2007 legacy +29/天×30 天 → 30.74 MiB”；本次 2007 约 +12.2 MiB 页口径（6,355.86 B/候选，ledger-report §3.5）；回放耗时统计各轮和总墙钟（注入时钟下的实际计算耗时）。
  - 产出：`_tmp/k12/arm-off.json`、`arm-retire-off.json`、`arm-retire-on.json`、`import-report.json`、`dedupe-report.json`、`metrics.json`、`ledger-report.md`；全部在 `_tmp/k12/`，不进 git；报告逐项列异常/偏离（如实际 duplicate 数、任何 failed）。

### 8.3 测试清单（精确到文件）
- 新增：`packages/system/auto-production/test/k12-enqueue-legacy-candidate.test.js`（开关/门控、确定性映射与 NOT NULL、canonicalKey/sourceRefs、幂等、event/batch/cursor、unsafe/长度校验、auto.production off 零写）。
- 新增：`packages/system/graph-organize/test/k12-legacy-adopt.test.js`（新开关默认/可见/off 零写、provenance sleep/fallback、预筛 blocked/title flag、白名单/auto: 排除、retire-source 行为与幂等、错误上下文）。
- 新增：`packages/system/graph-organize/test/k12-legacy-drain.test.js`（真实 runtime/真实 provider 的 npm 级集成：灌入 legacy fixture→legacyAdopt→organizeDue 至 pending 0→ledger 分布与节点状态断言；含 rule 候选 draft-only 回归）。
- 修改：`packages/system/graph-organize/test/k-m2b1-package-boundary.test.js`（srcFiles 增加 legacy-adopt.js；GRAPH_ORGANIZE_SWITCHES id/default 断言；如加 README 必需短语）。
- 修改（仅当实现改动 impact）：`packages/system/auto-production/test/k-m2a-package-boundary.test.js`（若新增 src 文件或 index 导出常量/README 短语；若方法只加在 capture-runtime.js 且不改导出则不需改）。
- 回归运行（不改）：`packages/system/graph-organize/test/k10-organize-due.test.js`、`m71-rule-draft-only.test.js`、`m72-a2-rule-evidence-relations.test.js`、`packages/system/auto-production/test/m2c2b-enqueue-candidate.test.js`、`m5-5-background-job.test.js`、`k11-capture-switches.test.js`，以及根 npm test 全量（当前 1819 tests）。
- 文档：`packages/system/auto-production/README.md`、`packages/system/graph-organize/README.md`、`docs/operations/release-known-gaps.md`（§7.2 文案）；`CHANGELOG.md` 是否更新由 lead 定；本方案落库 `docs/plans/2026-12-27-k12-legacy-candidate-import.md`。

### 8.4 独立复核安排
- 复核员：kernel-reviewer（与 k10/k11 一致，独立于实施）；证据目录 `_tmp/k12-review/`。
- 复核动作：读完整 diff（确认判定核心 `#prepareCandidate`/`#applyDecision`/`#semanticDuplicate`/`liveRows`/`TERMINAL_STATES`/`routeThreshold` 未改，仅新增开关/方法/模块/job/测试/文档）；独立重跑全量 npm test 及上述目标测试；自写黑盒探针（真实 ViewApi.controls 验证开关默认/可见；副本来自 `_tmp/k10/replay/engram.db`，用真实 scheduler.drain 验证 off 零写、导入 2007、幂等、pending 0、ledger 分布、active rule 0、active memory 14 不变、source 处理、quick_check）；独立复算指标并比对实施报告；出复核报告 P0/P1/P2，明确“可关闭/需修复”；lead 依报告才更新文档；复核不访问真实库、不 git add/commit。

## 9. 风险与边界（明确不做什么）

**硬纪律（全程）**
- 不打开、不 query、不写真实库任何表；调查只用 `_tmp/k10/replay/` 副本；验证只用 fs 复制到 `_tmp/k12/` 的副本（脚本带真实库路径拒绝 guard）。真实库写入属另一授权事项。
- 不 git add/commit/push/tag；不升版；不 publish/GitHub 操作；不加包、不改 lockfile；不新增表/列/迁移（schema_migrations 保持 1–6）；保持 private:true。
- 不改 gate 判定逻辑：不动 `#prepareCandidate` 的校验/scope/validity/unsafe、`#resolveType`、阈值路由、`#applyDecision`、rule suppression、rule draft-only（`graph-organize.js:1453-1457`）、semanticDuplicate/liveRows/TERMINAL_STATES、memory/experience/rule pack 的 assessGate 与 schema、event-journal 既有批处理路径。K12 不产生任何 active rule/自动偏好激活。

**明确不做（交给后续/他人）**
- 不修 engram_sleep→sleep-runtime 直写 GAM 的根因（`sleep-runtime.js:280,283,301`）；K12 只做周期增量回填兜底（每个 job 周期 60s，导入后有 20/15s 的判定滞后），根因登记 DEF-22/后续立项。
- 不清理真实库历史 24 条 active ledger、24 个 retired 节点、24 个 m7-rule-demote draft（K12b 单列，需用户授权窗口）。
- 不做 embedding/语义近重复（queries/embeddingLocal 可用性不作前提）；K12 只做确定性标题/正文预筛 + organizer 既有语义判重；通用 retired 感知判重留 DEF-21。
- 不做 UI/frontend 改动：新开关靠 feature-switch-hub 自动进控制台列表；如用户不开 retire-source，inbox 会同时显示原 2007 个 legacy candidate 与新 2006 个 auto candidate（共 4013 candidate 节点）——这是默认关闭收尾的已知可见后果，必须在验收报告写明，不得隐藏。
- 不删除/合并原 legacy 节点数据；源节点退役仅在用户确认开关打开后经 writeGate 进行；不改变原 revision 的 actor/reason。
- 不承诺 2007 全部 dormant 以外的实际分布（预估 2006 dormant+1 duplicate；若 organizer 语义判重、embedding、scope 校验或内容过滤带来差异，须逐条列因，不允许静默）。
- 不把本方案当真实库修复证据；K12 完成后的最终对外口径仍是“真实库效果待用户授权回读对账”。
- 不做跨来源（legacy↔未来 auto 候选）强去重：两者 kind/canonicalKey 公式不同，本次只为 legacy 集内去重与对既有 GAM 的导入前预筛负责，跨来源判重建后续统一规范。

**主要风险与缓解**
- 合成 event/batch 破坏 auto-production 状态统计/游标：用 status='done'、固定 session `legacy-import`、事务内写 cursor；测试断言 runCold/claimNext 不领走、statusSnapshot 数字自洽。
- 与 live 写入并发/重复：candidate_id/event_id 确定性 + 事务存在检查 + background-jobs lease 单飞；二次运行 0 新增作 VC。
- 源节点退役误伤：仅 ledger status∈{dormant,draft,duplicate} 且开关开才退役；独立开关默认 false；dry-run 报告；失败保留源节点下一轮重试。
- 性能：200/轮导入、20/15s 判定；2007 约 11 轮导入/101 轮判定（约 25 分钟）；回放用注入时钟；若 run 超 lease（120s）按 K10 P2-1 经验观察，不承诺极端异步 provider 边界。
- ownership/边界测试：auto-production 不新增 GAM/sleep 依赖（其 boundary.test 继续通过）；graph-organize 新文件需同步 srcFiles 断言；不新增 package 依赖。

## 10. 工作量粗估（Flash 实施，人日）

| 工作项 | 人日 |
|---|---:|
| auto-production：enqueueLegacyCandidate（复用归一化、event/batch/candidate/cursor 事务）+ 单测 | 1.0 |
| graph-organize：legacy-adopt 模块、两个新开关注册、后台 job、可选取源收尾、boundary 更新 | 2.0 |
| 集成/回归测试（真实 runtime 的 2007 夹具、rule draft-only、幂等、失败重试） | 1.0 |
| _tmp/k12 副本回放（off/retire-off/retire-on 三臂）+ metrics/ledger/dedupe/provenance 报告 | 1.0 |
| 文档：本方案落库、两包 README、release-known-gaps 文案（DEF-17/18 关闭 + DEF-19..22 新登记） | 0.5 |
| 独立复核轮（kernel-reviewer）+ 修复收敛 | 1.0 |
| **合计** | **6.5（区间 6–7）** |

不含：真实库授权执行/K12b 历史台账收敛（另 0.5–1.0 人日 + 用户授权窗口/备份/停写）；K12b 若另立项可单算。对照：路径 B 9–12 人日，路径 C 2–3 人日（仅存量）。

## 11. 请 lead/用户确认的事项（确认前实现不得开工或按标注默认）
1) 两个新开关默认值：建议 graph-organize.legacy-adopt=false、graph-organize.legacy-retire-source=false；是否同意？（纪律要求“默认值待用户确认”。）
2) 是否把 retire-source 开关纳入 K12 产品实现（推荐是；否则只放授权操作脚本，inbox 会长期双份 candidate）。
3) legacy 正文重复（真实 1 组/2 条）处理：推荐用 legacy 文本 canonicalKey 让 organizer 判 duplicate（2007 全入队/全有 ledger：2006 dormant+1 duplicate）；若要求所有 legacy 都只能通过既有 auto: dataJson 键，则改为预筛 blocked（2006 入队+1 报告），请裁定。
4) 新增 DEF 编号（DEF-19..22）是否按上文登记；真实库历史 24 条清理是否排 K12b（建议 K12 后单列授权窗口）。
5) 文档批次是否同步改 CHANGELOG/README；K12 通过后是否按 §7.2 关闭 DEF-17/18。

附：只读复现命令（均在副本，`readOnly:true`）：`PRAGMA table_info(gam_nodes/gam_node_revisions/engram_auto_candidates)`；`SELECT state,type_id,COUNT(*) FROM gam_nodes GROUP BY 1,2`；`SELECT json_extract(rv.data_json,'$.title'/'$.text')` 与 revisions 联接；`SELECT COUNT(*) FROM engram_sleep_items si JOIN gam_nodes n ON n.id=si.node_id WHERE n.state='candidate' AND n.type_id IN ('memory.fact','experience.lesson')` → 2007；与 retired/active 同型文本/标题比对 → 0/2；legacy 内正文重复组 → 1（`b3f3b1c4…` 是 `e1e0b375…` 的重复）。以上数据只代表 2026-12-27 19:56 副本基线，真实库仍增长，实施须重取快照。
