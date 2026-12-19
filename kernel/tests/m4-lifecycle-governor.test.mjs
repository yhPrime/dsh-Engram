import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createLifecycleGovernor, normalizeLifecyclePolicy, lifecyclePolicyHash, normalizeLifecycleSnapshot,
  evaluateLifecycleSnapshot, DEFAULT_LIFECYCLE_POLICY, LIFECYCLE_POLICY_VERSION, LIFECYCLE_CODES,
  LifecycleError, hardErase, HARD_ERASE_CAPABILITY, normalizeMemoryText, sha256Text
} from '../m4/lifecycle-governor.js'

const NOW = Date.parse('2026-12-19T04:00:00.000Z')
const NOW_ISO = new Date(NOW).toISOString()
const clone = v => JSON.parse(JSON.stringify(v))
let seq = 0
function mem(memoryId, over = {}) {
  seq++
  return { memoryId, kind: 'preference', scopeKind: 'workspace', scopeKey: 'wsA', state: 'live', currentText: 'memory text ' + memoryId, authority: 'user', origin: 'user_manual', createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString(), updatedAt: NOW_ISO, currentVersionNo: 1, ...over }
}
function pin(memoryId, over = {}) { return { pinId: 'pin_' + memoryId + '_' + (++seq), memoryId, active: 1, pinClass: 'user', ...over } }
function setDerived(state, memoryId, { temperature = 'cold', visibility = 'visible', reason = null, details = {}, computedAt = NOW_ISO } = {}) {
  state.derived.set(memoryId, { memoryId, temperature, visibility, reason, computedAt, details: { hiddenReason: visibility === 'hidden' ? (reason || 'test_hidden') : null, autoHidden: false, ...details } })
}
function lmError(e, code) { assert.ok(e instanceof LifecycleError, 'expected LifecycleError, got ' + e); assert.equal(e.code, code); return true }
async function rejectsCode(promise, code) { await assert.rejects(promise, e => lmError(e, code)) }

function createFakeStore(seed = {}) {
  const state = { memories: clone(seed.memories || []), pins: clone(seed.pins || []), derived: new Map((seed.derived || []).map(d => [d.memoryId, clone(d)])), runs: new Map(), decisions: [], events: [], audits: [], calls: { snapshot: 0, applyRun: 0 }, counter: 0 }
  const activePinIds = () => new Set(state.pins.filter(p => p.active !== false && p.active !== 0).map(p => p.memoryId))
  const findMem = id => state.memories.find(m => m.memoryId === id)
  const nextAuditId = () => 'fake_audit_' + (++state.counter)
  const nextEventId = () => 'fake_event_' + (++state.counter)
  const pushAudit = (row) => { const out = { auditId: row.auditId || nextAuditId(), ...clone(row) }; state.audits.push(out); return out }
  const pushEvent = (row) => { const out = { eventId: row.eventId || nextEventId(), ...clone(row) }; state.events.push(out); return out }
  function ensureOrdinaryLive(m, id) {
    if (!m) throw Object.assign(new Error('memory not found: ' + id), { code: 'M4_NOT_FOUND' })
    if (m.kind === 'rule' || m.state !== 'live') throw Object.assign(new Error('not an ordinary live memory'), { code: 'M4_POLICY_REJECTED' })
  }
  const store = {
    async snapshot() {
      state.calls.snapshot++
      return { memories: clone(state.memories), activePins: state.pins.filter(p => p.active !== false && p.active !== 0).map(p => clone(p)), derived: [...state.derived.values()].map(clone), feedbackEvents: clone(state.audits.filter(a => a.action === 'memory.feedback.recorded')) }
    },
    async applyRun(payload) {
      state.calls.applyRun++
      const prev = state.runs.get(payload.runId)
      if (prev) {
        if (prev.payload.policyVersion !== payload.policyVersion || prev.payload.policyHash !== payload.policyHash || prev.payload.mode !== payload.mode) throw Object.assign(new Error('idempotency conflict'), { code: 'M4_IDEMPOTENCY_CONFLICT' })
        return { ok: true, runId: payload.runId, idempotent: true, previous: { report: clone(prev.payload.report) } }
      }
      const pinnedIds = activePinIds()
      const nonSkipApplied = payload.decisions.filter(d => d.applied === true && d.action !== 'skip')
      if (payload.mode === 'shadow' && nonSkipApplied.length) throw Object.assign(new Error('shadow may not apply'), { code: 'M4_POLICY_REJECTED' })
      for (const d of nonSkipApplied) {
        const m = findMem(d.memoryId)
        if (!m || m.kind === 'rule' || m.state !== 'live' || pinnedIds.has(d.memoryId)) throw Object.assign(new Error('cannot change rule/nonlive/pinned memory'), { code: 'M4_POLICY_REJECTED' })
        if (payload.mode === 'gray' && !(m.scopeKind === 'workspace' && Array.isArray(payload.scopes) && payload.scopes.includes(m.scopeKey))) throw Object.assign(new Error('gray scope violation'), { code: 'M4_POLICY_REJECTED' })
        if (!d.derived || !['hot', 'warm', 'cold'].includes(d.derived.temperature) || !['visible', 'hidden'].includes(d.derived.visibility)) throw Object.assign(new Error('invalid derived payload'), { code: 'M4_POLICY_REJECTED' })
      }
      for (const d of nonSkipApplied) state.derived.set(d.memoryId, { memoryId: d.memoryId, ...clone(d.derived) })
      for (const evt of payload.events || []) pushEvent(evt)
      for (const aud of payload.audits || []) pushAudit({ ...aud, ts: aud.at || payload.asOf || NOW_ISO })
      for (const d of payload.decisions) state.decisions.push({ runId: payload.runId, ...clone(d) })
      state.runs.set(payload.runId, { payload: clone(payload), report: clone(payload.report) })
      return { ok: true, runId: payload.runId, idempotent: false, appliedCount: nonSkipApplied.length }
    },
    async recordFeedback(payload) {
      const m = findMem(payload.memoryId)
      if (!m) throw Object.assign(new Error('memory not found'), { code: 'M4_NOT_FOUND' })
      const sig = clone(payload.signal)
      const audit = pushAudit({ action: 'memory.feedback.recorded', targetKind: 'm4_memory', targetId: payload.memoryId, actorKind: payload.actorKind, actorId: payload.actorId, requestId: payload.requestId, ts: sig.at, at: sig.at, detail: { signalId: sig.signalId, kind: sig.kind, at: sig.at, sourceRef: sig.sourceRef || null } })
      return { ok: true, auditId: audit.auditId, signal: sig }
    },
    async restore(p) {
      const m = findMem(p.memoryId); ensureOrdinaryLive(m, p.memoryId)
      if (activePinIds().has(p.memoryId)) throw Object.assign(new Error('pinned'), { code: 'M4_POLICY_REJECTED' })
      const prev = state.derived.get(p.memoryId) || { temperature: 'cold', visibility: 'visible', reason: null, details: {} }
      const details = { ...(prev.details || {}), hiddenReason: null, duplicateOf: null, autoHidden: false, lastRestoredAt: p.at, lastRestoredBy: 'user:' + p.userId, lastRestoreReason: p.reason }
      delete details.negatedByUser; delete details.negatedAt; delete details.negatedBySignalId
      state.derived.set(p.memoryId, { memoryId: p.memoryId, temperature: 'warm', visibility: 'visible', reason: 'user_restore', computedAt: p.at, details })
      pushEvent({ memoryId: p.memoryId, eventType: 'memory.restore', fromState: prev.visibility + ':' + prev.temperature, toState: 'visible:warm', actorKind: 'user', actorId: 'user:' + p.userId, reason: p.reason, requestId: p.requestId, details: { policy: 'user_explicit' }, createdAt: p.at })
      const audit = pushAudit({ action: 'memory.restore', targetKind: 'm4_memory', targetId: p.memoryId, actorKind: 'user', actorId: 'user:' + p.userId, at: p.at, requestId: p.requestId, detail: { policy: 'user_explicit' } })
      return { ok: true, memoryId: p.memoryId, restored: true, auditId: audit.auditId }
    },
    async userNegate(p) {
      const m = findMem(p.memoryId); ensureOrdinaryLive(m, p.memoryId)
      if (activePinIds().has(p.memoryId)) throw Object.assign(new Error('pinned'), { code: 'M4_POLICY_REJECTED' })
      if (p.expectedVersionNo !== undefined && m.currentVersionNo !== p.expectedVersionNo) throw Object.assign(new Error('version conflict'), { code: 'M4_VERSION_CONFLICT' })
      const prev = state.derived.get(p.memoryId) || { temperature: 'cold', visibility: 'visible', reason: null, details: {} }
      const details = { ...(prev.details || {}), hiddenReason: 'negated', duplicateOf: null, autoHidden: false, negatedByUser: true, negatedAt: p.at }
      state.derived.set(p.memoryId, { memoryId: p.memoryId, temperature: prev.temperature, visibility: 'hidden', reason: 'negated', computedAt: p.at, details })
      pushEvent({ memoryId: p.memoryId, eventType: 'memory.negated', fromState: prev.visibility + ':' + prev.temperature, toState: 'hidden:' + prev.temperature, actorKind: 'user', actorId: 'user:' + p.userId, reason: p.reason, requestId: p.requestId, details: { autoHidden: false }, createdAt: p.at })
      const audit = pushAudit({ action: 'memory.negate', targetKind: 'm4_memory', targetId: p.memoryId, actorKind: 'user', actorId: 'user:' + p.userId, at: p.at, requestId: p.requestId, detail: { autoHidden: false } })
      return { ok: true, memoryId: p.memoryId, negated: true, auditId: audit.auditId }
    },
    async rollback(p) {
      if (p.toMode !== 'shadow' && p.toMode !== 'off') throw new Error('bad rollback mode')
      const pinnedIds = activePinIds()
      const restored = []
      for (const d of [...state.derived.values()]) {
        const m = findMem(d.memoryId)
        if (!m || m.kind === 'rule' || m.state !== 'live' || pinnedIds.has(d.memoryId)) continue
        if (d.visibility !== 'hidden' || d.details.autoHidden !== true) continue
        state.derived.set(d.memoryId, { memoryId: d.memoryId, temperature: 'warm', visibility: 'visible', reason: 'rollback_' + p.toMode, computedAt: p.asOf, details: { ...d.details, hiddenReason: null, duplicateOf: null, autoHidden: false, lastRestoredAt: p.asOf, lastRestoredBy: 'rollback:' + p.actorId, policyVersion: p.policyVersion } })
        pushEvent({ memoryId: d.memoryId, eventType: 'memory.restore', fromState: d.visibility + ':' + d.temperature, toState: 'visible:warm', actorKind: p.actorKind, actorId: p.actorId, reason: p.reason, requestId: p.requestId, details: { policy: 'rollback:' + p.toMode, policyVersion: p.policyVersion }, createdAt: p.asOf })
        pushAudit({ action: 'memory.restore', targetKind: 'm4_memory', targetId: d.memoryId, actorKind: p.actorKind, actorId: p.actorId, at: p.asOf, requestId: p.requestId, detail: { policy: 'rollback:' + p.toMode, policyVersion: p.policyVersion } })
        state.decisions.push({ runId: p.runId, memoryId: d.memoryId, criterion: 'rollback', action: 'restore', applied: true, skipReason: null, reason: p.reason, policyVersion: p.policyVersion })
        restored.push(d.memoryId)
      }
      state.runs.set(p.runId, { rollback: true, payload: clone(p), restored })
      return { ok: true, runId: p.runId, toMode: p.toMode, restoredCount: restored.length, restoredIds: restored }
    }
  }
  return { store, state, activePinIds }
}
function governor(store, over = {}) { return createLifecycleGovernor({ store, clock: () => NOW, actorId: 'test-governor', ...over }) }
function sig(signalId, kind, extra = {}) { return { signalId, kind, at: NOW_ISO, actorKind: 'user', ...extra } }
function complete(byMemory = {}) { return { coverage: 'complete', byMemory, source: 'test-explicit-complete' } }

