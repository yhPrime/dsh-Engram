# engram-rule-pack

Default Rule domain pack for Engram v5 (M7). It owns `rule.directive@1`: explicit user rules enter as drafts, pass a review/activation gate, may be superseded or retired, and can be claimed from memory material with provenance. The pack performs no recall or prompt injection; on-demand disclosure wiring belongs to later slices.

## Type definition

| Field | Value |
|---|---|
| `typeId` | `rule.directive` |
| `schemaVersion` | `1` |
| `owner` | `rule-pack` |
| initial state | `draft` |
| states | `draft`, `active`, `superseded`, `retired` |

`data` is a closed JSON object: `additionalProperties: false`.

| Field | Required | Constraint |
|---|---|---|
| `text` | yes | string, 1–4000 Unicode code points, nonblank (`\S`) |
| `title` | yes | string, 1–120 Unicode code points, nonblank (`\S`) |
| `scope` | no | string, 1–160 Unicode code points, nonblank |
| `environment` | no | string, 1–160 Unicode code points, nonblank |
| `conditional` | no | boolean; the claim extractor sets `true` on L2 conditional rule candidates (and `capture` accepts a caller-supplied boolean); it never auto-activates |
| `validFrom` | no | strict ISO-8601 instant with an explicit `Z` or numeric offset |
| `validUntil` | no | strict ISO-8601 instant; when both bounds exist `validFrom < validUntil` |

ISO validation checks the real calendar date, time and offset (not only a regex). Memory-only fields such as `theme`, `tags`, `kind` and `confidence` are not part of a rule.

Transitions:

```text
draft ──activate──▶ active ──correct via graph-organize──▶ superseded
  │                  │
  └────retire────────┴────retire────────▶ retired
```

`superseded` and `retired` are terminal (`RULE_TYPE_DEFINITION.transitions` has no outgoing entries for them). The lead ruling added `superseded` to the plan's original draft/active/retired trio so the generic graph-organize `correct` path can supersede an old active node without editing its type or history. The registry rejects empty outgoing arrays, so terminal states are represented by absent keys.

## `rule-gate-v1`

`rulePack.assessGate(candidate)` is synchronous, read-only and returns a frozen `{ decision, reasons, policyVersion }` where `policyVersion === 'rule-gate-v1'`.

| Candidate | Decision | Reason |
|---|---|---|
| `remember` at L1: a same-sentence user subject plus an affirmative strong obligation predicate, with no assertion-level denial/report/opinion/question and no conditional framing | `active` | `explicit-claim-rule` |
| `remember` at L2: the same explicit attribution + obligation, followed by conditional content (or candidate `data.conditional === true`, including a spoofed flag on otherwise active text) | `dormant` | `conditional-review` |
| `remember` with no affirmative subject + predicate, or an outer conditional/denial/report/speculation/question that prevents a claim | `dormant` | `weak-user-attribution` |
| `correct` with explicit stable `canonicalKey` | `active` | `explicit-correct-tool` |
| `correct` with missing or auto-derived key | `dormant` | `missing-explicit-canonical-key` |
| `forget` with valid operation data | `active` | `explicit-forget-tool` |
| unsupported operation | `dormant` | `operation-not-remember`, plus `weak-user-attribution` or `conditional-review` when applicable |
| malformed candidate/type/operation/data | `reject` | `invalid-candidate`, `wrong-candidate-kind`, `invalid-operation`, `invalid-data` |

The claim heuristic is local to this package (it does **not** import `scripts/m4-replay.mjs`, and production code never imports reviewer fixtures under `_tmp`). Fix-3 adopts the lead-approved **precision-first two-level policy**:

