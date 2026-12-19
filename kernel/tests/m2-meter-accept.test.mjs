import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { openWriterConnection, openReadOnly } from '../persistence/driver.js'
import { migrateDatabase, MIGRATIONS } from '../persistence/migrations.js'
import { M2_CHECKSUM } from '../persistence/m2-migrations.js'
import { METER_MIGRATION } from '../persistence/meter-schema.js'
import { openMeterRuntime } from '../persistence/meter-runtime.js'
import { openM2Runtime } from '../persistence/m2-runtime.js'
import { openWriteActor } from '../persistence/write-actor.js'
import { primaryDbPath, readStoreState, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js'
import { ERROR_CODES } from '../persistence/errors.js'
import { createRealTokenizer, TOKENIZER_ID } from '../continuity/tokenizer.js'
import { createMeterObserver, REAL_TOKENIZER_REGISTRATION, classifyDurableAssistantUsage } from '../continuity/meter-observer.js'
import { CONTINUATION_SOURCE_KIND } from '../continuity/card.js'
import { canonicalJson, sha256Hex } from '../event/event-log.js'

/* Independent M2 metering acceptance. Only temp SQLite through public persistence APIs.
   No model, network, credentials, real .exp or profile access. */
const sha = (text) => createHash('sha256').update(typeof text === 'string' ? Buffer.from(text, 'utf8') : text).digest('hex')
const hashRecord = (value) => sha256Hex(canonicalJson(value))
const T0 = '2026-12-19T02:00:00.000Z'
const S = 'session-meter-accept'
const tokenizer = { tokenizerId: 'tok_accept', kind: 'model_asset', modelFamily: 'accept-family', modelRevision: 'accept-v1', assetSha256: sha('accept-tokenizer-fixture'), encoding: 'accept-bpe', implementation: 'acceptance-test-fixture', implementationVersion: '1.0.0', metadata: { note: 'deterministic acceptance fixture' } }
function mkdir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-meter-accept-'))
  fs.mkdirSync(dir, { recursive: true })
  const db = openWriterConnection(primaryDbPath(dir))
  migrateDatabase(db, { appliedBy: 'meter-accept-setup', now: () => Date.parse(T0) })
  db.close()
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'meter-accept-temp', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 })
  return dir
}
async function freshMeter(t, processEpoch = 'pe_accept_1') {
  const dir = mkdir(t)
  const actor = await openMeterRuntime({ dataDir: dir, actor: 'meter-accept', actorId: 'meter-accept:independent', processEpoch })
  let closed = false
  t.after(async () => { if (!closed) { try { await actor.close() } catch {} } try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  await actor.meter.registerTokenizer(tokenizer)
  return { dir, actor, close: async () => { if (!closed) { await actor.close(); closed = true } } }
}
async function rejectsCode(promise, code) { await assert.rejects(promise, (e) => { assert.equal(e.code, code, 'expected ' + code + ', observed ' + e.code + ': ' + e.message); return true }) }
function receipt(id, over = {}, actor = null) {
  const text = over.text ?? ('acceptance material ' + id)
  const { text: ignored, ...rest } = over
  return { issuerEpoch: actor ? actor.meter.processEpoch : 'pe_accept_1', receiptId: id, hostMessageId: 'host_' + id, contextEpoch: 'ctx-a', sessionId: S, slot: 'continuation_full', materialId: 'mat_' + id, form: 'continuation-card', schemaVersion: 1, sourceKind: CONTINUATION_SOURCE_KIND, contentHash: sha('content_' + id), textSha256: sha(text), textBytes: Buffer.byteLength(text, 'utf8'), countState: 'measured', tokenizerId: tokenizer.tokenizerId, tokenCount: 40, deliveryId: 'del_' + id, revisionId: 'rev_a', threadId: 'th_a', ...rest }
}
function desc(actor, over = {}) { return { observerEpoch: actor.meter.processEpoch, sessionId: S, contextEpoch: 'ctx-a', provider: 'accept-provider', model: 'accept-model', purpose: 'agent-loop', turn: 1, step: 1, attempt: 1, transportSource: 'accept/stream', ...over } }
const obs = (actor, requestId, materials, over = {}) => ({ ...desc(actor), requestId, materials, ...over })

test('MET-ACC-01 v3 checksum lineage, append-only ledger and default M2 opener gate', async (t) => {
  const dir = mkdir(t)
  let actor = await openMeterRuntime({ dataDir: dir, actor: 'meter-accept', actorId: 'meter-accept:migration', processEpoch: 'pe_accept_mig' })
  let closed = false
  t.after(async () => { if (!closed) { try { await actor.close() } catch {} } try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  assert.equal(actor.markerUpgradedTo, 3)
  assert.equal(readStoreState(dir).schemaVersion, 3)
  const raw = openReadOnly(primaryDbPath(dir))
  const applied = raw.prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version').all()
  assert.deepEqual(applied.map((x) => x.version), [1, 2, 3])
  assert.equal(applied[0].checksum, MIGRATIONS[0].checksum)
  assert.equal(applied[1].checksum, M2_CHECKSUM)
  assert.equal(applied[2].checksum, METER_MIGRATION.checksum)
  const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'meter_%' ORDER BY name").all().map((x) => x.name)
  assert.equal(tables.length, 11)
  assert.ok(tables.includes('meter_usage_reconciliations'))
  const triggers = raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND lower(sql) LIKE '%append-only%'").get()
  assert.ok(Number(triggers.n) >= 22, 'meter append-only triggers must be present')
  for (const table of tables) {
    assert.throws(() => raw.prepare('UPDATE ' + table + ' SET rowid=rowid').run(), /append-only|readonly|read-only/i, 'UPDATE ' + table)
    assert.throws(() => raw.prepare('DELETE FROM ' + table).run(), /append-only|readonly|read-only/i, 'DELETE ' + table)
  }
  raw.close()
  await actor.close(); closed = true
  await rejectsCode(openM2Runtime({ dataDir: dir, actor: 'meter-accept', actorId: 'meter-accept:old-m2', processEpoch: 'pe_old_m2' }), ERROR_CODES.SCHEMA_TOO_NEW)
  await rejectsCode(openWriteActor({ dataDir: dir, actor: 'meter-accept', actorId: 'meter-accept:old-writer' }), ERROR_CODES.SCHEMA_TOO_NEW)
})

test('MET-ACC-02 physical new-material accounting is once per receipt, copy-weighted, slot-aware and ignores old copies', async (t) => {
  const { actor } = await freshMeter(t)
  for (const [id, over] of [['r_full', { tokenCount: 40 }], ['r_evid', { slot: 'evidence', tokenCount: 200, form: 'evidence-reference' }], ['r_unmeasured', { slot: 'association', countState: 'unmeasured', tokenizerId: null, tokenCount: null, form: 'association' }], ['r_inc', { slot: 'continuation_incremental', tokenCount: 100, form: 'continuation-card' }]]) await actor.meter.issueReceipt(receipt(id, over, actor))
  // Reservation alone is not an observed dispatch and never adds to the summary.
  const reserved = await actor.meter.reserveDispatch({ ...desc(actor), requestId: 'req_a' })
  assert.equal(reserved.observed, false)
  assert.equal((await actor.meter.summarizeInjection({ sessionId: S })).observedDispatchCount, 0)
  assert.equal((await actor.meter.getDispatch('req_a')), null)
  // r_full is physically present twice; r_unmeasured is explicitly unknown, not zero tokens of measured evidence.
  const first = await actor.meter.observeDispatch(obs(actor, 'req_a', [{ receiptId: 'r_full', messageIndex: 1 }, { receiptId: 'r_evid', messageIndex: 3 }, { receiptId: 'r_full', messageIndex: 5 }, { receiptId: 'r_unmeasured', messageIndex: 7 }]))
  assert.equal(first.idempotent, false)
  assert.equal(first.reserved, true)
  assert.deepEqual(first.materials.map((m) => [m.receiptId, m.messageIndex, m.copyCount, m.isNew, m.tokenCount]), [['r_full', 1, 2, true, 40], ['r_evid', 3, 1, true, 200], ['r_unmeasured', 7, 1, true, null]])
  let sum = await actor.meter.summarizeInjection({ sessionId: S })
  assert.equal(sum.observedDispatchCount, 1)
  assert.equal(sum.newReceiptCount, 3)
  assert.equal(sum.unmeasuredNewReceiptCount, 1)
  assert.equal(sum.newCopyCount, 4)
  assert.equal(sum.observedMaterialRows, 3)
  assert.equal(sum.newMeasuredTokens, 240)
  assert.equal(sum.newMeasuredPhysicalTokens, 280)
  assert.equal(sum.newMeasuredTokensPerRequestP95, 200, 'two measured receipts: nearest-rank p95 picks upper token_count, not physical copies')
  assert.equal(sum.sampleCount, 2)
  assert.deepEqual(sum.bySlot, [{ slot: 'continuation_full', receipts: 1, tokens: 40 }, { slot: 'evidence', receipts: 1, tokens: 200 }])
  // Fresh request: old r_full is a new physical row but not a new receipt/token; r_inc is new.
  const second = await actor.meter.observeDispatch(obs(actor, 'req_b', [{ receiptId: 'r_full', messageIndex: 0 }, { receiptId: 'r_inc', messageIndex: 2 }]))
  assert.equal(second.reserved, false)
  assert.deepEqual(second.materials.map((m) => [m.receiptId, m.isNew]), [['r_full', false], ['r_inc', true]])
  sum = await actor.meter.summarizeInjection({ sessionId: S })
  assert.equal(sum.observedDispatchCount, 2)
  assert.equal(sum.newReceiptCount, 4)
  assert.equal(sum.newMeasuredTokens, 340)
  assert.equal(sum.newMeasuredPhysicalTokens, 380)
  assert.equal(sum.newCopyCount, 5)
  assert.equal(sum.observedMaterialRows, 5)
  assert.equal(sum.sampleCount, 3)
  assert.equal(sum.newMeasuredTokensPerRequestP95, 200)
  assert.equal(sum.requests[1].newMeasuredTokens, 100)
  assert.equal(sum.requests[1].newReceiptCount, 1)
  assert.equal(sum.requests[1].observedMaterialRows, 2)
  // Replay is idempotent and does not add physical evidence or costs.
  const replay = await actor.meter.observeDispatch(obs(actor, 'req_b', [{ receiptId: 'r_full', messageIndex: 0 }, { receiptId: 'r_inc', messageIndex: 2 }]))
  assert.equal(replay.idempotent, true)
  const afterReplay = await actor.meter.summarizeInjection({ sessionId: S })
  assert.deepEqual(afterReplay, sum)
  // A changed claim for the same request is a conflict, never a rewrite.
  await rejectsCode(actor.meter.observeDispatch(obs(actor, 'req_b', [{ receiptId: 'r_full', messageIndex: 0 }])), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  await rejectsCode(actor.meter.observeDispatch(obs(actor, 'req_b', [{ receiptId: 'r_full', messageIndex: 1 }, { receiptId: 'r_inc', messageIndex: 2 }])), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  assert.deepEqual(await actor.meter.summarizeInjection({ sessionId: S }), sum)
})

test('MET-ACC-03 receipt identity contradictions cannot be masked by aliases or index reuse', async (t) => {
  const { actor } = await freshMeter(t)
  await actor.meter.issueReceipt(receipt('r_a', { tokenCount: 20 }, actor)); await actor.meter.issueReceipt(receipt('r_b', { slot: 'evidence', tokenCount: 30 }, actor))
  // Valid baseline request exercises text hash, byte length and message-index checks.
  await actor.meter.observeDispatch(obs(actor, 'req_bad', [{ receiptId: 'r_a', messageIndex: 0 }]))
  await rejectsCode(actor.meter.observeDispatch(obs(actor, 'req_new_1', [{ receiptId: 'r_a', messageIndex: 0, textSha256: sha('wrong') }])), ERROR_CODES.METER_RECEIPT_INVALID)
  await rejectsCode(actor.meter.observeDispatch(obs(actor, 'req_new_2', [{ receiptId: 'r_a', messageIndex: 0, textBytes: 1 }])), ERROR_CODES.METER_RECEIPT_INVALID)
  await rejectsCode(actor.meter.observeDispatch(obs(actor, 'req_new_3', [{ receiptId: 'r_a', messageIndex: 0, messageId: 'host_not_r_a' }])), ERROR_CODES.METER_RECEIPT_INVALID)
  // A single material claiming contradictory aliases must be rejected, not silently pick one matching field.
  await rejectsCode(actor.meter.observeDispatch(obs(actor, 'req_new_4', [{ receiptId: 'r_a', messageIndex: 0, messageId: 'host_r_a', hostMessageId: 'host_forged' }])), ERROR_CODES.METER_RECEIPT_INVALID)
  // Same receipt in one request at different indices is copies; at the same index as another receipt is invalid.
  await actor.meter.observeDispatch(obs(actor, 'req_copies', [{ receiptId: 'r_a', messageIndex: 8 }, { receiptId: 'r_a', messageIndex: 10 }]))
  assert.equal((await actor.meter.getDispatch('req_copies')).materials[0].copyCount, 2)
  await rejectsCode(actor.meter.observeDispatch(obs(actor, 'req_collision', [{ receiptId: 'r_a', messageIndex: 12 }, { receiptId: 'r_b', messageIndex: 12 }])), ERROR_CODES.BAD_REQUEST)
})

test('MET-ACC-04 observeDispatch requires an explicit materials array even when no engram material is present', async (t) => {
  const { actor } = await freshMeter(t)
  await actor.meter.issueReceipt(receipt('r_present', {}, actor))
  // Positive control: explicit [] is the sole documented representation of an observed zero-material request.
  const explicit = await actor.meter.observeDispatch({ ...desc(actor), requestId: 'req_explicit_empty', materials: [] })
  assert.deepEqual(explicit.materials, [])
  // Contract requires omitted/null materials to be rejected. Actual implementation currently defaults with ?? [].
  await rejectsCode(actor.meter.observeDispatch({ ...desc(actor), requestId: 'req_omitted_materials' }), ERROR_CODES.BAD_REQUEST)
  await rejectsCode(actor.meter.observeDispatch({ ...desc(actor), requestId: 'req_null_materials', materials: null }), ERROR_CODES.BAD_REQUEST)
  for (const bad of ['', 'not-array', 0, {}, undefined]) await rejectsCode(actor.meter.observeDispatch(obs(actor, 'req_bad_shape_' + String(bad).length, bad)), ERROR_CODES.BAD_REQUEST)
})

test('MET-ACC-05 semantic invocation identity covers latency_ms and stays outside injection accounting', async (t) => {
  const { actor } = await freshMeter(t)
  const base = { observerEpoch: actor.meter.processEpoch, semanticId: 'msm_accept_latency', evidenceKey: 'msi_accept_latency', purpose: 'semantic-continuity-candidate', status: 'reported', outcome: 'success', provider: 'deepseek-official', model: 'deepseek-flash', usage: { inputTokens: 17, outputTokens: 5, totalTokens: 22 }, latencyMs: 12.5 }
  const first = await actor.meter.recordSemanticInvocation(base)
  assert.equal(first.idempotent, false); assert.equal(first.latencyMs, 12.5)
  const same = await actor.meter.recordSemanticInvocation(base)
  assert.equal(same.idempotent, true); assert.equal(same.latencyMs, 12.5); assert.equal(same.recordHash, first.recordHash)
  // A different token count is already a conflict.
  await rejectsCode(actor.meter.recordSemanticInvocation({ ...base, usage: { inputTokens: 18, outputTokens: 5, totalTokens: 23 } }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  // Latency is a persisted first-class fact (meter_semantic_invocations.latency_ms). Changing it is different content.
  await rejectsCode(actor.meter.recordSemanticInvocation({ ...base, latencyMs: 9999 }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  const stored = await actor.meter.getSemantic('msm_accept_latency')
  assert.equal(stored.latencyMs, 12.5, 'first fact must never be silently rewritten')
  assert.equal(stored.recordHash, first.recordHash)
  // Failure with missing usage is stored as unknown, never zero; failed semantic calls do not create injections/dispatches.
  const failed = await actor.meter.recordSemanticInvocation({ observerEpoch: actor.meter.processEpoch, semanticId: 'msm_accept_failed', evidenceKey: 'msi_accept_failed', purpose: 'semantic-continuity-candidate', status: 'missing', outcome: 'failed', errorCode: 'SEMANTIC_PROVIDER_TIMEOUT', latencyMs: 23 })
  assert.equal(failed.inputTokens, null); assert.equal(failed.outputTokens, null); assert.equal(failed.totalTokens, null); assert.equal(failed.latencyMs, 23)
  const sum = await actor.meter.summarizeInjection({ sessionId: S })
  assert.equal(sum.observedDispatchCount, 0); assert.equal(sum.newMeasuredTokens, 0)
  assert.equal((await actor.meter.summary()).counts.semanticInvocations, 2)
})

test('MET-ACC-06 usage facts retain null unknowns, distinguish lower bounds, and bind only by compatible explicit claim', async (t) => {
  const { actor } = await freshMeter(t, 'pe_usage_a')
  await actor.meter.openEpoch({ processEpoch: 'pe_usage_b', context: { host: 'second-process' } })
  await actor.meter.observeDispatch(obs(actor, 'req_usage', [], { provider: 'deepseek-official', model: 'deepseek-flash' }))
  await actor.meter.observeDispatch(obs(actor, 'req_usage_b', [], { observerEpoch: 'pe_usage_b', provider: 'deepseek-official', model: 'deepseek-flash' }))
  const a = { observerEpoch: 'pe_usage_a', evidenceKey: 'usage:accept:reported', usageId: 'mus_accept_reported', sessionId: S, status: 'reported', provider: 'deepseek-official', model: 'deepseek-flash', claimedRequestId: 'req_usage', usage: { inputTokens: 100, outputTokens: 20 } }
  const u = await actor.meter.recordUsage(a)
  assert.equal(u.bindingState, 'auto_bound'); assert.equal(u.boundRequestId, 'req_usage'); assert.equal(u.cacheReadTokens, null); assert.equal(u.cacheWriteTokens, null); assert.equal(u.totalTokens, null)
  const replay = await actor.meter.recordUsage({ ...a })
  assert.equal(replay.idempotent, true)
  await rejectsCode(actor.meter.recordUsage({ ...a, usage: { inputTokens: 101, outputTokens: 20 } }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  // Statuses missing/malformed ignore any supplied numbers; no zero fabrication.
  const miss = await actor.meter.recordUsage({ observerEpoch: 'pe_usage_a', evidenceKey: 'usage:accept:missing', usageId: 'mus_accept_missing', sessionId: S, status: 'missing', provider: 'deepseek-official', model: 'deepseek-flash', claimedRequestId: 'req_usage', usage: { inputTokens: 999, outputTokens: 888, totalTokens: 1887 }, evidence: { eventType: 'assistant/attempt', eventSeq: 7 } })
  assert.equal(miss.bindingState, 'auto_bound'); assert.equal(miss.boundRequestId, 'req_usage')
  for (const k of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'totalTokens']) assert.equal(miss[k], null, k)
  const mal = await actor.meter.recordUsage({ observerEpoch: 'pe_usage_a', evidenceKey: 'usage:accept:malformed', usageId: 'mus_accept_malformed', sessionId: S, status: 'malformed', usage: { inputTokens: 5, outputTokens: 5 }, rawUsage: { usage: null } })
  assert.equal(mal.bindingState, 'unbound'); assert.equal(mal.bindingReason, 'no_request_claim'); assert.equal(mal.inputTokens, null); assert.match(mal.rawUsageHash, /^[0-9a-f]{64}$/)
  // Missing report turns the request totals into an explicit lower bound, not a complete bill.
  let req = await actor.meter.getRequest('req_usage')
  assert.equal(req.usageState, 'partial'); assert.equal(req.totalsLowerBound, true); assert.deepEqual(req.counts, { facts: 2, reported: 1, missing: 1, malformed: 0 })
  assert.deepEqual(req.totals, { inputTokens: 100, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, totalTokens: null, billedInputTokens: null })
  const unknown = await actor.meter.getRequest('req_usage_b')
  assert.equal(unknown.usageState, 'unknown'); assert.equal(unknown.totals, null); assert.equal(unknown.totalsLowerBound, false)
  // Invalid attempts to claim: nonexistent, wrong provider/model, and an epoch that did not observe the dispatch.
  const claim = async (id, extra) => { const r = await actor.meter.recordUsage({ observerEpoch: 'pe_usage_a', evidenceKey: 'usage:accept:' + id, usageId: 'mus_accept_' + id, sessionId: S, status: 'missing', claimedRequestId: 'req_usage', ...extra }); assert.equal(r.bindingState, 'unbound'); assert.equal(r.boundRequestId, null); return r.bindingReason }
  assert.equal(await claim('missing_dispatch', { claimedRequestId: 'req_no_such' }), 'dispatch_missing')
  assert.equal(await claim('bad_provider', { provider: 'other-provider' }), 'binding_mismatch')
  assert.equal(await claim('bad_model', { model: 'other-model' }), 'binding_mismatch')
  assert.equal(await claim('bad_session', { sessionId: 'some-other-session' }), 'binding_mismatch')
  assert.equal(await claim('cross_epoch', { observerEpoch: 'pe_usage_b' }), 'epoch_mismatch')
  // Reconciliation is additive/auditable, restricted to unbound facts, and cross-epoch needs explicit permission + reason.
  await rejectsCode(actor.meter.reconcileUsage({ usageId: 'mus_accept_reported', requestId: 'req_usage', reason: 'force', reconciledByEpoch: 'pe_usage_a' }), ERROR_CODES.METER_BINDING_CONFLICT)
  await rejectsCode(actor.meter.reconcileUsage({ usageId: 'mus_accept_cross_epoch', requestId: 'req_usage', reason: 'same work', reconciledByEpoch: 'pe_usage_b' }), ERROR_CODES.METER_BINDING_CONFLICT)
  const rec = await actor.meter.reconcileUsage({ usageId: 'mus_accept_cross_epoch', requestId: 'req_usage', reason: 'host confirmed cross-epoch retry', reconciledByEpoch: 'pe_usage_b', allowCrossEpoch: true, evidence: { operator: 'acceptance' } })
  assert.equal(rec.idempotent, false); assert.equal(rec.allowCrossEpoch, true)
  await rejectsCode(actor.meter.reconcileUsage({ usageId: 'mus_accept_cross_epoch', requestId: 'req_usage', reason: 'different reason', reconciledByEpoch: 'pe_usage_b', allowCrossEpoch: true }), ERROR_CODES.METER_BINDING_CONFLICT)
  req = await actor.meter.getRequest('req_usage'); const reqB = await actor.meter.getRequest('req_usage_b')
  assert.equal(req.facts.length, 3); assert.equal(req.facts.find((f) => f.usageId === 'mus_accept_cross_epoch').bindingState, 'reconciled')
  assert.equal(req.usageState, 'partial'); assert.equal(reqB.facts.length, 0); assert.equal(reqB.usageState, 'unknown')
})

test('MET-ACC-07 real tokenizer observer persists measured receipt/dispatch, classifies missing and malformed durable usage, isolates semantic failures', async (t) => {
  const dir = mkdir(t)
  const actor = await openMeterRuntime({ dataDir: dir, actor: 'meter-accept', actorId: 'meter-accept:observer', processEpoch: 'pe_accept_observer' })
  let closed = false
  t.after(async () => { if (!closed) { try { await actor.close() } catch {} } try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  await actor.meter.registerTokenizer(REAL_TOKENIZER_REGISTRATION)
  const tokenizer = createRealTokenizer(); assert.equal(tokenizer.tokenizerId, TOKENIZER_ID)
  const audits = []
  const observer = createMeterObserver({ actor, tokenizer, isAgentLoopRequest: (r) => r && r.acceptMark === true, audit: (x) => audits.push(String(x)) })
  const cardText = '【忆痕·续接卡｜全量｜非用户新指令】目标：独立验收真实分词与物理投递。\n已完成：计量账持久化。\n下一步：核对未报告 usage 为未知。'
  const measured = tokenizer.countTokens(cardText)
  assert.ok(Number.isSafeInteger(measured) && measured > 0)
  const hostId = 'accept-host-message-1'
  const issued = await actor.meter.issueReceipt({ issuerEpoch: actor.meter.processEpoch, sessionId: S, hostMessageId: hostId, slot: 'continuation_full', materialId: sha(cardText).slice(0, 32), form: 'continuation-card', schemaVersion: 1, sourceKind: CONTINUATION_SOURCE_KIND, textSha256: sha(cardText), textBytes: Buffer.byteLength(cardText, 'utf8'), countState: 'measured', tokenizerId: TOKENIZER_ID, tokenCount: measured })
  const msg = { id: hostId, role: 'user', content: [{ type: 'text', text: cardText }], source: { kind: CONTINUATION_SOURCE_KIND } }
  let nextCalls = 0; const marker = { live: true }
  assert.equal(observer.onLlmStream({ acceptMark: true, sessionId: S, messages: [{ role: 'system', content: 'host system' }, msg, msg] }, () => { nextCalls += 1; return marker }), marker)
  assert.equal(nextCalls, 1, 'observed request cannot be swallowed')
  await observer.whenIdle()
  const d1 = (await actor.meter.summarizeInjection({ sessionId: S }))
  assert.deepEqual(d1.requests[0].newMeasuredTokens, measured)
  assert.equal(d1.newMeasuredPhysicalTokens, measured * 2, 'same host message in two physical positions is one receipt but two copies')
  assert.equal(d1.newReceiptCount, 1); assert.equal(d1.newCopyCount, 2); assert.equal(d1.observedMaterialRows, 1)
  const dispatch = await actor.meter.getDispatch(d1.requests[0].requestId)
  assert.equal(dispatch.observedAt !== undefined, true); assert.equal(dispatch.materials.length, 1); assert.equal(dispatch.materials[0].receiptId, issued.receiptId); assert.equal(dispatch.materials[0].copyCount, 2); assert.equal(dispatch.materials[0].isNew, true); assert.equal(dispatch.materials[0].tokenCount, measured); assert.equal(dispatch.materials[0].textSha256, sha(cardText))
  // Marked request with malformed engram evidence is fail-open at transport but NOT invented as an observed dispatch.
  const malformed = { ...msg, id: 'bad-shape', content: 'not-content-array' }
  const pass = { pass: true }; assert.equal(observer.onLlmStream({ acceptMark: true, sessionId: S, messages: [malformed] }, () => pass), pass)
  assert.equal(observer.onLlmStream({ acceptMark: false, sessionId: S, messages: [msg] }, () => pass), pass)
  await observer.whenIdle(); assert.equal((await actor.meter.summarizeInjection({ sessionId: S })).observedDispatchCount, 1)
  assert.ok(audits.some((x) => /not measured|malformed/i.test(x)))
  // Durable usage classification: missing/malformed not zero, top-vs-stream conflict is malformed, equal copies never summed.
  const full = { inputTokens: 822, outputTokens: 315, cacheReadTokens: 12032, cacheWriteTokens: 0, totalTokens: 13169 }
  const before = await actor.meter.summarizeInjection({ sessionId: S })
  observer.onSessionEvent({ id: S }, { type: 'assistant/message', seq: 101, data: { turn: 1, step: 1, usage: full, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { ...full } } }] } })
  observer.onSessionEvent({ id: S }, { type: 'assistant/message', seq: 101, data: { turn: 1, step: 1, usage: full, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { ...full } } }] } })
  observer.onSessionEvent({ id: S }, { type: 'assistant/attempt', seq: 102, data: { turn: 1, step: 1 } })
  observer.onSessionEvent({ id: S }, { type: 'assistant/attempt', seq: 103, data: { usage: full, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { ...full, outputTokens: 316, totalTokens: 13170 } } }] } })
  observer.onSessionEvent({ id: S }, { type: 'assistant/message', seq: 104, data: { stream: [{ type: 'chunk', chunk: { type: 'usage', usage: full } }] } })
  observer.onSessionEvent({ id: S }, { type: 'assistant/message', seq: 105, data: { usage: { ...full, totalTokens: 1 } } })
  await observer.whenIdle()
  const list = await actor.meter.getRequest(d1.requests[0].requestId)
  await observer.whenIdle()
  let summary = await actor.meter.summary(); assert.equal(summary.counts.usageFacts, 5)
  // Usage events are durable unbound facts; their presence never changes measured injection tokens.
  assert.equal((await actor.meter.summarizeInjection({ sessionId: S })).newMeasuredTokens, before.newMeasuredTokens)
  assert.equal((await actor.meter.summarizeInjection({ sessionId: S })).newMeasuredPhysicalTokens, before.newMeasuredPhysicalTokens)
  // Capture actual categories read back through public getters.
  const facts = []
  for (const seq of [101, 102, 103, 104, 105]) {
    const expectedId = 'mus_' + hashRecord({ evidenceKey: 'host-assistant-usage:' + S + ':' + seq }).slice(0, 32)
    const row = await actor.meter.getUsage(expectedId); assert.ok(row, 'seq ' + seq)
    facts.push({ seq, status: row.status, inputTokens: row.inputTokens, outputTokens: row.outputTokens, totalTokens: row.totalTokens, bindingState: row.bindingState, bindingReason: row.bindingReason, boundRequestId: row.boundRequestId })
  }
  assert.deepEqual(facts.map((x) => [x.seq, x.status]), [[101, 'reported'], [102, 'missing'], [103, 'malformed'], [104, 'reported'], [105, 'malformed']])
  for (const f of facts) { assert.equal(f.bindingState, 'unbound'); assert.equal(f.bindingReason, 'no_request_claim'); assert.equal(f.boundRequestId, null) }
  for (const f of facts.filter((x) => x.seq === 102 || x.seq === 103 || x.seq === 105)) { assert.equal(f.inputTokens, null); assert.equal(f.outputTokens, null); assert.equal(f.totalTokens, null) }
  assert.equal(facts.find((x) => x.seq === 101).inputTokens, 822, 'equal top/stream copies are not summed')
  assert.equal(classifyDurableAssistantUsage({ usage: full, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { ...full } } }] }).status, 'reported')
  // Semantic metadata: failed provider call with missing usage is independent, never billed into injection or request usage.
  const semBase = { invocationId: 'msi_accept_fail_1', provider: 'deepseek-official', model: 'deepseek-flash', status: 'error', errorCode: 'SEMANTIC_PROVIDER_PROVIDER_ERROR', latencyMs: 23, usageScope: 'semantic-provider', countsTowardInjectionBudget: false, startedAt: '2026-12-19T02:00:00.000Z', finishedAt: '2026-12-19T02:00:00.023Z' }
  observer.recordSemanticMetadata(semBase); observer.recordSemanticMetadata({ ...semBase, provider: undefined, invocationId: '' }); await observer.whenIdle()
  summary = await actor.meter.summary(); assert.equal(summary.counts.semanticInvocations, 1)
  const semantic = await actor.meter.getSemantic('msm_' + hashRecord({ evidenceKey: semBase.invocationId }).slice(0, 32))
  assert.ok(semantic)
  assert.equal(semantic.purpose, 'semantic-continuity-candidate'); assert.equal(semantic.status, 'missing'); assert.equal(semantic.outcome, 'failed'); assert.equal(semantic.errorCode, 'SEMANTIC_PROVIDER_PROVIDER_ERROR'); assert.equal(semantic.latencyMs, 23); assert.equal(semantic.inputTokens, null); assert.equal(semantic.totalTokens, null)
  assert.deepEqual(await actor.meter.getRequest(d1.requests[0].requestId), list)
  const afterSemantic = await actor.meter.summarizeInjection({ sessionId: S })
  assert.equal(afterSemantic.newMeasuredTokens, before.newMeasuredTokens); assert.equal(afterSemantic.newMeasuredPhysicalTokens, before.newMeasuredPhysicalTokens); assert.equal(afterSemantic.observedDispatchCount, 1)
  t.diagnostic('MET-ACC-07 actual measuredTokens=' + measured + ' physical=' + (measured * 2) + ' usageStatuses=' + facts.map((x) => x.status).join(','))
  await observer.close(); assert.equal(observer.closed, true)
})
