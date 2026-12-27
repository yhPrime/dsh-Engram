# engram-rule-pack · 规则包

Engram 的规则管家。它管理**用户明确要求长期遵守的约束**，让这些规矩从记忆素材中被认领、经人工确认后生效，并按需渐进披露。

普通事实与偏好属于 [记忆包](../memory/README.md)；规则包不会收集它们，也不会把模糊、传闻、问句或有条件的表达直接自动变成生效规则。规则从不常驻系统提示，也没有 T0 注入通道。

## 它解决什么问题

「回答先给结论」「不要使用表情符号」是偏好或风格；「所有回答必须先给结论，不得只列链接」「删除文件前必须确认」是用户规矩。规则包把后者从普通记忆中分辨出来，并给每条规矩独立、可审计的一生：

- **明确且无条件的约束** → 认领为规则候选；`assessGate`（`rule-gate-v2`）只给 `draft` 建议，不自动生效。用户查看正文后以 `expectedRevision` + `confirmationDigest` + 非空 `reviewer` 明确确认，才可由 `RulePack.activate` 转为 `active`。
- **明确但带条件内容的约束** → 仍是规则素材，`assessGate` 给 `dormant`／`conditional-review`，真实整理流程只落待复核 `draft`，不会自动生效；同样走确认绑定才可启用。
- **含糊、转述、猜测、问题或弱归属** → 不产生规则候选，继续留在原素材里，不会被误当成命令。

## 类型与生命周期

`rule.directive@2` 是规则包当前新写入的类型，归属 `rule-pack`；`rule.directive@1` 原样保留为只读兼容旧版（`RULE_LEGACY_TYPE_DEFINITION`，不再新写、也不得原地升级）。@2 沿用下表全部 @1 字段，并新增 `recall` 与 `proposedRecall`；它的数据是封闭对象：

| 字段 | 必填 | 含义 |
|---|---|---|
| `text` | 是 | 规则原文，1–4000 码点，不能为空白 |
| `title` | 是 | 便于检索的标题，1–120 码点 |
| `scope`／`environment` | 否 | 适用范围与环境，最多 160 码点 |
| `conditional` | 否 | 条件规则的复核标记；由认领流程在内容级条件命中时设置，也可由受信任写入显式提供；它只能让规则更保守，不能绕过人工审核 |
| `validFrom`／`validUntil` | 否 | 严格 ISO-8601 生效窗口，带 `Z` 或数值时区；两者都有时必须前者早于后者 |

普通记忆才有的 `theme`、`tags`、`kind`、`confidence` 不属于规则数据；类型名本身已说明它是规则，不再在内容里写 `data.kind`。

### rule.directive@2 语义召回字段（M7.2a1）

| 字段 | 必填 | 含义 |
|---|---|---|
| `recall` | 否（草稿可缺；激活前必须有） | 用户确认的语义触发条件，`{positions,text}`，`additionalProperties:false`；`this-session` 时由系统附 `sessionId` |
| `recall.positions` | 是（recall 内） | `session-assembly` 会话组装／`task-before` 任务前、做某事之前／`topic-hit` 任务途中、主题命中／`this-session` 仅本次会话；1–4 个不重复值 |
| `recall.text` | 是（recall 内） | 用户自由语义条件，1–800 码点（Unicode 码点，`\S` 非空白） |
| `recall.sessionId` | 仅 `this-session` 时系统写 | 来自 `capture(input, {sessionId})` 受信第二参；非空白、≤256 码点、无控制字符；调用方自带一律拒，非 `this-session` 不得带 |
| `proposedRecall` | 否 | 仅草稿建议 `{positions,text}`，无 `sessionId`；永远不算有效 recall，不参与派生、不满足激活前置 |

@2 **没有** `tier`、`weight`、`stability` 这类独立档位字段。等级只读派生：`deriveRuleRecallTier(recall.positions)` 由 `engram-contracts` 提供；优先级 `this-session`→`session`（单会话），否则 `session-assembly`→`constitution`（宪法级）＞`task-before`→`large`（大规则）＞`topic-hit`→`small`（小规则）。派生值不写进节点 data，不建列、不缓存；写入与读模型共用同一枚举。

语义层还拒重复 positions、空白/超长 recall.text、未知 recall 键，以及 `this-session` 与 `sessionId` 的双向绑定错误：缺 recall 的激活报 `RULE_RECALL_REQUIRED`，坏 recall 报 `RULE_RECALL_INVALID`（都在写 review 之前）。旧 `rule.directive@1` 仍可 `get`/`list`/`retire`，但其草稿不能激活（无 recall）；批准旧规则必须先由用户同意创建 @2 草稿。认领器不替用户填 positions，也不产 `proposedRecall`。

