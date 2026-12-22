import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWriterConnection } from '../persistence/driver.js';
import { openReadOnly } from '../persistence/driver.js';
import { migrateDatabase } from '../persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js';
import { openEngramRuntime } from '../persistence/engram-runtime.js';
import { getContinuityAssemblyTrace } from '../continuity/assembler.js';
import * as continuityRuntimeModule from '../continuity/plugin-runtime.js';
import { detectActiveWriter } from '../persistence/backup.js';
const WS = 'C:\\Work\\M4EraseProd';
const SESSION = 'sess-m4-erase-prod';
const T0 = '2026-12-19T10:00:00.000Z';
const TARGET = 'TARGET_SENSITIVE_HARD_ERASE_7821';
const OTHER = 'ORDINARY_KEEP_ME_5531';
const AFTER = 'FRESH_RUNTIME_AFTER_ERASE_9912';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function deferred() { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; }
async function waitFor(predicate, label, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (predicate()) return; await delay(10); } throw new Error('timed out waiting for ' + label); }
function makeStoreV5(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  migrateDatabase(db, { appliedBy: 'm4-erase-prod-test', now: () => Date.parse(T0), targetVersion: 5 });
  db.close();
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'erase-prod-gen', schemaVersion: 5, previousBackend: 'legacy', activatedAt: T0 });
}
function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}
function payload(turn, text) { return { agent: { id: SESSION, session: { id: SESSION, header: { cwd: WS } } }, messages: [{ role: 'user', content: [{ type: 'text', text }] }], turn }; }
function decisionFor(text) { return { kind: 'accept', messages: [{ id: 'host-user', role: 'user', content: [{ type: 'text', text }], source: { kind: 'human-input' } }], systemPrompt: 'host-system' }; }
async function invokePreStep(target, turn, text) {
  const listeners = target.handlers.get('agent/pre-step') || [];
  let next = async () => decisionFor(text);
  for (const listener of [...listeners].reverse()) { const inner = next; next = () => listener(payload(turn, text), inner); }
  return await next();
}
async function applyKernel(t, dir, internals = undefined) {
  const home = tempDir(t, 'm4erase-home-');
  const oldHome = process.env.DSH_HOME; process.env.DSH_HOME = home;
  t.after(() => { if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome; });
  const kernelPlugin = await import('../plugin.js');
  const handlers = new Map(); let hostCleanup = null; const registeredTools = [];
  const ctx = {
    handlers, a: 1,
    tools: { register(tool) { registeredTools.push(tool); } },
    systemPrompt: { section() {} },
    on(name, fn) { const list = handlers.get(name) || []; list.push(fn); handlers.set(name, list); return () => { const at = list.indexOf(fn); if (at >= 0) list.splice(at, 1); }; },
    effect(fn) { hostCleanup = fn(); },
    sessionQuery: { readSession: async () => ({ events: [{ type: 'user/message', seq: 1, data: { id: 'seed', role: 'user', content: [{ type: 'text', text: 'seed' }], source: { kind: 'human-input' } } }] }) },
    sessions: { get() { return undefined; } },
  };
  const kernelHandle = await kernelPlugin.apply(ctx, { dataDir: dir, continuityAssembly: 'on', passiveRecall: 'off', memoryLine: true, autoRecord: false, skillCatalog: false, consolidation: 'off', hint: false }, internals);
  assert.equal(typeof hostCleanup, 'function');
  return { ctx, handlers, kernelHandle, cleanup: hostCleanup, registeredTools };
}
function allRegularFiles(dir) {
  const out = [];
  const walk = (d) => { if (!fs.existsSync(d)) return; for (const ent of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, ent.name); if (ent.isDirectory()) walk(p); else if (ent.isFile()) out.push(p); } };
  walk(dir); return out;
}
function bufferHas(file, needle) { return fs.existsSync(file) && fs.readFileSync(file).includes(Buffer.from(needle, 'utf8')); }
function countCertificates(dir) { try { return fs.readdirSync(path.join(dir, '.erase', 'certificates')).filter((n) => n.endsWith('.json')).length; } catch { return 0; } }