test('lifecycle policy is versioned, tunable only with a new version, and snapshot normalization rejects bad shapes', () => {
  const p = normalizeLifecyclePolicy({})
  assert.deepEqual(p, DEFAULT_LIFECYCLE_POLICY)
  assert.equal(p.version, LIFECYCLE_POLICY_VERSION)
  assert.equal(p.calibrated, false)
  assert.equal(lifecyclePolicyHash(p), lifecyclePolicyHash(DEFAULT_LIFECYCLE_POLICY))
  assert.match(lifecyclePolicyHash(p), /^[0-9a-f]{64}$/)
  const tuned = normalizeLifecyclePolicy({ version: 'test-life-v2', calibrated: true, criteria: { lowHeat: false }, lowHeat: { archiveBand: 'warm', autoRestoreOnReengagement: true }, duplicate: { sameKind: false }, expiry: { metadataKeys: ['validTo', 'expires_at'] }, heat: { version: 'test-heat-v2', halfLifeMs: 1000 } })
  assert.equal(tuned.version, 'test-life-v2'); assert.equal(tuned.calibrated, true)
  assert.equal(tuned.criteria.lowHeat, false); assert.equal(tuned.lowHeat.archiveBand, 'warm'); assert.equal(tuned.heat.version, 'test-heat-v2')
  assert.notEqual(lifecyclePolicyHash(tuned), lifecyclePolicyHash(p))
  assert.throws(() => normalizeLifecyclePolicy({ criteria: { lowHeat: false } }), e => lmError(e, LIFECYCLE_CODES.INVALID_POLICY))
  assert.throws(() => normalizeLifecyclePolicy({ heat: { halfLifeMs: 1 } }), e => lmError(e, LIFECYCLE_CODES.INVALID_POLICY))
  for (const bad of [null, [], 'x', { extra: 1 }, { schemaVersion: 2 }, { version: '' }, { version: '   ' }, { calibrated: 'yes' }, { criteria: null }, { criteria: { bogus: true } }, { criteria: { negation: 1 } }, { lowHeat: { archiveBand: 'hot' } }, { lowHeat: { requireCompleteSignalCoverage: 'true' } }, { duplicate: { normalization: 'other' } }, { expiry: { metadataKeys: [] } }, { expiry: { metadataKeys: ['bad key'] } }, { expiry: { metadataKeys: ['a', 'a'] } }, { heat: { saturation: 0 } }]) {
    assert.throws(() => normalizeLifecyclePolicy(bad), e => lmError(e, LIFECYCLE_CODES.INVALID_POLICY))
  }
  const mk = (id, extra = {}) => ({ memoryId: id, kind: 'preference', scopeKind: 'workspace', scopeKey: 'wsA', currentText: ' text ' + id + ' ', ...extra })
  const snap = normalizeLifecycleSnapshot({ memories: [mk('m1'), mk('m2', { currentText: 'other', text: 'ignored fallback', metadata_json: '{"valid_to":"2026-01-01T00:00:00.000Z"}' })], activePins: [{ memoryId: 'm1', active: 1 }, { memoryId: 'm2', active: 0 }], derived: [{ memoryId: 'm1', temperature: 'warm', visibility: 'visible', details_json: '{"x":1}' }] })
  assert.equal(snap.memories.get('m1').normalizedTextHash, sha256Text(normalizeMemoryText(' text m1 ')))
  assert.equal(snap.memories.get('m2').normalizedTextHash, sha256Text(normalizeMemoryText('other')))
  assert.deepEqual([...snap.activePins], ['m1'])
  assert.equal(snap.derived.get('m1').temperature, 'warm')
  assert.deepEqual(snap.derived.get('m1').details, { x: 1 })
  assert.equal(snap.memories.get('m2').metadata.valid_to, '2026-01-01T00:00:00.000Z')
  for (const bad of [null, [], {}, { memories: {} }, { memories: [{ kind: 'preference', scopeKind: 'workspace', scopeKey: 'wsA' }] }, { memories: [mk('a'), mk('a')] }, { memories: [mk('a')], activePins: [{ active: 1 }] }, { memories: [mk('a')], derived: [{ memoryId: 'a', temperature: 'boiling' }] }, { memories: [mk('a')], derived: [{ memoryId: 'a', details_json: 'bad' }] }]) {
    assert.throws(() => normalizeLifecycleSnapshot(bad), e => lmError(e, LIFECYCLE_CODES.INVALID_STORE))
  }
  const n = normalizeMemoryText('  ＡＢＣ\t\n记忆  ')
  assert.equal(n, 'abc 记忆')
})