```text
draft ──activate（必须带 reviewer + expectedRevision + confirmationDigest）──▶ active ──显式治理动作──▶ superseded
  │                                                                           │
  └──────────────────────────────retire───────────────────────────────────────┴──────retire──────▶ retired
```

`superseded` 与 `retired` 是终态，不修改历史版本。自动整理（`correct`／`forget`）现在只产生 `draft` 建议，不再自动 supersede 或退役 active 规则；由用户在复核台确认或退役。对一条草稿的确认只把它自己转为 `active`，不会自动取代另一条 active 规则。

## 两级认领与 `rule-gate-v2`

`rulePack.assessGate(candidate)` 是同步、只读、冻结结果的审查入口，`policyVersion: 'rule-gate-v2'`。历史 `rule-gate-v1` 的自动 `active` 建议已废止。策略仍是**精度优先**，但只能建议 `draft`／`dormant`／`reject`，任何分支都不返回 `active`：

1. **L1 只给 `draft` 建议**：同一句有明确的用户主语和强义务谓语，且没有否定、传闻、观点、揣测、问句、历史时态或条件框架。例：`用户明确要求：所有回答先给结论。`、`The user forbids emoji-only answers.`、`我的回答必须包含来源。` 命中时 verdict 为 `draft`（理由保留 `explicit-claim-rule`）；显式 `correct`／`forget` 同样只给 `draft`（理由分别为 `explicit-correct-tool`／`explicit-forget-tool`）。真实整理只建草稿并记 `defer`，不自动 active、不 supersede、不退役。
2. **L2 条件待审**：先有明确用户归属与强义务，随后出现条件或不确定内容。例：`用户明确要求：只要发现错误，就必须立即纠正。`、`The user requires a summary if the answer is long.` 这类文本产生一个带 `data.conditional: true` 的候选；gate 返回 `dormant`／`conditional-review`，真实整理流程只落 `draft`。人在复核台审核后调用 `rule.activate` 才转为 `active`。
3. **不产出候选**：归属或谓语不成立、弱化否定、被动转述、猜测、问句，或条件位于归属之前（「只要用户要求…就照做」是条件外框，不是用户规则内容）。即使有人直接把原始候选送进 gate，也只会得到 `dormant`／`weak-user-attribution`；非法数据得到 `reject`。

**条件必须后置且归属明确。** 裸条件祈使句（没有用户归属或强义务词，例如「只要开始构建就先跑测试。」）不会被认领；它可能留在记忆素材中供未来人工提炼，但不会自动成为规则。这是有意的精度取舍：不清楚的内容宁可不自动生效，召回损失由人工复核承接。

否定、传闻、观点、猜测、问句与历史归属都在整句层面否决；识别只读取规则的 `text`，`title` 永远是元数据，不能用强标题把弱正文升级。规则包自己的提取器是 `rule-claim-extractor`，策略版本 `rule-claim-v1`，证据标记 `explicit-user-rule`；它不导入外部脚本。

## 用户确认绑定（M7.1 A3）

- **activate 唯一入口**：`RulePack.activate` 必须收到 `nodeId`、当前草稿 `expectedRevision`、非空 `reviewer` 与 `confirmationDigest`。摘要由 `engram-contracts` 的 `ruleConfirmationDigest({typeId,schemaVersion,data})` 对完整 data 的递归键排序 canonical JSON 取 SHA-256，不存进 `node.data`。
- **先审后转**：通过后在同一事务里先向既有 `governance_reviews` 写入一条确定性 id 的 `approve`，其 `note` 是 versioned JSON envelope（`kind:'rule.activation-confirmation'`、`version:1`、`action:'rule.activate'`、`draftRevision`、`confirmationDigest`、`policyVersion:'rule-gate-v2'`、`requestFingerprint`、`confirmedVia`、`userNote`），再走 `draft → active` 状态迁移。`reviewer`／`createdAt` 用原列；摘要不落库、不加列、不做迁移。
- **防漂移**：摘要或 `expectedRevision` 与当前草稿不符 → `RULE_CONFIRMATION_STALE`；缺／空白 → `RULE_CONFIRMATION_REQUIRED`；非 64 位小写 hex → `RULE_CONFIRMATION_INVALID`；这些和开关关闭、缺 reviewer 都在写 review 前拒绝。
- **重试与冲突**：同一确认字段（含 reviewer、note、actor、reason）重试返回既有 active，不增 review/revision；同草稿修订与摘要却带不同字段 → `RULE_CONFIRMATION_CONFLICT`。已 retired／superseded 的旧确认不可复活。
- **自动路径不产生人类确认**：graph-organize 对 `rule.directive` 的 `active`／`draft` 阈值建议一律强制为 advisory `draft`，只建草稿并记 `defer`；规则 `forget` 候选也只记 pending draft ledger，不自动退役。历史 auto-governor `approve` 不算用户确认。