test('M4-ERASE-PROD-01: real kernel apply hosts preview/confirm; busy gates all deps; in-flight pre-step drains; offline erase closes writer; fresh runtime rebinds hooks and SQLite', { timeout: 120000 }, async (t) => {
  const dir = tempDir(t, 'm4-erase-prod-'); makeStoreV5(dir);
  const harness = await applyKernel(t, dir);
  const { ctx, kernelHandle, handlers, cleanup, registeredTools } = harness;
  let cleaned = false; const finish = async () => { if (!cleaned) { cleaned = true; await cleanup(); } };
  try {
    assert.equal(kernelHandle.getM4Dependencies().enabled, true);
    assert.equal(registeredTools.length, 10);
    assert.equal((handlers.get('agent/pre-step') || []).length, 1);
    const depsOld = kernelHandle.getM4Dependencies();
    assert.equal(typeof depsOld.hardEraseService.preview, 'function'); assert.equal(typeof depsOld.hardEraseService.confirm, 'function');
    const target = await depsOld.memoryService.create({ type: 'fact', scope: { kind: 'user', key: 'user' }, text: TARGET });
    const other = await depsOld.memoryService.create({ type: 'fact', scope: { kind: 'user', key: 'user' }, text: OTHER });
    assert.equal(typeof target.id, 'string'); assert.equal(typeof other.id, 'string');
    const released = await depsOld.memoryService.releasePin({ id: target.id, baseVersion: target.revision, userId: 'local-desktop-user', confirm: true, reason: 'fixture explicit pin release before hard erase' });
    assert.equal(released.pinned, false);
    const svc = depsOld.hardEraseService;
    const preview = await svc.preview({ id: target.id, userId: 'local-desktop-user' });
    assert.equal(preview.memoryId, target.id); assert.match(preview.eraseToken, /^m4et_/); assert.equal(preview.irreversible, true); assert.ok(preview.impact);
    const token = preview.eraseToken;
    // Real in-flight pre-step: the runtime admitted it before BUSY, and it is still waiting on the host next waterfall.
    let enteredResolve; const entered = new Promise((resolve) => { enteredResolve = resolve; }); let release; const gate = new Promise((resolve) => { release = resolve; });
    const listeners = [...(handlers.get('agent/pre-step') || [])];
    let next = async () => { enteredResolve(); await gate; return decisionFor('first real message before erase'); };
    for (const listener of listeners.reverse()) { const inner = next; next = () => listener(payload(1, 'first real message before erase'), inner); }
    const prePromise = next(); await entered;
    let settled = false; const confirmPromise = svc.confirm({ id: target.id, eraseToken: token, userId: 'local-desktop-user', confirm: true }); confirmPromise.then(() => { settled = true; }, () => { settled = true; });
    await delay(180);
    assert.equal(settled, false, 'confirm must wait for the admitted in-flight pre-step to drain before erasing');
    assert.equal(kernelHandle.getM4Dependencies(), null, 'all M4 dependencies are gated during busy');
    assert.equal(kernelHandle.getPolisher(), null); assert.equal(kernelHandle.getRuleService(), null); assert.equal(kernelHandle.getLifecycleGovernor(), null);
    assert.equal((handlers.get('agent/pre-step') || []).length, 0, 'old listener set is unsubscribed while quiescing');
    const busyPre = await invokePreStep(ctx, 2, 'new message during busy must pass through');
    assert.equal(busyPre.messages.length, 1, 'no card is assembled for a message admitted while busy');
    assert.equal(busyPre.messages[0].content[0].text, 'new message during busy must pass through');
    assert.equal(countCertificates(dir), 0, 'nothing erased while an admitted call is still in flight');
    assert.equal(bufferHas(path.join(dir, 'engram.sqlite3'), TARGET) || allRegularFiles(dir).some((p) => p.endsWith('-wal') && bufferHas(p, TARGET)), true, 'target is still present in the live store during drain');
    release(); const preDecision = await prePromise; assert.equal(preDecision.messages.length, 2); assert.equal(getContinuityAssemblyTrace(preDecision).outcome, 'appended');
    const receipt = await confirmPromise;
    assert.equal(receipt.erased, true); assert.equal(receipt.memoryId, target.id); assert.equal(typeof receipt.requestId, 'string'); assert.equal(receipt.alreadyErased, false); assert.equal(receipt.mediaLevelSanitisation, false); assert.equal(receipt.externalCopies, 'untouched');
    const depsNew = kernelHandle.getM4Dependencies(); assert.ok(depsNew); assert.notEqual(depsNew, depsOld); assert.notEqual(depsNew.readService, depsOld.readService); assert.notEqual(depsNew.memoryService, depsOld.memoryService);
    assert.equal(typeof depsNew.hardEraseService.confirm, 'function'); assert.equal(typeof kernelHandle.getPolisher().optimize, 'function'); assert.equal(typeof kernelHandle.getRuleService().createUserRule, 'function'); assert.equal(typeof kernelHandle.getLifecycleGovernor().runOnce, 'function');
    assert.equal((handlers.get('agent/pre-step') || []).length, 1, 'fresh runtime re-registered exactly one pre-step owner on the same host target');
    assert.equal(await depsNew.memoryService.get({ id: target.id }), null, 'fresh runtime cannot read erased memory');
    const keptView = await depsNew.memoryService.get({ id: other.id }); assert.ok(keptView); assert.equal(keptView.text, OTHER);
    for (const p of allRegularFiles(dir)) assert.equal(bufferHas(p, TARGET), false, 'no active store/WAL/SHM/.erase/log residue: ' + path.relative(dir, p));
    const after = await depsNew.memoryService.create({ type: 'fact', scope: { kind: 'user', key: 'user' }, text: AFTER }); assert.equal(typeof after.id, 'string');
    // New context epoch (compaction checkpoint) so the fresh runtime must assemble a new card; without it the persisted turn is intentionally duplicate-revision.
    ctx.sessionQuery.readSession = async () => ({ events: [{ type: 'user/message', seq: 1, data: { id: 'seed', role: 'user', content: [{ type: 'text', text: 'seed' }], source: { kind: 'human-input' } } }, { type: 'user/message', seq: 7, data: { id: 'checkpoint', role: 'user', content: [{ type: 'text', text: 'checkpoint' }], source: { kind: 'compact-checkpoint', compactionId: '11111111-2222-4333-8444-555555555555' } } }] });
    const afterPre = await invokePreStep(ctx, 3, 'post-reopen turn must assemble through the fresh runtime');
    assert.equal(afterPre.messages.length, 2); assert.equal(getContinuityAssemblyTrace(afterPre).outcome, 'appended');
    assert.equal(countCertificates(dir), 1);
    const receiptReplay = await depsNew.hardEraseService.confirm({ id: target.id, eraseToken: token, userId: 'local-desktop-user', confirm: true });
    assert.equal(receiptReplay.alreadyErased, true); assert.equal(receiptReplay.requestId, receipt.requestId); assert.equal(countCertificates(dir), 1);
    await finish();
    assert.equal((handlers.get('agent/pre-step') || []).length, 0); assert.equal((handlers.get('tools/result') || []).length, 0); assert.equal((handlers.get('llm/stream') || []).length, 0);
    const raw = openReadOnly(primaryDbPath(dir));
    try {
      assert.equal(raw.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(raw.prepare('PRAGMA foreign_key_check').all(), []);
      assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id = ?').get(target.id).n, 0);
      assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM m4_memory_versions WHERE memory_id = ?').get(target.id).n, 0);
      assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id IN (?, ?)').get(other.id, after.id).n, 2);
      assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM m4_audit_events WHERE action = 'memory.hard_erase'").get().n, 1);
      assert.ok(raw.prepare("SELECT detail_json FROM m4_audit_events WHERE action = 'memory.hard_erase'").get().detail_json.length > 0);
    } finally { raw.close(); }
    const reopened = await openEngramRuntime({ dataDir: dir, actor: 'm4-erase-prod-test', actorId: 'restart-read' });
    try { assert.equal(await reopened.m4.read.getMemory(target.id), null); assert.ok(await reopened.m4.read.getMemory(other.id)); assert.ok(await reopened.m4.read.getMemory(after.id)); } finally { await reopened.close(); }
  } finally { await finish(); }
});

test('M4-ERASE-PROD-02: real wrong-token rejection auto-reopens a fresh runtime, preserves data, and the untouched valid token then succeeds', { timeout: 120000 }, async (t) => {
  const dir = tempDir(t, 'm4-erase-prod-rej-'); makeStoreV5(dir);
  const harness = await applyKernel(t, dir); const { kernelHandle, handlers, cleanup } = harness;
  let cleaned = false; const finish = async () => { if (!cleaned) { cleaned = true; await cleanup(); } };
  try {
    const depsOld = kernelHandle.getM4Dependencies();
    const target = await depsOld.memoryService.create({ type: 'fact', scope: { kind: 'user', key: 'user' }, text: TARGET });
    const other = await depsOld.memoryService.create({ type: 'fact', scope: { kind: 'user', key: 'user' }, text: OTHER });
    const released = await depsOld.memoryService.releasePin({ id: target.id, baseVersion: target.revision, userId: 'local-desktop-user', confirm: true, reason: 'fixture explicit pin release before hard erase' });
    assert.equal(released.pinned, false);
    const svc = depsOld.hardEraseService;
    const preview = await svc.preview({ id: target.id, userId: 'local-desktop-user' });
    await assert.rejects(() => svc.confirm({ id: target.id, eraseToken: 'm4et_wrong_token_00000000000000000000000000000000', userId: 'local-desktop-user', confirm: true }), (error) => {
      assert.equal(error.name, 'HardEraseLifecycleError'); assert.equal(error.code, 'M4_ERASE_LIFECYCLE_ERASE_REJECTED'); assert.equal(error.reopened, true); assert.equal(error.recoveryRequired, false); assert.equal(error.backendCode, 'M4_CONFIRMATION_REQUIRED'); return true;
    });
    const depsAfterReject = kernelHandle.getM4Dependencies(); assert.ok(depsAfterReject); assert.notEqual(depsAfterReject, depsOld); assert.notEqual(depsAfterReject.memoryService, depsOld.memoryService);
    assert.equal((handlers.get('agent/pre-step') || []).length, 1);
    const stillThere = await depsAfterReject.memoryService.get({ id: target.id }); assert.ok(stillThere); assert.equal(stillThere.text, TARGET); assert.equal(countCertificates(dir), 0);
    assert.equal(await depsAfterReject.memoryService.get({ id: other.id }) !== null, true);
    const receipt = await depsAfterReject.hardEraseService.confirm({ id: target.id, eraseToken: preview.eraseToken, userId: 'local-desktop-user', confirm: true });
    assert.equal(receipt.erased, true); assert.equal(receipt.memoryId, target.id); assert.equal(receipt.alreadyErased, false);
    const depsFinal = kernelHandle.getM4Dependencies(); assert.ok(depsFinal); assert.notEqual(depsFinal, depsAfterReject);
    assert.equal((handlers.get('agent/pre-step') || []).length, 1);
    assert.equal(await depsFinal.memoryService.get({ id: target.id }), null); assert.ok(await depsFinal.memoryService.get({ id: other.id }));
    for (const p of allRegularFiles(dir)) assert.equal(bufferHas(p, TARGET), false, 'rejected attempt + successful retry leave no raw target bytes: ' + path.relative(dir, p));
    assert.equal(countCertificates(dir), 1);
    const nextTurn = await invokePreStep(harness.ctx, 2, 'post-reject-reopen turn served by fresh hooks'); assert.equal(nextTurn.messages.length, 2);
    await finish();
    const raw = openReadOnly(primaryDbPath(dir)); try { assert.equal(raw.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id = ?').get(target.id).n, 0); assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id = ?').get(other.id).n, 1); } finally { raw.close(); }
  } finally { await finish(); }
});

