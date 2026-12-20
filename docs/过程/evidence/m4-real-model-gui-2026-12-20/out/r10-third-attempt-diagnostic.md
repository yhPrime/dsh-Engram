# 第三次真实提交失败：持久确认键跨 runtime 冲突（07:53:22Z）— 更正版

> 更正：早期口径把第二轮 confirmation 的 requestId 记成 `req_9`，与 `m4_rule_versions.request_id` 混看。2026-12-20T08:08Z 重新只读逐表核对：持久确认实际分别是 `req_31`（第1次）与 `req_14`（第2次）；`req_9` 是版本行/对应 create_pending 审计键。以下为更正后的证据。

## 已保存读数
- 第三 pending 规则：`m4m_aa3924f3-c9f0-469f-8326-5e4574cd4e8e`；version `m4mv_ac232a74-2664-4999-955b-c8cb6690ed56` revision1 created_via user_manual created_at 2026-12-20T07:53:22.024Z，request_id `req_9`，confirmed_text_hash=null，active=null。
- audit 只存 `rule.create_pending`（07:53:22.025Z requestId req_9，versionId 同上）与 `rule.registered`（07:53:22.031Z req_10）；没有 `rule.submit_initial`、没有新 review、usage 或 findings。
- 旧确认行（m4_rule_confirmations）：第1次 `m4conf_1e20c5c6-b442-4f9d-8180-ae7eaa7cc4ef` rule m4m_01a6… action submit_initial request_id **req_31**；第2次 `m4conf_74234112-2c06-488b-a2ab-8fc41646728c` rule m4m_217e… action submit_initial request_id **req_14**。旧版本行 request_id 分别是 req_26 与 req_9；第三个版本行也 req_9（versions.request_id 非唯一）。
- UI 07:53:28Z 两行红字 `requestId was already used for a different confirmation`；见 lead-evidence/10 与 out/r10-gui-third-duplicate-requestid.webp。

## 根因（旧快照代码；均已由 m4-arch 修复，本 subagent 未编辑 repo）
- `kernel/persistence/write-actor.js:80` 每个 actor 实例 `let nextId = 1`；`:211` `entry={id:nextId++, ...}`；`:116` 将进程内序号发 worker。重开 runtime 计数归零。
- `kernel/persistence/actor-worker.js:319-322`（旧）生成 `contextBase.requestId = "req_" + String(id)`；M4 extension op 用 `ctx={...contextBase,db}`。`kernel/persistence/m4-ops.js:5` `ctxFor(c,p)` 取 `p.requestId ?? c.requestId`；`kernel/persistence/m4-runtime.js:10` 的 send 不显式传 requestId，因此实际用 worker 消息序号。
- 第二轮 runtime：create 消息序号 9 → 版本行 request_id `req_9`；submit 消息序号 14 → 确认行 request_id `req_14`。第三轮新 runtime：create 又是 9，版本行 req_9 可写入（不冲突）；随后的 submit 上下文键为同一序号的 `req_14`，与已持久确认 req_14 不同实体冲突。失败尝试不落审计，具体失败请求的键是依上述代码路径/前后固定序列推断，错误文本本身不显示该键。
- `kernel/persistence/m4-repository.js:66-67` `confirmationByRequest` 查持久 `m4_rule_confirmations.request_id`，若 rule/version/hash/action/user 不同则抛同一错误；这是独立于模型预算的缺陷。
- 修复后新命名空间 `req_<persistent-lockToken>_<id>`；第4条新规则 v1 的版本键 `…_9` 与确认键 `…_14` 已真实共存成功，见主报告。

## 证据归属
全部为 D:\DSH-data\tmp\m4-gui-model-r10-20261220 的隔离 DB/UI，非真实 profile 或真实记忆。