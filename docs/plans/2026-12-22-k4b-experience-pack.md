# K4b 实施计划：Experience Pack（默认领域包之二）

- 日期：2026-12-22；状态：已执行（K4b Experience Pack 完成；验收见 `docs/operations/k4b-experience-acceptance.md`）。
- 起点：v5/main `e382909`，K0–K3 + K4a Memory，346/346。
- 范围：只做 Experience Pack；Skill 仍归 K4c。后续 K5 检索披露等按 v5-delivery-roadmap。

## 1. 包与类型

- 新包 `packages/packs/experience`（engram-experience-pack 0.1.0-k4.0），插件 inject `writeGate,schemaRegistry,featureSwitches,gamGraph,governance,sqliteStore`，提供 `experiencePack` 服务与 `engram.experience` 契约。
- `experience.lesson@1` 字段：text(required,1..4000)、title?(1..120)、theme?(1..120)、conditions?(<=16 个 1..40 字符串)、tags?(<=16 个 1..40 字符串)、scope?(1..160)、confidence?(0..1)。additionalProperties false。
- 状态：candidate→verified→active→weakened / stale / superseded→retired。candidate 可 retire；verified 可 retire；active 可 weakened/stale/superseded/retired；weakened 可 active/stale/superseded/retired；stale 可 active/retired；superseded 可 retired；retired 终止。

## 2. 证据与成败门槛

- `verify({nodeId, expectedRevision, actor?, reason?})`：只允许 candidate→verified；必须同时满足 (a) 至少 2 个支持证据、其 `independenceKey` 去重后至少 2 个；(b) 至少 1 条真实成败反馈（outcome helped 或 hurt，neutral 不算）。否则 `EXPERIENCE_EVIDENCE_REQUIRED` 或 `EXPERIENCE_OUTCOME_REQUIRED`，不迁移。
- `activate` 只允许 verified→active；`weaken` 只允许 active→weakened；`stale` 允许 active/weakened→stale；`reactivate` 允许 weakened/stale→active；`supersede` 允许 active/weakened→superseded 并写 `superseded-by` 边；`retire` 允许非 retired 合法源态→retired。
- `recordOutcome({nodeId,outcome,note?,actor?})`：经 governance.recordFeedback 写入真实使用结果；若当前是 active、outcome 为 hurt 且 `experience.lifecycle` 开关开启，则在同事务内自动 transition→weakened（“使用反馈可弱化”）；lifecycle 关闭时只记录 feedback、不迁移。返回 `{feedback, node}`（node 为最新状态）；其他状态只记录 feedback。
- `attachEvidence` 只能挂 experience.lesson@1；stance supports/contradicts/context；independenceKey 默认 sourceId。

## 3. 开关（6 个，全部默认 true）

`experience.pack` 主开关 → `experience.capture`, `experience.evidence`, `experience.verify`, `experience.lifecycle`, `experience.feedback` 均 dependsOn memory 模式。写方法入口先检查；关闭即 `EXPERIENCE_FEATURE_DISABLED`，不写。读可用。

## 4. 实现边界与错误

- 所有写入口入口先 `input={...input}` 一次快照；schema/状态/修订全用同一快照。gate 的 expectedRevision 冲突仍抛 WriteGateError。多步写（verify 检查+transition、recordOutcome feedback+transition、supersede transition+edge）用 sqliteStore.transaction。
- 错误码：`EXPERIENCE_FEATURE_DISABLED`, `EXPERIENCE_INVALID`, `EXPERIENCE_NODE_NOT_FOUND`, `EXPERIENCE_WRONG_TYPE`, `EXPERIENCE_STATE_INVALID`, `EXPERIENCE_EVIDENCE_REQUIRED`, `EXPERIENCE_OUTCOME_REQUIRED`, `EXPERIENCE_SCHEMA_CONFLICT`。
- 插件注册 6 个开关与 canonical schema：已有同名定义必须 deepStrictEqual，否则 EXPERIENCE_SCHEMA_CONFLICT 并使插件失败；同定义重复调用幂等。直接 writeGate 可绕过领域规则——与 Memory 一样是 trusted lower-level 边界，文档写明。
- list 只返回 experience.lesson@1，支持 state/theme/tag?（至少 state/theme/limit）过滤。

## 5. 契约与验收

- contracts 加 `EXPERIENCE_PACK_CONTRACT`（id `engram.experience`）、`EXPERIENCE_PACK_METHODS`；`K4_CONTRACTS` 改 [Memory, Experience]；同步导出快照/root workspace/lock。
- 测试：schema 边界、所有合法/非法迁移、verify 两条门槛（2 独立 supports + helped/hurt 反馈；neutral 不算）、recordOutcome hurt active→weakened、stale/reactivate、supersede 边、开关矩阵、依赖重挂、状态 getter 快照、原子回滚；对抗测试+包边界+红队复验。
- 全量 346→新计数；文档验收、项目信息、提交。