test('M4-ERASE-PROD-03: reopen timeout revokes late real fresh runtime (closed, no hooks, no writer lock); explicit retry opens and rebinds a newer real SQLite runtime without repeating erase', { timeout: 120000 }, async (t) => {
  const dir = tempDir(t, 'm4-erase-prod-late-real-'); makeStoreV5(dir);
  const lateGate = deferred(); let factoryCalls = 0; const created = [];
  const factory = async (options) => {
    const call = ++factoryCalls;
    if (call === 2) await lateGate.promise;
    const rt = await continuityRuntimeModule.createContinuityPluginRuntime(options);
    created.push({ call, rt }); return rt;
  };
  const harness = await applyKernel(t, dir, { allowTestHooks: true, createContinuityPluginRuntime: factory, hardEraseTimeouts: { reopenMs: 1200 } });
  const { kernelHandle, handlers, cleanup } = harness; let cleaned = false; const finish = async () => { if (!cleaned) { cleaned = true; await cleanup(); } };
  try {
    const depsOld = kernelHandle.getM4Dependencies(); assert.equal(factoryCalls, 1); assert.equal(created.length, 1);
    const target = await depsOld.memoryService.create({ type: 'fact', scope: { kind: 'user', key: 'user' }, text: TARGET });
    const other = await depsOld.memoryService.create({ type: 'fact', scope: { kind: 'user', key: 'user' }, text: OTHER });
    const released = await depsOld.memoryService.releasePin({ id: target.id, baseVersion: target.revision, userId: 'local-desktop-user', confirm: true, reason: 'fixture explicit pin release before online erase' });
    assert.equal(released.pinned, false);
    const preview = await depsOld.hardEraseService.preview({ id: target.id, userId: 'local-desktop-user' });
    let timeoutError = null;
    try { await depsOld.hardEraseService.confirm({ id: target.id, eraseToken: preview.eraseToken, userId: 'local-desktop-user', confirm: true }); } catch (error) { timeoutError = error; }
    assert.ok(timeoutError); assert.equal(timeoutError.name, 'HardEraseLifecycleError'); assert.equal(timeoutError.code, 'M4_ERASE_LIFECYCLE_REOPEN_TIMEOUT');
    assert.equal(timeoutError.recoveryRequired, true); assert.equal(timeoutError.retryable, true); assert.equal(timeoutError.reopened, false); assert.equal(timeoutError.erasedReceipt.erased, true); assert.equal(timeoutError.erasedReceipt.memoryId, target.id);
    assert.equal(factoryCalls, 2, 'the first reopen factory call is still pending after timeout'); assert.equal(created.some((entry) => entry.call === 2), false);
    assert.equal(countCertificates(dir), 1, 'erasure really committed before the reopen timed out'); assert.equal(detectActiveWriter(dir).active, false); assert.equal((handlers.get('agent/pre-step') || []).length, 0);
    assert.equal(kernelHandle.getM4Dependencies(), null); assert.equal(kernelHandle.getPolisher(), null); assert.equal(kernelHandle.getRuleService(), null); assert.equal(kernelHandle.getLifecycleGovernor(), null);
    lateGate.resolve();
    await waitFor(() => created.some((entry) => entry.call === 2), 'late real runtime created');
    const lateEntry = created.find((entry) => entry.call === 2);
    await waitFor(() => lateEntry.rt.closed === true && detectActiveWriter(dir).active === false, 'late real runtime fully closed and writer lock released');
    assert.equal(countCertificates(dir), 1); assert.equal(factoryCalls, 2); assert.equal((handlers.get('agent/pre-step') || []).length, 0, 'late fresh never registered its hooks');
    assert.equal(kernelHandle.getM4Dependencies(), null, 'late fresh was not published'); assert.equal(kernelHandle.getPolisher(), null); assert.equal(kernelHandle.getRuleService(), null); assert.equal(kernelHandle.getLifecycleGovernor(), null);
    assert.equal(detectActiveWriter(dir).active, false, 'late fresh writer was closed, not left holding the lock');
    const receipt = await kernelHandle.retryHardEraseReopen({ confirm: true, reason: 'explicit retry after timed out reopen was discarded' });
    assert.deepEqual(receipt, timeoutError.erasedReceipt); assert.equal(factoryCalls, 3); assert.equal(countCertificates(dir), 1, 'retryReopen never repeats the already confirmed erase');
    const freshEntry = created.find((entry) => entry.call === 3); assert.ok(freshEntry); const depsNew = kernelHandle.getM4Dependencies(); assert.ok(depsNew);
    assert.notEqual(depsNew, depsOld); assert.notEqual(depsNew.readService, depsOld.readService); assert.equal(depsNew.readService, freshEntry.rt.getM4Dependencies().readService);
    assert.equal((handlers.get('agent/pre-step') || []).length, 1); assert.equal(await depsNew.memoryService.get({ id: target.id }), null);
    const kept = await depsNew.memoryService.get({ id: other.id }); assert.ok(kept); assert.equal(kept.text, OTHER);
    const after = await depsNew.memoryService.create({ type: 'fact', scope: { kind: 'user', key: 'user' }, text: AFTER }); assert.ok(await depsNew.memoryService.get({ id: after.id }), 'retry-published runtime is a real writable/readable actor');
    assert.equal(lateEntry.rt.closed, true); assert.equal(freshEntry.rt.closed, false); assert.equal(detectActiveWriter(dir).active, true);
    for (const p of allRegularFiles(dir)) assert.equal(bufferHas(p, TARGET), false, 'late discarded runtime kept no raw target bytes: ' + path.relative(dir, p));
  } finally {
    lateGate.resolve(); await delay(30); await finish();
    for (const entry of created) { try { await entry.rt.close(); } catch { /* best effort */ } }
  }
});

