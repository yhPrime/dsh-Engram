import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { canonicalJson, sha256Hex } from '../event/event-log.js'
import { openWriterConnection, openReadOnly, readSchemaVersion } from '../persistence/driver.js'
import { migrateDatabase, MIGRATIONS } from '../persistence/migrations.js'
import { M2_CHECKSUM } from '../persistence/m2-migrations.js'
import { M2_PERSISTENCE_OPS } from '../persistence/m2-ops.js'
import { METER_MIGRATION, METER_SCHEMA_VERSION } from '../persistence/meter-schema.js'
import { assertMeterSchema, migrateMeterDatabase } from '../persistence/meter-migrations.js'
import { EventEmitter } from 'node:events'
import { openMeterRuntime } from '../persistence/meter-runtime.js'
import { openM2Runtime } from '../persistence/m2-runtime.js'
import { openM2ReadIndex } from '../persistence/m2-read-index.js'
import { openReadIndex } from '../persistence/read-index.js'
import { openWriteActor } from '../persistence/write-actor.js'
import { createContinuityJournal } from '../continuity/ingest.js'
import { createHostBridge } from '../continuity/host-bridge.js'
import { createContinuityAssembler } from '../continuity/assembler.js'
import { getReceipt, listReceipts, getUsage, getRequest, createMeterReadRepository, METER_PERSISTENCE_OPS } from '../persistence/meter-repository.js'
import { primaryDbPath, readStoreState, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js'
import { ERROR_CODES } from '../persistence/errors.js'

const sha = text => crypto.createHash('sha256').update(text).digest('hex')
const T0 = '2026-12-19T02:00:00.000Z'
const retained = []
process.once('exit', () => { for (const dir of retained) { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } } })
function tempDir(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m2-meter-')); retained.push(dir); t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } }); return dir }
function makeM1Dir(dir, generation = 'meter-test-gen') {
  fs.mkdirSync(dir, { recursive: true })
  const db = openWriterConnection(primaryDbPath(dir))
  migrateDatabase(db, { appliedBy: 'meter-test-setup', now: () => Date.parse(T0) }); db.close()
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation, schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 })
}
function opts(dir, extra = {}) { return { dataDir: dir, actor: 'm2-meter-test', actorId: 'm2-meter:test', ...extra } }
async function rejectsCode(promise, code) { await assert.rejects(promise, e => { assert.equal(e.code, code, 'expected ' + code + ', got ' + e.code + ': ' + e.message); return true }) }
const tokenizer = { tokenizerId: 'tok_official_v4', kind: 'model_asset', modelFamily: 'deepseek', modelRevision: 'v4', assetSha256: sha('official-tokenizer-asset'), encoding: 'deepseek-v4-bpe', implementation: '@dsh-engram/test-adapter', implementationVersion: '1.0.0', metadata: { vocabSize: 123456, specialTokens: 8 } }
const SESSION = 'session-meter-1'
function receiptInput(actor, receiptId, over = {}) {
  const text = over.text || ('material text for ' + receiptId)
  const { text: ignored, ...rest } = over
  return { issuerEpoch: actor.meter.processEpoch, receiptId, hostMessageId: 'host_' + receiptId, contextEpoch: 'ctx-1', sessionId: SESSION, slot: 'continuation_full', materialId: 'mat_' + receiptId, form: 'continuation-card', schemaVersion: 1, sourceKind: 'engram-continuation-card', contentHash: sha('content-' + receiptId), textSha256: sha(text), textBytes: Buffer.byteLength(text), countState: 'measured', tokenizerId: tokenizer.tokenizerId, tokenCount: 100, deliveryId: 'del_' + receiptId, revisionId: 'rev_1', threadId: 'th_1', ...rest }
}
function descriptor(actor, over = {}) { return { observerEpoch: actor.meter.processEpoch, sessionId: SESSION, contextEpoch: 'ctx-1', provider: 'deepseek-official', model: 'deepseek-flash', purpose: 'turn', turn: 1, step: 1, attempt: 1, transportSource: 'llm/stream', ...over } }
async function freshMeter(t, processEpoch = 'pe_test_1', extra = {}) {
  const dir = tempDir(t); makeM1Dir(dir)
  const actor = await openMeterRuntime(opts(dir, { processEpoch, ...extra }))
  let closed = false; t.after(async () => { if (!closed) { try { await actor.close() } catch { /* ignore */ } } })
  await actor.meter.registerTokenizer(tokenizer)
  return { dir, actor, close: async () => { if (!closed) { await actor.close(); closed = true } } }
}
const sleep = ms => new Promise(r => setTimeout(r, ms))

