# K3 实施计划：治理底座与 Feature Switch Hub

- 日期：2026-12-22；状态：已执行（K3 完成，待用户评审；验收见 `docs/operations/k3-acceptance.md`）。
- 起点：`v5/main` @ `db7b0aa`（v5 全程路线、K2 251/251）。
- 本步骤不进入领域包、索引、UI 或 DSH 适配器；只补它们共同依赖的治理表与开关枢纽。

## 1. 范围

1. `packages/system/feature-switch-hub`：消费 kernel 的 FeatureSwitchManifest，持久化用户覆盖，计算依赖级联后的有效值，提供强制检查入口与变更事件。
2. `packages/system/governance`：SQLite 里的 sources 元数据、evidence、reviews、feedback 与 runs 记录；通过插件服务 `governance` 读写。
3. `contracts` 加 K3 两个契约描述符与方法清单；保留 K1/K2 原值。
4. 全局迁移新账本：v3 `feature-switch-v0`（feature-switch-hub）、v4 `governance-v0`（governance），仍使用单一全局整数序列。

## 2. feature-switch-hub

- 服务名 `featureSwitches`；插件 `featureSwitchHubPlugin`，inject `kernel` + `sqliteStore`。
- `register(entry)` 转 `kernel.switches.register`（沿用 K0 的 id、dependsOn、默认值校验，重复/未知依赖拒绝）。`get(id)` 返回清单条目。
- 覆盖表 `feature_switch_overrides(switch_id PK, value INTEGER 0/1, updated_at)`；默认值在清单，不复制。`setEnabled(id, boolean)` 持久化覆盖；`clearOverride(id)` 回到默认。
- 有效值 `isEnabled(id)` = 自身设置 (override ?? default) 且所有 dependsOn 的有效值都为真；依赖关闭会使下游实际关闭，即使下游自身 override 为 true。未知 id、非布尔值、非法 id 抛 `FeatureSwitchError`。
- `snapshot()` 返回按 id 排序的 `{id,title,owner,default,enabled,override,effect,dependsOn}`；`onChange(fn)` 返回取消订阅函数，变更事件包含 `{id, override, enabled}`；回调同步调用且隔离异常。
- **后端强制关闭**：后续功能拥有者在入口调用 `isEnabled`；关闭时整条路径不执行并由测试验证。该枢纽不执行或渲染任何具体功能。
- 插件不替其他模块自动注册开关；各功能拥有者必须显式 `kernel.switches.register` 或 `hub.register`。

## 3. governance（存储/API）

- 服务名 `governance`；插件 `governancePlugin`，inject `sqliteStore` + `gamGraph`（保证节点表存在，并校验节点存在）。
- 表：`governance_sources(id PK, kind, uri, title, content_ref_json, occurred_at, created_at, metadata_json)`；`governance_evidence(id PK, node_id→gam_nodes, source_id→sources, stance, independence_key, excerpt, actor, created_at)`；`governance_reviews(id PK,node_id,decision,reviewer,note,created_at)`；`governance_feedback(id PK,node_id,outcome,actor,note,created_at)`；`governance_runs(id PK,kind,status,cursor_before,cursor_after,started_at,ended_at,stats_json,error)`。
- `addSource` 接收 optional id / kind / uri / title / contentRef(BlobRef) / occurredAt / metadata；kind 非空，BlobRef 用 `validateBlobRef`；输出带 createdAt。`getSource`, `listSources({kind?})`。
- `addEvidence` 接收 nodeId/sourceId/stance?/independenceKey?/excerpt?/actor?；stance ∈ supports|contradicts|context（默认 supports）；independenceKey 默认 sourceId；校验 node/source 存在。`listEvidence({nodeId?,sourceId?,stance?})`。
- `recordReview({nodeId,decision,reviewer,note?})`，decision ∈ approve|reject|defer；`listReviews({nodeId?,decision?})`。
- `recordFeedback({nodeId,outcome,actor?,note?})`，outcome ∈ helped|hurt|neutral；`listFeedback({nodeId?,outcome?})`。
- `startRun({kind,cursorBefore?})`→running 行；`finishRun({id,status,cursorAfter?,stats?,error?})`，status ∈ succeeded|failed|cancelled，只能完成 running 行；`getRun`、`listRuns({status?})`。游标与 stats 用 JSON 存。
- 所有写入单条事务事务化；引用不存在抛 `GOVERNANCE_NOT_FOUND`；字段非法 `GOVERNANCE_INVALID`；重复 id `GOVERNANCE_DUPLICATE`；run 已结束 `GOVERNANCE_CONFLICT`。不提供删除/改写来源与证据的 API（治理记录只追加）；后续 pack 可依据它们决定状态。

## 4. 契约

- `FEATURE_SWITCH_HUB_CONTRACT` id `engram.feature-switches` v1.0.0； `GOVERNANCE_CONTRACT` id `engram.governance` v1.0.0。
- 方法清单与实例方法精确对应；`K3_CONTRACTS` 冻 2 项，不改 K1/K2 值。

## 5. 测试与验收

- 两个包正反单测：清单默认/覆盖/依赖级联/持久化/事件/错误；source+BlobRef、evidence 外键与独立键、review/feedback/run 状态、重开持久化、事务回滚、非法输入。
- 独立子代理对抗测试与只读红队，按 `[DEFECT]`→修→`[REGRESSION]`。
- K0/K1/K2 251 条保持全绿；最终全量数字、真实 `npm pack` 边界、包许可证、workspace/lock、临时目录清理、验收与项目信息更新。
