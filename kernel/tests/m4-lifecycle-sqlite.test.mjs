import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  openWriterConnection, migrateDatabase, writeStoreStateAtomic,
  readStoreState, openEngramRuntime, openL0Store,
} from '../persistence/index.js'
import { canonicalJson, sha256Hex } from '../event/event-log.js'
import {
  createLifecycleGovernor, LifecycleError, LIFECYCLE_CODES, hardErase,
} from '../m4/lifecycle-governor.js'

const roots = []
process.on('exit', () => { for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} } })

function makeBase() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m4life-sql-'))
  roots.push(base)
  const data = path.join(base, 'data')
  fs.mkdirSync(data, { recursive: true })
  const db = openWriterConnection(path.join(data, 'engram.sqlite3'))
  migrateDatabase(db, { appliedBy: 'm4-life-sql-test', targetVersion: 2 })
  db.close()
  writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-m4-life-sql', schemaVersion: 2 })
  return { base, data }
}

const FIXED_POLICY = { version: 'm4-life-sql-fixture-v1', autoPinKinds: ['preference'], maxAutoPinsPerSessionHour: 20, maxAutoPinsPerTurn: 5 }

function nominateArgs(callId, text, kind, scopeKind, scopeKey) {
  const args = { kind, text, reason: 'm4 lifecycle sqlite integration fixture' }
  return {
    version: 1, sourceToolCallId: callId, rawArgs: args, rawArgsHash: sha256Hex(canonicalJson(args)),
    sessionId: 'sess-m4life-sql', turnId: 'turn-m4life-sql', workspaceKey: 'workspace:w', mode: 'on',
    actorKind: 'model', actorId: 'model:' + callId, policy: FIXED_POLICY,
    validation: { decision: 'auto_pin', normalized: { kind, text, reason: args.reason, scope: { kind: scopeKind, key: scopeKey }, sourceRefs: ['user:sql'] } },
  }
}

async function putMemory(actor, callId, text, kind = 'fact', scopeKind = 'workspace', scopeKey = 'workspace:w') {
  const result = await actor.m4.candidates.nominate(nominateArgs(callId, text, kind, scopeKind, scopeKey))
  assert.equal(typeof result.memoryId, 'string', 'nomination must yield a memory id: ' + JSON.stringify(result))
  if (kind === 'preference') { assert.equal(result.pinned, true); assert.equal(result.outcome, 'auto_pinned') }
  return result
}

function hashFile(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') }
function hashTree(dir) {
  const out = {}
  if (!fs.existsSync(dir)) return out
  function walk(current, rel) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(current, entry.name), r = rel ? rel + '/' + entry.name : entry.name
      if (entry.isDirectory()) walk(abs, r)
      else if (entry.isFile()) out[r] = { size: fs.statSync(abs).size, sha256: hashFile(abs) }
    }
  }
  walk(dir, '')
  return out
}
function copy(value) { return JSON.parse(JSON.stringify(value)) }
async function cleanup(actor, base) { try { await actor?.close() } catch {} try { fs.rmSync(base, { recursive: true, force: true }) } catch {} }
function rawDb(data) { return new DatabaseSync(path.join(data, 'engram.sqlite3'), { readOnly: true }) }
function byMemory(result, id) { return result.decisions.filter((d) => d.memoryId === id) }