test('off is a true no-op and dead legacy forgetting config is never consumed', async () => {
  const { store, state } = createFakeStore({ memories: [mem('a')] })
  const gov = governor(store, { getConfig: async () => ({ forgetting: 'on', m4ForgettingGrayScopes: ['wsA'] }) })
  const out = await gov.runOnce({})
  assert.equal(out.skipped, true); assert.equal(out.reason, 'mode_off'); assert.equal(out.effectiveMode, 'off')
  assert.equal(out.decisions.length, 0); assert.equal(out.events.length, 0)
  assert.equal(state.calls.snapshot, 0); assert.equal(state.calls.applyRun, 0); assert.equal(state.runs.size, 0); assert.equal(state.derived.size, 0)
  await rejectsCode(gov.runOnce({ mode: 'forget' }), LIFECYCLE_CODES.INVALID_INPUT)
  const govOn = governor(store, { getConfig: () => ({ m4ForgettingMode: 'on' }) })
  const outOn = await govOn.runOnce({ signals: complete({}) })
  assert.equal(outOn.effectiveMode, 'on'); assert.equal(state.calls.applyRun, 1)
})

test('shadow mode records proposals and immutable decisions only; it never changes derived visibility, temperature or pins', async () => {
  seq = 0
  const memories = [mem('hot', { currentText: 'hot memory' }), mem('cold', { currentText: 'cold memory' }), mem('pinned', { currentText: 'PRIVATE-PINNED-BODY-7f3a' }), mem('rule1', { kind: 'rule', currentText: 'rule memory' }), mem('old', { state: 'superseded', currentText: 'superseded memory' })]
  const pins = [pin('pinned')]
  const { store, state } = createFakeStore({ memories, pins })
  setDerived(state, 'hot', { temperature: 'warm', visibility: 'visible' })
  const beforeMem = clone(state.memories); const beforePins = clone(state.pins); const beforeDerived = clone([...state.derived.values()])
  const gov = governor(store)
  const signals = complete({ hot: [sig('h1', 'use'), sig('h2', 'use'), sig('h3', 'use'), sig('h4', 'use')], cold: [] })
  const out = await gov.runOnce({ mode: 'shadow', runId: 'run-shadow-1', asOf: NOW_ISO, signals })
  assert.equal(out.effectiveMode, 'shadow'); assert.equal(out.shadow, true); assert.equal(out.persisted, true); assert.equal(out.idempotent, false)
  assert.equal(out.counts.applied, 0); assert.ok(out.counts.proposals >= 2); assert.equal(out.counts.shadowSuppressed, out.counts.proposals); assert.equal(out.counts.pinnedSkipped, 1)
  const coldDecision = out.decisions.find(d => d.memoryId === 'cold' && d.action === 'hide')
  assert.equal(coldDecision.criterion, 'low_heat'); assert.equal(coldDecision.applied, false); assert.equal(coldDecision.skipReason, 'shadow_mode')
  const hotDecision = out.decisions.find(d => d.memoryId === 'hot' && d.action === 'temperature')
  assert.equal(hotDecision.applied, false); assert.equal(hotDecision.skipReason, 'shadow_mode'); assert.equal(hotDecision.derived.temperature, 'hot')
  const pinDecision = out.decisions.find(d => d.memoryId === 'pinned' && d.skipReason === 'pin_immune_skip')
  assert.equal(pinDecision.action, 'hide'); assert.equal(pinDecision.criterion, 'low_heat'); assert.equal(pinDecision.applied, false)
  assert.equal(out.decisions.some(d => d.memoryId === 'rule1' || d.memoryId === 'old'), false)
  assert.deepEqual(clone(state.memories), beforeMem); assert.deepEqual(clone(state.pins), beforePins); assert.deepEqual(clone([...state.derived.values()]), beforeDerived)
  assert.equal(state.runs.size, 1); assert.equal(state.runs.get('run-shadow-1').payload.mode, 'shadow')
  assert.equal(state.decisions.length, out.decisions.length); assert.ok(state.decisions.every(d => d.runId === 'run-shadow-1'))
  assert.equal(state.audits.filter(a => a.action === 'memory.archive').length, 0)
  assert.equal(state.audits.filter(a => a.action === 'memory.temperature').length, 0)
  assert.equal(state.events.filter(e => e.eventType === 'pin.skip_immune').length, 1)
  assert.equal(state.audits.filter(a => a.action === 'memory.lifecycle.run').length, 1)
  const dump = JSON.stringify(state.runs.get('run-shadow-1').payload)
  assert.equal(dump.includes('hot memory'), false); assert.equal(dump.includes('PRIVATE-PINNED-BODY-7f3a'), false)
  const again = await gov.runOnce({ mode: 'shadow', runId: 'run-shadow-1', asOf: NOW_ISO, signals })
  assert.equal(again.idempotent, true); assert.equal(again.replayed, true); assert.equal(state.calls.applyRun, 2); assert.equal(state.runs.size, 1); assert.equal(state.events.filter(e => e.eventType === 'pin.skip_immune').length, 1)
})

