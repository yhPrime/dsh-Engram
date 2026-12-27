# engram-experience-pack · 经验包

把做过的事沉淀成**可复用经验**。一条经验不是一次总结，而是经过多来源、真实结果验证后可以拿来指导下一次实践的做法。

## 什么时候才算一条经验

经验来自记忆素材或会话后的整理结果，先进入候选池。只有同时满足以下条件才会被认可：

- 至少有 **2 个独立支持来源**；同一来源换说法不能重复计数。
- 至少出现一次真实的 `helped` 或 `hurt` 使用结果；`neutral` 可以记录但不作为正向证明。
- 没有相互矛盾的证据或已经被取代。

```text
candidate ──verify（证据与结果达标）──▶ verified ──activate──▶ active
   │                                      │                      │
   └────reject/ retire                    └────retire            ├─ hurt 且可信时自动 weakened
                                                                 ├─ 长期未验证可 stale
                                                                 ├─ 新版本取代 → superseded
                                                                 └─ retire → retired
```

被证明有害或过时不是删除历史：状态变为 `weakened`／`stale`／`superseded`／`retired`，原因和旧版本留档。`weakened` 的经验重新满足条件后可再次启用。

## 使用

```js
import { experiencePackPlugin } from 'engram-experience-pack';

const exp = kernel.ctx.get('experiencePack');
const draft = exp.capture({ title: '发布前确认回滚路径', text: '发布前先确认回滚步骤与负责人。', tags: ['release'] });
exp.attachEvidence({ nodeId: draft.id, sourceId: sourceA.id, stance: 'supports', independenceKey: 'team-runbook' });
exp.attachEvidence({ nodeId: draft.id, sourceId: sourceB.id, stance: 'supports', independenceKey: 'production-incident' });
exp.recordOutcome({ nodeId: draft.id, outcome: 'helped', note: '避免了一次发布回退事故' });
exp.verify({ nodeId: draft.id, expectedRevision: draft.revision });
```

服务名 `experiencePack`。类型 `experience.lesson@1` 的字段包括 `text`、`title`、`theme`、`conditions`、`tags`、`scope`、`confidence`、`environment` 与有效期；正文与元数据分离，更新需要携带 `expectedRevision`，版本落后会被写入闸门拒绝。

### 接口

`capture`、`get`、`list`、`verify`、`activate`、`reject`、`weaken`、`restore`、`supersede`、`retire`、`attachEvidence`、`recordOutcome` 及只读的 `assessGate`。`verify` 与 `activate` 需要审核人并记录治理评审；`expectedRevision` 保护每次并发修改。治理侧记录 `stance` 为 `supports`／`contradicts`／`context`，用户结果只接受 `helped`／`hurt`／`neutral`。

## 质量门槛与错误

- `EXPERIENCE_EVIDENCE_REQUIRED`：独立支持不足；`EXPERIENCE_OUTCOME_REQUIRED`：没有真实结果。
- `EXPERIENCE_FEATURE_DISABLED`：对应开关关闭；`EXPERIENCE_INVALID`：字段或操作非法。
- `EXPERIENCE_NODE_NOT_FOUND`／`EXPERIENCE_WRONG_TYPE`／`EXPERIENCE_STATE_INVALID`：节点、类型或状态不允许本次操作。
- `EXPERIENCE_SCHEMA_CONFLICT`：已有不同定义占用同一类型版本，注册失败而不覆盖。

`experiencePack.assessGate(candidate)` 是只读审查入口：满足证据与真实结果条件才可转正；只捕获了漂亮总结而没有证据的候选保持 `dormant`，不自动成为可信经验。

接口对齐说明：只读门 `assessGate` 沿用现有 `frozen-period transition shape` 的状态迁移形状，但经验包的评审、独立证据与结果记录由自身领域规则约束。此处记录领域契约的演进关系与 `契约滞后`（Contract lag）边界，不把它描述为经验自动晋升或全局召回生效。

## 开关与边界

功能开关默认开启并依赖 `experience.pack`：`experience.pack`、`experience.capture`、`experience.review`、`experience.lifecycle`、`experience.evidence`、`experience.feedback`。证据、结果与评审都进入本机治理存储，可在工作台复核。

**技术契约（开发者）**：服务 `experiencePack`；公开契约 `engram.experience`；`superseded-by` 关系保留新旧版本链；证据按 `independenceKey` 去重。Direct `writeGate.submit` is the lower-level trusted write API; it does not run Experience Pack review, evidence or state checks. 产品代码 must call `experiencePack` methods 写入；底层治理与存储同样只供内部服务使用。本包只负责经验的存储、证据与生命周期，No automatic extraction, retrieval or prompt injection is implemented here; No UI is bundled. 依赖为 local workspace packages only，不引入第三方运行时库。