test('M4-ERASE-PROD-04: old attempt resolving after a newer published real runtime is closed without register/publish; concurrent retry reports BUSY and starts no third attempt', { timeout: 120000 }, async (t) => {
  const dir = tempDir(t, 'm4-erase-prod-late-old-'); makeStoreV5(dir);
  const lateGate = deferred(); const retryGate = deferred(); let factoryCalls = 0; const created = []; let lateFake = null;
  const factory = async (options) => {
    const call = ++factoryCalls;
    if (call === 1) { const rt = await continuityRuntimeModule.createContinuityPluginRuntime(options); created.push({ call, rt }); return rt; }
    if (call === 2) {
      await lateGate.promise;
      lateFake = { enabled: true, closed: false, registerCalls: 0, closeCalls: 0, register() { lateFake.registerCalls += 1; }, getM4Dependencies() { return { ready: true, fromLateFake: true }; }, async close() { lateFake.closeCalls += 1; lateFake.closed = true; } };
      return lateFake;
    }
    if (call === 3) { await retryGate.promise; const rt = await continuityRuntimeModule.createContinuityPluginRuntime(options); created.push({ call, rt }); return rt; }
    throw new Error('unexpected extra factory call ' + call);
  };
  const harness = await applyKernel(t, dir, { allowTestHooks: true, createContinuityPluginRuntime: factory, hardEraseTimeouts: { reopenMs: 1200 } });
  const { kernelHandle, handlers, cleanup } = harness; let cleaned = false; const finish = async () => { if (!cleaned) { cleaned = true; await cleanup(); } };
  try {
    const depsOld = kernelHandle.getM4Dependencies(); assert.equal(factoryCalls, 1);
    const target = await depsOld.memoryService.create({ type: 'fact', scope: { kind: 'user', key: 'user' }, text: TARGET });
    const other = await depsOld.memoryService.create({ type: 'fact', scope: { kind: 'user', key: 'user' }, text: OTHER });
    const released = await depsOld.memoryService.releasePin({ id: target.id, baseVersion: target.revision, userId: 'local-desktop-user', confirm: true, reason: 'fixture explicit pin release before online erase' });
    assert.equal(released.pinned, false);
    const preview = await depsOld.hardEraseService.preview({ id: target.id, userId: 'local-desktop-user' });
    let timeoutError = null;
    try { await depsOld.hardEraseService.confirm({ id: target.id, eraseToken: preview.eraseToken, userId: 'local-desktop-user', confirm: true }); } catch (error) { timeoutError = error; }
    assert.ok(timeoutError); assert.equal(timeoutError.code, 'M4_ERASE_LIFECYCLE_REOPEN_TIMEOUT'); assert.equal(timeoutError.erasedReceipt.erased, true); assert.equal(factoryCalls, 2);
    const retryPromise = kernelHandle.retryHardEraseReopen({ confirm: true, reason: 'retry while old reopen promise is still pending' });
    await waitFor(() => factoryCalls >= 3, 'newer retry attempt started'); assert.equal(factoryCalls, 3);
    await assert.rejects(() => kernelHandle.retryHardEraseReopen({ confirm: true }), (error) => { assert.equal(error.name, 'HardEraseLifecycleError'); assert.equal(error.code, 'M4_ERASE_LIFECYCLE_BUSY'); assert.equal(error.stage, 'reopen'); return true; });
    assert.equal(factoryCalls, 3, 'a retry already in flight must not start another factory attempt');
    retryGate.resolve(); const receipt = await retryPromise; assert.deepEqual(receipt, timeoutError.erasedReceipt); assert.equal(countCertificates(dir), 1);
    const freshEntry = created.find((entry) => entry.call === 3); assert.ok(freshEntry); const depsNew = kernelHandle.getM4Dependencies(); assert.ok(depsNew);
    assert.notEqual(depsNew.readService, depsOld.readService); assert.equal(depsNew.readService, freshEntry.rt.getM4Dependencies().readService); assert.equal((handlers.get('agent/pre-step') || []).length, 1);
    const kept = await depsNew.memoryService.get({ id: other.id }); assert.ok(kept); assert.equal(kept.text, OTHER); assert.equal(await depsNew.memoryService.get({ id: target.id }), null);
    lateGate.resolve(); await waitFor(() => lateFake && lateFake.closed === true, 'old late fake fresh closed');
    assert.equal(factoryCalls, 3); assert.equal(lateFake.registerCalls, 0, 'the superseded old fresh must never be registered on the host target'); assert.equal(lateFake.closeCalls, 1, 'the superseded old fresh is closed exactly once');
    const depsAfterLate = kernelHandle.getM4Dependencies(); assert.ok(depsAfterLate); assert.equal(depsAfterLate.readService, freshEntry.rt.getM4Dependencies().readService, 'published runtime is still the newer real runtime, not the late fake');
    assert.equal(depsAfterLate.fromLateFake, undefined); assert.equal(depsAfterLate.memoryService, depsNew.memoryService); assert.equal((handlers.get('agent/pre-step') || []).length, 1);
    const keptAgain = await depsAfterLate.memoryService.get({ id: other.id }); assert.equal(keptAgain.text, OTHER); assert.equal(await depsAfterLate.memoryService.get({ id: target.id }), null);
    assert.equal(freshEntry.rt.closed, false); assert.equal(detectActiveWriter(dir).active, true); assert.equal(countCertificates(dir), 1);
  } finally {
    lateGate.resolve(); retryGate.resolve(); await delay(30); await finish();
    for (const entry of created) { try { await entry.rt.close(); } catch { /* best effort */ } }
  }
});