test('on mode archives cold ordinary memory, warms/hots by heat, and leaves pinned/rule/superseded rows untouched', async () => {
  seq = 0
  const memories = [mem('hot', { currentText: 'hot secret text' }), mem('warm', { currentText: 'warm secret text' }), mem('cold', { currentText: 'cold secret text' }), mem('pinned', { currentText: 'pinned secret text' }), mem('rule1', { kind: 'rule', currentText: 'rule secret text' }), mem('old', { state: 'superseded', currentText: 'old secret text' })]
  const pins = [pin('pinned')]
  const { store, state } = createFakeStore({ memories, pins })
  const beforeMem = clone(state.memories); const beforePins = clone(state.pins)
  const gov = governor(store)
  const signals = complete({ hot: [sig('u1', 'adoption'), sig('u2', 'adoption'), sig('u3', 'adoption')], warm: [sig('u4', 'use')], cold: [], pinned: [] })
  const out = await gov.runOnce({ mode: 'on', runId: 'run-on-1', asOf: NOW_ISO, signals })
  assert.equal(out.effectiveMode, 'on'); assert.equal(out.persisted, true); assert.equal(out.idempotent, false)
  assert.equal(out.counts.applied, 3); assert.equal(out.counts.temperatureChanged, 2); assert.equal(out.counts.hidden, 1); assert.equal(out.counts.pinnedSkipped, 1)
  assert.equal(state.derived.get('hot').temperature, 'hot'); assert.equal(state.derived.get('hot').visibility, 'visible'); assert.equal(state.derived.get('hot').details.heatScore, 0.705882353)
  assert.equal(state.derived.get('warm').temperature, 'warm'); assert.equal(state.derived.get('warm').visibility, 'visible'); assert.equal(state.derived.get('warm').details.heatScore, 0.285714286)
  assert.equal(state.derived.get('cold').temperature, 'cold'); assert.equal(state.derived.get('cold').visibility, 'hidden'); assert.equal(state.derived.get('cold').details.hiddenReason, 'low_heat_archived'); assert.equal(state.derived.get('cold').details.autoHidden, true); assert.equal(state.derived.get('cold').reason, 'low_heat_archived')
  assert.equal(state.derived.has('pinned'), false); assert.equal(state.derived.has('rule1'), false); assert.equal(state.derived.has('old'), false)
  assert.equal(state.derived.get('hot').details.policyVersion, LIFECYCLE_POLICY_VERSION)
  assert.deepEqual(clone(state.memories), beforeMem); assert.deepEqual(clone(state.pins), beforePins)
  for (const v of state.derived.values()) assert.equal(v.details.policyVersion, LIFECYCLE_POLICY_VERSION)
  assert.equal(state.events.filter(e => e.eventType === 'memory.temperature_changed').length, 2)
  assert.equal(state.events.filter(e => e.eventType === 'memory.hidden').length, 1)
  assert.equal(state.events.filter(e => e.eventType === 'pin.skip_immune').length, 1)
  const archiveAudits = state.audits.filter(a => a.action === 'memory.archive')
  assert.equal(archiveAudits.length, 1); assert.equal(archiveAudits[0].targetId, 'cold'); assert.equal(archiveAudits[0].detail.hiddenReason, 'low_heat_archived')
  const allAudits = JSON.stringify(state.audits) + JSON.stringify(state.events) + JSON.stringify(state.decisions) + JSON.stringify(state.runs.get('run-on-1').payload)
  assert.equal(allAudits.includes('secret text'), false)
  const second = await gov.runOnce({ mode: 'on', runId: 'run-on-2', asOf: NOW_ISO, signals })
  assert.equal(second.idempotent, false)
  assert.equal(second.decisions.some(d => d.memoryId === 'hot' || d.memoryId === 'warm'), false)
  assert.equal(second.decisions.some(d => d.memoryId === 'cold' && d.action === 'hide'), false)
  assert.equal(second.counts.applied, 0)
  assert.equal(state.events.filter(e => e.eventType === 'memory.temperature_changed').length, 2)
  // Changing policy parameters under the same runId must not merge with the prior run.
  const gov2 = governor(store, { policy: { version: 'test-on-v2', calibrated: true } })
  await assert.rejects(gov2.runOnce({ mode: 'on', runId: 'run-on-1', asOf: NOW_ISO, signals }), e => e.code === 'M4_IDEMPOTENCY_CONFLICT')
  // Changing mode for the same runId is also a conflict.
  await assert.rejects(gov.runOnce({ mode: 'shadow', runId: 'run-on-1', asOf: NOW_ISO, signals }), e => e.code === 'M4_IDEMPOTENCY_CONFLICT')
})

test('gray mode applies only to whitelisted workspace scopes; empty gray whitelist is shadow; user scope is never gray-applied', async () => {
  seq = 0
  const memories = [mem('inScope', { scopeKind: 'workspace', scopeKey: 'wsA', currentText: 'in scope' }), mem('outScope', { scopeKind: 'workspace', scopeKey: 'wsB', currentText: 'out scope' }), mem('userScope', { scopeKind: 'user', scopeKey: 'user', currentText: 'user scope' }), mem('projectScope', { scopeKind: 'project', scopeKey: 'wsA', currentText: 'project scope' })]
  const { store, state } = createFakeStore({ memories })
  const gov = governor(store)
  const signals = complete({})
  const out = await gov.runOnce({ mode: 'gray', scopes: [' wsA ', 'wsA'], runId: 'run-gray-1', asOf: NOW_ISO, signals })
  assert.equal(out.effectiveMode, 'gray'); assert.equal(out.shadow, false); assert.deepEqual(out.scopes, ['wsA'])
  assert.equal(out.counts.applied, 1); assert.equal(out.counts.grayScopeSkipped, 3); assert.equal(out.counts.shadowSuppressed, 0)
  assert.equal(state.derived.get('inScope').visibility, 'hidden'); assert.equal(state.derived.has('outScope'), false); assert.equal(state.derived.has('userScope'), false); assert.equal(state.derived.has('projectScope'), false)
  for (const id of ['outScope', 'userScope', 'projectScope']) { const d = out.decisions.find(x => x.memoryId === id && x.action === 'hide'); assert.equal(d.applied, false); assert.equal(d.skipReason, 'gray_scope_not_whitelisted') }
  const empty = await gov.runOnce({ mode: 'gray', scopes: [], runId: 'run-gray-empty', asOf: NOW_ISO, signals })
  assert.equal(empty.mode, 'gray'); assert.equal(empty.effectiveMode, 'shadow'); assert.equal(empty.shadow, true); assert.ok(empty.warnings.includes('gray_scope_empty_effective_shadow'))
  assert.equal(empty.counts.applied, 0); assert.equal(state.derived.size, 1)
  const configGov = governor(store, { getConfig: () => ({ m4ForgettingMode: 'gray', m4ForgettingGrayScopes: ['wsB'] }) })
  const fromConfig = await configGov.runOnce({ signals, asOf: NOW_ISO })
  assert.equal(fromConfig.effectiveMode, 'gray'); assert.equal(state.derived.get('outScope').visibility, 'hidden'); assert.equal(state.derived.has('userScope'), false)
  // Even an explicitly injected workspace-like key cannot make a user-scope row gray-eligible.
  const configGovUser = governor(store, { getConfig: () => ({ mode: 'gray', scopes: ['user'] }) })
  const r = await configGovUser.runOnce({ signals, asOf: NOW_ISO })
  assert.equal(r.decisions.find(d => d.memoryId === 'userScope' && d.action === 'hide').skipReason, 'gray_scope_not_whitelisted')
})

test('incomplete feedback coverage is conservative: no low-heat cooling/hiding; explicit user correction still negates; model feedback is nomination only', async () => {
  seq = 0
  const memories = [mem('a'), mem('b'), mem('c'), mem('d')]
  const { store, state } = createFakeStore({ memories })
  setDerived(state, 'd', { visibility: 'hidden', reason: 'low_heat_archived', temperature: 'cold', details: { hiddenReason: 'low_heat_archived', autoHidden: true } })
  const gov = governor(store)
  await gov.recordUserFeedback({ memoryId: 'a', userId: 'u1', kind: 'use', sourceRef: 'turn:1' })
  await gov.recordUserFeedback({ memoryId: 'b', userId: 'u1', kind: 'correction', sourceRef: 'turn:2' })
  const deny = await gov.recordModelFeedback({ memoryId: 'c', kind: 'incorrect', sourceRef: 'model-note' })
  assert.equal(deny.signal.actorKind, 'model'); assert.match(deny.signal.signalId, /^m4sig_/)
  assert.equal(state.derived.has('a'), false); assert.equal(state.derived.has('b'), false); assert.equal(state.derived.has('c'), false)
  const out = await gov.runOnce({ mode: 'on', runId: 'run-partial-1', asOf: NOW_ISO })
  assert.equal(out.coverage.mode, 'partial'); assert.equal(out.coverage.source, 'store-snapshot-feedback-events'); assert.equal(out.coverage.heatEvidenceUsable, false)
  assert.ok(out.warnings.some(w => /low_heat evidence is not complete/.test(w)))
  assert.equal(out.decisions.some(d => d.memoryId === 'a'), false)
  assert.equal(out.decisions.some(d => d.memoryId === 'd'), false)
  const neg = out.decisions.find(d => d.memoryId === 'b' && d.action === 'hide')
  assert.equal(neg.criterion, 'negation'); assert.equal(neg.applied, true); assert.equal(state.derived.get('b').visibility, 'hidden'); assert.equal(state.derived.get('b').details.hiddenReason, 'negated'); assert.equal(state.derived.get('b').details.autoHidden, false); assert.equal(state.derived.get('b').details.negatedByUser, true); assert.equal(state.derived.get('b').details.heatScore, undefined)
  const suspect = out.decisions.find(d => d.memoryId === 'c')
  assert.equal(suspect.action, 'skip'); assert.equal(suspect.criterion, 'negation'); assert.equal(suspect.skipReason, 'suspected_negation_requires_user_confirmation'); assert.equal(suspect.applied, false)
  assert.equal(state.derived.has('c'), false)
  assert.equal(state.derived.get('d').visibility, 'hidden')
  assert.equal(state.pins.length, 0)
})