test('METER-01 additive v3 migration from a v2 store is checked, backed up, idempotent and keeps old default openers gated', async t => {
  const dir = tempDir(t); makeM1Dir(dir); const generation = readStoreState(dir).generation
  let m2 = await openM2Runtime(opts(dir)); assert.equal((await m2.stats()).schemaVersion, 2); await m2.close()
  const dbPath = primaryDbPath(dir); const backupPath = path.join(dir, 'v2-before-meter.sqlite3')
  const backupConnection = openWriterConnection(dbPath); backupConnection.exec("VACUUM INTO '" + backupPath.replace(/'/g, "''") + "'"); backupConnection.close()
  const backup = openReadOnly(backupPath); assert.equal(readSchemaVersion(backup), 2); assert.equal(backup.prepare('SELECT checksum FROM schema_migrations WHERE version=2').get().checksum, M2_CHECKSUM); backup.close()
  const actor = await openMeterRuntime(opts(dir, { processEpoch: 'pe_mig', processContext: { pid: 4242, mode: 'test' } })); let closed = false; t.after(async () => { if (!closed) await actor.close() })
  assert.equal(actor.markerUpgradedTo, 3); assert.equal(actor.meter.ready, true); assert.equal(actor.meter.processEpoch, 'pe_mig')
  const marker = readStoreState(dir); assert.equal(marker.schemaVersion, 3); assert.equal(marker.generation, generation); assert.equal(marker.backend, 'sqlite')
  const st = await actor.stats(); assert.equal(st.schemaVersion, 3); assert.ok(st.ops.includes('meter.read.receipt')); assert.ok(st.ops.includes('meter.usage.reconcile')); for (const name of Object.keys(METER_PERSISTENCE_OPS)) assert.ok(st.ops.includes(name), name)
  assert.equal(MIGRATIONS.length, 1); assert.equal(MIGRATIONS[0].version, 1); assert.match(MIGRATIONS[0].checksum, /^[0-9a-f]{64}$/); assert.equal(METER_SCHEMA_VERSION, 3); assert.equal(METER_MIGRATION.name, 'm3-meter-ledger'); assert.match(METER_MIGRATION.checksum, /^[0-9a-f]{64}$/)
  assert.equal(METER_MIGRATION.checksum, '0c643835607a60b9335e2627279e2793d3ea03d4d7c2730c0d6ea3fb9ad3b9a5')
  const raw = openReadOnly(dbPath); const summary = assertMeterSchema(raw); assert.equal(summary.schemaVersion, 3); assert.equal(summary.applied.length, 3); assert.equal(summary.applied[1].checksum, M2_CHECKSUM); assert.equal(summary.applied[2].checksum, METER_MIGRATION.checksum); assert.deepEqual(summary.applied.map(x => x.version), [1, 2, 3])
  const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'meter_%' ORDER BY name").all().map(r => r.name); assert.equal(tables.length, 11); for (const name of ['meter_epochs','meter_epoch_closures','meter_injection_receipts','meter_dispatch_reservations','meter_dispatches','meter_dispatch_materials','meter_usage_facts','meter_usage_reconciliations','meter_semantic_invocations','meter_tokenizer_retirements','meter_tokenizers']) assert.ok(tables.includes(name), name)
  for (const forbidden of ['work_threads','rules','deliverables']) { /* old M2 tables are untouched; no new future-domain tables are added by v3 */ }
  const migrationAudit = Number(raw.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action='m3.migrate'").get().n); assert.equal(migrationAudit, 1)
  for (const table of tables) assert.throws(() => raw.prepare('UPDATE ' + table + ' SET rowid=rowid').run(), /append-only|readonly/i, table); raw.close()
  // Idempotent reopen: same epoch/context is reused and no duplicate migration audit appears.
  await actor.close(); closed = true
  const again = await openMeterRuntime(opts(dir, { processEpoch: 'pe_mig', processContext: { pid: 4242, mode: 'test' } })); let againClosed = false; t.after(async () => { if (!againClosed) await again.close() })
  assert.equal(again.markerUpgradedTo, undefined); const epoch = await again.meter.openEpoch({ processEpoch: 'pe_mig', context: { pid: 4242, mode: 'test' } }); assert.equal(epoch.idempotent, true); assert.equal(epoch.context.mode, 'test')
  await rejectsCode(again.meter.openEpoch({ processEpoch: 'pe_mig', context: { pid: 9999 } }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  const raw2 = openReadOnly(dbPath); assert.equal(Number(raw2.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action='m3.migrate'").get().n), 1); raw2.close()
  // The untouched pre-migration backup is still v2 and restorable.
  const restored = openReadOnly(backupPath); assert.equal(readSchemaVersion(restored), 2); assert.throws(() => assertMeterSchema(restored)); restored.close()
  // Tampered v3 checksum is rejected on verification and explicit migration.
  const tamperedPath = path.join(dir, 'tampered.sqlite3'); fs.copyFileSync(dbPath, tamperedPath); for (const suffix of ['-wal','-shm']) { try { fs.copyFileSync(dbPath + suffix, tamperedPath + suffix) } catch { /* ignore */ } }
  const tamperdb = openWriterConnection(tamperedPath); tamperdb.exec("UPDATE schema_migrations SET checksum='" + '0'.repeat(64) + "' WHERE version=3"); assert.throws(() => assertMeterSchema(tamperdb)); assert.throws(() => migrateMeterDatabase(tamperdb, { appliedBy: 'meter-test' })); tamperdb.close()
  await again.close(); againClosed = true
  // Once opt-in v3 is active, default M1/M2 openers refuse it instead of guessing.
  await rejectsCode(openM2Runtime(opts(dir, { processEpoch: 'pe_refuse' })), ERROR_CODES.SCHEMA_TOO_NEW)
  await rejectsCode(openWriteActor(opts(dir)), ERROR_CODES.SCHEMA_TOO_NEW)
})
test('METER-02 tokenizer asset identity, receipt issuance and typed failures', async t => {
  const { dir, actor, close } = await freshMeter(t, 'pe_receipts')
  const reg = await actor.meter.registerTokenizer(tokenizer); assert.equal(reg.idempotent, true); assert.equal(reg.assetSha256, tokenizer.assetSha256); assert.deepEqual(reg.metadata, tokenizer.metadata)
  await rejectsCode(actor.meter.registerTokenizer({ ...tokenizer, assetSha256: sha('other asset') }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  const badAsset = await actor.meter.registerTokenizer({ ...tokenizer, tokenizerId: 'tok_other', kind: 'model_asset' }).catch(e => e); assert.equal(badAsset.code, undefined) // registering a distinct id is allowed
  const unknownMeasured = { ...receiptInput(actor, 'r_unknown_tok'), tokenizerId: 'tok_missing' }; await rejectsCode(actor.meter.issueReceipt(unknownMeasured), ERROR_CODES.METER_TOKENIZER_UNKNOWN)
  const r1in = receiptInput(actor, 'r1', { text: 'rules: always verify locally', tokenCount: 100 }); const r1 = await actor.meter.issueReceipt(r1in); assert.equal(r1.idempotent, false); assert.equal(r1.countState, 'measured'); assert.equal(r1.tokenCount, 100); assert.equal(r1.issuerEpoch, 'pe_receipts'); assert.match(r1.recordHash, /^[0-9a-f]{64}$/); assert.equal('text' in r1, false)
  const r1again = await actor.meter.issueReceipt(r1in); assert.equal(r1again.idempotent, true); assert.equal(r1again.recordHash, r1.recordHash)
  await rejectsCode(actor.meter.issueReceipt({ ...r1in, tokenCount: 101 }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  const rUn = receiptInput(actor, 'r_unmeasured', { slot: 'evidence', materialId: 'mat_reserved', countState: 'unmeasured', tokenizerId: null, tokenCount: null, reportedTokenizerId: 'preflight', reportedTokenCount: 281 }); const un = await actor.meter.issueReceipt(rUn); assert.equal(un.countState, 'unmeasured'); assert.equal(un.tokenizerId, null); assert.equal(un.tokenCount, null); assert.equal(un.reportedTokenizerId, 'preflight'); assert.equal(un.reportedTokenCount, 281)
  await assert.rejects(actor.meter.issueReceipt({ ...r1in, receiptId: 'r_bad_count', hostMessageId: 'host_bad', tokenizerId: null }), e => e.code === ERROR_CODES.BAD_REQUEST); await rejectsCode(actor.meter.issueReceipt({ ...r1in, receiptId: 'r_bad_slot', hostMessageId: 'host_bad', slot: 'planned' }), ERROR_CODES.BAD_REQUEST); await rejectsCode(actor.meter.issueReceipt({ ...r1in, receiptId: 'r_bad_sha', hostMessageId: 'host_bad', textSha256: 'abc' }), ERROR_CODES.BAD_REQUEST)
  // A receipt may be looked up by id or listed by session/context/delivery even before any observation (survives reopen below).
  const fetched = await actor.meter.getReceipt('r1'); assert.equal(fetched.recordHash, r1.recordHash); assert.equal(await actor.meter.getReceipt('r_missing'), null)
  const listed = await actor.meter.listReceipts({ sessionId: SESSION, contextEpoch: 'ctx-1', deliveryId: 'del_r1' }); assert.equal(listed.total, 1); assert.equal(listed.items[0].receiptId, 'r1'); assert.equal((await actor.meter.listReceipts({ sessionId: SESSION })).total, 2); assert.equal((await actor.meter.listReceipts({ sessionId: SESSION, slot: 'evidence' })).items[0].receiptId, 'r_unmeasured')
  await actor.meter.retireTokenizer(tokenizer.tokenizerId, { reason: 'test replacement' }); await rejectsCode(actor.meter.issueReceipt(receiptInput(actor, 'r_after_retire')), ERROR_CODES.METER_TOKENIZER_RETIRED)
  const retryAfterRetire = await actor.meter.issueReceipt(r1in); assert.equal(retryAfterRetire.idempotent, true); assert.ok(retryAfterRetire.retiredAt)
  await actor.meter.closeEpoch('pe_receipts', { reason: 'receipt test done' }); await rejectsCode(actor.meter.issueReceipt(receiptInput(actor, 'r_after_close')), ERROR_CODES.METER_EPOCH_CLOSED)
  await close()
  const reopened = await openMeterRuntime(opts(dir, { processEpoch: 'pe_receipts' })).catch(e => e); assert.equal(reopened.code, ERROR_CODES.METER_EPOCH_CLOSED, 'opening a closed epoch must be refused')
})
test('METER-03 physical observation is distinct from receipt reservation; duplicates and conflicts are checked', async t => {
  const { actor } = await freshMeter(t, 'pe_observe')
  const r1 = await actor.meter.issueReceipt(receiptInput(actor, 'r1', { tokenCount: 100 }))
  const r2 = await actor.meter.issueReceipt(receiptInput(actor, 'r2', { slot: 'evidence', tokenCount: 200 }))
  const r3 = await actor.meter.issueReceipt(receiptInput(actor, 'r3', { slot: 'protected_rules', tokenCount: 400 }))
  const r4 = await actor.meter.issueReceipt(receiptInput(actor, 'r4', { slot: 'evidence', countState: 'unmeasured', tokenizerId: null, tokenCount: null }))
  let summary = await actor.meter.summarizeInjection({ sessionId: SESSION }); assert.equal(summary.observedDispatchCount, 0); assert.equal(summary.newMeasuredTokens, 0); assert.equal(summary.newMeasuredTokensPerRequestP95, null); assert.equal(summary.observedMaterialRows, 0); assert.deepEqual(summary.bySlot, [])
  const d1 = descriptor(actor, { turn: 1, step: 1, attempt: 1 }); const reserved = await actor.meter.reserveDispatch({ ...d1, requestId: 'req_1' }); assert.equal(reserved.idempotent, false); assert.equal(reserved.observed, false)
  const reservedAgain = await actor.meter.reserveDispatch({ ...d1, requestId: 'req_1' }); assert.equal(reservedAgain.idempotent, true)
  await rejectsCode(actor.meter.reserveDispatch({ ...d1, requestId: 'req_1', model: 'different-model' }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  summary = await actor.meter.summarizeInjection({ sessionId: SESSION }); assert.equal(summary.observedDispatchCount, 0, 'a reservation is not physical injection'); assert.equal(await actor.meter.getDispatch('req_1'), null)
  const badHash = await actor.meter.observeDispatch({ ...d1, requestId: 'req_bad_hash', materials: [{ receiptId: r1.receiptId, messageIndex: 0, textSha256: sha('wrong physical text') }] }).catch(e => e); assert.equal(badHash.code, ERROR_CODES.METER_RECEIPT_INVALID); assert.equal(await actor.meter.getDispatch('req_bad_hash'), null)
  await rejectsCode(actor.meter.observeDispatch({ ...d1, requestId: 'req_unknown', materials: [{ receiptId: 'r_missing', messageIndex: 0 }] }), ERROR_CODES.METER_RECEIPT_UNKNOWN)
  await rejectsCode(actor.meter.observeDispatch({ ...d1, requestId: 'req_same_index', materials: [{ receiptId: r1.receiptId, messageIndex: 0 }, { receiptId: r2.receiptId, messageIndex: 0 }] }), ERROR_CODES.BAD_REQUEST)
  // Two copies of the same receipt in one final options.messages count as one new receipt, not two new tokens.
  const obs1 = await actor.meter.observeDispatch({ ...d1, requestId: 'req_1', materials: [{ receiptId: r1.receiptId, messageIndex: 0, messageId: 'host_r1' }, { receiptId: r1.receiptId, messageIndex: 2 }, { receiptId: r2.receiptId, messageIndex: 3 }] }); assert.equal(obs1.idempotent, false); assert.equal(obs1.materials.length, 2); assert.equal(obs1.materials[0].receiptId, 'r1'); assert.equal(obs1.materials[0].messageIndex, 0); assert.equal(obs1.materials[0].lastMessageIndex, 2); assert.equal(obs1.materials[0].copyCount, 2); assert.equal(obs1.materials[0].isNew, true); assert.equal(obs1.materials[1].receiptId, 'r2'); assert.equal(obs1.materials[1].isNew, true); assert.equal(obs1.reserved, true)
  const reobs = await actor.meter.observeDispatch({ ...d1, requestId: 'req_1', materials: [{ receiptId: r1.receiptId, messageIndex: 0 }, { receiptId: r1.receiptId, messageIndex: 2 }, { receiptId: r2.receiptId, messageIndex: 3 }] }); assert.equal(reobs.idempotent, true); assert.deepEqual(reobs.materials, obs1.materials)
  await rejectsCode(actor.meter.observeDispatch({ ...d1, requestId: 'req_1', materials: [{ receiptId: r1.receiptId, messageIndex: 0 }] }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  await rejectsCode(actor.meter.observeDispatch({ ...d1, requestId: 'req_1', model: 'other-model', materials: [{ receiptId: r1.receiptId, messageIndex: 0 }, { receiptId: r1.receiptId, messageIndex: 2 }, { receiptId: r2.receiptId, messageIndex: 3 }] }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  const d2 = descriptor(actor, { turn: 1, step: 2, attempt: 1 }); const obs2 = await actor.meter.observeDispatch({ ...d2, requestId: 'req_2', materials: [{ receiptId: r1.receiptId, messageIndex: 0 }, { receiptId: r3.receiptId, messageIndex: 1 }] }); assert.equal(obs2.materials[0].isNew, false, 'the same physical engram message seen in a later request is not new again'); assert.equal(obs2.materials[0].tokenCount, 100); assert.equal(obs2.materials[1].isNew, true); assert.equal(obs2.materials[1].tokenCount, 400)
  const d3 = descriptor(actor, { turn: 1, step: 3, attempt: 1 }); const obs3 = await actor.meter.observeDispatch({ ...d3, requestId: 'req_3', materials: [{ receiptId: r4.receiptId, messageIndex: 0 }] }); assert.equal(obs3.materials[0].isNew, true); assert.equal(obs3.materials[0].countState, 'unmeasured'); assert.equal(obs3.materials[0].tokenCount, null)
  summary = await actor.meter.summarizeInjection({ sessionId: SESSION }); assert.equal(summary.observedDispatchCount, 3); assert.equal(summary.newMeasuredTokens, 700); assert.equal(summary.newMeasuredPhysicalTokens, 800); assert.equal(summary.newReceiptCount, 4); assert.equal(summary.newCopyCount, 5); assert.equal(summary.unmeasuredNewReceiptCount, 1); assert.equal(summary.observedMaterialRows, 5); assert.equal(summary.sampleCount, 3); assert.equal(summary.newMeasuredTokensPerRequestP95, 400); assert.deepEqual(summary.requests.map(r => [r.requestId, r.newMeasuredTokens, r.newReceiptCount, r.unmeasuredNewReceiptCount]), [['req_1', 300, 2, 0], ['req_2', 400, 1, 0], ['req_3', 0, 1, 1]]); assert.deepEqual(summary.bySlot, [{ slot: 'continuation_full', receipts: 1, tokens: 100 }, { slot: 'evidence', receipts: 1, tokens: 200 }, { slot: 'protected_rules', receipts: 1, tokens: 400 }])
  const all = await actor.meter.listMaterials({ sessionId: SESSION }); assert.equal(all.total, 5); assert.equal((await actor.meter.listMaterials({ isNew: true })).total, 4); assert.equal((await actor.meter.listMaterials({ isNew: false }))[0], undefined); const old = await actor.meter.listMaterials({ isNew: false }); assert.equal(old.total, 1); assert.equal(old.items[0].requestId, 'req_2'); assert.equal(old.items[0].receiptId, 'r1'); assert.equal((await actor.meter.listMaterials({ slot: 'protected_rules' })).total, 1); assert.equal((await actor.meter.listMaterials({ countState: 'unmeasured' })).items[0].receiptId, 'r4'); await rejectsCode(actor.meter.listMaterials({ limit: 10001 }), ERROR_CODES.BAD_REQUEST)
  const req1 = await actor.meter.getRequest('req_1'); assert.equal(req1.usageState, 'unknown'); assert.equal(req1.totals, null); assert.deepEqual(req1.facts, []); assert.equal(req1.materials.length, 2); assert.equal(await actor.meter.getRequest('req_never'), null)
  const listed = await actor.meter.listReceipts({ sessionId: SESSION }); assert.equal(listed.total, 4); assert.deepEqual(listed.items.map(r => r.receiptId), ['r1', 'r2', 'r3', 'r4']); assert.equal((await actor.meter.getReceipt('r1')).recordHash, r1.recordHash)
})

test('METER-04 usage facts are additive per terminal, unknown != zero, auto-bind is strict, reconciliation is explicit, semantic is separate', async t => {
  const { actor } = await freshMeter(t, 'pe_usage')
  for (const [requestId, d] of [['req_A', descriptor(actor, { turn: 1, step: 1, attempt: 1 })], ['req_B', descriptor(actor, { turn: 1, step: 2, attempt: 1 })], ['req_C', descriptor(actor, { turn: 1, step: 3, attempt: 1 })]]) await actor.meter.observeDispatch({ ...d, requestId, materials: [] })
  const base = { observerEpoch: actor.meter.processEpoch, sessionId: SESSION, provider: 'deepseek-official', model: 'deepseek-flash', turn: 1, step: 1, attempt: 1, evidence: { kind: 'assistant/message', eventSeq: 10, terminal: 'assistant/message' } }
  const fullUsage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 5, totalTokens: 425 }
  const u1in = { ...base, evidenceKey: 'ev:req_A:attempt1:message', status: 'reported', usage: fullUsage, rawUsage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 5 }, claimedRequestId: 'req_A' }; const u1 = await actor.meter.recordUsage(u1in); assert.equal(u1.idempotent, false); assert.equal(u1.status, 'reported'); assert.equal(u1.inputTokens, 100); assert.equal(u1.outputTokens, 20); assert.equal(u1.cacheReadTokens, 300); assert.equal(u1.cacheWriteTokens, 5); assert.equal(u1.totalTokens, 425); assert.equal(u1.bindingState, 'auto_bound'); assert.equal(u1.boundRequestId, 'req_A'); assert.equal(u1.bindingReason, null); assert.match(u1.rawUsageHash, /^[0-9a-f]{64}$/); assert.equal(u1.evidence.eventSeq, 10)
  const u1again = await actor.meter.recordUsage(u1in); assert.equal(u1again.idempotent, true); assert.equal(u1again.usageId, u1.usageId); await rejectsCode(actor.meter.recordUsage({ ...u1in, status: 'missing' }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT); await rejectsCode(actor.meter.recordUsage({ ...u1in, usage: { ...fullUsage, outputTokens: 21 } }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  const u2 = await actor.meter.recordUsage({ ...base, evidenceKey: 'ev:req_A:attempt2:message', attempt: 2, status: 'reported', usage: { inputTokens: 50, outputTokens: 10 }, rawUsage: { input_tokens: 50, output_tokens: 10 }, claimedRequestId: 'req_A', evidence: { kind: 'assistant/attempt', eventSeq: 12, terminal: 'retry-attempt' } }); assert.equal(u2.boundRequestId, 'req_A'); assert.equal(u2.cacheReadTokens, null); assert.equal(u2.cacheWriteTokens, null); assert.equal(u2.totalTokens, null)
  const missingIn = { ...base, evidenceKey: 'ev:req_A:attempt3:missing-usage', attempt: 3, status: 'missing', claimedRequestId: 'req_A', rawUsage: null, evidence: { kind: 'assistant/message', eventSeq: 14, reason: 'host omitted usage' } }; const um = await actor.meter.recordUsage(missingIn); assert.equal(um.status, 'missing'); for (const key of ['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','reasoningTokens','totalTokens']) assert.equal(um[key], null, key); assert.equal(um.boundRequestId, 'req_A'); const umAgain = await actor.meter.recordUsage(missingIn); assert.equal(umAgain.idempotent, true); await rejectsCode(actor.meter.recordUsage({ ...missingIn, rawUsage: { unexpected: 1 } }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT); await rejectsCode(actor.meter.recordUsage({ ...missingIn, status: 'reported', usage: fullUsage }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  const umal = await actor.meter.recordUsage({ ...base, evidenceKey: 'ev:req_A:attempt4:malformed', attempt: 4, status: 'malformed', rawUsage: { input_tokens: 'not-a-number' }, claimedRequestId: 'req_A', evidence: { kind: 'assistant/attempt', eventSeq: 15, parseError: 'inputTokens must be a non-negative safe integer' } }); assert.equal(umal.status, 'malformed'); assert.equal(umal.inputTokens, null); assert.match(umal.rawUsageHash, /^[0-9a-f]{64}$/); assert.equal(umal.boundRequestId, 'req_A')
  const reqA = await actor.meter.getRequest('req_A'); assert.equal(reqA.usageState, 'partial'); assert.equal(reqA.totalsLowerBound, true); assert.equal(reqA.counts.facts, 4); assert.equal(reqA.counts.reported, 2); assert.equal(reqA.counts.missing, 1); assert.equal(reqA.counts.malformed, 1); assert.equal(reqA.totals.inputTokens, 150); assert.equal(reqA.totals.outputTokens, 30); assert.equal(reqA.totals.cacheReadTokens, null); assert.equal(reqA.totals.cacheWriteTokens, null); assert.equal(reqA.totals.totalTokens, null); assert.equal(reqA.totals.reasoningTokens, null); assert.equal(reqA.totals.billedInputTokens, null)
  const uB = await actor.meter.recordUsage({ ...base, turn: 1, step: 2, evidenceKey: 'ev:req_B:attempt1', status: 'reported', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 15 }, rawUsage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, claimedRequestId: 'req_B' }); assert.equal(uB.boundRequestId, 'req_B'); const reqB = await actor.meter.getRequest('req_B'); assert.equal(reqB.usageState, 'reported'); assert.equal(reqB.totalsLowerBound, false); assert.deepEqual(reqB.totals, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: null, totalTokens: 15, billedInputTokens: 10 }); assert.equal((await actor.meter.getRequest('req_C')).usageState, 'unknown')
  await rejectsCode(actor.meter.recordUsage({ ...base, evidenceKey: 'ev:invalid', status: 'reported', usage: { inputTokens: 1 }, claimedRequestId: 'req_A' }), ERROR_CODES.BAD_REQUEST)
  // Unbound facts record why automatic covariance was refused; none of them silently enter request totals.
  const unboundNoClaim = await actor.meter.recordUsage({ ...base, evidenceKey: 'ev:no-claim', status: 'reported', usage: { inputTokens: 7, outputTokens: 3 } }); assert.equal(unboundNoClaim.bindingState, 'unbound'); assert.equal(unboundNoClaim.bindingReason, 'no_request_claim'); assert.equal(unboundNoClaim.boundRequestId, null)
  const unboundProvider = await actor.meter.recordUsage({ ...base, evidenceKey: 'ev:mismatch-provider', provider: 'other-provider', claimedRequestId: 'req_A', status: 'reported', usage: fullUsage }); assert.equal(unboundProvider.bindingReason, 'binding_mismatch'); assert.equal(unboundProvider.boundRequestId, null)
  await actor.meter.reserveDispatch({ ...descriptor(actor, { turn: 1, step: 4, attempt: 1 }), requestId: 'req_reserved_only' }); const unboundMissing = await actor.meter.recordUsage({ ...base, evidenceKey: 'ev:dispatch-missing', claimedRequestId: 'req_reserved_only', status: 'reported', usage: fullUsage }); assert.equal(unboundMissing.bindingReason, 'dispatch_missing'); assert.equal(unboundMissing.boundRequestId, null); assert.equal(await actor.meter.getRequest('req_reserved_only'), null)
  await actor.meter.openEpoch({ processEpoch: 'pe_late', context: { resumed: true } }); const lateIn = { ...base, observerEpoch: 'pe_late', evidenceKey: 'ev:req_A:late-terminal', claimedRequestId: 'req_A', status: 'reported', usage: fullUsage }; const late = await actor.meter.recordUsage(lateIn); assert.equal(late.bindingReason, 'epoch_mismatch'); assert.equal(late.bindingState, 'unbound'); assert.equal(late.boundRequestId, null)
  const reqAStill = await actor.meter.getRequest('req_A'); assert.equal(reqAStill.counts.facts, 4, 'unbound facts do not enter request totals'); assert.equal(reqAStill.totals.inputTokens, 150)
  // Explicit reconciliation appends a separate decision; it never mutates the fact.
  await rejectsCode(actor.meter.reconcileUsage({ usageId: u1.usageId, requestId: 'req_B', reason: 'not allowed', observerEpoch: actor.meter.processEpoch }), ERROR_CODES.METER_BINDING_CONFLICT)
  await rejectsCode(actor.meter.reconcileUsage({ usageId: unboundProvider.usageId, requestId: 'req_A', reason: 'wrong provider', observerEpoch: actor.meter.processEpoch }), ERROR_CODES.METER_BINDING_CONFLICT)
  await rejectsCode(actor.meter.reconcileUsage({ usageId: unboundMissing.usageId, requestId: 'req_reserved_only', reason: 'reservation is not observation', observerEpoch: actor.meter.processEpoch }), ERROR_CODES.METER_BINDING_CONFLICT)
  const noClaimRecon = await actor.meter.reconcileUsage({ usageId: unboundNoClaim.usageId, requestId: 'req_A', reason: 'matched by terminal evidence hash', observerEpoch: actor.meter.processEpoch, evidence: { terminalHash: sha('terminal-a') } }); assert.equal(noClaimRecon.idempotent, false); assert.equal(noClaimRecon.requestId, 'req_A'); assert.equal(noClaimRecon.allowCrossEpoch, false); const noClaimAgain = await actor.meter.reconcileUsage({ usageId: unboundNoClaim.usageId, requestId: 'req_A', reason: 'matched by terminal evidence hash', observerEpoch: actor.meter.processEpoch, evidence: { terminalHash: sha('terminal-a') } }); assert.equal(noClaimAgain.idempotent, true); await rejectsCode(actor.meter.reconcileUsage({ usageId: unboundNoClaim.usageId, requestId: 'req_A', reason: 'different reason', observerEpoch: actor.meter.processEpoch, evidence: { terminalHash: sha('terminal-a') } }), ERROR_CODES.METER_BINDING_CONFLICT)
  await rejectsCode(actor.meter.reconcileUsage({ usageId: late.usageId, requestId: 'req_A', reason: 'late terminal found after process restart', observerEpoch: 'pe_late', evidence: { eventSeq: 99 } }), ERROR_CODES.METER_BINDING_CONFLICT)
  const lateRecon = await actor.meter.reconcileUsage({ usageId: late.usageId, requestId: 'req_A', reason: 'late terminal found after process restart', observerEpoch: 'pe_late', allowCrossEpoch: true, evidence: { eventSeq: 99 } }); assert.equal(lateRecon.idempotent, false); assert.equal(lateRecon.allowCrossEpoch, true); assert.equal(lateRecon.reconciledByEpoch, 'pe_late'); assert.equal(lateRecon.requestId, 'req_A'); const lateAgain = await actor.meter.reconcileUsage({ usageId: late.usageId, requestId: 'req_A', reason: 'late terminal found after process restart', observerEpoch: 'pe_late', allowCrossEpoch: true, evidence: { eventSeq: 99 } }); assert.equal(lateAgain.idempotent, true); await rejectsCode(actor.meter.reconcileUsage({ usageId: late.usageId, requestId: 'req_B', reason: 'other', observerEpoch: 'pe_late', allowCrossEpoch: true, evidence: { eventSeq: 99 } }), ERROR_CODES.METER_BINDING_CONFLICT)
  const boundView = await actor.meter.getRequest('req_A'); assert.equal(boundView.counts.facts, 6); assert.equal(boundView.counts.reported, 4); assert.equal(boundView.usageState, 'partial'); const lateView = boundView.facts.find(f => f.usageId === late.usageId); assert.equal(lateView.bindingState, 'reconciled'); assert.equal(lateView.boundRequestId, 'req_A'); assert.equal(lateView.reconciliation.allowCrossEpoch, true); assert.equal((await actor.meter.getUsage(u1.usageId)).autoBoundRequestId, 'req_A'); assert.equal(await actor.meter.getUsage('mus_unknown'), null)
  // Custom usageId collision across evidence keys is an idempotency conflict.
  await actor.meter.recordUsage({ ...base, usageId: 'mus_custom_id', evidenceKey: 'ev:custom:1', status: 'missing' }); await rejectsCode(actor.meter.recordUsage({ ...base, usageId: 'mus_custom_id', evidenceKey: 'ev:custom:2', status: 'missing' }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  // Semantic invocations have their own identity/usage table and never enter injection p95 or request facts.
  const injectionBefore = await actor.meter.summarizeInjection({ sessionId: SESSION }); const semanticInput = { observerEpoch: actor.meter.processEpoch, evidenceKey: 'semantic:audit:1', semanticId: 'msm_audit_1', purpose: 'continuation-card-semantic-optimization', sessionId: SESSION, provider: 'deepseek-official', model: 'deepseek-flash', requestRef: 'semantic-request-1', outcome: 'success', latencyMs: 123.5, status: 'reported', usage: { inputTokens: 90000, outputTokens: 1000, cacheReadTokens: 5000, totalTokens: 96000 }, rawUsage: { input_tokens: 90000, output_tokens: 1000, cache_read_input_tokens: 5000 }, evidence: { kind: 'semantic.audit', auditId: 'audit-1' } }; const sem = await actor.meter.recordSemanticInvocation(semanticInput); assert.equal(sem.idempotent, false); assert.equal(sem.inputTokens, 90000); assert.equal(sem.latencyMs, 123.5); assert.equal(sem.outcome, 'success'); assert.equal((await actor.meter.recordSemanticInvocation(semanticInput)).idempotent, true); await rejectsCode(actor.meter.recordSemanticInvocation({ ...semanticInput, usage: { inputTokens: 90001, outputTokens: 1000, cacheReadTokens: 5000, totalTokens: 96001 } }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  const semMissing = await actor.meter.recordSemanticInvocation({ observerEpoch: actor.meter.processEpoch, evidenceKey: 'semantic:audit:2', purpose: 'continuation-card-semantic-optimization', sessionId: SESSION, requestRef: 'semantic-request-2', outcome: 'failed', errorCode: 'timeout', latencyMs: 500, status: 'missing', evidence: { kind: 'semantic.audit', auditId: 'audit-2' } }); assert.equal(semMissing.inputTokens, null); assert.equal(semMissing.status, 'missing'); assert.equal((await actor.meter.getSemantic('msm_audit_1')).inputTokens, 90000); assert.equal((await actor.meter.getSemantic(semMissing.semanticId)).errorCode, 'timeout'); assert.equal(await actor.meter.getSemantic('msm_unknown'), null)
  const injectionAfter = await actor.meter.summarizeInjection({ sessionId: SESSION }); assert.deepEqual(injectionAfter, injectionBefore); const reqAFinal = await actor.meter.getRequest('req_A'); assert.ok(reqAFinal.facts.every(f => !String(f.usageId).startsWith('msm_')))
  const summary = await actor.meter.summary(); assert.equal(summary.counts.semanticInvocations, 2); assert.equal(summary.usageBindings.reconciled, 2); assert.ok(summary.usageBindings.unbound >= 2); assert.equal(summary.counts.usageFacts, summary.usageBindings.autoBound + summary.usageBindings.reconciled + summary.usageBindings.unbound)
})

test('METER-05 committed ledger survives a worker crash; a late terminal is not guessed into a prior epoch; reads and query_only hold after restart', async t => {
  const { dir, actor: first } = await freshMeter(t, 'pe_before_crash', { allowTestHooks: true })
  const rA = await first.meter.issueReceipt(receiptInput(first, 'rA', { tokenCount: 100 }))
  const dA = descriptor(first, { turn: 1, step: 1, attempt: 1 }); const reservedA = await first.meter.reserveDispatch({ ...dA, requestId: 'req_preexisting' }); assert.equal(reservedA.observed, false)
  const obsA = await first.meter.observeDispatch({ ...dA, requestId: 'req_preexisting', materials: [{ receiptId: rA.receiptId, messageIndex: 1 }] }); assert.equal(obsA.materials[0].isNew, true); assert.equal(obsA.idempotent, false)
  const dCrash = descriptor(first, { turn: 1, step: 2, attempt: 1 }); const obsCrash = await first.meter.observeDispatch({ ...dCrash, requestId: 'req_crashed_unknown', materials: [{ receiptId: rA.receiptId, messageIndex: 2 }] }); assert.equal(obsCrash.materials[0].isNew, false)
  const beforeUsage = await first.meter.recordUsage({ observerEpoch: first.meter.processEpoch, sessionId: SESSION, provider: 'deepseek-official', model: 'deepseek-flash', turn: 1, step: 1, attempt: 1, evidenceKey: 'ev:preexisting:reported', status: 'reported', usage: { inputTokens: 11, outputTokens: 7, cacheReadTokens: 3, cacheWriteTokens: 0, totalTokens: 21 }, rawUsage: { input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 }, claimedRequestId: 'req_preexisting', evidence: { kind: 'assistant/message', eventSeq: 1, terminal: 'assistant/message' } }); assert.equal(beforeUsage.bindingState, 'auto_bound'); assert.equal(beforeUsage.boundRequestId, 'req_preexisting')
  // Committed receipt for a host append that was still pending when the process died; it is not yet a physical injection.
  const rPending = await first.meter.issueReceipt(receiptInput(first, 'rPending', { tokenCount: 150, text: 'pending physical card' }))
  const dPending = descriptor(first, { turn: 2, step: 1, attempt: 1 }); const reservedPending = await first.meter.reserveDispatch({ ...dPending, requestId: 'req_reserved_before_crash' }); assert.equal(reservedPending.observed, false)
  assert.equal((await first.meter.getRequest('req_crashed_unknown')).usageState, 'unknown'); assert.equal((await first.meter.getRequest('req_preexisting')).usageState, 'reported')
  await first.crashWorker(); await rejectsCode(first.meter.issueReceipt(receiptInput(first, 'afterCrash')), ERROR_CODES.ACTOR_DEAD)
  const second = await openMeterRuntime(opts(dir, { processEpoch: 'pe_after_restart' })); let secondClosed = false; t.after(async () => { if (!secondClosed) { try { await second.close() } catch { /* ignore */ } } }); assert.notEqual(first.meter.processEpoch, second.meter.processEpoch)
  // Issued receipt and observed dispatches are durable; the reservation is still not a dispatch, and late processes cannot hijack it with a new epoch.
  assert.equal((await second.meter.getReceipt(rPending.receiptId)).hostMessageId, 'host_rPending'); assert.equal(await second.meter.getReceipt('r_never_issued'), null); assert.equal(await second.meter.getDispatch('req_reserved_before_crash'), null)
  const oldReservationAgain = await second.meter.reserveDispatch({ ...dPending, requestId: 'req_reserved_before_crash' }); assert.equal(oldReservationAgain.idempotent, true); assert.equal(oldReservationAgain.observed, false); await rejectsCode(second.meter.reserveDispatch({ ...descriptor(second, { turn: 2, step: 1, attempt: 1 }), requestId: 'req_reserved_before_crash' }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  const beforeRestart = await second.meter.getRequest('req_preexisting'); assert.equal(beforeRestart.usageState, 'reported'); assert.equal(beforeRestart.totals.inputTokens, 11); assert.equal(beforeRestart.facts.length, 1); assert.equal(beforeRestart.materials[0].isNew, true); const crashedBefore = await second.meter.getRequest('req_crashed_unknown'); assert.equal(crashedBefore.usageState, 'unknown'); assert.equal(crashedBefore.totals, null); assert.deepEqual(crashedBefore.facts, [])
  // A new physical append for the pending receipt becomes new exactly once in the new process epoch.
  const dAfter = descriptor(second, { turn: 2, step: 1, attempt: 1 }); const obsAfter = await second.meter.observeDispatch({ ...dAfter, requestId: 'req_after_restart', materials: [{ receiptId: rPending.receiptId, messageIndex: 0, messageId: 'host_rPending' }] }); assert.equal(obsAfter.idempotent, false); assert.equal(obsAfter.materials[0].isNew, true); assert.equal(obsAfter.materials[0].tokenCount, 150)
  const afterUsage = await second.meter.recordUsage({ observerEpoch: second.meter.processEpoch, sessionId: SESSION, provider: 'deepseek-official', model: 'deepseek-flash', turn: 2, step: 1, attempt: 1, evidenceKey: 'ev:after:reported', status: 'reported', usage: { inputTokens: 21, outputTokens: 9, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 30 }, rawUsage: { input_tokens: 21, output_tokens: 9, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, claimedRequestId: 'req_after_restart', evidence: { kind: 'assistant/message', eventSeq: 20, terminal: 'assistant/message' } }); assert.equal(afterUsage.bindingState, 'auto_bound'); assert.equal(afterUsage.boundRequestId, 'req_after_restart')
  // The old observed request has no usage. A terminal discovered only after restart stays unbound until someone explicitly reconciles it across epochs.
  const lateIn = { observerEpoch: second.meter.processEpoch, sessionId: SESSION, provider: 'deepseek-official', model: 'deepseek-flash', turn: 1, step: 2, attempt: 1, evidenceKey: 'ev:crashed:late-terminal', status: 'reported', usage: { inputTokens: 12, outputTokens: 8, cacheReadTokens: 5, cacheWriteTokens: 0, totalTokens: 25 }, rawUsage: { input_tokens: 12, output_tokens: 8, cache_read_input_tokens: 5, cache_creation_input_tokens: 0 }, claimedRequestId: 'req_crashed_unknown', evidence: { kind: 'assistant/attempt', eventSeq: 202, terminal: 'late-recovered-same-request' } }; const late = await second.meter.recordUsage(lateIn); assert.equal(late.bindingState, 'unbound'); assert.equal(late.bindingReason, 'epoch_mismatch'); assert.equal(late.boundRequestId, null); assert.equal(late.observerEpoch, 'pe_after_restart')
  const stillUnknown = await second.meter.getRequest('req_crashed_unknown'); assert.equal(stillUnknown.usageState, 'unknown'); assert.equal(stillUnknown.totals, null); assert.deepEqual(stillUnknown.facts, [])
  await rejectsCode(second.meter.reconcileUsage({ usageId: late.usageId, requestId: 'req_crashed_unknown', reason: 'late terminal recovered from prior process', observerEpoch: second.meter.processEpoch }), ERROR_CODES.METER_BINDING_CONFLICT)
  const reconciled = await second.meter.reconcileUsage({ usageId: late.usageId, requestId: 'req_crashed_unknown', reason: 'late terminal recovered from prior process', observerEpoch: second.meter.processEpoch, allowCrossEpoch: true, evidence: { eventSeq: 202, evidenceKey: late.evidenceKey } }); assert.equal(reconciled.idempotent, false); assert.equal(reconciled.allowCrossEpoch, true); assert.equal(reconciled.reconciledByEpoch, 'pe_after_restart')
  const crashedAfter = await second.meter.getRequest('req_crashed_unknown'); assert.equal(crashedAfter.usageState, 'reported'); assert.equal(crashedAfter.totalsLowerBound, false); assert.equal(crashedAfter.totals.inputTokens, 12); assert.equal(crashedAfter.totals.outputTokens, 8); assert.equal(crashedAfter.totals.cacheReadTokens, 5); assert.equal(crashedAfter.totals.cacheWriteTokens, 0); assert.equal(crashedAfter.totals.totalTokens, 25); assert.equal(crashedAfter.totals.billedInputTokens, 17); assert.equal(crashedAfter.facts.length, 1); assert.equal(crashedAfter.facts[0].bindingReason, 'late terminal recovered from prior process')
  const afterInjection = await second.meter.summarizeInjection({ sessionId: SESSION }); assert.equal(afterInjection.observedDispatchCount, 3, 'the unobserved reservation is excluded'); assert.equal(afterInjection.newMeasuredTokens, 250); assert.equal(afterInjection.newMeasuredPhysicalTokens, 250); assert.equal(afterInjection.newReceiptCount, 2); assert.equal(afterInjection.newCopyCount, 2); assert.equal(afterInjection.sampleCount, 2); assert.equal(afterInjection.newMeasuredTokensPerRequestP95, 150); assert.deepEqual(afterInjection.requests.map(r => [r.requestId, r.newMeasuredTokens, r.newReceiptCount]), [['req_preexisting', 100, 1], ['req_crashed_unknown', 0, 0], ['req_after_restart', 150, 1]])
  const afterSummary = await second.meter.summary(); assert.equal(afterSummary.counts.usageFacts, 3); assert.deepEqual(afterSummary.usageBindings, { autoBound: 2, reconciled: 1, unbound: 0 }); assert.equal(afterSummary.counts.epochs, 2); assert.equal(afterSummary.counts.receipts, 2); assert.equal(afterSummary.counts.dispatches, 3)
  await second.close(); secondClosed = true
  const ro = openReadOnly(primaryDbPath(dir)); try { const reads = createMeterReadRepository(ro); assert.equal(reads.getReceipt(rPending.receiptId).recordHash, rPending.recordHash); assert.equal(reads.getRequest('req_after_restart').usageState, 'reported'); assert.equal(reads.getRequest('req_crashed_unknown').totals.inputTokens, 12); assert.equal(reads.getRequest('req_crashed_unknown').facts[0].bindingState, 'reconciled'); assert.equal(reads.summarizeInjection({}).newMeasuredTokensPerRequestP95, 150); assert.equal(reads.summary().usageBindings.reconciled, 1); assert.throws(() => ro.exec("DELETE FROM meter_injection_receipts"), /readonly|query_only|attempt to write|not authorized/i) } finally { ro.close() }
})

test('METER-06 concurrent receipts observe once under the single writer and WAL read-only queries never see partial/duplicate accounting', async t => {
  const { dir, actor } = await freshMeter(t, 'pe_concurrent')
  const ro = openReadOnly(primaryDbPath(dir)); let roClosed = false; t.after(() => { if (!roClosed) { try { ro.close() } catch { /* ignore */ } } }); const reads = createMeterReadRepository(ro); assert.equal(reads.summary().counts.receipts, 0)
  let reading = true; let lastSeen = 0; let samples = 0; const readerLoop = (async () => { while (reading) { const snapshot = reads.summary(); assert.ok(snapshot.counts.receipts >= lastSeen); assert.equal(snapshot.counts.epochs, 1); lastSeen = snapshot.counts.receipts; samples += 1; await sleep(0) } })()
  const issued = await Promise.all(Array.from({ length: 40 }, (_, i) => actor.meter.issueReceipt(receiptInput(actor, 'concurrent_' + i, { tokenCount: i + 1, text: 'concurrent physical text ' + i })))); reading = false; await readerLoop
  assert.equal(issued.length, 40); assert.equal(new Set(issued.map(r => r.receiptId)).size, 40); assert.equal(issued.filter(r => r.idempotent === false).length, 40); assert.ok(samples >= 1, 'the reader sampled committed snapshots during the writes'); assert.ok(lastSeen <= 40)
  const listed = await actor.meter.listReceipts({ sessionId: SESSION, limit: 10000 }); assert.equal(listed.total, 40); assert.equal(new Set(listed.items.map(r => r.tokenCount)).size, 40); assert.equal(reads.summary().counts.receipts, 40)
  // Identical concurrent issue commands converge on one immutable receipt and one idempotent replay.
  const duplicateInput = receiptInput(actor, 'same_receipt_race', { tokenCount: 17 }); const duplicates = await Promise.all([actor.meter.issueReceipt(duplicateInput), actor.meter.issueReceipt(duplicateInput), actor.meter.issueReceipt(duplicateInput)]); assert.deepEqual(duplicates.map(r => r.idempotent).sort(), [false, true, true]); assert.equal(new Set(duplicates.map(r => r.recordHash)).size, 1); assert.equal((await actor.meter.listReceipts({ sessionId: SESSION })).total, 41)
  // The first physical observation of a receipt is the only new injection, even if many requests race to commit it.
  const sharedInput = receiptInput(actor, 'shared_once_race', { tokenCount: 7, text: 'shared physical evidence' }); const shared = await actor.meter.issueReceipt(sharedInput)
  const observed = await Promise.all(Array.from({ length: 8 }, (_, i) => actor.meter.observeDispatch({ ...descriptor(actor, { turn: 1, step: 1, attempt: i }), requestId: 'req_shared_' + i, materials: [{ receiptId: shared.receiptId, messageIndex: i }] }))); assert.equal(observed.filter(o => o.idempotent === false).length, 8); assert.equal(observed.filter(o => o.materials[0].isNew === true).length, 1); assert.equal(observed.filter(o => o.materials[0].isNew === false).length, 7); assert.ok(observed.every(o => o.materials[0].copyCount === 1 && o.materials[0].tokenCount === 7))
  const injection = await actor.meter.summarizeInjection({ sessionId: SESSION }); assert.equal(injection.observedDispatchCount, 8); assert.equal(injection.newMeasuredTokens, 7); assert.equal(injection.newMeasuredPhysicalTokens, 7); assert.equal(injection.newReceiptCount, 1); assert.equal(injection.newCopyCount, 1); assert.equal(injection.newMeasuredTokensPerRequestP95, 7); assert.equal(injection.requests.filter(r => r.newMeasuredTokens === 7).length, 1); assert.deepEqual(reads.summarizeInjection({ sessionId: SESSION }), injection)
  // Concurrent reports of the same terminal fact are idempotent replays; no writer duplicates a usage fact.
  const won = observed.find(o => o.materials[0].isNew); const usageIn = { observerEpoch: actor.meter.processEpoch, sessionId: SESSION, provider: 'deepseek-official', model: 'deepseek-flash', turn: 1, step: 1, attempt: 0, evidenceKey: 'ev:race:one-terminal', status: 'reported', usage: { inputTokens: 5, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 7 }, rawUsage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, claimedRequestId: won.requestId, evidence: { kind: 'assistant/message', eventSeq: 77, terminal: 'assistant/message' } }; const reported = await Promise.all(Array.from({ length: 6 }, () => actor.meter.recordUsage(usageIn))); assert.equal(reported.filter(u => u.idempotent === false).length, 1); assert.equal(reported.filter(u => u.idempotent === true).length, 5); assert.equal(new Set(reported.map(u => u.usageId)).size, 1); const requestWon = await reads.getRequest(won.requestId); assert.equal(requestWon.usageState, 'reported'); assert.equal(requestWon.facts.length, 1); assert.equal(requestWon.totals.inputTokens, 5); assert.equal(reads.summary().counts.usageFacts, 1); assert.equal(reads.summary().counts.semanticInvocations, 0)
  ro.close(); roClosed = true
})

test('METER-07 meter runtime shares the real M2 facade; continuity readers open checked v3, write/restart, and reject mismatched or unknown versions', async t => {
  // The untouched v2 runtime still works and exposes the reference facade method set.
  const v2Dir = tempDir(t); makeM1Dir(v2Dir, 'meter-v2-facade-gen');
  const m2only = await openM2Runtime(opts(v2Dir)); assert.equal(Object.isFrozen(m2only.m2), true)
  const m2keys = Object.keys(m2only.m2).sort(); assert.equal(m2keys.length, 17)
  const v2reader = openM2ReadIndex(v2Dir); assert.equal(v2reader.status().schemaVersion, 2); assert.equal(v2reader.withSnapshot(s => s.schemaVersion), 2); v2reader.close(); await m2only.close()
  const { dir, actor, close } = await freshMeter(t, 'pe_facade_v3')
  assert.equal(Object.isFrozen(actor.m2), true); assert.equal(Object.isFrozen(actor.meter), true); assert.equal(actor.m2, actor.m2, 'the facade reference is stable')
  assert.deepEqual(Object.keys(actor.m2).sort(), m2keys); for (const key of m2keys) assert.equal(typeof actor.m2[key], 'function', key)
  assert.throws(() => openReadIndex(dir), e => [ERROR_CODES.NOT_SQLITE, ERROR_CODES.SCHEMA_TOO_NEW, ERROR_CODES.SCHEMA_MISMATCH].includes(e.code), 'the separate M1 reader stays closed to v3')
  const pendingReceipt = await actor.meter.issueReceipt(receiptInput(actor, 'r_facade_survives', { sessionId: 'meter-continuity-session', tokenCount: 33, text: 'v3 facade continuity evidence' })); assert.equal(pendingReceipt.tokenCount, 33)
  const journal = createContinuityJournal({ actor, dataDir: dir })
  const raw = '  Ship the metered v3 store locally  '; const turn = { sessionId: 'meter-continuity-session', workspaceKey: 'C:/Work/MeterV3', text: raw, turnId: 'turn-v3-1', at: T0 }
  const first = await journal.observeUserTurn(turn); assert.equal(first.action, 'bind'); assert.equal(first.idempotent, false); assert.equal(first.revision.revisionNo, 1); assert.equal(first.revision.view.goal, raw); assert.ok(first.threadId.startsWith('th_ing_'))
  const replay = await journal.observeUserTurn({ ...turn, at: '2026-12-19T02:00:01.000Z' }); assert.equal(replay.action, 'replay'); assert.equal(replay.idempotent, true); assert.equal(replay.threadId, first.threadId); assert.equal(replay.event.eventId, first.event.eventId)
  const ownReader = openM2ReadIndex(dir)
  try {
    const st = ownReader.status(); assert.equal(st.schemaVersion, 3); assert.equal(st.backend, 'sqlite'); assert.equal(st.generation, readStoreState(dir).generation)
    const got = ownReader.withSnapshot(s => { assert.equal(s.schemaVersion, 3); assert.equal(s.m2, s.ledger); return { events: s.ledger.listEvents(first.threadId), thread: s.ledger.getThread(first.threadId) } })
    assert.equal(got.events.length, 1); assert.ok(got.thread); assert.equal(got.thread.threadId, first.threadId)
  } finally { ownReader.close() }
  // Both continuity components default to their own M2 read index (no injected reader) on the v3 store.
  let rawReads = 0; const host = new EventEmitter(); host.sessionQuery = { readSession: async id => { rawReads += 1; return { session: { id }, events: [] } } }
  const bridge = createHostBridge({ ctx: host, runtime: actor, dataDir: dir, isAgentLoopRequest: () => false })
  const epoch = await bridge.epochProvider('meter-continuity-session'); assert.equal(epoch.contextEpoch, 'ctx-initial'); assert.equal(epoch.epochReason, 'initial-no-checkpoint'); assert.equal(rawReads, 1); await bridge.close()
  const auditLines = []; const assembler = await createContinuityAssembler({ runtime: actor, dataDir: dir, audit: line => auditLines.push(line) })
  assert.equal(assembler.enabled, true, JSON.stringify(auditLines)); assert.equal(assembler.ownsRuntime, false); await assembler.close()
  await journal.close({ closeActor: false }); await close()
  // Reopen through the meter-aware entry with a fresh process epoch. Old M2 tables stay writable and meter rows survive.
  const again = await openMeterRuntime(opts(dir, { processEpoch: 'pe_facade_v3_after' })); let againClosed = false; t.after(async () => { if (!againClosed) { try { await again.close() } catch { /* ignore */ } } })
  assert.equal(again.meter.ready, true); assert.equal(Object.isFrozen(again.m2), true); assert.deepEqual(Object.keys(again.m2).sort(), m2keys)
  const rec = await again.meter.getReceipt('r_facade_survives'); assert.equal(rec.tokenCount, 33); assert.equal(rec.issuerEpoch, 'pe_facade_v3')
  const appended = await again.m2.appendEvent({ threadId: first.threadId, kind: 'assistant_message', source: 'assistant', authority: 'assistant', payload: { text: 'after metered reopen' }, at: '2026-12-19T02:00:05.000Z' }); assert.equal(appended.event.threadId, first.threadId)
  const afterReader = openM2ReadIndex(dir)
  try {
    assert.equal(afterReader.status().schemaVersion, 3)
    const after = afterReader.withSnapshot(s => ({ schemaVersion: s.schemaVersion, events: s.ledger.listEvents(first.threadId) }))
    assert.equal(after.schemaVersion, 3); assert.equal(after.events.length, 2); assert.ok(after.events.some(e => e.kind === 'assistant_message' && e.payload && e.payload.text === 'after metered reopen'))
  } finally { afterReader.close() }
  const journalAgain = createContinuityJournal({ actor: again, dataDir: dir }); try { const lateReplay = await journalAgain.observeUserTurn(turn); assert.equal(lateReplay.action, 'replay'); assert.equal(lateReplay.idempotent, true); assert.equal(lateReplay.threadId, first.threadId); assert.equal(lateReplay.event.eventId, first.event.eventId) } finally { await journalAgain.close({ closeActor: false }) }
  await again.close(); againClosed = true
  // Version admission is an exact allow-list plus marker/database agreement, never a >= comparison.
  const originalMarker = readStoreState(dir)
  writeStoreStateAtomic(dir, { ...originalMarker, schemaVersion: 4 }); assert.throws(() => openM2ReadIndex(dir), e => e.code === ERROR_CODES.NOT_SQLITE, 'unknown v4 marker must not open the M2 reader')
  writeStoreStateAtomic(dir, { ...originalMarker, schemaVersion: 2 }); assert.throws(() => openM2ReadIndex(dir), e => e.code === ERROR_CODES.NOT_SQLITE, 'v2 marker over a v3 database must not open the M2 reader')
})

test('METER-08 semantic record hashes bind latency for new rows; pre-fix ce8d5dc rows replay only by stored fields and exact latency equality', async t => {
  const { dir, actor, close } = await freshMeter(t, 'pe_semantic_latency_hash')
  const purpose = 'continuation-card-semantic-optimization'
  const evidence = { kind: 'semantic.audit', auditId: 'accept-latency-regression' }
  const rawUsage = { input_tokens: 12, output_tokens: 3, cache_read_input_tokens: 4 }
  const usage = { inputTokens: 12, outputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 0, totalTokens: 19 }
  const base = { observerEpoch: actor.meter.processEpoch, purpose, sessionId: SESSION, provider: 'deepseek-official', model: 'deepseek-flash', requestRef: 'semantic-latency-regression', outcome: 'success', status: 'reported', usage, rawUsage, evidence }
  const input = { ...base, semanticId: 'msm_accept_latency', evidenceKey: 'msi_accept_latency', latencyMs: 12.5 }
  const first = await actor.meter.recordSemanticInvocation(input)
  assert.equal(first.idempotent, false); assert.equal(first.latencyMs, 12.5)
  const expectedMaterial = { semanticId: first.semanticId, evidenceKey: first.evidenceKey, purpose, status: 'reported', inputTokens: 12, outputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 0, reasoningTokens: null, totalTokens: 19, rawUsageHash: first.rawUsageHash, evidence, sessionId: SESSION, requestRef: base.requestRef, provider: base.provider, model: base.model, outcome: 'success', errorCode: null, latencyMs: 12.5 }
  assert.equal(first.recordHash, sha256Hex(canonicalJson(expectedMaterial)))
  const { latencyMs: ignoredLatency, ...withoutLatency } = expectedMaterial
  assert.notEqual(first.recordHash, sha256Hex(canonicalJson(withoutLatency)), 'the new stored hash must include latencyMs')
  const replay = await actor.meter.recordSemanticInvocation({ ...input })
  assert.equal(replay.idempotent, true); assert.equal(replay.latencyMs, 12.5); assert.equal(replay.recordHash, first.recordHash)
  await rejectsCode(actor.meter.recordSemanticInvocation({ ...input, latencyMs: 9999 }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  await rejectsCode(actor.meter.recordSemanticInvocation({ ...input, latencyMs: null }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  await rejectsCode(actor.meter.recordSemanticInvocation({ ...input, latencyMs: 0 }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  await rejectsCode(actor.meter.recordSemanticInvocation({ ...input, semanticId: 'msm_accept_latency_other_id', latencyMs: 9999 }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  assert.equal((await actor.meter.getSemantic('msm_accept_latency')).latencyMs, 12.5)
  const nullInput = { ...base, semanticId: 'msm_accept_null_latency', evidenceKey: 'msi_accept_null_latency', latencyMs: null }
  const nullStored = await actor.meter.recordSemanticInvocation(nullInput); assert.equal(nullStored.idempotent, false); assert.equal(nullStored.latencyMs, null)
  const { latencyMs: omittedLatency, ...absentInput } = nullInput
  const absentReplay = await actor.meter.recordSemanticInvocation(absentInput); assert.equal(absentReplay.idempotent, true); assert.equal(absentReplay.recordHash, nullStored.recordHash)
  await rejectsCode(actor.meter.recordSemanticInvocation({ ...absentInput, latencyMs: 0 }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  await close()
  // Simulate an actual ce8d5dc row: old record_hash was computed from all fields EXCEPT latencyMs while latency_ms=23 was stored beside it.
  const legacyRawUsage = { input_tokens: 7, output_tokens: 2, cache_read_input_tokens: 0 }
  const legacyEvidence = { kind: 'semantic.audit', auditId: 'legacy-ce8d5dc-row' }
  const legacyRawUsageHash = sha256Hex(canonicalJson(legacyRawUsage))
  const legacyEvidenceJson = canonicalJson(legacyEvidence)
  const legacyStoredFieldsWithoutLatency = { semanticId: 'msm_legacy_latency', evidenceKey: 'msi_legacy_latency', purpose, status: 'reported', inputTokens: 7, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: null, totalTokens: 9, rawUsageHash: legacyRawUsageHash, evidence: legacyEvidence, sessionId: SESSION, requestRef: 'semantic-legacy-ce8d5dc', provider: 'deepseek-official', model: 'deepseek-flash', outcome: 'success', errorCode: null }
  const legacyHash = sha256Hex(canonicalJson(legacyStoredFieldsWithoutLatency))
  const legacyDb = openWriterConnection(primaryDbPath(dir))
  try {
    legacyDb.prepare('INSERT INTO meter_semantic_invocations(semantic_id, evidence_key, purpose, status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, total_tokens, raw_usage_hash, evidence_json, session_id, request_ref, provider, model, outcome, error_code, latency_ms, observer_epoch, observed_at, record_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('msm_legacy_latency', 'msi_legacy_latency', purpose, 'reported', 7, 2, 0, 0, null, 9, legacyRawUsageHash, legacyEvidenceJson, SESSION, legacyStoredFieldsWithoutLatency.requestRef, 'deepseek-official', 'deepseek-flash', 'success', null, 23, 'pe_semantic_latency_hash', T0, legacyHash)
  } finally { legacyDb.close() }
  const second = await openMeterRuntime(opts(dir, { processEpoch: 'pe_semantic_latency_hash' })); let secondClosed = false; t.after(async () => { if (!secondClosed) { try { await second.close() } catch { /* ignore */ } } })
  const legacyIn = { observerEpoch: 'pe_semantic_latency_hash', semanticId: 'msm_legacy_latency', evidenceKey: 'msi_legacy_latency', purpose, status: 'reported', usage: { inputTokens: 7, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 9 }, rawUsage: legacyRawUsage, evidence: legacyEvidence, sessionId: SESSION, requestRef: 'semantic-legacy-ce8d5dc', provider: 'deepseek-official', model: 'deepseek-flash', outcome: 'success', latencyMs: 23 }
  const legacyReplay = await second.meter.recordSemanticInvocation(legacyIn)
  assert.equal(legacyReplay.idempotent, true); assert.equal(legacyReplay.latencyMs, 23); assert.equal(legacyReplay.recordHash, legacyHash); assert.equal(legacyReplay.recordHash, sha256Hex(canonicalJson(legacyStoredFieldsWithoutLatency)))
  assert.notEqual(legacyReplay.recordHash, sha256Hex(canonicalJson({ ...legacyStoredFieldsWithoutLatency, latencyMs: 23 })))
  await rejectsCode(second.meter.recordSemanticInvocation({ ...legacyIn, latencyMs: 7 }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  await rejectsCode(second.meter.recordSemanticInvocation({ ...legacyIn, latencyMs: 9999 }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  await rejectsCode(second.meter.recordSemanticInvocation({ ...legacyIn, latencyMs: null }), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  const { latencyMs: droppedLegacyLatency, ...legacyWithoutLatency } = legacyIn
  await rejectsCode(second.meter.recordSemanticInvocation(legacyWithoutLatency), ERROR_CODES.METER_IDEMPOTENCY_CONFLICT)
  const inspect = openReadOnly(primaryDbPath(dir))
  try {
    const stored = inspect.prepare('SELECT latency_ms, record_hash FROM meter_semantic_invocations WHERE semantic_id=?').get('msm_legacy_latency')
    assert.equal(stored.latency_ms, 23); assert.equal(stored.record_hash, legacyHash)
    assert.equal(Number(inspect.prepare('SELECT COUNT(*) AS n FROM meter_semantic_invocations').get().n), 3, 'failed legacy replays must not append or rewrite rows')
  } finally { inspect.close() }
  await second.close(); secondClosed = true
})

test('METER-09 observeDispatch requires an explicit materials array; omitted, null and non-arrays are BAD_REQUEST with zero writes', async t => {
  const { actor } = await freshMeter(t, 'pe_explicit_materials')
  const d = descriptor(actor, { turn: 3, step: 1, attempt: 1 })
  const empty = await actor.meter.observeDispatch({ ...d, requestId: 'req_explicit_empty', materials: [] })
  assert.equal(empty.idempotent, false); assert.deepEqual(empty.materials, [])
  const summaryBefore = await actor.meter.summarizeInjection({ sessionId: SESSION })
  assert.equal(summaryBefore.observedDispatchCount, 1); assert.equal(summaryBefore.observedMaterialRows, 0); assert.equal(summaryBefore.newMeasuredTokens, 0); assert.equal(summaryBefore.newMeasuredTokensPerRequestP95, null)
  const countsBefore = (await actor.meter.summary()).counts
  const invalid = [
    ['req_materials_omitted', (() => { const copy = { ...d, requestId: 'req_materials_omitted' }; delete copy.materials; return copy })()],
    ['req_materials_undefined', { ...d, requestId: 'req_materials_undefined', materials: undefined }],
    ['req_materials_null', { ...d, requestId: 'req_materials_null', materials: null }],
    ['req_materials_string', { ...d, requestId: 'req_materials_string', materials: '[]' }],
    ['req_materials_object', { ...d, requestId: 'req_materials_object', materials: {} }],
    ['req_materials_array_like', { ...d, requestId: 'req_materials_array_like', materials: { 0: [], length: 0 } }],
  ]
  for (const [requestId, input] of invalid) {
    assert.equal(Object.prototype.hasOwnProperty.call(input, 'materials'), requestId !== 'req_materials_omitted')
    await rejectsCode(actor.meter.observeDispatch(input), ERROR_CODES.BAD_REQUEST)
    assert.equal(await actor.meter.getDispatch(requestId), null, requestId + ' must not create a physical dispatch')
  }
  const replay = await actor.meter.observeDispatch({ ...d, requestId: 'req_explicit_empty', materials: [] })
  assert.equal(replay.idempotent, true); assert.deepEqual(replay.materials, [])
  assert.deepEqual(await actor.meter.summarizeInjection({ sessionId: SESSION }), summaryBefore)
  const countsAfter = (await actor.meter.summary()).counts
  assert.equal(countsAfter.dispatchReservations, countsBefore.dispatchReservations); assert.equal(countsAfter.dispatches, 1); assert.equal(countsAfter.dispatchMaterials, 0); assert.equal(countsAfter.usageFacts, 0); assert.equal(countsAfter.semanticInvocations, 0)
})

test('METER-10 both messageId and hostMessageId must agree; single-alias behavior is unchanged and contradictory identities write nothing', async t => {
  const { actor } = await freshMeter(t, 'pe_material_message_id_alias')
  const r = await actor.meter.issueReceipt(receiptInput(actor, 'r_alias', { tokenCount: 40 }))
  const host = r.hostMessageId; assert.equal(host, 'host_r_alias')
  const d = descriptor(actor, { turn: 4, step: 1, attempt: 1 })
  const bothEqual = await actor.meter.observeDispatch({ ...d, requestId: 'req_alias_both_equal', materials: [{ receiptId: r.receiptId, messageIndex: 0, messageId: host, hostMessageId: host }] })
  assert.equal(bothEqual.idempotent, false); assert.equal(bothEqual.materials.length, 1); assert.equal(bothEqual.materials[0].receiptId, r.receiptId); assert.equal(bothEqual.materials[0].isNew, true)
  const summaryBefore = await actor.meter.summarizeInjection({ sessionId: SESSION }); const countsBefore = (await actor.meter.summary()).counts
  const contradictions = [
    { requestId: 'req_alias_id_wins_conflict', materials: [{ receiptId: r.receiptId, messageIndex: 0, messageId: 'host_wrong_first', hostMessageId: host }] },
    { requestId: 'req_alias_host_wins_conflict', materials: [{ receiptId: r.receiptId, messageIndex: 0, messageId: host, hostMessageId: 'host_wrong_second' }] },
    { requestId: 'req_alias_both_differ', materials: [{ receiptId: r.receiptId, messageIndex: 0, messageId: 'host_other_1', hostMessageId: 'host_other_2' }] },
    { requestId: 'req_alias_second_item_conflict', materials: [{ receiptId: r.receiptId, messageIndex: 0 }, { receiptId: r.receiptId, messageIndex: 1, messageId: host, hostMessageId: 'host_wrong_later' }] },
  ]
  for (const bad of contradictions) {
    await rejectsCode(actor.meter.observeDispatch({ ...d, ...bad }), ERROR_CODES.METER_RECEIPT_INVALID)
    assert.equal(await actor.meter.getDispatch(bad.requestId), null, bad.requestId + ' must not partially observe a request')
  }
  assert.deepEqual(await actor.meter.summarizeInjection({ sessionId: SESSION }), summaryBefore)
  assert.deepEqual((await actor.meter.summary()).counts, countsBefore)
  const messageOnly = await actor.meter.observeDispatch({ ...d, requestId: 'req_alias_message_only', materials: [{ receiptId: r.receiptId, messageIndex: 0, messageId: host }] })
  assert.equal(messageOnly.idempotent, false); assert.equal(messageOnly.materials[0].isNew, false)
  const hostOnly = await actor.meter.observeDispatch({ ...d, requestId: 'req_alias_host_only', materials: [{ receiptId: r.receiptId, messageIndex: 0, hostMessageId: host }] })
  assert.equal(hostOnly.idempotent, false); assert.equal(hostOnly.materials[0].isNew, false)
  const neither = await actor.meter.observeDispatch({ ...d, requestId: 'req_alias_neither', materials: [{ receiptId: r.receiptId, messageIndex: 0 }] })
  assert.equal(neither.idempotent, false); assert.equal(neither.materials[0].isNew, false)
  const summaryAfter = await actor.meter.summarizeInjection({ sessionId: SESSION })
  assert.equal(summaryAfter.observedDispatchCount, 4); assert.equal(summaryAfter.observedMaterialRows, 4); assert.equal(summaryAfter.unmeasuredNewReceiptCount, 0)
})