- **L1 — only automatic-active path.** One sentence must contain a user subject and a strong affirmative obligation predicate, with no assertion-level denial, report, opinion/speculation or question marker, and no conditional framing. Chinese subjects are `用户/本人/我们/我` (including simple possessives such as `我的回答必须…`); predicates include `要求/规定/指示/命令/必须/务必/不许/不准/不允许/禁止/严禁/不得/不要/别/以后每次/以后都/每次/总是/永远/一律`. `强调/坚持` need a real obligation cue later in the sentence. Bare `要` is deliberately not a predicate. English subjects are `The user/I/we` and possessives `my/our/the user's`; obligation forms include `must/never/forbid*/prohibit*/requires?/should always/should never/do not/don't/does not/doesn't`, plus framing verbs such as `specified/instructed/demanded/insisted` when a real obligation cue follows. `requires` counts only with a user subject, so `The user requires delegatable work…` is L1 active while `It requires …` and `Requires …` produce nothing.
- **L2 — conditional content is a rule, but only a dormant review candidate.** Conditional markers **after** a strong user obligation predicate mark content-level conditions/uncertainty: `用户明确要求：如果…必须…`, `用户要求：只要…就…`, `用户要求：当…时…`, `用户要求：回答中可能的歧义…`, and English `requires that … if/when/whenever/possible`, `forbids … unless`, trailing `if`. These produce one candidate with `data.conditional: true`; `classifyRuleClaim` returns `{claimed:true, evidence, marker, conditional:true}`. `assessGate` returns frozen `{decision:'dormant', reasons:['conditional-review'], policyVersion:'rule-gate-v1'}`; real graph-organize records `reason: 'conditional-review'` and persists a `draft`, never active. Marker words after the predicate include Chinese `只要/只有/如果/假如/倘若/要是/若是/万一/除非/一旦/每当/凡是/的时候/可能(非尽可能)/或许/也许/当…时/在…时/才…`, and English `if/unless/provided (that)/as long as/assuming/suppose/supposing/when(ever)/possible/possibly/probably/likely/perhaps/maybe/in case/given that/granted that/only if`, plus leading `With the user …`. A bare conditional imperative without a user subject/obligation predicate (for example `只要开始构建就先跑测试。`) is **not** L2 in v1 and produces no candidate.
- **Outer conditions, denial, report, opinion/speculation and questions produce no candidate.** A conditional marker before the obligation predicate frames the attribution itself (`只要用户要求…就照做`, `如果/若/当/在…时用户要求…`, `If/As long as/Provided that/Given that/In case/Granted that/With the user …`). It is rejected rather than L2. Sentence-wide rejection also covers Chinese opinions/reports (`在我看来/个人认为/据报道/据称/据说/听说/有人说/小王说/同事说/用户说…`), cognitive guesses (`我猜测/我认为/觉得`), `是否/好像/似乎`, historical `曾经`, and terminal question particles `吗/呢/吧/么/嘛`; English opinions/reports (`In my opinion/in my view/As far as I know/From what I can tell/To my knowledge/I think/I believe/I wonder/…`), neutral third-party or user reports (`A colleague says/the user believes/the user thinks/It is said/reported/the user asked/stated/said/…`), historical `previously/formerly`, tag questions (`…, right.`, `…, doesn't he.`), inverted questions (`Might the user …`), and non-deontic `must` (`The user must be pleased…`, `I must admit…`). These return `claimed:false` / no candidate; a raw candidate that reaches the gate still receives `dormant/weak-user-attribution`.
- **Cross-sentence attribution does not carry over; only `text` is classified.** `用户喜欢简洁。回答必须先给结论。` and `The user likes short answers. Every answer must be short.` stay rejected. Negated or hedged attribution (`用户不太要求…`, `用户不要求…`, `用户没有要求…`, `I do not require …`, `The user might require …`) fails the affirmative predicate match without blocking directive content such as `用户明确要求：不要太长。` or `用户明确要求：尽可能简洁。` (where `尽可能` is not the modal `可能`). `title` never upgrades a weak or factual body. Existing explicit preferences inside an attributed obligation remain L1 (`用户明确要求：不要太长。`, `用户明确要求：尽量不要太长。`).

**Bounded-capability policy.** Lexical classifier v1 is deliberately bounded, not general natural-language understanding. Further same-class discoveries are recorded as P2/UNPROVEN rather than reopening the v1 lexicon; the two-level policy ensures unclear content never becomes automatically active. Recall loss on ordinary phrasing is covered by S4 migration human review and future UI review, not by broadening automatic activation. `conditional` is an optional closed-schema boolean; L2 extraction adds `conditional:true` only after classification, and source memory data can never inject it. A candidate that claims `conditional:true` is downgraded at the gate even if its text is otherwise L1. All reads/gates are pure and frozen.