test('explicit policy may consume partial feedback evidence, but never calls it complete', async () => {
  seq = 0
  const { store, state } = createFakeStore({ memories: [mem('liked'), mem('corrected')] })
  const gov = governor(store, { policy: { version: 'test-partial-v2', lowHeat: { requireCompleteSignalCoverage: false } } })
  await gov.recordUserFeedback({ memoryId: 'liked', userId: 'u1', kind: 'adoption' })
  await gov.recordUserFeedback({ memoryId: 'corrected', userId: 'u1', kind: 'disputed' })
  const out = await gov.runOnce({ mode: 'on', asOf: NOW_ISO })
  assert.equal(out.coverage.mode, 'partial'); assert.equal(out.coverage.heatEvidenceUsable, true)
  assert.equal(out.calibrated, false)
  assert.equal(state.derived.get('liked').temperature, 'warm')
  const d = out.decisions.find(x => x.memoryId === 'corrected' && x.action === 'hide')
  assert.equal(d.criterion, 'negation'); assert.equal(d.applied, true); assert.equal(d.before.temperature, 'cold'); assert.equal(d.derived.temperature, 'cold')
  assert.equal(d.derived.details.heatScore, 0)
  assert.ok(out.warnings.some(w => /Trusted retrieval\/adoption instrumentation is absent/.test(w)))
})

test('pinned memories are immune on an independent axis: no cooling, expiry, negation or duplicate hiding releases pins', async () => {
  seq = 0
  const memories = [mem('p1', { currentText: 'Equivalent  Text' }), mem('p2', { currentText: 'equivalent text' }), mem('exp', { currentText: 'Pinned expiry text', metadata: { valid_to: '2020-01-01T00:00:00.000Z' } }), mem('neg', { currentText: 'pinned explicitly negated' }), mem('mod', { currentText: 'pinned model feedback' }), mem('ord', { currentText: 'equivalent text', createdAt: '2026-02-01T00:00:00.000Z' })]
  const pins = [pin('p1'), pin('p2'), pin('exp'), pin('neg'), pin('mod')]
  const { store, state } = createFakeStore({ memories, pins })
  setDerived(state, 'p1', { temperature: 'cold', visibility: 'visible', details: { pinMarker: 'keep', hiddenReason: null, autoHidden: false } })
  const beforePins = clone(state.pins); const beforeMem = clone(state.memories)
  const gov = governor(store)
  const out = await gov.runOnce({ mode: 'on', runId: 'run-pinned-1', asOf: NOW_ISO, signals: complete({ p1: [], p2: [], exp: [], neg: [{ ...sig('n1', 'correction') }], mod: [sig('m1', 'incorrect', { actorKind: 'model' })] }) })
  for (const id of ['p1', 'p2', 'exp', 'neg', 'mod']) { const m = state.memories.find(x => x.memoryId === id); assert.equal(m.state, 'live'); assert.ok(state.pins.some(p => p.memoryId === id && p.active === 1)) }
  assert.equal(state.derived.get('p1').temperature, 'cold'); assert.equal(state.derived.get('p1').visibility, 'visible')
  assert.deepEqual(state.derived.get('p1').details, { hiddenReason: null, autoHidden: false, pinMarker: 'keep' })
  assert.equal(state.derived.has('p2'), false); assert.equal(state.derived.has('exp'), false); assert.equal(state.derived.has('neg'), false); assert.equal(state.derived.has('mod'), false)
  // p1 is the pinned canonical; ordinary duplicate is hidden and points at the pinned record.
  const ord = out.decisions.find(d => d.memoryId === 'ord' && d.action === 'hide')
  assert.equal(ord.criterion, 'duplicate'); assert.equal(ord.derived.details.duplicateOf, 'p1'); assert.equal(ord.applied, true); assert.equal(state.derived.get('ord').visibility, 'hidden')
  // p2 is a pinned non-canonical duplicate: skip immune, never merged.
  assert.ok(out.decisions.some(d => d.memoryId === 'p2' && d.criterion === 'duplicate' && d.skipReason === 'pin_immune_skip'))
  assert.ok(out.decisions.some(d => d.memoryId === 'p1' && d.criterion === 'low_heat' && d.skipReason === 'pin_immune_skip'))
  assert.ok(out.decisions.some(d => d.memoryId === 'exp' && d.criterion === 'expiry' && d.skipReason === 'pin_immune_skip'))
  assert.ok(out.decisions.some(d => d.memoryId === 'neg' && d.criterion === 'negation' && d.skipReason === 'pin_immune_skip'))
  assert.ok(out.decisions.some(d => d.memoryId === 'mod' && d.skipReason === 'suspected_negation_requires_user_confirmation' && d.action === 'skip'))
  assert.equal(out.counts.pinnedSkipped, 5)
  assert.equal(out.counts.applied, 1); assert.equal(state.derived.size, 2)
  assert.deepEqual(clone(state.pins), beforePins); assert.deepEqual(clone(state.memories), beforeMem)
  assert.ok(state.audits.some(a => a.action === 'memory.pin.skip_immune'))
  assert.ok(state.events.some(e => e.eventType === 'pin.skip_immune'))
})