## 从记忆素材认领

`rulePack.claim(input)` 是纯函数：不写节点、不写候选、不改原记忆、不写审计。输入可以是一条或一组已提交的 `memory.fact@1` 节点或 `memory`／`memory.fact`／`memory.fact@1` 的待审 `remember` 候选。`correct`／`forget` 记忆候选不会被当作新规则。

认领成功返回冻结的候选数组（可能为空），每个候选包含：

```js
{
  candidateId: 'rule-claim:<sha256>', // 来源 + canonicalKey 决定
  kind: 'rule', operation: 'remember',
  data: { text, title, /* scope/environment/validFrom/validUntil；L2 另有 conditional:true */ },
  canonicalKey: 'rule:<sha256(规范化 title + text)>',
  sourceNodeIds: ['<原记忆节点 id>'],    // committed 记忆
  sourceCandidateId: null,               // pre-gate 候选则为 id
  sourceRefs: [],                        // 入队层补真实事件引用
  independenceKey: 'rule-source:...',
  evidence: 'explicit-user-rule', extractor: 'rule-claim-extractor', policyVersion: 'rule-claim-v1'
}
```

- 同一个来源、同一规范化文本得到相同候选，重复认领是幂等的。
- 不同来源的相同内容共享同一个 `canonicalKey` 但候选 id 不同；交给统一整理管线按 canonical key 去重，保留来源证据。
- 输入中的非规则字段会被剥离；缺失标题时从正文首行截取。规则认领不会修改或删除原记忆，是否退役原素材由迁移或治理流程另行决定。
- `capture(input)` 允许受信任的本地调用方直接创建规则草案；它只创建 `draft`，要生效仍需人工 `activate`。`conditional: true` 只能让自动审核更严格，不能把条件规则伪装成 L1。

## 服务接口

服务名 `rulePack`；完整方法表由 contracts 的 `RULE_PACK_METHODS` 冻结：

| 方法 | 作用 |
|---|---|
| `capture(input, context?)` | 只创建 `rule.directive@2` `draft`，受 `rule.capture` 与类型校验保护；可无 recall，`this-session` 时从受信 `context.sessionId` 写入 |
| `get(nodeId)` | 读取规则节点；非规则类型或版本不匹配会明确报错 |
| `list({ state?, scope?, environment?, limit? }?)` | 列出规则，可组合筛选 |
| `activate({ nodeId, expectedRevision, reviewer, confirmationDigest, note?, actor?, reason? })` | 仅 `draft → active`；必须有非空审核人与当前草稿摘要；同事务记录用户确认 envelope，同入参重试幂等 |
| `retire({ nodeId, expectedRevision, actor?, reason? })` | `draft` 或 `active → retired`；终态与已取代规则不可重复退役 |
| `assessGate(candidate)` | 只读返回 `{decision, reasons, policyVersion}`；判定不写任何表 |
| `claim(input)` | 纯认领入口，委托 `claimRuleCandidates`／`RuleClaimExtractor.extract` |

错误包括 `RULE_INVALID`、`RULE_REVIEW_REQUIRED`、`RULE_STATE_INVALID`、`RULE_WRONG_TYPE`、`RULE_NODE_NOT_FOUND`、`RULE_FEATURE_DISABLED`、`RULE_SCHEMA_CONFLICT`、`RULE_CONFIRMATION_REQUIRED`、`RULE_CONFIRMATION_INVALID`、`RULE_CONFIRMATION_STALE`、`RULE_CONFIRMATION_CONFLICT`、`RULE_RECALL_REQUIRED`、`RULE_RECALL_INVALID`；底层写入闸门、schema、治理异常原样传递。未知字段、陈旧版本和被拒绝的状态迁移都 fail-closed。

`engram-contracts` 的 `ruleConfirmationDigest`、`ruleActivationFingerprint` 与 `readRuleActivationConfirmation` 是摘要／指纹／envelope 解析的纯函数真源；`RULE_RECALL_POSITIONS`、`RULE_RECALL_TIERS`、`RULE_RECALL_TIER_LABELS`、`deriveRuleRecallTier` 是位置枚举与等级派生的纯函数真源。规则包另导出 `validateRuleRecall`／`validateProposedRecall`、上限常量 `RULE_RECALL_TEXT_MAX`／`RULE_RECALL_SESSION_ID_MAX` 与 `RULE_LEGACY_SCHEMA_VERSION`／`RULE_SUPPORTED_SCHEMA_VERSIONS`／`RULE_LEGACY_TYPE_DEFINITION`。

