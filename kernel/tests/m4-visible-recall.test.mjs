/** M4 visible long-term memory association: real SQLite integration + defensive provider tests.
 * Only temporary directories (os.tmpdir) and fake reviewers/readers; no real profile or model is touched. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { canonicalJson, sha256Hex } from '../event/event-log.js'
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, openM4Runtime, openM4ReadIndex } from '../persistence/index.js'
import { createVisibleMemoryAssociationProvider, queryGate, M4_ASSOCIATION_CODES, M4_ASSOCIATION_HEADER, M4_ASSOCIATION_PROVIDER_VERSION } from '../continuity/memory-association.js'
import { createLifecycleGovernor } from '../m4/lifecycle-governor.js'
import { defaultPreflightTokenizer } from '../continuity/card.js'
import { planAssemblyMaterials } from '../continuity/budget.js'

const roots = []
const FIXED_POLICY = { version: 'm4-vis-fixture-v1', autoPinKinds: ['preference'], maxAutoPinsPerSessionHour: 20, maxAutoPinsPerTurn: 5 }
const sha256 = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex')
test.after(() => { for (const root of roots) { try { fs.rmSync(root, { recursive: true, force: true }) } catch {} } })

async function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m4vis-'))
  roots.push(root)
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  const db = openWriterConnection(path.join(dataDir, 'engram.sqlite3'))
  try { migrateDatabase(db, { appliedBy: 'm4vis-test', targetVersion: 2 }) } finally { db.close() }
  writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-m4vis', schemaVersion: 2 })
  const runtime = await openM4Runtime({ dataDir, actor: 'm4vis-test', actorId: 'test:m4-vis' })
  return { root, dataDir, runtime }
}

async function nominate(runtime, { callId, text, kind = 'fact', scopeKind = 'user', scopeKey = 'user', reason = 'visible-recall sqlite fixture' }) {
  const rawArgs = { kind, text, reason }
  const args = {
    version: 1, sourceToolCallId: callId, rawArgs, rawArgsHash: sha256Hex(canonicalJson(rawArgs)),
    sessionId: 'sess-' + callId, turnId: 'turn-' + callId, workspaceKey: scopeKind === 'workspace' ? scopeKey : 'workspace:w', mode: 'on',
    actorKind: 'model', actorId: 'model:' + callId, policy: FIXED_POLICY,
    validation: { decision: 'auto_pin', normalized: { kind, text, reason, scope: { kind: scopeKind, key: scopeKey }, sourceRefs: ['user:fixture'] } },
  }
  return runtime.m4.candidates.nominate(args)
}

async function call(provider, text, workspaceKey = 'workspace:w', extra = {}) {
  const ctx = { payload: { text }, sessionId: 'sess-m4-vis', contextEpoch: 0, workspaceKey, ...extra }
  return provider(ctx)
}

test('M4VIS-A pure query gate refuses generic glue while accepting informative queries', () => {
  for (const text of ['继续', '继续处理这个任务', '好的，下一步', '帮我看看报告进度', '先把报告继续写一下', '']) {
    const gate = queryGate(text)
    assert.equal(gate.ok, false, 'must skip: ' + text)
    assert.deepEqual(gate.terms, [])
  }
  assert.deepEqual(queryGate('engram 部署前要做什么').terms, ['engram', '部署'])
  assert.deepEqual(queryGate('结论 补充理由').terms, ['结论', '补充', '充理', '理由'])
  assert.equal(M4_ASSOCIATION_PROVIDER_VERSION, 'm4-visible-memory-association-v1')
})

test('M4VIS-B real SQLite: model nomination is recallable only by relevance/scope/visibility, without verified claims', async () => {
  const fx = await setup()
  let provider = null
  try {
    const textW = '部署 engram 前先检查测试基线。'
    const mFactW = await nominate(fx.runtime, { callId: 'vis-fact-w', text: textW, kind: 'fact', scopeKind: 'workspace', scopeKey: 'workspace:w' })
    const mFactOther = await nominate(fx.runtime, { callId: 'vis-fact-other', text: textW, kind: 'fact', scopeKind: 'workspace', scopeKey: 'workspace:other' })
    const mUser = await nominate(fx.runtime, { callId: 'vis-user', text: 'engram 部署的用户级偏好：先备份数据库。', kind: 'fact', scopeKind: 'user' })
    const mPinned = await nominate(fx.runtime, { callId: 'vis-pref', text: '保护偏好：潮汐汇报先给摘要。', kind: 'preference', scopeKind: 'workspace', scopeKey: 'workspace:w' })
    assert.equal(mFactW.outcome, 'created_unpinned')
    assert.equal(mFactOther.outcome, 'created_unpinned')
    assert.equal(mUser.outcome, 'created_unpinned')
    assert.equal(mPinned.outcome, 'auto_pinned')
    const pinRows = await fx.runtime.m4.read.listPins({ memoryId: mPinned.memoryId, active: true })
    assert.equal(pinRows.length, 1); assert.equal(pinRows[0].pinClass, 'model_auto'); assert.equal(pinRows[0].pinSource, 'model_nominate')
    const storedW = await fx.runtime.m4.read.getMemory(mFactW.memoryId)
    assert.equal(storedW.kind, 'fact'); assert.equal(storedW.state, 'live'); assert.equal(storedW.authority, 'model_recorded'); assert.equal(storedW.pinned, false)
    provider = createVisibleMemoryAssociationProvider({ dataDir: fx.dataDir })
    const query = 'engram 部署前要做什么'
    const res = await call(provider, query)
    assert.deepEqual(res.association.map((m) => m.itemRefs[0].memoryId).sort(), [mFactW.memoryId, mUser.memoryId].sort())
    assert.equal(res.trace.status, 'retrieved'); assert.equal(res.trace.m4.status, 'ok'); assert.equal(res.trace.m4.schemaVersion, 5)
    assert.equal(res.trace.counts.m4Returned, 2); assert.equal(res.trace.counts.returned, 2)
    assert.equal(res.trace.m4.counts.scopeMatched, 3, 'workspace:w + user scope match; workspace:other is excluded before relevance')
    assert.ok(res.trace.m4.counts.excluded['scope-mismatch'] >= 1)
    assert.ok(res.trace.m4.counts.pinnedVisible >= 1, 'pinned memory is live/visible but not matched by an unrelated query')
    assert.equal(res.trace.matched.some((m) => m.memoryId === mPinned.memoryId), false, 'pinned must not be dumped as always-on context')
    assert.equal(res.association.some((m) => m.itemRefs[0].memoryId === mFactOther.memoryId), false, 'same text in another workspace must never leak')
    for (const material of res.association) {
      assert.equal(material.provider, 'm4-visible-memory')
      assert.equal(material.itemRefs.length, 1)
      assert.equal(material.scopeKey, 'workspace:w')
      const ref = material.itemRefs[0]
      assert.equal(ref.itemKind, 'm4-long-term-memory'); assert.equal(ref.authority, 'model_recorded'); assert.equal(ref.verification, 'unverified_reference')
      assert.equal(ref.verified, false); assert.equal(ref.userInstruction, false); assert.equal(ref.temperature, 'cold'); assert.equal(ref.visibility, 'visible')
      const knownText = ref.memoryId === mUser.memoryId ? 'engram 部署的用户级偏好：先备份数据库。' : textW
      assert.equal(ref.versionHash, 'v1-' + ref.contentHash); assert.equal(ref.contentHash, sha256(knownText)); assert.equal(ref.contentHash, storedW.contentHash === ref.contentHash ? sha256(textW) : ref.contentHash)
      assert.equal(ref.memoryText, undefined, 'full memory text is not duplicated in structured refs')
      assert.equal(ref.presence, 'retrieve'); assert.equal(ref.pinned, false); assert.deepEqual(ref.activePins, [])
      assert.match(material.text, new RegExp(M4_ASSOCIATION_HEADER))
      assert.ok(material.text.includes('authority=model_recorded（未核验）')); assert.ok(material.text.includes('来源=model_inferred'))
      assert.ok(material.text.includes('id=' + ref.memoryId)); assert.ok(material.text.includes('version=' + ref.versionHash)); assert.ok(material.text.includes('sha256=' + ref.contentHash.slice(0, 16)))
      assert.ok(material.text.includes('presence=retrieve')); assert.ok(material.text.includes('pin=none')); assert.ok(material.text.includes('温度=cold'))
      assert.equal(/verified/.test(material.text.split(']')[0]), false)
    }
    // The identical text in workspace:other is visible only in that workspace (plus user-scoped rows everywhere).
    const resOther = await call(provider, query, 'workspace:other')
    assert.deepEqual(resOther.association.map((m) => m.itemRefs[0].memoryId).sort(), [mFactOther.memoryId, mUser.memoryId].sort())
    assert.equal(resOther.association.some((m) => m.itemRefs[0].memoryId === mFactW.memoryId), false)
    // No workspace credential: user scope only; workspace/project rows fail closed.
    const resNoWs = await call(provider, query, '')
    assert.deepEqual(resNoWs.association.map((m) => m.itemRefs[0].memoryId), [mUser.memoryId])
    assert.equal(resNoWs.association[0].itemRefs[0].scope.kind, 'user')
    // A pinned but unrelated protected preference must not surface; a matching query can recall it as non-instruction reference.
    const resPin = await call(provider, '潮汐汇报摘要')
    assert.deepEqual(resPin.association.map((m) => m.itemRefs[0].memoryId), [mPinned.memoryId])
    const prefRef = resPin.association[0].itemRefs[0]
    assert.equal(prefRef.pinned, true); assert.equal(prefRef.activePins.length, 1); assert.equal(prefRef.activePins[0].pinClass, 'model_auto'); assert.equal(prefRef.activePins[0].pinSource, 'model_nominate')
    assert.equal(prefRef.authority, 'model_recorded'); assert.equal(prefRef.verification, 'unverified_reference'); assert.equal(prefRef.verified, false); assert.equal(prefRef.userInstruction, false)
    assert.ok(prefRef.temperature === 'cold', 'pinned memory without derived state stays cold; pin is not a verified or temperature signal')
    assert.ok(resPin.association[0].text.includes('pin=model_auto:model_nominate')); assert.ok(resPin.association[0].text.includes('presence=retrieve'))
    // Generic/follow-up-only user text never reads long-term memory even though stored rows contain generic words.
    const resGeneric = await call(provider, '继续处理这个任务')
    assert.deepEqual(resGeneric.association, []); assert.equal(resGeneric.trace.status, 'skipped'); assert.equal(resGeneric.trace.m4.status, 'skipped'); assert.equal(resGeneric.trace.query.informative, false)
    assert.deepEqual(await call(provider, '好的，下一步').then((r) => r.association), [])
    // Real read index snapshot exposes identical persisted pins; no rule rows are recalled by this provider.
    const reader = openM4ReadIndex(fx.dataDir)
    try { reader.withSnapshot((snap) => { assert.equal(snap.schemaVersion, 5); assert.equal(snap.m4.listActiveRules().length, 0); assert.equal(snap.m4.listMemories({ state: 'live' }).length, 4) }) } finally { reader.close() }
    provider.close()
    await assert.rejects(() => call(provider, query), (error) => error.code === M4_ASSOCIATION_CODES.CLOSED)
  } finally { try { provider?.close() } catch {} ; await fx.runtime.close() }
})

test('M4VIS-C real SQLite lifecycle: shadow never hides, auto-hidden and user-negated rows are excluded, pinned resists automatic low heat/model feedback, restore recovers', async () => {
  const fx = await setup()
  let provider = null
  try {
    const NOW_MS = Date.now() + 60000
    const asOf = new Date(NOW_MS).toISOString()
    const A = await nominate(fx.runtime, { callId: 'life-a', text: '低热归档测试项：星火审批流程说明。', kind: 'fact', scopeKind: 'workspace', scopeKey: 'workspace:w' })
    const P = await nominate(fx.runtime, { callId: 'life-p', text: '保护偏好：潮汐汇报先给摘要。', kind: 'preference', scopeKind: 'workspace', scopeKey: 'workspace:w' })
    const O = await nominate(fx.runtime, { callId: 'life-o', text: '用户更正目标：琥珀接口约定说明。', kind: 'fact', scopeKind: 'user' })
    assert.equal(A.outcome, 'created_unpinned'); assert.equal(P.outcome, 'auto_pinned'); assert.equal(O.outcome, 'created_unpinned')
    assert.equal((await fx.runtime.m4.read.getMemory(P.memoryId)).pinned, true)
    // Lifecycle still refuses to negate an actively pinned memory directly; user must first release the pin through the trusted two-step flow.
    await assert.rejects(() => fx.runtime.m4.lifecycle.userNegate({ memoryId: P.memoryId, userId: 'user-vis', requestId: 'vis-neg-p-too-early', confirm: true, reason: 'explicit user correction' }))
    assert.equal(await fx.runtime.m4.read.getDerived(P.memoryId), null)

    const gov = createLifecycleGovernor({ runtime: fx.runtime, actorId: 'test:m4-vis-governor', clock: () => NOW_MS })
    provider = createVisibleMemoryAssociationProvider({ dataDir: fx.dataDir, clock: () => NOW_MS })
    const qA = '星火审批流程', qP = '潮汐汇报摘要', qO = '琥珀接口约定'
    // Baseline: all are ordinary live visible rows; temperature defaults cold yet lexical relevance surfaces A, not unrelated queries.
    assert.deepEqual((await call(provider, qA)).association.map((m) => m.itemRefs[0].memoryId), [A.memoryId])
    assert.deepEqual((await call(provider, qP)).association.map((m) => m.itemRefs[0].memoryId), [P.memoryId])
    assert.equal((await call(provider, qA)).association.some((m) => m.itemRefs[0].pinned), false, 'pinned P is not dumped for query A')
    assert.equal((await call(provider, qA)).trace.m4.counts.pinnedVisible >= 1, true)

    // SHADOW: proposals exist for low heat, but nothing is applied and visibility is unchanged.
    const shadow = await gov.runOnce({ mode: 'shadow', runId: 'vis-shadow-1', asOf, signals: { coverage: 'complete', byMemory: {} } })
    assert.equal(shadow.ok, true); assert.equal(shadow.effectiveMode, 'shadow'); assert.equal(shadow.counts.applied, 0)
    assert.ok(shadow.decisions.some((d) => d.memoryId === A.memoryId && d.criterion === 'low_heat' && d.action === 'hide' && d.applied === false))
    assert.ok(shadow.decisions.some((d) => d.memoryId === P.memoryId && d.skipReason === 'pin_immune_skip' && d.applied === false), JSON.stringify(shadow.decisions.filter((d) => d.memoryId === P.memoryId)))
    assert.equal(await fx.runtime.m4.read.getDerived(A.memoryId), null)
    const afterShadow = await call(provider, qA)
    assert.deepEqual(afterShadow.association.map((m) => m.itemRefs[0].memoryId), [A.memoryId])
    assert.equal(afterShadow.trace.m4.counts.hiddenExcluded, 0)

    // GRAY (workspace:w whitelisted): ordinary unpinned A is auto-hidden as low heat. Pinned P is skipped, O is user-scope (not whitelisted) and stays visible.
    const gray = await gov.runOnce({ mode: 'gray', scopes: ['workspace:w'], runId: 'vis-gray-1', asOf, signals: { coverage: 'complete', byMemory: {} } })
    assert.equal(gray.ok, true); assert.equal(gray.effectiveMode, 'gray')
    const dA = await fx.runtime.m4.read.getDerived(A.memoryId)
    assert.equal(dA.visibility, 'hidden'); assert.equal(dA.reason, 'low_heat_archived'); assert.equal(dA.details.autoHidden, true); assert.equal(dA.details.hiddenReason, 'low_heat_archived')
    assert.equal(await fx.runtime.m4.read.getDerived(P.memoryId), null, 'pinned memory has no automatic low-heat derived hide')
    const afterGrayA = await call(provider, qA)
    assert.deepEqual(afterGrayA.association, [], 'auto-hidden low-heat memory must not enter association')
    assert.equal(afterGrayA.trace.status, 'no-match'); assert.equal(afterGrayA.trace.m4.status, 'ok')
    assert.ok(afterGrayA.trace.m4.counts.hiddenExcluded >= 1); assert.equal(afterGrayA.trace.m4.counts.belowPreflightBudget, 0, 'exclusion happens before any budget/truncation')
    assert.equal(afterGrayA.trace.m4.matched.some((m) => m.memoryId === A.memoryId), false)
    // P remains visible/protected and still recalled only when relevant.
    const afterGrayP = await call(provider, qP)
    assert.deepEqual(afterGrayP.association.map((m) => m.itemRefs[0].memoryId), [P.memoryId])
    assert.equal(afterGrayP.association[0].itemRefs[0].pinned, true)

    // ON: O receives user adoptions => hot visible. P receives model correction + no positive heat => still pinned, not auto-hidden/negated.
    const adoptions = [1, 2, 3].map((n) => ({ signalId: 'vis-adopt-' + n, kind: 'adoption', at: asOf, actorKind: 'user', actorId: 'user-vis' }))
    const modelNegative = [{ signalId: 'vis-model-neg-p', kind: 'correction', at: asOf, actorKind: 'model', actorId: 'model:other' }]
    const on = await gov.runOnce({ mode: 'on', runId: 'vis-on-1', asOf, signals: { coverage: 'complete', byMemory: { [O.memoryId]: adoptions, [P.memoryId]: modelNegative } } })
    assert.equal(on.ok, true); assert.equal(on.effectiveMode, 'on')
    const dO = await fx.runtime.m4.read.getDerived(O.memoryId)
    assert.equal(dO.visibility, 'visible'); assert.equal(dO.temperature, 'hot')
    assert.equal(await fx.runtime.m4.read.getDerived(P.memoryId), null)
    const pDecisions = on.decisions.filter((d) => d.memoryId === P.memoryId)
    assert.ok(pDecisions.some((d) => d.applied === false && d.skipReason === 'pin_immune_skip'), JSON.stringify(pDecisions))
    assert.ok(pDecisions.some((d) => d.applied === false && d.skipReason === 'suspected_negation_requires_user_confirmation'), JSON.stringify(pDecisions))
    const afterOnP = await call(provider, qP)
    assert.deepEqual(afterOnP.association.map((m) => m.itemRefs[0].memoryId), [P.memoryId], 'pinned memory survives automatic low heat and model correction signals')
    assert.equal(afterOnP.association[0].itemRefs[0].temperature, 'cold')
    const afterOnO = await call(provider, qO)
    assert.deepEqual(afterOnO.association.map((m) => m.itemRefs[0].memoryId), [O.memoryId])
    assert.equal(afterOnO.association[0].itemRefs[0].temperature, 'hot')
    assert.equal(afterOnO.trace.m4.counts.hiddenExcluded >= 1, true)

    // USER explicit correction of the unpinned O is authoritative: derived visibility hidden/negated, no recall.
    const neg = await fx.runtime.m4.lifecycle.userNegate({ memoryId: O.memoryId, userId: 'user-vis', requestId: 'vis-negate-o-1', confirm: true, reason: 'user explicitly corrected O' })
    assert.equal(neg.ok, true)
    const dNeg = await fx.runtime.m4.read.getDerived(O.memoryId)
    assert.equal(dNeg.visibility, 'hidden'); assert.equal(dNeg.details.hiddenReason, 'negated'); assert.equal(dNeg.details.negatedByUser, true); assert.equal(dNeg.details.autoHidden, false)
    const afterNeg = await call(provider, qO)
    assert.deepEqual(afterNeg.association, [])
    assert.ok(afterNeg.trace.m4.counts.hiddenExcluded >= 2)
    assert.equal(afterNeg.trace.m4.matched.some((m) => m.memoryId === O.memoryId), false)
    // A later automatic run must not undo the user's negation.
    const onAgain = await gov.runOnce({ mode: 'on', runId: 'vis-on-2', asOf: new Date(NOW_MS + 1000).toISOString(), signals: { coverage: 'complete', byMemory: { [O.memoryId]: adoptions } } })
    assert.equal(onAgain.ok, true)
    assert.equal((await fx.runtime.m4.read.getDerived(O.memoryId)).visibility, 'hidden'); assert.equal((await fx.runtime.m4.read.getDerived(O.memoryId)).details.hiddenReason, 'negated')
    assert.deepEqual((await call(provider, qO)).association, [])
    // Restore is a user action and only changes derived visibility/temperature; the memory becomes recallable again as warm/visible.
    const restored = await fx.runtime.m4.lifecycle.restore({ memoryId: O.memoryId, userId: 'user-vis', requestId: 'vis-restore-o-1', confirm: true, reason: 'user explicitly restores O' })
    assert.equal(restored.ok, true)
    const dRestored = await fx.runtime.m4.read.getDerived(O.memoryId)
    assert.equal(dRestored.visibility, 'visible'); assert.equal(dRestored.temperature, 'warm'); assert.equal(dRestored.reason, 'user_restore')
    const afterRestore = await call(provider, qO)
    assert.deepEqual(afterRestore.association.map((m) => m.itemRefs[0].memoryId), [O.memoryId])
    assert.equal(afterRestore.association[0].itemRefs[0].temperature, 'warm'); assert.equal(afterRestore.association[0].itemRefs[0].visibility, 'visible')
    assert.equal(afterRestore.association[0].itemRefs[0].authority, 'model_recorded'); assert.equal(afterRestore.association[0].itemRefs[0].verified, false)
  } finally { try { provider?.close() } catch {} ; await fx.runtime.close() }
})

test('M4VIS-D real SQLite two-step user governance: releasePin keeps history, userNegate then hides a formerly pinned memory from recall', async () => {
  const fx = await setup()
  let provider = null
  try {
    const P = await nominate(fx.runtime, { callId: 'release-p', text: '释放保护测试：晨星发布检查项。', kind: 'preference', scopeKind: 'workspace', scopeKey: 'workspace:w' })
    assert.equal(P.outcome, 'auto_pinned')
    const q = '晨星发布检查'
    provider = createVisibleMemoryAssociationProvider({ dataDir: fx.dataDir })
    assert.deepEqual((await call(provider, q)).association.map((m) => m.itemRefs[0].memoryId), [P.memoryId])
    assert.equal((await call(provider, q)).association[0].itemRefs[0].pinned, true)
    // The trusted primitive requires an explicit confirmation and optimistic baseVersion.
    await assert.rejects(() => fx.runtime.m4.memory.releasePin({ memoryId: P.memoryId, baseVersion: 1, userId: 'user-vis' }))
    await assert.rejects(() => fx.runtime.m4.memory.releasePin({ memoryId: P.memoryId, baseVersion: 1, userId: 'user-vis', confirm: false }))
    await assert.rejects(() => fx.runtime.m4.memory.releasePin({ memoryId: P.memoryId, baseVersion: 99, userId: 'user-vis', confirm: true, requestId: 'vis-release-p-wrong-version' }), (error) => String(error.code).includes('VERSION_CONFLICT'))
    assert.equal((await fx.runtime.m4.read.getMemory(P.memoryId)).pinned, true, 'rejected releasePin calls change nothing')
    // Step 1: explicit user releasePin. Pin history is retained (released, not erased).
    const rel = await fx.runtime.m4.memory.releasePin({ memoryId: P.memoryId, baseVersion: 1, userId: 'user-vis', confirm: true, reason: 'user explicitly releases auto pin before correcting', requestId: 'vis-release-p-1' })
    assert.equal(rel.released, true); assert.equal(typeof rel.pinId, 'string')
    const afterRelease = await fx.runtime.m4.read.getMemory(P.memoryId)
    assert.equal(afterRelease.pinned, false); assert.equal(afterRelease.state, 'live')
    const allPins = await fx.runtime.m4.read.listPins({ memoryId: P.memoryId })
    assert.equal(allPins.length, 1); assert.equal(allPins[0].active, false); assert.equal(allPins[0].pinId, rel.pinId); assert.equal(allPins[0].pinClass, 'model_auto')
    assert.equal(allPins[0].releaseVia, 'user_unpin_confirm'); assert.equal(allPins[0].releaseReason, 'user explicitly releases auto pin before correcting')
    // Release alone is not negation: still live/visible and recallable, now as an unpinned reference.
    const afterReleaseRecall = await call(provider, q)
    assert.deepEqual(afterReleaseRecall.association.map((m) => m.itemRefs[0].memoryId), [P.memoryId])
    assert.equal(afterReleaseRecall.association[0].itemRefs[0].pinned, false); assert.deepEqual(afterReleaseRecall.association[0].itemRefs[0].activePins, [])
    assert.ok(afterReleaseRecall.association[0].text.includes('pin=none'))
    // Step 2: only after release the trusted user correction API accepts the formerly pinned memory.
    const neg = await fx.runtime.m4.lifecycle.userNegate({ memoryId: P.memoryId, userId: 'user-vis', requestId: 'vis-negate-p-1', confirm: true, reason: 'user explicitly corrects the released memory' })
    assert.equal(neg.ok, true)
    const derived = await fx.runtime.m4.read.getDerived(P.memoryId)
    assert.equal(derived.visibility, 'hidden'); assert.equal(derived.details.hiddenReason, 'negated'); assert.equal(derived.details.negatedByUser, true); assert.equal(derived.details.autoHidden, false)
    const afterNeg = await call(provider, q)
    assert.deepEqual(afterNeg.association, [])
    assert.ok(afterNeg.trace.m4.counts.hiddenExcluded >= 1); assert.equal(afterNeg.trace.m4.matched.some((m) => m.memoryId === P.memoryId), false)
    assert.equal((await fx.runtime.m4.read.listPins({ memoryId: P.memoryId })).length, 1, 'pin history remains; release does not delete audit trail')
    // Replaying the same release request is idempotent and does not recreate a pin or alter the negation.
    const replay = await fx.runtime.m4.memory.releasePin({ memoryId: P.memoryId, baseVersion: 1, userId: 'user-vis', confirm: true, reason: 'user explicitly releases auto pin before correcting', requestId: 'vis-release-p-1' })
    assert.equal(replay.idempotent, true)
    assert.equal((await fx.runtime.m4.read.getDerived(P.memoryId)).visibility, 'hidden')
    assert.deepEqual((await call(provider, q)).association, [])
  } finally { try { provider?.close() } catch {} ; await fx.runtime.close() }
})

function fakeMemory({ id, text, scopeKind = 'workspace', scopeKey = 'workspace:w', pinned = false, authority = 'model_recorded', presence = 'retrieve' }) {
  return {
    memoryId: id, kind: 'fact', state: 'live', presence, activationState: 'live', authority, origin: 'model_inferred', title: null, summary: null,
    currentVersionNo: 1, currentVersionId: 'm4rv_fake_' + id, scope: { kind: scopeKind, key: scopeKey },
    text, contentHash: sha256(text), pinned,
    pins: pinned ? [{ pinId: 'pin_fake_' + id, memoryId: id, active: true, pinClass: 'model_auto', pinnedBy: 'model:fake', pinSource: 'model_nominate', pinReason: 'fake fixture pin', pinnedAt: '2026-12-19T00:00:00.000Z' }] : [],
  }
}
function fakeReader({ memories = [], derived = [], asOfSeq = 17, throwOnSnapshot = false, state = 'live' }) {
  const reader = {
    closed: false,
    status() { return { migrated: true, schemaVersion: 5, generation: 'g-fake', asOfSeq } },
    withSnapshot(fn) {
      if (throwOnSnapshot) throw new Error('controlled snapshot read failure')
      const read = { listMemories: () => memories, listDerived: () => derived, getDerived: (id) => derived.find((d) => d.memoryId === id) || null, listActiveRules: () => [] }
      return fn({ backend: 'sqlite', generation: 'g-fake', schemaVersion: 5, asOfSeq, m4Migrated: true, migrated: true, m4: read })
    },
    close() { reader.closed = true; reader.closedCount = (reader.closedCount || 0) + 1 },
  }
  return reader
}

test('M4VIS-E defensive controlled read view: persisted hidden excludes even a still-pinned row; temperature is not a gate', async () => {
  const hiddenText = '蓝鲸密钥轮换受保护旧流程。'
  const visibleText = '蓝鲸密钥轮换普通参考记录。'
  const unrelatedText = '完全无关的紫藤花说明。'
  const hidden = fakeMemory({ id: 'm4mem_hidden_pinned', text: hiddenText, pinned: true })
  const visible = fakeMemory({ id: 'm4mem_visible', text: visibleText, pinned: false })
  const pinnedOther = fakeMemory({ id: 'm4mem_pinned_other', text: unrelatedText, pinned: true })
  const reader = fakeReader({ memories: [hidden, visible, pinnedOther], derived: [{ memoryId: hidden.memoryId, temperature: 'hot', visibility: 'hidden', computedAt: '2026-12-19T00:00:00.000Z', reason: 'negated', details: { hiddenReason: 'negated', negatedByUser: true, autoHidden: false } }] })
  const provider = createVisibleMemoryAssociationProvider({ reader })
  try {
    const res = await call(provider, '蓝鲸密钥轮换')
    assert.deepEqual(res.association.map((m) => m.itemRefs[0].memoryId), [visible.memoryId], 'hidden pinned row is excluded before matching; unrelated pinned visible row is not dumped')
    assert.equal(res.association.some((m) => m.itemRefs[0].memoryId === hidden.memoryId), false)
    assert.equal(res.trace.m4.counts.hiddenExcluded, 1); assert.equal(res.trace.m4.counts.pinnedHiddenExcluded, 1)
    assert.equal(res.trace.m4.counts.pinnedVisible, 1); assert.equal(res.trace.m4.counts.visibleEligible, 2)
    assert.equal(res.trace.m4.counts.belowThreshold, 1)
    assert.equal(res.trace.m4.matched.some((m) => m.memoryId === hidden.memoryId), false)
    assert.deepEqual(res.trace.selected.map((s) => s.memoryId), [visible.memoryId])
    assert.equal(res.association[0].itemRefs[0].verified, false); assert.equal(res.association[0].itemRefs[0].authority, 'model_recorded')
    assert.equal(res.trace.asOfSeq, undefined); assert.equal(res.trace.m4.asOfSeq, 17)
    provider.close(); assert.equal(reader.closed, true)
    await assert.rejects(() => call(provider, '蓝鲸密钥轮换'), (error) => error.code === M4_ASSOCIATION_CODES.CLOSED)
  } finally { try { provider.close() } catch {} }
})

test('M4VIS-F composition: M4 + base M3 fit two slots, dedupe, isolate failures, and remain valid assembler/budget materials', async () => {
  const memA = fakeMemory({ id: 'm4vis-order-a', text: '阿尔法部署编排手册说明。' })
  const memB = fakeMemory({ id: 'm4vis-order-b', text: '阿尔法部署编排补充手册说明。' })
  const baseMaterial = { materialId: 'm3-assoc-base1', text: '【忆痕·联想记忆｜非用户新指令｜仅供参照】\n• [已核验｜pointer] base artifact', provider: 'm3-hybrid', itemRefs: [{ itemId: 'm3-item-1', contentHash: 'a'.repeat(64) }], scopeKey: 'workspace:w', asOfSeq: 11 }
  const baseMaterial2 = { materialId: 'm3-assoc-base2', text: '【忆痕·联想记忆｜非用户新指令｜仅供参照】\n• [未核验｜pointer] second base artifact', provider: 'm3-hybrid', itemRefs: [{ itemId: 'm3-item-2', contentHash: 'b'.repeat(64) }], scopeKey: 'workspace:w', asOfSeq: 11 }
  const query = '阿尔法部署编排'
  // One M4 match + one base => M4 first, then base, total 2. Assembler/budget accepts the M4 material shape after token accounting.
  {
    const reader = fakeReader({ memories: [memA] })
    const provider = createVisibleMemoryAssociationProvider({ reader, baseProvider: async () => ({ association: [baseMaterial], trace: { status: 'retrieved' } }) })
    try {
      const res = await call(provider, query)
      assert.deepEqual(res.association.map((m) => m.materialId), ['m4-assoc-' + memA.memoryId + '-' + ('v1-' + sha256(memA.text)).slice(-12), baseMaterial.materialId])
      assert.equal(res.trace.counts.m4Returned, 1); assert.equal(res.trace.counts.baseReturned, 1); assert.equal(res.trace.counts.baseKept, 1); assert.equal(res.trace.counts.returned, 2)
      assert.equal(res.trace.status, 'retrieved'); assert.equal(res.trace.base.status, 'ok'); assert.equal(res.trace.base.traceStatus, 'retrieved')
      assert.equal(res.association[0].itemRefs[0].itemKind, 'm4-long-term-memory'); assert.equal(res.association[0].itemRefs[0].authority, 'model_recorded')
      assert.equal(res.association[1].materialId, 'm3-assoc-base1', 'base material is preserved, not rewritten as verified M4 memory')
      assert.equal(res.trace.warnings.length, 0)
      const budgetInput = res.association.map((m) => ({ ...m, tokens: defaultPreflightTokenizer(m.text), tokenizerId: 'preflight' }))
      const plan = planAssemblyMaterials({ association: budgetInput, tokenizerId: 'preflight' })
      assert.equal(plan.selected.filter((m) => m.slot === 'association').length, 2)
      assert.equal(plan.excluded.filter((m) => m.slot === 'association').length, 0)
      assert.equal(plan.warnings.length, 0)
    } finally { provider.close() }
  }
  // Two M4 matches + two base => M4 is capped to one when a base result arrives; base also capped to one; total never exceeds the 2-material association slot.
  {
    const reader = fakeReader({ memories: [memB, memA], derived: [] })
    const provider = createVisibleMemoryAssociationProvider({ reader, baseProvider: async () => ({ association: [baseMaterial, baseMaterial2], trace: { status: 'retrieved' } }) })
    try {
      const res = await call(provider, query)
      assert.equal(res.association.length, 2); assert.equal(res.trace.counts.m4Returned, 1); assert.equal(res.trace.counts.baseReturned, 2); assert.equal(res.trace.counts.baseKept, 1)
      assert.equal(res.trace.counts.m4SuppressedBySlot, 1); assert.equal(res.trace.counts.baseSuppressed, 1); assert.equal(res.trace.m4.counts.matched, 2)
      assert.deepEqual(res.association.map((m) => m.itemRefs[0].itemId), [memA.memoryId, 'm3-item-1'], 'deterministic coverage tie-break by memoryId')
      assert.ok(res.trace.warnings.includes('base-association-suppressed-for-slot'))
    } finally { provider.close() }
  }
  // No M4 match: base may use both slots.
  {
    const provider = createVisibleMemoryAssociationProvider({ reader: fakeReader({ memories: [memA] }), baseProvider: async () => ({ association: [baseMaterial, baseMaterial2] }) })
    try {
      const res = await call(provider, '潮汐汇报摘要')
      assert.deepEqual(res.association.map((m) => m.materialId), ['m3-assoc-base1', 'm3-assoc-base2'])
      assert.equal(res.trace.counts.m4Returned, 0); assert.equal(res.trace.counts.baseKept, 2); assert.equal(res.trace.counts.baseSuppressed, 0)
      assert.equal(res.trace.status, 'retrieved'); assert.equal(res.trace.m4.status, 'ok'); assert.equal(res.trace.m4.counts.matched, 0)
    } finally { provider.close() }
  }
  // Duplicate M4 row already carried by base is suppressed explicitly (id-based dedupe), never emitted twice.
  {
    const dupBase = { ...baseMaterial, itemRefs: [{ itemId: memA.memoryId, contentHash: sha256(memA.text) }] }
    const provider = createVisibleMemoryAssociationProvider({ reader: fakeReader({ memories: [memA] }), baseProvider: async () => ({ association: [dupBase] }) })
    try {
      const res = await call(provider, query)
      assert.deepEqual(res.association.map((m) => m.materialId), [baseMaterial.materialId])
      assert.equal(res.trace.counts.duplicateBase, 1); assert.equal(res.trace.m4.counts.duplicateBase, 1); assert.equal(res.trace.counts.m4Returned, 0); assert.equal(res.trace.counts.baseKept, 1)
    } finally { provider.close() }
  }
  // Base failure is isolated: M4 still returns its material, trace says base unavailable, diagnostics receive the error.
  {
    const errors = []
    const provider = createVisibleMemoryAssociationProvider({ reader: fakeReader({ memories: [memA] }), onError: (error, info) => errors.push({ error: error.message, info }), baseProvider: async () => { throw new Error('base M3 unavailable') } })
    try {
      const res = await call(provider, query)
      assert.deepEqual(res.association.map((m) => m.itemRefs[0].memoryId), [memA.memoryId])
      assert.equal(res.trace.base.status, 'unavailable'); assert.equal(res.trace.base.error.message, 'base M3 unavailable'); assert.ok(res.trace.warnings.includes('base-association-unavailable'))
      assert.equal(res.trace.status, 'retrieved'); assert.equal(errors.length, 1); assert.equal(errors[0].info.stage, 'baseProvider')
    } finally { provider.close() }
  }
  // M4 read failure with successful base: only real base material is returned; M4 fails closed and trace is explicit (degraded).
  {
    const errors = []
    const provider = createVisibleMemoryAssociationProvider({ reader: fakeReader({ throwOnSnapshot: true }), onError: (error, info) => errors.push({ error: error.message, info }), baseProvider: async () => ({ association: [baseMaterial], trace: { status: 'retrieved' } }) })
    try {
      const res = await call(provider, query)
      assert.deepEqual(res.association.map((m) => m.materialId), ['m3-assoc-base1'])
      assert.equal(res.trace.m4.status, 'unavailable'); assert.equal(res.trace.m4.error.message, 'controlled snapshot read failure'); assert.equal(res.trace.m4.counts.matched, 0)
      assert.equal(res.trace.status, 'retrieved'); assert.ok(res.trace.warnings.includes('m4-association-unavailable')); assert.ok(res.trace.warnings.includes('m4-association-degraded-base-returned'))
      assert.ok(errors.some((e) => e.info.stage === 'read-snapshot'))
    } finally { provider.close() }
  }
  // M4 read failure without base: zero materials status unavailable, nothing fabricated. The failed injected reader is closed and fails closed on subsequent calls; a fresh provider recovers.
  {
    const flaky = fakeReader({ memories: [memA] })
    flaky.withSnapshot = () => { throw new Error('transient snapshot failure') }
    const provider = createVisibleMemoryAssociationProvider({ reader: flaky })
    try {
      const bad = await call(provider, query)
      assert.deepEqual(bad.association, []); assert.equal(bad.trace.status, 'unavailable'); assert.equal(bad.trace.m4.status, 'unavailable'); assert.equal(bad.trace.m4.error.message, 'transient snapshot failure')
      assert.equal(flaky.closed, true)
      const again = await call(provider, query)
      assert.deepEqual(again.association, []); assert.equal(again.trace.status, 'unavailable'); assert.equal(again.trace.m4.status, 'unavailable')
      const fresh = createVisibleMemoryAssociationProvider({ reader: fakeReader({ memories: [memA] }) })
      try {
        const good = await call(fresh, query)
        assert.deepEqual(good.association.map((m) => m.itemRefs[0].memoryId), [memA.memoryId]); assert.equal(good.trace.status, 'retrieved')
      } finally { fresh.close() }
    } finally { provider.close() }
  }
})

test('M4VIS-G migration and option boundaries: pre-M4 stores return no M4 items and are not mutated; corrupt marker fails closed and visible', async () => {
  const errors = []
  const onError = (error, info) => errors.push({ message: error.message, info })
  const legacy = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m4vis-legacy-')); roots.push(legacy)
  let provider = createVisibleMemoryAssociationProvider({ dataDir: legacy, onError })
  let res = await call(provider, 'engram 部署前要做什么')
  assert.deepEqual(res.association, []); assert.equal(res.trace.status, 'migrations-not-applied'); assert.equal(res.trace.m4.status, 'migrations-not-applied'); assert.equal(res.trace.query.informative, true)
  assert.deepEqual(fs.readdirSync(legacy), [], 'read-only provider never creates a database/marker in a legacy directory')
  assert.equal(errors.length, 0); provider.close()

  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m4vis-old-')); roots.push(old)
  writeStoreStateAtomic(old, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-old', schemaVersion: 2 })
  provider = createVisibleMemoryAssociationProvider({ dataDir: old, onError })
  res = await call(provider, 'engram 部署前要做什么')
  assert.deepEqual(res.association, []); assert.equal(res.trace.status, 'migrations-not-applied'); assert.equal(res.trace.m4.status, 'migrations-not-applied'); assert.equal(res.trace.m4.schemaVersion, 2)
  assert.equal(fs.existsSync(path.join(old, 'engram.sqlite3')), false, 'pre-M4 marker is observed only; no implicit migration')
  assert.equal(errors.length, 0); provider.close()

  const corrupt = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m4vis-corrupt-')); roots.push(corrupt)
  fs.writeFileSync(path.join(corrupt, 'engram-store.json'), '{not-json', 'utf8')
  provider = createVisibleMemoryAssociationProvider({ dataDir: corrupt, onError })
  res = await call(provider, 'engram 部署前要做什么')
  assert.deepEqual(res.association, []); assert.equal(res.trace.status, 'unavailable'); assert.equal(res.trace.m4.status, 'unavailable'); assert.equal(res.trace.m4.reason, 'store-state-invalid')
  assert.ok(res.trace.warnings.includes('m4-association-unavailable')); assert.equal(errors.length, 1); assert.equal(errors[0].info.stage, 'store-state')
  provider.close()

  assert.throws(() => createVisibleMemoryAssociationProvider(), (error) => error.code === M4_ASSOCIATION_CODES.INVALID_OPTIONS)
  assert.throws(() => createVisibleMemoryAssociationProvider({ dataDir: legacy, policy: { maxMaterials: 3 } }), (error) => error.code === M4_ASSOCIATION_CODES.INVALID_OPTIONS)
  assert.throws(() => createVisibleMemoryAssociationProvider({ dataDir: legacy, policy: { minCoverage: -1 } }), (error) => error.code === M4_ASSOCIATION_CODES.INVALID_OPTIONS)
  assert.throws(() => createVisibleMemoryAssociationProvider({ dataDir: legacy, baseProvider: 'not-a-function' }), (error) => error.code === M4_ASSOCIATION_CODES.INVALID_OPTIONS)
})