test('M4-ERASE-PROD-05: retry fresh-2 factory failure keeps gate closed and does not let late fresh-1 take over; it is closed and releases writer lock; a later explicit retry succeeds', { timeout: 120000 }, async (t) => {
  const dir = tempDir(t, 'm4-erase-prod-failed-retry-'); makeStoreV5(dir);
  const lateGate = deferred(); let factoryCalls = 0; const created = [];
  const factory = async (options) => {
    const call = ++factoryCalls;
    if (call === 1) { const rt = await continuityRuntimeModule.createContinuityPluginRuntime(options); created.push({ call, rt }); return rt; }
    if (call === 2) { await lateGate.promise; const rt = await continuityRuntimeModule.createContinuityPluginRuntime(options); created.push({ call, rt }); return rt; }
    if (call === 3) throw Object.assign(new Error('SECRET_PROD_FACTORY_FAILURE_DIAGNOSTIC'), { code: 'TEST_FACTORY_FAIL' });
    if (call === 4) { const rt = await continuityRuntimeModule.createContinuityPluginRuntime(options); created.push({ call, rt }); return rt; }
    throw new Error('unexpected extra factory call ' + call);
  };
  const harness = await applyKernel(t, dir, { allowTestHooks: true, createContinuityPluginRuntime: factory, hardEraseTimeouts: { reopenMs: 1200 } });
  const { kernelHandle, handlers, cleanup } = harness; let cleaned = false; const finish = async () => { if (!cleaned) { cleaned = true; await cleanup(); } };
  try {
    const depsOld = kernelHandle.getM4Dependencies(); assert.equal(factoryCalls, 1);
    const target = await depsOld.memoryService.create({ type: 'fact', scope: { kind: 'user', key: 'user' }, text: TARGET });
    const other = await depsOld.memoryService.create({ type: 'fact', scope: { kind: 'user', key: 'user' }, text: OTHER });
    const released = await depsOld.memoryService.releasePin({ id: target.id, baseVersion: target.revision, userId: 'local-desktop-user', confirm: true, reason: 'fixture explicit pin release before online erase' });
    assert.equal(released.pinned, false);
    const preview = await depsOld.hardEraseService.preview({ id: target.id, userId: 'local-desktop-user' });
    let timeoutError = null;
    try { await depsOld.hardEraseService.confirm({ id: target.id, eraseToken: preview.eraseToken, userId: 'local-desktop-user', confirm: true }); } catch (error) { timeoutError = error; }
    assert.ok(timeoutError); assert.equal(timeoutError.code, 'M4_ERASE_LIFECYCLE_REOPEN_TIMEOUT'); assert.equal(timeoutError.erasedReceipt.erased, true); assert.equal(factoryCalls, 2);
    let retryError = null;
    try { await kernelHandle.retryHardEraseReopen({ confirm: true, reason: 'retry whose factory will fail' }); } catch (error) { retryError = error; }
    assert.ok(retryError); assert.equal(retryError.name, 'HardEraseLifecycleError'); assert.equal(retryError.code, 'M4_ERASE_LIFECYCLE_REOPEN_FAILED'); assert.equal(retryError.recoveryRequired, true); assert.equal(factoryCalls, 3);
    assert.equal(retryError.message.includes('SECRET'), false); assert.equal(String(retryError.stack).includes('SECRET'), false);
    assert.equal(kernelHandle.getM4Dependencies(), null); assert.equal(kernelHandle.getPolisher(), null); assert.equal(kernelHandle.getRuleService(), null); assert.equal(kernelHandle.getLifecycleGovernor(), null); assert.equal((handlers.get('agent/pre-step') || []).length, 0);
    assert.equal(countCertificates(dir), 1); assert.equal(detectActiveWriter(dir).active, false);
    lateGate.resolve(); await waitFor(() => created.some((entry) => entry.call === 2), 'old real fresh created late');
    const lateEntry = created.find((entry) => entry.call === 2);
    await waitFor(() => lateEntry.rt.closed === true && detectActiveWriter(dir).active === false, 'old late real fresh closed and writer lock released');
    assert.equal(factoryCalls, 3, 'the late old attempt must not trigger an extra factory call');
    assert.equal(kernelHandle.getM4Dependencies(), null, 'fresh-1 from the revoked attempt did not silently take over after fresh-2 failed'); assert.equal(kernelHandle.getPolisher(), null); assert.equal((handlers.get('agent/pre-step') || []).length, 0, 'fresh-1 hooks were never registered');
    assert.equal(detectActiveWriter(dir).active, false, 'closed late fresh-1 left no writer lock'); assert.equal(countCertificates(dir), 1);
    const receipt = await kernelHandle.retryHardEraseReopen({ confirm: true, reason: 'later explicit retry after failed attempt and late discard' });
    assert.deepEqual(receipt, timeoutError.erasedReceipt); assert.equal(factoryCalls, 4); assert.equal(countCertificates(dir), 1, 'recovery retries never erase twice');
    const finalEntry = created.find((entry) => entry.call === 4); assert.ok(finalEntry); const depsFinal = kernelHandle.getM4Dependencies(); assert.ok(depsFinal);
    assert.notEqual(depsFinal.readService, depsOld.readService); assert.equal(depsFinal.readService, finalEntry.rt.getM4Dependencies().readService); assert.equal((handlers.get('agent/pre-step') || []).length, 1);
    assert.equal(await depsFinal.memoryService.get({ id: target.id }), null); const kept = await depsFinal.memoryService.get({ id: other.id }); assert.ok(kept); assert.equal(kept.text, OTHER); assert.equal(lateEntry.rt.closed, true); assert.equal(finalEntry.rt.closed, false);
  } finally {
    lateGate.resolve(); await delay(30); await finish();
    for (const entry of created) { try { await entry.rt.close(); } catch { /* best effort */ } }
  }
});