test('duplicate detection uses normalized equivalence, same scope/kind and authority ordering; hidden rows are not candidates', async () => {
  seq = 0
  const memories = [
    mem('modelOlder', { currentText: ' ＡＢＣ\t记忆 ', authority: 'model_recorded', origin: 'model_inferred', createdAt: '2026-01-01T00:00:00.000Z' }),
    mem('userLater', { currentText: 'abc 记忆', authority: 'user', origin: 'user_manual', createdAt: '2026-02-01T00:00:00.000Z' }),
    mem('otherKind', { currentText: 'ABC 记忆', kind: 'fact', createdAt: '2025-01-01T00:00:00.000Z' }),
    mem('otherScope', { currentText: 'abc 记忆', scopeKind: 'project', createdAt: '2025-01-01T00:00:00.000Z' }),
    mem('thirdUser', { currentText: 'ABC\n记忆', authority: 'user', createdAt: '2026-03-01T00:00:00.000Z' })
  ]
  const { store, state } = createFakeStore({ memories })
  setDerived(state, 'thirdUser', { visibility: 'hidden', reason: 'negated', temperature: 'cold', details: { hiddenReason: 'negated', autoHidden: false } })
  // Keep an explicit derived row for the canonical memory: one modest use signal holds it at warm.
  setDerived(state, 'userLater', { visibility: 'visible', reason: 'heat_policy', temperature: 'warm' })
  const gov = governor(store, { policy: { version: 'test-dup-v2', criteria: { lowHeat: false }, duplicate: { sameKind: true } } })
  const out = await gov.runOnce({ mode: 'on', runId: 'run-dup-1', asOf: NOW_ISO, signals: complete({ userLater: [sig('dup-use-1', 'use')] }) })
  assert.equal(out.counts.applied, 1)
  // userLater is the public-authority canonical over older model_recorded.
  assert.equal(state.derived.get('userLater').visibility, 'visible')
  const modelHit = out.decisions.find(d => d.memoryId === 'modelOlder' && d.action === 'hide')
  assert.equal(modelHit.criterion, 'duplicate'); assert.equal(modelHit.derived.visibility, 'hidden'); assert.equal(modelHit.derived.details.hiddenReason, 'duplicate'); assert.equal(modelHit.derived.details.duplicateOf, 'userLater'); assert.equal(modelHit.derived.details.autoHidden, true)
  assert.equal(state.derived.get('modelOlder').visibility, 'hidden'); assert.equal(state.derived.get('modelOlder').details.duplicateOf, 'userLater')
  // A hidden (user-negated) candidate is not forced into the visible duplicate role; no auto restore occurs.
  assert.equal(state.derived.get('thirdUser').visibility, 'hidden'); assert.equal(state.derived.get('thirdUser').details.hiddenReason, 'negated')
  assert.equal(out.decisions.some(d => d.memoryId === 'thirdUser'), false)
  // otherKind is visible and no longer duplicate-eligible; because lowHeat is disabled its missing derived row is untouched.
  assert.equal(state.derived.get('otherKind'), undefined)
  assert.equal(state.derived.get('otherScope'), undefined)
  assert.equal(out.decisions.some(d => d.memoryId === 'otherKind' || d.memoryId === 'otherScope'), false)
})

test('expiry acts only on explicit validity metadata; missing/invalid/future deadlines are not guessed; pinned never expires', async () => {
  seq = 0
  const pastIso = '2020-01-01T00:00:00.000Z'
  const memories = [
    mem('expIso', { metadata: { valid_to: pastIso } }), mem('expEpoch', { metadata: { valid_to: Date.parse('2021-06-01T00:00:00.000Z') } }),
    mem('future', { metadata: { valid_to: '2030-01-01T00:00:00.000Z' } }), mem('missing', {}), mem('nullValue', { metadata: { valid_to: null } }),
    mem('invalid', { metadata: { valid_to: 'tomorrow-ish' } }), mem('boolValue', { metadata: { valid_to: true } }), mem('pinnedExp', { metadata: { valid_to: pastIso } }),
    mem('customKey', { metadata: { expires_at: pastIso } }), mem('alreadyExpired', { metadata: { valid_to: pastIso } })
  ]
  const pins = [pin('pinnedExp')]
  const { store, state } = createFakeStore({ memories, pins })
  setDerived(state, 'alreadyExpired', { visibility: 'hidden', reason: 'expired', temperature: 'cold', details: { hiddenReason: 'expired', autoHidden: true } })
  const gov = governor(store, { policy: { version: 'test-expiry-v2', criteria: { lowHeat: false } } })
  const out = await gov.runOnce({ mode: 'on', runId: 'run-expiry-1', asOf: NOW_ISO, signals: complete({}) })
  assert.equal(out.counts.applied, 2)
  for (const id of ['expIso', 'expEpoch']) { const d = out.decisions.find(x => x.memoryId === id && x.action === 'hide'); assert.equal(d.criterion, 'expiry'); assert.equal(d.applied, true); assert.equal(state.derived.get(id).visibility, 'hidden'); assert.equal(state.derived.get(id).details.hiddenReason, 'expired'); assert.equal(state.derived.get(id).details.autoHidden, true) }
  assert.equal(state.derived.get('expIso').details.validToKey, 'valid_to'); assert.equal(state.derived.get('expIso').details.validTo, pastIso)
  for (const id of ['future', 'missing', 'nullValue']) { assert.equal(state.derived.has(id), false); assert.equal(out.decisions.some(d => d.memoryId === id), false) }
  for (const id of ['invalid', 'boolValue']) { const d = out.decisions.find(x => x.memoryId === id); assert.equal(d.action, 'skip'); assert.equal(d.criterion, 'expiry'); assert.equal(d.skipReason, 'invalid_valid_to'); assert.equal(state.derived.has(id), false) }
  assert.ok(out.decisions.some(d => d.memoryId === 'pinnedExp' && d.criterion === 'expiry' && d.skipReason === 'pin_immune_skip'))
  assert.equal(state.derived.has('pinnedExp'), false)
  assert.equal(state.derived.has('customKey'), false)
  assert.equal(out.decisions.some(d => d.memoryId === 'alreadyExpired'), false)
  const customGov = governor(store, { policy: { version: 'test-expiry-v3', criteria: { lowHeat: false }, expiry: { metadataKeys: ['expires_at'] } } })
  const customOut = await customGov.runOnce({ mode: 'on', runId: 'run-expiry-2', asOf: NOW_ISO, signals: complete({}) })
  const cd = customOut.decisions.find(d => d.memoryId === 'customKey' && d.action === 'hide')
  assert.equal(cd.criterion, 'expiry'); assert.equal(cd.applied, true); assert.equal(state.derived.get('customKey').details.hiddenReason, 'expired'); assert.equal(state.derived.get('customKey').details.validToKey, 'expires_at')
  // With custom keys expIso is no longer considered expired. It was already hidden by prior run and is not auto-restored.
  assert.equal(state.derived.get('expIso').visibility, 'hidden')
})