All operations still validate candidate kind, operation and the full rule schema; `correct` and `forget` never reclassify wording to activate a rule. `correct` uses an explicit non-`auto:<64 lowercase hex>` key (only that exact system-derived format is rejected; other non-empty stable handles count as explicit); `forget` does not require sentence classification. This mirrors memory-pack's tool-operation semantics. Note that the extractor reasons `explicit-user-rule` and the gate reason `explicit-claim-rule` are deliberately distinct; L2 uses the separate gate reason `conditional-review`.

Graph-organize resolves candidate `kind: 'rule'` to `rule.directive@1` by its existing prefix rule; no `typeMapping` entry is needed. Verified end-to-end: explicit `remember` reaches active; weak attribution is recorded dormant and its node remains `draft`; invalid data fails before the gate; `correct` with one explicit canonical key creates a new household and transitions the old active node to `superseded` with a `superseded-by` edge; `forget` retires the live replacement only.

## Claim extractor

`RuleClaimExtractor.extract(input)`, `claimRuleCandidates(input)` and `rulePack.claim(input)` are the same pure function; they never write GAM, candidates, commands or governance rows. `input` may be one source or an array. The result is a frozen, possibly empty array.

Accepted sources:

- A committed memory node: `typeId === 'memory.fact'`, `schemaVersion === 1`, non-empty `id` (≤512 code points), object `data`. Any node state is accepted for review/re-claim.
- A pre-gate memory candidate: `kind` in `memory`, `memory.fact` or `memory.fact@1`, `operation === 'remember'`, non-empty `candidateId`, object `data`. `correct`/`forget` memory candidates are never new rule claims.

The extractor trims text/title and keeps only `text`, `title`, `scope`, `environment`, `validFrom`, `validUntil` from the source. A missing or blank title falls back to the first line of text, truncated to 120 code points. Other memory fields are ignored. After classification, an L2 conditional claim adds its own `conditional: true` to the candidate data (never sourced from memory input); an L1 candidate has no `conditional` property. Optional instant fields are only type-checked here; their strict ISO validation happens in the gate/capture path. Inputs with blank/oversized text, malformed required/optional field types, denied/outer-conditional wording, or a missing same-sentence user subject + strong obligation predicate yield no candidate. L2 conditional content yields one candidate with `data.conditional:true`, `claimed:true` and `classification.conditional:true`.

Successful output is a graph-organize `CandidateItem`-shaped object plus provenance metadata:

```js
{
  candidateId: 'rule-claim:<sha256 hex>',
  kind: 'rule', operation: 'remember',
  data: { text, title, /* optional scope/environment/validFrom/validUntil; conditional:true only for L2 */ },
  canonicalKey: 'rule:<sha256 hex>',
  sourceRefs: [],
  independenceKey: 'rule-source:memory-node:<sha256(nodeId)>',
  observedOutcome: null,
  extractor: 'rule-claim-extractor', policyVersion: 'rule-claim-v1',
  evidence: 'explicit-user-rule',
  sourceNodeIds: ['<memory node id>'],
  sourceCandidateId: null
}
```

- `canonicalKey = 'rule:' + sha256(collapse(title) + '\n' + collapse(text))` where `collapse` trims and replaces every whitespace run with one ASCII space. Title and text both participate.
- `candidateId = 'rule-claim:' + sha256(identityKind + '\0' + identity + '\0' + canonicalKey)`, with `identityKind/identity` = `memory-node/node.id` or `memory-candidate/candidateId`.
- Same source + same normalized identity is deterministic and idempotent. Duplicate candidate ids inside one extraction are emitted once. Two different source nodes with the same content have the same `canonicalKey` but different candidate ids, so both can be submitted; graph-organize's generic canonical-key dedupe resolves them to one rule node and records duplicate evidence.
- A committed-node claim emits `sourceNodeIds: [node.id]`, `sourceRefs: []`, `sourceCandidateId: null`. When a higher layer enqueues it as an auto candidate, that layer supplies observed event refs (auto-production defaults empty refs to the current event) and persists candidate attribution. A pre-gate claim keeps valid source refs/independence key, sets `sourceCandidateId` to the memory candidate id and emits `sourceNodeIds: []`.

`RuleClaimExtractor` owns no state; `rulePack.claim` delegates to it. Durable dedupe and activation occur only through the generic auto-production → graph-organize → write-gate path.

## Service and plugin