## 在 Engram 中如何使用

- **网关路由**：候选 `kind: 'rule'` 会由运行时的整理网关交给规则包；也可以由低层候选的显式清单进入。未注册规则包时不会伪造成功或生效。
- **契约**：`engram-contracts` 导出 `RULE_PACK_CONTRACT`（`{ id: 'engram.rule', version: '1.0.0' }`）、`RULE_PACK_METHODS` 与 `K4_CONTRACTS` 中的规则契约。包名 `engram-rule-pack`。
- **按需召回**：生效规则与记忆、经验、技能一样由索引与披露网关按需提供 T1 摘要、T2 元数据、T3 原文；草稿与退役规则不是自动召回材料。没有常驻注入，也没有规则专用模型匹配器。
- **工作台**：规则显示为「规则」标签和独立天平字形；草稿出现在复核台，审核动作 `rule.activate`／`rule.retire` 需要已登记审核人；知识地图可查看范围、环境、有效期与 `conditional` 待复核标记。
- **开关**：`rule.pack` 是主开关，`rule.capture`、`rule.review`、`rule.lifecycle` 分别控制认领写入、人工审核与生命周期；默认开启，关闭主开关会级联停用依赖项。

## 边界

规则包只处理规则从素材到审核、生效、取代、退役的职责。它不存事实与偏好，不蒸馏经验，不执行技能，不做常驻提示注入，也不声称理解任意自然语言。规则召回相关性仍由通用检索和披露阈值决定；真实使用中的精确率、召回率与模型是否采纳规则取决于部署环境和人工审核。

## 技术契约

- 类型：当前写入 `rule.directive@2`（`rule.directive@1` 原样作为 legacy 只读兼容，`RULE_LEGACY_TYPE_DEFINITION`），两者 `owner: 'rule-pack'`，初始状态 `draft`，状态 `draft/active/superseded/retired`，允许 `draft→active|retired`、`active→superseded|retired`。schema-registry 并存 @1+@2，最新 @2；plugin 每次加载幂等注册两版。
- 开关：`rule.pack`、`rule.capture`、`rule.review`、`rule.lifecycle`，所有写入先检查开关。
- 认领与分类：`classifyRuleClaim(data)`、`RuleClaimExtractor.extract(input)`、`claimRuleCandidates(input)`、`rulePack.claim(input)`；结果为冻结值，错误输入返回无候选或只读拒绝。
- 服务插件：`rulePackPlugin` → `rulePack`，注入写入闸门、schema 注册表、功能开关、图谱、治理与 SQLite 存储；注册定义冲突以 `RULE_SCHEMA_CONFLICT` 拒绝。
- `correct`／`forget` 只按显式稳定键与治理规则处理，不重新按句意分类；自动派生哈希不视为显式纠错键。自动整理只落 `draft`，不自动 supersede／retire。
- 用户确认：`RulePack.activate` 的 `confirmationDigest` 覆盖 `{typeId,schemaVersion,data}`；证据仅存 `governance_reviews.note`（`rule.activation-confirmation` v1）。`rule.retire` 不接受 `confirmationDigest`，仍只按 `nodeId`／`expectedRevision` 走生命周期。

## M7.2a2 capture governance

`rule-governance-v1` adds pure topic identity and frequency policy: `ruleTopicKey`, `ruleOpenDraftConflict`, `ruleProposalCooldown`, `ruleProposalTierProtected`, `RULE_SYSTEM_PROPOSAL_COOLDOWN_MS` and `normalizeRuleTopicText`. `RulePack.capture(input, context)` accepts trusted `actor`/`reason` and binds `this-session` only from trusted `context.sessionId`; with `nodeId` + `expectedRevision` it revises a @2 draft only (still draft, never activate). A same-topic open draft rejected by default is `RULE_DUPLICATE_TOPIC` (details existingId/title/revision); explicit `allowDuplicateDraft: true` creates another draft and a `duplicate-of` edge. Automatic candidates persist `proposedRecall` only (never an effective `recall`) and support evidence only comes from literal user source text. Unresolved `conflicts-with` blocks activation with `RULE_CONFLICT_UNRESOLVED`; active rules are read-only to automatic paths. No tier, weight, stability, confirmationDigest or recall tier is stored in node data.