test('explicit user negation and restore: version guard, restore cutoff ignores older corrections, new correction may hide again', async () => {
  seq = 0
  const t0 = NOW, t1 = NOW + 60000, t2 = NOW + 120000, t3 = NOW + 180000
  let now = t0
  const { store, state } = createFakeStore({ memories: [mem('negated', { currentText: 'User negated this memory' }), mem('bystander')] })
  const gov = governor(store, { clock: () => now, policy: { version: 'test-negation-v2', criteria: { lowHeat: false } } })
  const beforeMem = clone(state.memories)
  const neg = await gov.negateByUser({ memoryId: 'negated', userId: 'u1', requestId: 'req-neg-1', expectedVersionNo: 1, reason: 'user said this is wrong' })
  assert.equal(neg.ok, true)
  assert.equal(state.derived.get('negated').visibility, 'hidden')
  assert.equal(state.derived.get('negated').details.hiddenReason, 'negated')
  assert.equal(state.derived.get('negated').details.negatedByUser, true)
  assert.equal(state.derived.get('negated').details.autoHidden, false)
  assert.deepEqual(clone(state.memories), beforeMem)
  await assert.rejects(gov.negateByUser({ memoryId: 'negated', userId: 'u1', requestId: 'req-neg-bad-version', expectedVersionNo: 2 }), e => e.code === 'M4_VERSION_CONFLICT')
  await rejectsCode(gov.negateByUser({ memoryId: 'negated', userId: 'u1', requestId: 'req-neg-bad-input', expectedVersionNo: 0 }), LIFECYCLE_CODES.INVALID_INPUT)
  await rejectsCode(gov.negateByUser({ memoryId: 'negated', userId: 'u1', requestId: 'x', bypassPin: true }), LIFECYCLE_CODES.INVALID_INPUT)
  const first = await gov.runOnce({ mode: 'on', runId: 'neg-run-1', asOf: new Date(t0).toISOString(), signals: complete({}) })
  assert.equal(first.counts.applied, 0)
  assert.equal(state.derived.get('negated').visibility, 'hidden')
  assert.equal(state.derived.get('negated').details.hiddenReason, 'negated')
  // A later use record then an explicit restore produces warm/visible and a restore timestamp.
  now = t1
  const fb = await gov.recordUserFeedback({ memoryId: 'negated', userId: 'u1', kind: 'use', requestId: 'req-use-1' })
  assert.equal(fb.signal.at, new Date(t1).toISOString())
  const restored = await gov.restore({ memoryId: 'negated', userId: 'u1', requestId: 'req-restore-1', reason: 'user reconsiders' })
  assert.equal(restored.ok, true)
  let rad = state.derived.get('negated')
  assert.equal(rad.visibility, 'visible'); assert.equal(rad.temperature, 'warm'); assert.equal(rad.reason, 'user_restore')
  assert.equal(rad.details.hiddenReason, null); assert.equal(rad.details.duplicateOf, null); assert.equal(rad.details.autoHidden, false)
  assert.equal(rad.details.lastRestoredAt, new Date(t1).toISOString()); assert.equal(rad.details.lastRestoredBy, 'user:u1')
  assert.equal(rad.details.negatedByUser, undefined)
  assert.deepEqual(clone(state.memories), beforeMem)
  // A correction from before the restore must not immediately re-hide the restored memory.
  now = t2
  const oldCorrection = { ...sig('old-corr', 'correction', { at: new Date(t0).toISOString() }), actorId: 'user:u1' }
  const oldUse = { ...sig('restored-use', 'use', { at: new Date(t1 + 1).toISOString() }), actorId: 'user:u1' }
  const afterRestore = await gov.runOnce({ mode: 'on', runId: 'neg-run-2', asOf: new Date(t2).toISOString(), signals: complete({ negated: [oldCorrection, oldUse] }) })
  assert.equal(afterRestore.decisions.some(d => d.action === 'hide'), false)
  rad = state.derived.get('negated')
  assert.equal(rad.visibility, 'visible')
  assert.ok(rad.temperature === 'warm' || rad.temperature === 'hot')
  // A fresh user correction after the restore is explicit negation, not an inferred model suspicion.
  now = t3
  const freshCorrection = { ...sig('new-corr', 'correction', { at: new Date(t3 - 1000).toISOString() }), actorId: 'user:u1' }
  const again = await gov.runOnce({ mode: 'on', runId: 'neg-run-3', asOf: new Date(t3).toISOString(), signals: complete({ negated: [oldCorrection, oldUse, freshCorrection] }) })
  const hide = again.decisions.find(d => d.memoryId === 'negated' && d.action === 'hide')
  assert.ok(hide); assert.equal(hide.criterion, 'negation'); assert.equal(hide.applied, true)
  rad = state.derived.get('negated')
  assert.equal(rad.visibility, 'hidden'); assert.equal(rad.details.hiddenReason, 'negated'); assert.equal(rad.details.autoHidden, false); assert.equal(rad.details.negatedByUser, true); assert.equal(rad.details.negatedBySignalId, 'new-corr')
})

test('auto-restore is opt-in only for policy-archived memories; user-negated hidden stays hidden and rollback skips it', async () => {
  seq = 0
  const makeSeed = () => {
    const { store, state } = createFakeStore({ memories: [mem('archived'), mem('negated')] })
    setDerived(state, 'archived', { temperature: 'cold', visibility: 'hidden', reason: 'low_heat_archived', details: { hiddenReason: 'low_heat_archived', autoHidden: true, policyVersion: 'older', lastRestoredAt: '2026-01-01T00:00:00.000Z' } })
    setDerived(state, 'negated', { temperature: 'warm', visibility: 'hidden', reason: 'negated', details: { hiddenReason: 'negated', autoHidden: false, negatedByUser: true } })
    return { store, state }
  }
  const hotSignals = ['r1', 'r2', 'r3', 'r4'].map(id => sig(id, 'adoption'))
  // Default policy: no automatic revival; temperature may change, hidden state is retained.
  let { store, state } = makeSeed()
  let gov = governor(store, { policy: { version: 'test-auto-v1', criteria: { negation: false, expiry: false, duplicate: false } } })
  let out = await gov.runOnce({ mode: 'on', runId: 'auto-off-1', asOf: NOW_ISO, signals: complete({ archived: hotSignals }) })
  assert.equal(out.decisions.some(d => d.action === 'restore'), false)
  assert.equal(state.derived.get('archived').visibility, 'hidden'); assert.equal(state.derived.get('archived').details.hiddenReason, 'low_heat_archived'); assert.equal(state.derived.get('archived').details.autoHidden, true)
  assert.equal(state.derived.get('negated').visibility, 'hidden'); assert.equal(state.derived.get('negated').details.negatedByUser, true)
  // Explicit opt-in restores only autoHidden + low_heat_archived when evidence is usable and the band no longer qualifies.
  ;({ store, state } = makeSeed())
  gov = governor(store, { policy: { version: 'test-auto-v2', criteria: { negation: false, expiry: false, duplicate: false }, lowHeat: { autoRestoreOnReengagement: true } } })
  out = await gov.runOnce({ mode: 'on', runId: 'auto-on-1', asOf: NOW_ISO, signals: complete({ archived: hotSignals }) })
  const revival = out.decisions.find(d => d.memoryId === 'archived' && d.action === 'restore')
  assert.ok(revival); assert.equal(revival.criterion, 'low_heat'); assert.equal(revival.applied, true)
  const revived = state.derived.get('archived')
  assert.equal(revived.visibility, 'visible'); assert.equal(revived.reason, 'policy_reengagement'); assert.equal(revived.details.hiddenReason, null); assert.equal(revived.details.autoHidden, false); assert.equal(revived.details.restoredByPolicy, 'test-auto-v2'); assert.equal(revived.details.restoredAt, NOW_ISO); assert.equal(revived.details.heatScore, 0.761904762)
  assert.equal(state.derived.get('negated').visibility, 'hidden'); assert.equal(state.derived.get('negated').details.hiddenReason, 'negated')
  // Partial evidence cannot trigger automatic revival even with opt-in.
  ;({ store, state } = makeSeed())
  gov = governor(store, { policy: { version: 'test-auto-v3', criteria: { negation: false, expiry: false, duplicate: false }, lowHeat: { autoRestoreOnReengagement: true } } })
  out = await gov.runOnce({ mode: 'on', runId: 'auto-partial-1', asOf: NOW_ISO })
  assert.equal(out.coverage.heatEvidenceUsable, false); assert.equal(out.decisions.some(d => d.action === 'restore'), false)
  assert.equal(state.derived.get('archived').visibility, 'hidden')
})

