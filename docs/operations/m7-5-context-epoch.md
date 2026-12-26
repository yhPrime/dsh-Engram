# M7.5 / M7-S3a：上下文丢失感知召回去重 — 宿主信号确认（只读调研）

- 日期：2026-12-26
- 结论：**宿主信号存在，epoch 推导有据**。DSH 会话日志（SessionEventMap）内建 4 个压缩事件，可经 `session/event` 监听；不需要自造压缩探测。

## 1. 事件面证据（两个独立来源，交叉一致）

### 1.1 宿主事件目录（cordis_inspect host/Event/listEvents）
- 目录级事件里没有「压缩完成」的独立 emit 事件，只有 `compaction/summary-error`（错误上报，不能当完成信号）。
- `session/event`（post-commit append feed）是正确通道：签名 `'session/event'(this: Scoped<Session>, session: Session, event: SessionEvent)`；契约原文明确 **scope-filtered dispatch：agent-scoped listeners 只收到经该 agent 上下文进入的会话的事件**——这正是 host-hooks 每 agent 纪元所需的隔离语义。observer 失败只记日志、不阻断提交。

### 1.2 会话日志类型（app.asar 内 SessionEventMap 声明，逐字提取）
```
'compaction/start':   { compactionId; sourceCommandId?; turn: number|null }
'compaction/summary': { compactionId; summary; shadowedRange:{start,end};
                        shadowedSeqs[]; shadowedTokenCount; provider; model; maxTokens?; usage?;
                        rawOutput?... }
'compaction/end':     { compactionId; sourceCommandId?; turn; error? }   ← 完成信号（error 缺省/空=成功）
'compaction/prune':   { shadowedRange:{start,end}; shadowedSeqs[]; shadowedTokenCount }
```
另有 `request/header`（`header: EpochHeader`）是 provider 请求纪元概念，**不采用**，避免与记账纪元混淆。

## 2. epoch 推导定稿（供 S3b 实现）
- 每 agent 维护 `compactionCount`（in-memory）：agent-scoped 监听 `session/event`，事件 `type==='compaction/end' && !error` 时 +1；同 compactionId 幂等去重。
- pre-step 审计上下文：`contextEpoch = 'dsh-compaction-v1:' + compactionCount`（替换写死的 `'dsh-session-v1'`）。
- 重启：计数从 0 起 = 重启后允许重注一次（与现行为一致，保守）。
- 无效事件（无 compactionId / 有 error / 非本 agent 会话）不推进计数。
- 账本（disclosure-gate/context-budget.js）**不改**：已按 epoch 分区，epoch 变化自然允许重新观察。

## 3. 边界
- 本调研只读：未改任何源码/契约，未连真实库；证据=宿主事件目录回读＋app.asar 声明逐字提取（脚本 _tmp/m7/impl/s3a-extract-*.mjs）。
- 真机「压缩后重注」实景验证留待 S3d（用户重启桌面后）。