`rulePackPlugin` injects `writeGate`, `schemaRegistry`, `featureSwitches`, `gamGraph`, `governance`, `sqliteStore`, registers the type/switches idempotently and provides `rulePack` (`RULE_PACK_SERVICE`). A foreign definition occupying `rule.directive@1` throws `RULE_SCHEMA_CONFLICT` and is never overwritten. `registerRuleDefinition(schemaRegistry, switches)` is exported for composition.

The prototype implements exactly the frozen contract list `RULE_PACK_METHODS`:

| Method | Behaviour |
|---|---|
| `capture(input)` | requires `rule.capture`; creates a `draft` through write-gate with type/schema enforced |
| `get(nodeId)` | returns a rule node; missing → `RULE_NODE_NOT_FOUND`, foreign type/version → `RULE_WRONG_TYPE` |
| `list({ state?, scope?, environment?, limit? }?)` | reads only `rule.directive@1` nodes and applies AND filters |
| `activate({ nodeId, expectedRevision, reviewer, note?, actor?, reason? })` | requires `rule.review`; reviewer non-empty; records an `approve` review and moves `draft → active` in one transaction |
| `retire({ nodeId, expectedRevision, actor?, reason? })` | requires `rule.lifecycle`; moves `draft` or `active` to terminal `retired`; rejects repeated/superseded retirement |
| `assessGate(candidate)` | read-only `rule-gate-v1` verdict described above |
| `claim(input)` | pure delegation to `claimRuleCandidates` |

There is intentionally no `reject`/`promote`/`contest`/`expire` API in this slice: a dormant claim is already non-active, and review activation plus retirement are the required bindings. Unknown transition fields, stale revisions and denied transitions fail closed. Workflow switches are `rule.pack`, `rule.capture`, `rule.review`, `rule.lifecycle`; disabling `rule.pack` disables its dependants.

## Contract, scope and verification

`engram-contracts` exports `RULE_PACK_CONTRACT` (`{id:'engram.rule', version:'1.0.0'}`), `RULE_PACK_METHODS`, and includes the descriptor in `K4_CONTRACTS` **appended after** the existing memory/experience/skill trio so existing positional consumers keep working. The root workspace lockfile includes `engram-rule-pack`; mounting it in the default DSH runtime, adding disclosure/index/view/UI/server surfaces, migration and removing memory's rule branch are separate slices and are not claimed here.

Run only this package's tests (four business `*.test.js` files with a disposable real SQLite kernel under the OS temp dir, plus the static/manifest boundary guard):

```powershell
node --test packages/packs/rule/test/*.test.js
```

The tests cover own-type/schema/ISO boundaries, feature switches, lifecycle/review, origin/hedging negatives, read-only gate matrix, pure claim provenance/dedupe, and real graph-organize `remember`/`correct`/`forget` plus idempotent replay. Fix-2 added `test/s1-review-oracle-fixtures.js`, a verbatim transcription of the reviewer's persisted oracle matrix (SHA-256 `4627b17cdda81edb63133933c0d18fc9d055c983c4d417ea0461461505527783`): **43 unique semantic texts = 15 core negatives + 14 core positives + 14 extended-category negatives**. The extended 14 were the reviewer's 56 residual failures because each leaked at four layers (`14 × 4 = 56`); the regression suite exercises **all 43 texts at all four layers** — pure classifier and candidate emission, direct `assessGate`, and the real auto-production → graph-organize → rule-gate → GAM pipeline (14 active vs 29 dormant/draft). Synthetic controls additionally pin bare `要`, non-user `requires`, cross-sentence attribution, first-person/possessive positives and `The user requires delegatable work…`.

Fix-3 adds `test/s1-review-fix3-fixtures.js`, transcribed verbatim (id/text 0 mismatch) from the reviewer's `fix2-probes-result.json` ordinary-language matrix: **49 rows = 29 residual-neg + 11 conditional-content-pos + 9 assigned-pos**. Under the two-level policy its expected values are 29 denied/no candidate, 11 L2 dormant/conditional-review draft, 9 L1 active. All 49 rows are exercised at all four layers (pure classification/candidate emission, direct gate, real organizer persistence): exactly 9 active nodes and 40 non-active drafts (11 conditional + 29 weak). The original 43-row fixture and its expected values are unchanged. `k4d-package-boundary.test.js` permanently pins the package manifest/license/readme, local workspace pins, relative/builtin import allowlist, forbidden dynamic `import()`/`require`/network names and the exported contract surface. No production data or real profile is opened.