test('M4-LIFE-SQL-01 real SQLite shadow→gray→on: pins/rule/L0 immutable, persisted derived, real feedback conservative, negate/restore/rollback, reopen and no content leakage', async () => {
  const { base, data } = makeBase()
  let actor, l0, l0b
  try {
    actor = await openEngramRuntime({ dataDir: data, actor: 'm4-life-sql', actorId: 'life-sql:tester', processEpoch: 'mep_m4life_sql_1' })
    assert.equal((await actor.stats()).schemaVersion, 5)
    l0 = openL0Store({ dataDir: data, actor })
    const PAGE_SECRET = 'SECRET-L0-BODY-原文长输出 不可变内容寻址的原始证据段落。'
    const page = await l0.putPage(PAGE_SECRET)
    assert.equal(page.created, true)
    const l0Before = copy(await l0.readVerified(page.id))
    assert.equal(l0Before.text, PAGE_SECRET)

    const SECRET_A = 'SECRET-FACT-A 普通事实甲：周二审阅设计草稿。'
    const SECRET_B = 'SECRET-FACT-B 其他工作区事实乙不应被 gray 处理。'
    const SECRET_U = 'SECRET-FACT-U 用户范围事实丙不应被 gray 处理。'
    const SECRET_P = 'SECRET-PIN-P 永久保留的交付格式偏好：先结论后细节。'
    const SECRET_R = 'SECRET-RULE-R 每条交付先给真实检查结果。'
    const a = await putMemory(actor, 'life-sql-call-a', SECRET_A)
    const b = await putMemory(actor, 'life-sql-call-b', SECRET_B, 'fact', 'workspace', 'workspace:other')
    const u = await putMemory(actor, 'life-sql-call-u', SECRET_U, 'fact', 'user', 'user')
    const p = await putMemory(actor, 'life-sql-call-p', SECRET_P, 'preference')
    const pendingRule = await actor.m4.rule.createPending({ originalText: SECRET_R, scope: { kind: 'workspace', key: 'workspace:w' }, origin: 'user_manual', authority: 'user', createdBy: 'user:live' })
    assert.equal(pendingRule.activationState, 'pending_review')
    const rid = pendingRule.ruleId

    const before = copy(await actor.m4.lifecycle.snapshot())
    const activePinsBefore = copy(await actor.m4.read.listPins({ active: true }))
    assert.equal(activePinsBefore.length, 1)
    assert.equal(activePinsBefore[0].memoryId, p.memoryId)
    const ruleBefore = copy(await actor.m4.read.getRule(rid))
    const lifecycleBaseline = copy(await actor.m4.read.listLifecycle({}))
    assert.ok(lifecycleBaseline.some((e) => e.event_type === 'memory.created'))
    const fileBaseline = { l0: hashTree(path.join(data, 'l0')), cold: hashTree(path.join(data, 'cold')), backups: hashTree(path.join(data, 'backups')), gam: hashTree(path.join(data, 'gam')) }
    assert.ok(Object.keys(fileBaseline.l0).length >= 1)

    const NOW_MS = Date.now() + 60000
    const asOf = new Date(NOW_MS).toISOString()
    const gov = createLifecycleGovernor({ runtime: actor, actorId: 'test:governor', clock: () => NOW_MS })
    assert.equal(gov.policy.calibrated, false)
    assert.equal(gov.hardEraseCapability.supported, false)
    assert.equal(typeof actor.m4.lifecycle.erase, 'undefined')
    assert.throws(() => hardErase(), (e) => e instanceof LifecycleError && e.code === LIFECYCLE_CODES.HARD_ERASE_UNSUPPORTED)

    const offRun = await gov.runOnce({ mode: 'off', runId: 'sql-off-0', asOf })
    assert.equal(offRun.skipped, true)
    assert.equal(offRun.reason, 'mode_off')
    assert.equal((await actor.m4.read.listAudit({ action: 'memory.lifecycle.run' })).length, 0)

    const adoptionsA = [1, 2, 3].map((n) => ({ signalId: 'sql-sig-a-' + n, kind: 'adoption', at: asOf, actorKind: 'user', actorId: 'user:sql' }))
    const complete = () => ({ coverage: 'complete', byMemory: { [a.memoryId]: adoptionsA } })

    const shadow = await gov.runOnce({ mode: 'shadow', runId: 'sql-shadow-1', asOf, signals: complete() })
    assert.equal(shadow.ok, true); assert.equal(shadow.effectiveMode, 'shadow'); assert.equal(shadow.shadow, true)
    assert.equal(shadow.counts.applied, 0)
    assert.ok(shadow.counts.proposals >= 3)
    assert.ok(shadow.counts.shadowSuppressed >= 3, JSON.stringify(shadow.counts))
    assert.equal(byMemory(shadow, a.memoryId).some((d) => d.criterion === 'low_heat' && ['temperature', 'hide'].includes(d.action) && d.applied === false && d.skipReason === 'shadow_mode'), true)
    assert.equal(byMemory(shadow, b.memoryId).some((d) => d.criterion === 'low_heat' && d.action === 'hide' && d.applied === false), true)
    assert.equal(byMemory(shadow, p.memoryId).some((d) => d.skipReason === 'pin_immune_skip' && d.applied === false), true)
    assert.equal(shadow.decisions.some((d) => d.memoryId === rid), false)
    assert.deepEqual(copy((await actor.m4.lifecycle.snapshot()).derived), [])
    assert.equal((await actor.m4.read.listDerived({})).length, 0)
    assert.deepEqual(copy((await actor.m4.read.listLifecycle({})).filter((e) => e.event_type !== 'pin.skip_immune')), lifecycleBaseline, 'shadow run must not append any applied lifecycle change event; pin skip notices are observational only')
    assert.equal((await actor.m4.read.listAudit({ action: 'memory.lifecycle.run' })).length, 1)

    const gray = await gov.runOnce({ mode: 'gray', scopes: ['workspace:w'], runId: 'sql-gray-1', asOf, signals: complete() })
    assert.equal(gray.effectiveMode, 'gray'); assert.equal(gray.counts.applied, 1)
    assert.equal(byMemory(gray, u.memoryId).some((d) => d.applied === false && d.skipReason === 'gray_scope_not_whitelisted'), true)
    assert.equal(byMemory(gray, b.memoryId).some((d) => d.applied === false && d.skipReason === 'gray_scope_not_whitelisted'), true)
    const dA = await actor.m4.read.getDerived(a.memoryId)
    const dB = await actor.m4.read.getDerived(b.memoryId)
    assert.equal(dA.visibility, 'visible'); assert.equal(dA.temperature, 'hot'); assert.equal(dA.details.heatScore, 0.705882353)
    assert.equal(dA.details.policyVersion, gov.policy.version); assert.equal(dA.details.heatCoverage, 'complete')
    assert.equal(dB, null)
    assert.equal(await actor.m4.read.getDerived(u.memoryId), null)
    assert.equal(await actor.m4.read.getDerived(p.memoryId), null)
    let events = await actor.m4.read.listLifecycle({})
    assert.equal(events.filter((e) => e.event_type === 'memory.hidden').length, 0)
    assert.equal(events.filter((e) => e.event_type === 'memory.temperature_changed').length, 1)
    assert.equal((await actor.m4.read.listAudit({ action: 'memory.lifecycle.run' })).length, 2)

    const on = await gov.runOnce({ mode: 'on', runId: 'sql-on-1', asOf, signals: complete() })
    assert.equal(on.effectiveMode, 'on'); assert.equal(on.appliedCount, on.counts.applied); assert.ok(on.counts.applied >= 1)
    assert.equal((await actor.m4.read.getDerived(u.memoryId)).visibility, 'hidden')
    assert.equal((await actor.m4.read.getDerived(u.memoryId)).details.hiddenReason, 'low_heat_archived')
    assert.equal(await actor.m4.read.getDerived(p.memoryId), null)
    assert.equal(await actor.m4.read.getDerived(rid), null)

    const neg = await gov.negateByUser({ memoryId: a.memoryId, userId: 'sql-user', requestId: 'sql-negate-a-1', reason: 'user explicitly corrected A' })
    assert.equal(neg.ok, true)
    const dNeg = await actor.m4.read.getDerived(a.memoryId)
    assert.equal(dNeg.visibility, 'hidden'); assert.equal(dNeg.details.hiddenReason, 'negated'); assert.equal(dNeg.details.negatedByUser, true); assert.equal(dNeg.details.autoHidden, false)
    const onAgain = await gov.runOnce({ mode: 'on', runId: 'sql-on-2', asOf, signals: complete() })
    assert.equal(onAgain.ok, true)
    assert.equal((await actor.m4.read.getDerived(a.memoryId)).visibility, 'hidden')
    assert.equal((await actor.m4.read.getDerived(a.memoryId)).details.hiddenReason, 'negated')

    const restored = await gov.restore({ memoryId: a.memoryId, userId: 'sql-user', requestId: 'sql-restore-a-1', reason: 'user explicitly restores A' })
    assert.equal(restored.ok, true)
    const dRestored = await actor.m4.read.getDerived(a.memoryId)
    assert.equal(dRestored.visibility, 'visible'); assert.equal(dRestored.temperature, 'warm'); assert.equal(dRestored.details.hiddenReason, null); assert.equal(dRestored.details.negatedByUser, undefined)
    assert.ok(Date.parse(dRestored.details.lastRestoredAt) >= NOW_MS)

    const SECRET_C = 'SECRET-FACT-C 部分反馈覆盖下低热不得自动隐藏的普通事实。'
    const c = await putMemory(actor, 'life-sql-call-c', SECRET_C)
    const baselinePlusC = copy((await actor.m4.lifecycle.snapshot()).memories)
    assert.equal(baselinePlusC.length, before.memories.length + 1)
    assert.equal(await actor.m4.read.getDerived(c.memoryId), null)
    const modelFB = await gov.recordModelFeedback({ memoryId: c.memoryId, kind: 'incorrect', sourceRef: 'model-call-sql-1' })
    assert.equal(modelFB.ok, true); assert.equal(modelFB.signal.kind, 'incorrect')
    const modelPinFB = await gov.recordModelFeedback({ memoryId: p.memoryId, kind: 'incorrect', sourceRef: 'model-call-sql-2' })
    assert.equal(modelPinFB.ok, true)
    const partial1 = await gov.runOnce({ mode: 'on', runId: 'sql-partial-1', asOf })
    assert.equal(partial1.coverage.mode, 'partial')
    assert.equal(partial1.coverage.heatEvidenceUsable, false)
    assert.equal(partial1.counts.applied, 0)
    assert.ok(partial1.warnings.some((w) => String(w).includes('not complete')))
    const dCPartial = await actor.m4.read.getDerived(c.memoryId)
    assert.ok(dCPartial === null || dCPartial.visibility === 'visible')
    assert.equal(await actor.m4.read.getDerived(p.memoryId), null)
    assert.equal((await actor.m4.read.listPins({ active: true })).length, 1)

    const userFB = await gov.recordUserFeedback({ memoryId: c.memoryId, userId: 'sql-user', kind: 'correction', sourceRef: 'user-feedback-sql-1' })
    assert.equal(userFB.ok, true); assert.equal(userFB.actorKind, 'user')
    const partial2 = await gov.runOnce({ mode: 'on', runId: 'sql-partial-2', asOf })
    assert.equal(partial2.coverage.mode, 'partial'); assert.equal(partial2.coverage.heatEvidenceUsable, false)
    const dCNeg = await actor.m4.read.getDerived(c.memoryId)
    assert.equal(dCNeg.visibility, 'hidden'); assert.equal(dCNeg.details.hiddenReason, 'negated'); assert.equal(dCNeg.details.negatedByUser, true); assert.equal(dCNeg.details.autoHidden, false)
    assert.equal((await actor.m4.read.getDerived(p.memoryId)), null)

    const rollback = await gov.rollback({ toMode: 'shadow', policyVersion: gov.policy.version, userId: 'sql-admin', requestId: 'sql-rollback-1', reason: 'operator rolls back to shadow' })
    assert.equal(rollback.ok, true)
    assert.equal((await actor.m4.read.getDerived(b.memoryId)).visibility, 'visible')
    assert.equal((await actor.m4.read.getDerived(b.memoryId)).temperature, 'warm')
    assert.equal((await actor.m4.read.getDerived(b.memoryId)).details.autoHidden, false)
    assert.equal((await actor.m4.read.getDerived(u.memoryId)).visibility, 'visible')
    assert.equal((await actor.m4.read.getDerived(c.memoryId)).visibility, 'hidden')
    assert.equal((await actor.m4.read.getDerived(c.memoryId)).details.negatedByUser, true)
    assert.equal((await actor.m4.read.getDerived(a.memoryId)).visibility, 'visible')

    const afterMemories = copy(await actor.m4.lifecycle.snapshot())
    assert.deepEqual(afterMemories.memories, baselinePlusC, 'governance and explicit restore/negate/rollback must not modify m4_memories payloads; the only new row is C created through nomination')
    assert.deepEqual(afterMemories.activePins, before.activePins, 'active pins must be unchanged')
    assert.deepEqual(await actor.m4.read.listPins({ active: true }), activePinsBefore)
    assert.deepEqual(copy(await actor.m4.read.getRule(rid)), ruleBefore)
    assert.deepEqual(copy(await l0.readVerified(page.id)), l0Before)
    assert.deepEqual({ l0: hashTree(path.join(data, 'l0')), cold: hashTree(path.join(data, 'cold')), backups: hashTree(path.join(data, 'backups')), gam: hashTree(path.join(data, 'gam')) }, fileBaseline)

    const audits = await actor.m4.read.listAudit({})
    const memoryAudits = audits.filter((r) => typeof r.action === 'string' && r.action.startsWith('memory.'))
    assert.ok(memoryAudits.some((r) => r.action === 'memory.lifecycle.run'))
    assert.ok(memoryAudits.some((r) => r.action === 'memory.archive'))
    assert.ok(memoryAudits.some((r) => r.action === 'memory.temperature'))
    assert.ok(memoryAudits.some((r) => r.action === 'memory.restore'))
    assert.ok(memoryAudits.some((r) => r.action === 'memory.negate'))
    assert.ok(memoryAudits.some((r) => r.action === 'memory.feedback.recorded'))
    assert.ok(memoryAudits.some((r) => r.action === 'memory.pin.skip_immune'))
    const noLeakText = JSON.stringify({ audits: memoryAudits, lifecycle: await actor.m4.read.listLifecycle({}), derived: await actor.m4.read.listDerived({}) })
    for (const secret of [PAGE_SECRET, SECRET_A, SECRET_B, SECRET_U, SECRET_P, SECRET_R, SECRET_C]) assert.equal(noLeakText.includes(secret), false, 'audit/lifecycle/derived must not contain memory text: ' + secret.slice(0, 16))
    assert.ok(!Object.values(JSON.parse(fs.readFileSync(path.join(data, 'engram-store.json'), 'utf8'))).includes(PAGE_SECRET))

    await actor.close(); actor = null
    assert.equal(readStoreState(data).schemaVersion, 5)
    const raw = rawDb(data)
    let runCount, runIds, derivedRows, eventsCount
    try {
      runCount = Number(raw.prepare('SELECT COUNT(*) AS n FROM m4_policy_runs').get().n)
      runIds = raw.prepare('SELECT run_id,policy_version FROM m4_policy_runs ORDER BY created_at ASC,run_id ASC').all().map((r) => ({ runId: r.run_id, policyVersion: r.policy_version }))
      derivedRows = raw.prepare('SELECT memory_id,temperature,visibility,details_json FROM m4_derived_state ORDER BY memory_id ASC').all()
      eventsCount = Number(raw.prepare('SELECT COUNT(*) AS n FROM m4_lifecycle_events').get().n)
      assert.equal(Number(raw.prepare('SELECT COUNT(*) AS n FROM m4_pins WHERE active=1').get().n), 1)
      assert.equal(Number(raw.prepare('SELECT COUNT(*) AS n FROM m4_erase_requests').get().n), 0)
    } finally { raw.close() }
    assert.ok(runCount >= 7, 'expected persisted shadow/gray/on/partial/rollback runs, got ' + runCount)
    assert.ok(runIds.some((r) => r.runId === 'sql-shadow-1' && r.policyVersion === gov.policy.version))
    assert.ok(eventsCount >= 6)
    const rawDerived = Object.fromEntries(derivedRows.map((r) => [r.memory_id, { temperature: r.temperature, visibility: r.visibility, details: JSON.parse(r.details_json) }]))
    assert.equal(rawDerived[b.memoryId].visibility, 'visible'); assert.equal(rawDerived[b.memoryId].temperature, 'warm')
    assert.equal(rawDerived[c.memoryId].visibility, 'hidden'); assert.equal(rawDerived[c.memoryId].details.negatedByUser, true)

    actor = await openEngramRuntime({ dataDir: data, actor: 'm4-life-sql', actorId: 'life-sql:tester', processEpoch: 'mep_m4life_sql_2' })
    const reopened = await actor.m4.read.getDerived(c.memoryId)
    assert.equal(reopened.visibility, 'hidden'); assert.equal(reopened.details.hiddenReason, 'negated')
    assert.equal((await actor.m4.read.getDerived(b.memoryId)).visibility, 'visible')
    assert.deepEqual((await actor.m4.read.listPins({ active: true })).map((r) => r.memoryId), [p.memoryId])
    assert.deepEqual(copy(await actor.m4.read.getRule(rid)), ruleBefore)
    l0b = openL0Store({ dataDir: data, actor })
    assert.equal((await l0b.readVerified(page.id)).text, PAGE_SECRET)
    assert.equal((await l0b.verifyAll()).ok, true)
  } finally {
    try { l0?.close() } catch {}
    try { l0b?.close() } catch {}
    await cleanup(actor, base)
  }
})