## M7.2c1 distill, growth, trial and telemetry (default-off)
- New switches `experience.distill`, `experience.telemetry`, `experience.trial` are owned by `experience-pack`, depend on `experience.pack`, default to `false`, and are additive to the existing six switches. With all three off the old capture/verify/lifecycle/feedback behavior and the existing 337 candidates stay untouched (no re-evaluation, no body rewrite).
- Pure `experience-distill-v1` (`assessDistillCandidate`): accepts only a transferable practice with an explicit scope, an original `sourceRef`, and an excerpt literally present in the source batch; model self-rating, confidence-as-evidence and claimed outcomes are rejected/never counted; exact duplicates reject, embedding gray/near duplicates need evidence; non-experience shapes route to `rule`/`memory`/`skill` with zero nodes.
- Pure `experience-growth-v1` (`experienceGrowthDecision`): unique `independenceKey` supports >= 2 AND real helped/hurt outcomes >= 1 AND unresolved contradictions == 0 promotes candidate -> verified -> active; repeated restatements count once; neutral/unknown never count. The machine actor `experience-growth:experience-growth-v1` is audited through `governance.recordReview` with an idempotent review id; write-triggered recomputation never revises twice. A real hurt outcome on an active lesson decides weakened.
- Additive own methods on `ExperiencePack`: `assessDistill`, `applyGrowth`, `recordUsageTelemetry`, `lessonUsage` (the frozen 13-method prototype contract table is unchanged). Usage telemetry is append-only over the seven contract events, deduped by lesson x session x epoch x stage x event, stores no prompt/answer/body/tokens/confidence, and read-back returns `{disabled:true,reason:'experience.telemetry',events:[]}` when the switch is off. Trial candidates stay `state='candidate'`; trial is only a telemetry/read-model stage and never activation authority.
- New `experience.trial`/`experience.telemetry` gates growth recomputation after `attachEvidence`/`recordOutcome`; default-off preserves old behavior exactly. The pack plugin resolves the shared usage ledger from the `experienceTelemetry` service without adding dependencies.

## M7.2c2 distill universality, merge and stock clustering
- `experience-distill-v1` now enforces conditions/boundary in addition to transferable practice, explicit scope and original source role: only original `user`/`tool` texts (or verified original excerpts) satisfy the excerpt check; assistant/model summaries are rejected (`assistant-summary-not-original`); `conditions` (or text conditions) are required.
- Multiple raw `sourceRefs` produce independent `sources` with deterministic `source:<hash>` independence keys; exact same-practice existing candidates yield `decision:'merge'` with `mergeTargetId` and zero new node data (sleep attaches evidence only through public `addSource`/`attachEvidence`). Embedding gray band stays evidence-needed (annotate/merge only when a target is explicit). Rule/memory/skill shapes still route with zero candidate data; legacy 337 candidates are never rewritten.
- Pure read-only `clusterExperienceStock` / `canonicalStockText` / `stockTitleTokens` / `stockFamilyOf` group exact-title and near-duplicate clusters, produce coarse family counts summing to total, deterministic canonical representatives and disposition advice `keep-candidate-readonly`; it never mutates nodes or states.

## M7.2c3 automatic growth switch and supervision boundary
- New switch `experience.growth` (owner experience-pack, depends on experience.pack, default false) gates automatic growth recomputation after `attachEvidence`/`recordOutcome`; telemetry/trial no longer trigger it. With growth off there are zero automatic reviews or state changes; explicit `applyGrowth` remains an internal diagnostic strategy entry, not a user approval; the existing 13-method prototype contract is unchanged.
- The threshold and machine actor stay identical (`experience-growth:experience-growth-v1`): independent supports >= 2 AND real helped/hurt >= 1 AND unresolved contradictions == 0 -> auto verify -> active; active with a real hurt -> weakened; idempotent review ids prevent duplicate revisions. User supervision is separate: `experience.weaken`, `experience.retire`, `experience.supersede` (via CommandApi trusted actor/reason audit); verify/activate are never growth prerequisites or UI approval buttons. Experience outcome feedback from `engram_feedback` routes through `ExperiencePack.recordOutcome` as an explicit supplement, never a prerequisite.


## M7.2c4 minimal isolated rehearsal and E-7 preparation (system actor only)
> **重要声明：本工具输出仅为隔离副本演练回执，不具备正式执行效力；正式执行须在真实库停写窗口由 lead/用户安排。**
- 经验包不设人工参与：c4 工具没有任何人工逐条选择、签署或批准输入；没有填写式台账/模板、没有决定文件或确认参数，也不生成任何可被解读为人工批准的产物。`formalSignoff` 永久 `false`，输出只是隔离副本演练回执。
- 337 条存量保持 `candidate` 原样，不自动退役、不改正文、不建迁移/新表、无阈值政策；growth 自成长路径（`experience-growth-v1`）保持不变，c4 不参与也不重复处置。
- 纯模块 `experience-stock-disposition-v2` 只构造只读 snapshot/plan（每行 `decision:'keep'`、`reason:'c4-rehearsal-preserves-candidate'`、系统 actor `m72c4-rehearsal-system:isolated-v1`、`mutations:0`、无正文全文），校验 plan 与 snapshot/cluster 摘要绑定并拒绝任何非 `keep` 决定或禁区（retire/needs-rewrite/verify/activate/merge/delete/rewrite/promote/auto-stale/auto-retire）；c2 聚类/family/canonical 仅是只读排期建议。
- `scripts/m72c4-stock-disposition.mjs` 仅提供只读 `preview`（显式快照副本 readOnly+query_only，零写入）与只读 `verify`/`replay`（快照副本 + 系统演练回执，重算 planDigest/校验回执摘要/节点集合/正文 hash/无变更），以及隔离副本 `apply` 演练：必须显式 `--snapshot-copy --isolated-copy --confirm-isolated [--report-out]`；两个副本都必须非活库/默认库；只读打开两副本、比较 snapshotDigest/节点集合/正文 dataHash、确认全为 candidate，写系统演练回执 JSON，零数据库写入（前后文件 sha256 必须一致），回执带系统 actor、policyVersion、planDigest、receiptDigest、`mutations:0` 与无正式效力声明。
- 已知活库/默认库路径、相同副本路径、无 `--confirm-isolated`、未知命令/参数、非 candidate 快照一律拒绝；`verify/replay` 篡改回执摘要/planDigest/快照绑定/声明/系统 actor、额外或替换节点、正文改写时 fail-closed；无 LLM、无真实库访问、无 plugin_manager、无迁移。
