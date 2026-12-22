# K4a 实施计划：Memory Pack（默认领域包之一）

- 日期：2026-12-22；状态：已执行（K4a Memory Pack 完成，待用户评审；验收见 `docs/operations/k4a-memory-acceptance.md`）。
- 起点：v5/main `7970987`，K0–K3 已验，296/296。总目标仍为整个 v5（见 v5-delivery-roadmap）。
- 范围：只做 Memory Pack 的领域类型、生命周期 API 与治理衔接；Experience/Skill 为后续同里程碑子步骤。

## 1. 包与类型

- 新包 `packages/packs/memory`（engram-memory-pack 0.1.0-k4.0），`engram-memory-pack` 插件 inject `writeGate,schemaRegistry,featureSwitches,gamGraph,governance,sqliteStore`，提供 `memoryPack` 服务与 `engram.memory` 契约。
- `memory.fact` schemaVersion 1：`{text(required,1..4000), title?, theme?, tags?<=16, scope?, kind? enum(fact/preference/rule/procedure), confidence? 0..1}`，additionalProperties false。
- 生命周期：candidate→active / rejected / retired；active→contested / superseded / expired / retired；contested→active / superseded / retired；superseded / expired / rejected→retired；retired 终止。候选不等于生效。

## 2. 开关（登记到 featureSwitches，同时后端强制）

- `memory.pack`（主开关）→ `memory.capture`、`memory.review`、`memory.lifecycle`、`memory.evidence`、`memory.feedback` 均 dependsOn 主开关；默认全开。
- 写操作入口先检查 isEnabled；关闭即抛 `MemoryPackError('MEMORY_FEATURE_DISABLED')` 且不写任何东西。读操作不做注入，不受写入开关影响。
- 登记用 hub.register（重挂幂等）。type schema 注册前查 has，避免 saga 重挂重复注册；同实例/新实例都可重复 apply。

## 3. API

- `capture({text,title?,theme?,tags?,scope?,kind?,confidence?,actor?,reason?})` → candidate 节点（writeGate node.create）。
- `get(id)`；`list({state?,theme?,kind?,limit?})`（只读 graph，返回 memory.fact 节点）。
- `promote({nodeId,expectedRevision,reviewer,note?})` → 仅 candidate→active；必须 reviewer；在同一事务内 governance.recordReview approve + gate transition。
- `reject({nodeId,expectedRevision,reviewer,note?})` → candidate→rejected + review reject。
- `contest({nodeId,expectedRevision,actor?,reason?})` → active→contested；`resolveContest({nodeId,expectedRevision,reviewer,note?})` → contested→active + review approve。
- `supersede({nodeId,expectedRevision,byNodeId,actor?,reason?})` → gate transition 到 superseded，并在同事务通过 writeGate 建边 `superseded-by`（byNodeId 必须是已存在的另一个 memory.fact@1 节点）；不覆盖旧条。
- `expire({nodeId,expectedRevision,actor?,reason?})` active→expired；`retire({nodeId,expectedRevision,actor?,reason?})` 合法源态→retired。
- `attachEvidence({nodeId,sourceId,stance?,independenceKey?,excerpt?,actor?})`：节点须是 memory.fact，委托 governance.addEvidence。
- `recordFeedback({nodeId,outcome,actor?,note?})`：节点须是 memory.fact，委托 governance.recordFeedback。

## 4. 错误与事务

- `MemoryPackError` codes：`MEMORY_FEATURE_DISABLED`、`MEMORY_INVALID`、`MEMORY_NODE_NOT_FOUND`、`MEMORY_WRONG_TYPE`、`MEMORY_STATE_INVALID`、`MEMORY_REVIEW_REQUIRED`、`MEMORY_SCHEMA_CONFLICT`。
- 多步写（review+transition、transition+edge）用 sqliteStore.transaction 包住；失败整体回滚。expectedRevision 仍由 writeGate 校验（冲突抛 WriteGateError，不改写）。actor 默认 `memory-pack`（只对 gate 的 actor，reviewer 必填）。
- supersede 建边用 `edge.create` command；重复边由 gate 幂等返回已有。节点状态已变但边创建失败会回滚。

## 5. 契约与验收

- contracts 加 `MEMORY_PACK_CONTRACT`（id `engram.memory`）与 `MEMORY_PACK_METHODS`、`K4_CONTRACTS`；更新导出快照/工作区清单。
- 基础测试：register/类型 schema 拒绝、capture 候选、生命周期全部合法/非法迁移、reviewer 必填、over-rev、事务回滚（trigger fail）、证据/反馈挂接 wrong type、开关关闭无副作用、依赖重挂。
- 独立对抗最小集；红队只读复验；全量 296→新总数全绿；包边界/README/LICENSE/workspace/lock；提交并更新交接。