test('M4-LIFE-SQL-02 real SQLite persisted run idempotency/replay: same runId same policy+mode replays stored report without duplicate rows; mode or policy change is M4_IDEMPOTENCY_CONFLICT', async () => {
  const { base, data } = makeBase()
  let actor
  try {
    actor = await openEngramRuntime({ dataDir: data, actor: 'm4-life-sql', actorId: 'life-sql:tester', processEpoch: 'mep_m4life_sql_3' })
    const m = await putMemory(actor, 'life-sql-idem-call', 'SECRET-IDEM-FACT 幂等运行不得重复写入策略结果。')
    const NOW_MS = Date.now() + 60000
    const asOf = new Date(NOW_MS).toISOString()
    const sig = { coverage: 'complete', byMemory: {} }
    const gov = createLifecycleGovernor({ runtime: actor, actorId: 'test:governor', clock: () => NOW_MS })
    const first = await gov.runOnce({ mode: 'shadow', runId: 'sql-idem-1', asOf, signals: sig })
    assert.equal(first.idempotent, false); assert.equal(first.persisted, true); assert.equal(first.counts.applied, 0)
    assert.ok(byMemory(first, m.memoryId).length >= 1)
    const replay = await gov.runOnce({ mode: 'shadow', runId: 'sql-idem-1', asOf, signals: sig })
    assert.equal(replay.idempotent, true); assert.equal(replay.replayed, true); assert.equal(replay.runId, 'sql-idem-1')
    assert.deepEqual(copy(replay.decisions), copy(first.decisions))
    assert.deepEqual(copy(replay.counts), copy(first.counts))
    await assert.rejects(() => gov.runOnce({ mode: 'on', runId: 'sql-idem-1', asOf, signals: sig }), (e) => e.code === 'M4_IDEMPOTENCY_CONFLICT')
    const alt = createLifecycleGovernor({ runtime: actor, actorId: 'test:governor', policy: { version: 'm4-lifecycle-v1-sql-alt' }, clock: () => NOW_MS })
    assert.notEqual(alt.policy.version, gov.policy.version); assert.notEqual(alt.policyHash, gov.policyHash)
    await assert.rejects(() => alt.runOnce({ mode: 'shadow', runId: 'sql-idem-1', asOf, signals: sig }), (e) => e.code === 'M4_IDEMPOTENCY_CONFLICT')
    assert.deepEqual(copy((await actor.m4.lifecycle.snapshot()).derived), [])
    const second = await gov.runOnce({ mode: 'shadow', runId: 'sql-idem-2', asOf, signals: sig })
    assert.equal(second.idempotent, false); assert.equal(second.runId, 'sql-idem-2')
    await actor.close(); actor = null
    const raw = rawDb(data)
    try {
      assert.deepEqual(raw.prepare('SELECT run_id FROM m4_policy_runs ORDER BY run_id ASC').all().map((r) => r.run_id), ['sql-idem-1', 'sql-idem-2'])
      assert.equal(Number(raw.prepare('SELECT COUNT(*) AS n FROM m4_policy_runs WHERE run_id=?').get('sql-idem-1').n), 1)
      assert.deepEqual(raw.prepare("SELECT event_type,from_state,to_state,details_json FROM m4_lifecycle_events WHERE event_type NOT IN ('memory.created','pin.skip_immune')").all(), [], 'shadow mode must persist no applied lifecycle state change beyond creation and pin skip notices')
    } finally { raw.close() }
    actor = await openEngramRuntime({ dataDir: data, actor: 'm4-life-sql', actorId: 'life-sql:tester', processEpoch: 'mep_m4life_sql_4' })
    const gov2 = createLifecycleGovernor({ runtime: actor, actorId: 'test:governor', clock: () => NOW_MS })
    const replay2 = await gov2.runOnce({ mode: 'shadow', runId: 'sql-idem-1', asOf, signals: sig })
    assert.equal(replay2.idempotent, true); assert.equal(replay2.replayed, true)
    assert.deepEqual(copy(replay2.decisions), copy(first.decisions))
  } finally { await cleanup(actor, base) }
})