test('model feedback is append-only nomination: cannot issue corrections or alter pins/derived; rollback restores only auto-hidden ordinary rows', async () => {
  seq = 0
  const { store, state } = createFakeStore({ memories: [mem('pinned'), mem('autoHidden'), mem('userNegated')], pins: [pin('pinned')] })
  setDerived(state, 'pinned', { temperature: 'cold', visibility: 'visible', details: { hiddenReason: null, autoHidden: false, pinMarker: 'keep' } })
  setDerived(state, 'autoHidden', { temperature: 'cold', visibility: 'hidden', reason: 'low_heat_archived', details: { hiddenReason: 'low_heat_archived', autoHidden: true } })
  setDerived(state, 'userNegated', { temperature: 'warm', visibility: 'hidden', reason: 'negated', details: { hiddenReason: 'negated', autoHidden: false, negatedByUser: true } })
  const gov = governor(store)
  const beforePins = clone(state.pins); const beforeMem = clone(state.memories); const beforePinnedDerived = clone(state.derived.get('pinned'))
  const bad = await gov.recordModelFeedback({ memoryId: 'pinned', kind: 'disputed' })
  assert.equal(bad.ok, true); assert.equal(bad.signal.actorKind, 'model'); assert.equal(bad.actorKind, 'model'); assert.match(bad.auditId, /^fake_audit_/)
  assert.deepEqual(clone(state.derived.get('pinned')), beforePinnedDerived); assert.deepEqual(clone(state.pins), beforePins); assert.deepEqual(clone(state.memories), beforeMem)
  for (const kind of ['correction', 'use', 'adoption']) await rejectsCode(gov.recordModelFeedback({ memoryId: 'pinned', kind }), LIFECYCLE_CODES.INVALID_INPUT)
  const helpful = await gov.recordModelFeedback({ memoryId: 'pinned', kind: 'helpful', sourceRef: 'feedback://helpful' })
  assert.equal(helpful.ok, true); assert.equal(helpful.signal.kind, 'helpful'); assert.equal(helpful.signal.actorKind, 'model')
  for (const kind of ['use', 'correction']) await rejectsCode(gov.recordModelFeedback({ memoryId: 'pinned', kind, actorKind: 'user', bypassPin: true }), LIFECYCLE_CODES.INVALID_INPUT)
  const userFb = await gov.recordUserFeedback({ memoryId: 'pinned', userId: 'u9', kind: 'correction', sourceRef: 'turn:42' })
  assert.equal(userFb.ok, true); assert.equal(userFb.signal.actorKind, 'user'); assert.equal(userFb.signal.actorId, 'user:u9'); assert.equal(userFb.signal.kind, 'correction')
  assert.deepEqual(clone(state.derived.get('pinned')), beforePinnedDerived); assert.deepEqual(clone(state.pins), beforePins)
  // Default run consumes the partial append-only feedback log. The pinned row is immunized and its derived stays byte-identical; no trusted usage is fabricated.
  const run = await gov.runOnce({ mode: 'on', runId: 'feedback-run-1', asOf: NOW_ISO })
  assert.equal(run.coverage.mode, 'partial'); assert.equal(run.coverage.heatEvidenceUsable, false)
  const pinnedDecision = run.decisions.find(d => d.memoryId === 'pinned' && d.criterion === 'negation')
  assert.ok(pinnedDecision); assert.equal(pinnedDecision.action, 'skip'); assert.equal(pinnedDecision.skipReason, 'pin_immune_skip')
  assert.deepEqual(clone(state.derived.get('pinned')), beforePinnedDerived); assert.deepEqual(clone(state.pins), beforePins); assert.deepEqual(clone(state.memories), beforeMem)
  assert.equal(state.derived.get('autoHidden').visibility, 'hidden')
  // Rollback to shadow/off: only policy-archived autoHidden rows revive; explicit user negation and pins survive.
  const rb = await gov.rollback({ toMode: 'shadow', requestId: 'req-rollback-1', reason: 'operator rolls back' })
  assert.equal(rb.ok, true); assert.equal(rb.toMode, 'shadow'); assert.equal(rb.restoredCount, 1)
  assert.equal(state.derived.get('autoHidden').visibility, 'visible'); assert.equal(state.derived.get('autoHidden').details.hiddenReason, null); assert.equal(state.derived.get('autoHidden').details.autoHidden, false); assert.equal(state.derived.get('autoHidden').temperature, 'warm')
  assert.equal(state.derived.get('userNegated').visibility, 'hidden'); assert.equal(state.derived.get('userNegated').details.autoHidden, false)
  assert.deepEqual(clone(state.pins), beforePins); assert.deepEqual(clone(state.memories), beforeMem)
  await rejectsCode(gov.rollback({ toMode: 'on' }), LIFECYCLE_CODES.INVALID_INPUT)
  await rejectsCode(gov.rollback({ toMode: 'shadow', policyVersion: 'not-this-policy' }), LIFECYCLE_CODES.INVALID_POLICY)
  await rejectsCode(gov.rollback({ toMode: 'shadow', extra: true }), LIFECYCLE_CODES.INVALID_INPUT)
})

test('aborts never persist, missing persistence is typed, outputs are frozen, and hard erase remains an explicit unsupported gap', async () => {
  seq = 0
  const { store, state } = createFakeStore({ memories: [mem('a')] })
  let now = NOW
  const gov = governor({ snapshot: async () => ({ ...(await store.snapshot()) }), applyRun: store.applyRun, restore: store.restore, userNegate: store.userNegate, rollback: store.rollback, recordFeedback: store.recordFeedback }, { clock: () => now })
  const pre = new AbortController(); pre.abort()
  await rejectsCode(gov.runOnce({ mode: 'on', signal: pre.signal }), LIFECYCLE_CODES.ABORTED)
  assert.equal(state.calls.snapshot, 0); assert.equal(state.calls.applyRun, 0); assert.equal(state.audits.length, 0)
  const mid = new AbortController()
  const abortingStore = { ...store, snapshot: async () => { const snap = await store.snapshot(); mid.abort(); return snap }, applyRun: store.applyRun }
  const abortGov = createLifecycleGovernor({ store: abortingStore, clock: () => NOW })
  await rejectsCode(abortGov.runOnce({ mode: 'on', runId: 'must-not-apply', signal: mid.signal }), LIFECYCLE_CODES.ABORTED)
  assert.equal(state.calls.applyRun, 0); assert.equal(state.runs.size, 0); assert.equal(state.derived.size, 0)
  const out = await gov.runOnce({ mode: 'on', runId: 'frozen-run-1', asOf: NOW_ISO, signals: complete({}) })
  assert.equal(out.ok, true); assert.equal(out.persisted, true); assert.equal(Object.isFrozen(out), true); assert.equal(Object.isFrozen(out.decisions), true); assert.equal(Object.isFrozen(out.policy), true)
  assert.throws(() => { out.mutated = true }, TypeError)
  // Idempotent replay returns the persisted report marked idempotent/replayed and does not apply twice.
  const replay = await gov.runOnce({ mode: 'on', runId: 'frozen-run-1', asOf: NOW_ISO, signals: complete({}) })
  assert.equal(replay.idempotent, true); assert.equal(replay.replayed, true); assert.equal(replay.runId, out.runId); assert.equal(replay.counts.applied, out.counts.applied)
  const empty = createLifecycleGovernor({ clock: () => NOW })
  await rejectsCode(empty.runOnce({ mode: 'on' }), LIFECYCLE_CODES.UNAVAILABLE)
  await rejectsCode(empty.restore({ memoryId: 'a', userId: 'u' }), LIFECYCLE_CODES.UNAVAILABLE)
  await rejectsCode(empty.negateByUser({ memoryId: 'a', userId: 'u' }), LIFECYCLE_CODES.UNAVAILABLE)
  await rejectsCode(empty.rollback({ toMode: 'off' }), LIFECYCLE_CODES.UNAVAILABLE)
  await rejectsCode(empty.recordUserFeedback({ memoryId: 'a', userId: 'u', kind: 'use' }), LIFECYCLE_CODES.UNAVAILABLE)
  const off = await empty.runOnce({ mode: 'off' })
  assert.equal(off.ok, true); assert.equal(off.skipped, true); assert.equal(off.reason, 'mode_off')
  assert.equal(empty.hardEraseCapability.supported, false); assert.equal(empty.hardEraseCapability.code, LIFECYCLE_CODES.HARD_ERASE_UNSUPPORTED)
  assert.ok(empty.hardEraseCapability.required.some(r => /physical erasure/i.test(r)))
  assert.equal(typeof empty.hardErase, 'undefined')
  assert.throws(() => hardErase(), e => lmError(e, LIFECYCLE_CODES.HARD_ERASE_UNSUPPORTED))
  assert.equal(state.memories.length, 1); assert.equal(state.memories[0].memoryId, 'a')
})
