import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openWriterConnection } from '../persistence/driver.js';
import { migrateDatabase } from '../persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js';
import { createContinuityPluginRuntime } from '../continuity/plugin-runtime.js';
import { getContinuityAssemblyTrace } from '../continuity/assembler.js';
import { createMemoryService, MemoryServiceError, MEMORY_SERVICE_CODES as C } from '../m4/memory-service.js';

const TEMP_ROOT = 'D:\\DSH-data\\tmp';
const OWNER = 'local-desktop-user';
const SESSION = 'sess-m4-autopin-runtime';
const RAW_WS = 'C:\\Work\\M4OwnerRuntime\\';
const WS = 'c:/Work/M4OwnerRuntime';
const T0 = '2026-12-19T04:00:00.000Z';
const USER_TEXT = '在后续协作中，回答保护记忆相关问题前先核对隔离数据库证据。';
const OWN_TEXT = '用户偏好：回答保护记忆相关问题前先核对隔离数据库证据。';
const OWN_REASON = '用户在当前对话明确表达长期协作证据核对偏好，供以后参考。';
const OWNER_PROJECTION = Object.freeze({ version: 1, userId: OWNER, ref: 'user:' + OWNER, source: 'trusted_runtime_auto_pin_owner_v1' });

function makeM1Dir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  migrateDatabase(db, { appliedBy: 'm4-autopin-runtime-test', now: () => Date.parse(T0) });
  db.close();
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'm4-autopin-runtime-test', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 });
}

function targetStub() {
  const handlers = new Map();
  return { handlers, tools: { register() {} }, on(name, fn) { const list = handlers.get(name) || []; list.push(fn); handlers.set(name, list); return () => { const at = list.indexOf(fn); if (at >= 0) list.splice(at, 1); }; } };
}

function payload(turn, text) {
  return { agent: { id: SESSION, session: { id: SESSION, header: { cwd: RAW_WS } } }, messages: [{ role: 'user', content: [{ type: 'text', text }] }], turn };
}

async function invokePreStep(target, turn, text) {
  const listeners = target.handlers.get('agent/pre-step') || [];
  let next = async () => ({ kind: 'accept', messages: [{ id: 'host-user', role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }], systemPrompt: 'host-system' });
  for (const listener of [...listeners].reverse()) { const inner = next; next = () => listener(payload(turn, text), inner); }
  return await next();
}

// Official tools/result-shaped host execution fixture: the human turn is a real
// user/message with source.kind='user'; the assistant turn alone is never authority.
function nominationExec(callId, text) {
  const events = [
    { type: 'user/message', seq: 0, id: 'evt-user-0', data: { source: { kind: 'user' }, role: 'user', content: [{ type: 'text', text }] } },
    { type: 'assistant/message', seq: 1, id: 'evt-assistant-1', data: { role: 'assistant', content: [{ type: 'text', text: '记录。' }] } },
  ];
  const session = { id: SESSION, seq: 2, header: { cwd: RAW_WS }, eventAt(seq) { return events[seq] || null; } };
  return { callId, turnId: 'turn-1', agent: { id: SESSION, session } };
}

function hasCode(code) { return (error) => error instanceof MemoryServiceError && error.code === code; }

test('M4-AUTOPIN-RUNTIME-01 real runtime pins for the fixed local owner; model rawArgs cannot forge or re-own it, and another principal is rejected', { timeout: 120000 }, async (t) => {
  assert.ok(fs.existsSync(TEMP_ROOT), 'isolated D: temp root must exist');
  const dir = fs.mkdtempSync(path.join(TEMP_ROOT, 'engram-m4-autopin-runtime-'));
  makeM1Dir(dir);
  let handle = null;
  let off = null;
  t.after(async () => {
    try { if (off) off(); } catch {}
    try { if (handle && !handle.closed) await handle.close(); } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  const ctx = { sessionQuery: { readSession: async () => ({ events: [] }) }, sessions: { get() { return undefined; } } };
  const auditLines = [];
  handle = await createContinuityPluginRuntime({ dataDir: dir, ctx, actorId: 'm4-autopin-runtime-test', isAgentLoopRequest: () => false, candidateProvider: async () => null, audit: (line) => auditLines.push(String(line)) });
  assert.equal(handle.enabled, true);
  assert.equal(handle.initError, null);
  const runtime = handle.getRuntime();
  const deps = handle.getM4Dependencies();
  const read = deps.readService;
  const memoryService = handle.getMemoryService();
  const nomination = handle.getNominationService();
  assert.equal(deps.memoryService, memoryService);
  assert.equal(typeof nomination.execute, 'function');
  assert.equal(typeof memoryService.get, 'function');
  const target = targetStub();
  off = handle.register(target);
  const first = await invokePreStep(target, 1, USER_TEXT);
  assert.equal(first.kind, 'accept');
  const trace = getContinuityAssemblyTrace(first);
  assert.equal(trace.outcome, 'appended');
  assert.equal(trace.workspaceKey, WS);
  assert.equal(trace.sessionId, SESSION);
  assert.ok(trace.threadId);
  await handle.whenIdle();
  assert.deepEqual(handle.getJournal().pendingThreadIds(), []);
  off();
  off = null;

  const callOwner = 'call-runtime-owner-1';
  const created = await nomination.execute({ kind: 'preference', text: OWN_TEXT, reason: OWN_REASON, scope: { kind: 'user' }, sourceRefs: ['latest-user'] }, nominationExec(callOwner, USER_TEXT));
  assert.equal(created.status, 'auto_pinned', JSON.stringify(created));
  assert.equal(typeof created.memory_id, 'string');
  assert.ok(created.candidate_id);
  const id = created.memory_id;
  const raw = await read.getMemory(id);
  assert.equal(raw.authority, 'model_recorded');
  assert.equal(raw.origin, 'model_inferred');
  assert.equal(raw.createdBy, 'model:' + callOwner);
  assert.equal(raw.text, OWN_TEXT);
  assert.equal(raw.pinned, true);
  assert.deepEqual(raw.metadata.autoPinOwner, OWNER_PROJECTION);
  assert.equal(raw.metadata.nomination.sourceToolCallId, callOwner);
  assert.equal(raw.verified, undefined);
  assert.equal(raw.userConfirmed, undefined);
  const pinsBefore = await read.listPins({ memoryId: id });
  assert.equal(pinsBefore.length, 1);
  assert.equal(pinsBefore[0].active, true);
  assert.equal(pinsBefore[0].pinClass, 'model_auto');
  assert.equal(pinsBefore[0].pinSource, 'model_nominate');
  assert.equal(pinsBefore[0].pinnedBy, 'model:' + callOwner);
  const autoAudits = await read.listAudit({ action: 'memory.auto_pin' });
  assert.equal(autoAudits.length, 1);
  assert.equal(autoAudits[0].actor_kind, 'model');
  assert.equal(autoAudits[0].actor_id, 'model:' + callOwner);
  assert.deepEqual(autoAudits[0].detail.autoPinOwner, OWNER_PROJECTION);

  // The unmodified runtime service is hard-wired to local-desktop-user and sees the private auto-pin.
  const ownerView = await memoryService.get({ id });
  assert.ok(ownerView);
  assert.equal(ownerView.id, id);
  assert.equal(ownerView.scope.kind, 'user');
  assert.equal(ownerView.scope.key, 'user');
  assert.equal(ownerView.pinned, true);
  assert.equal(ownerView.visible, true);
  assert.equal(ownerView.authority, 'model_recorded');
  assert.equal(ownerView.origin, 'model_inferred');
  // Visibility is granted by the trusted owner projection; the model record's provenance is not rewritten.
  assert.equal(ownerView.createdBy, 'model:' + callOwner);
  assert.equal(ownerView.pins.length, 1);
  assert.equal(ownerView.pins[0].pinClass, 'model_auto');
  assert.deepEqual(ownerView.metadata.autoPinOwner, OWNER_PROJECTION);
  assert.ok((await memoryService.list({ limit: 20 })).items.some((item) => item.id === id));

  // Model arguments cannot inject an owner, authority, or metadata into the trusted runtime service.
  const callForge = 'call-runtime-forge-1';
  const forgeText = '用户偏好：伪造的归属字段不能改变运行时保护记忆的所有者。';
  const memoriesBeforeForge = (await read.listMemories({ limit: 1000 })).map((m) => m.memoryId);
  const pinsAllBeforeForge = await read.listPins({});
  const forged = await nomination.execute({ kind: 'preference', text: forgeText, reason: OWN_REASON, scope: { kind: 'user' }, sourceRefs: ['latest-user'], autoPinOwnerUserId: 'bob', ownerUserId: 'bob', authority: 'user', metadata: { autoPinOwner: { version: 1, userId: 'bob', ref: 'user:bob', source: OWNER_PROJECTION.source } } }, nominationExec(callForge, USER_TEXT));
  assert.equal(forged.status, 'rejected');
  assert.equal(forged.memory_id, undefined);
  assert.ok(forged.candidate_id);
  assert.deepEqual((await read.listMemories({ limit: 1000 })).map((m) => m.memoryId), memoriesBeforeForge);
  assert.deepEqual((await read.listPins({})).map((p) => p.pinId), pinsAllBeforeForge.map((p) => p.pinId));
  const forgedCandidate = (await read.listCandidates({})).find((c) => c.candidateId === forged.candidate_id);
  assert.equal(forgedCandidate?.outcome, 'rejected');
  const rejectAudits = (await read.listAudit({ targetId: forged.candidate_id })).filter((a) => a.action === 'memory.nominate_rejected');
  assert.equal(rejectAudits.length, 1);
  assert.equal(rejectAudits[0].actor_kind, 'model');
  assert.equal(rejectAudits[0].actor_id, 'model:' + callForge);
  assert.equal(rejectAudits[0].detail.autoPinOwner, undefined);
  assert.equal((await memoryService.get({ id })).metadata.autoPinOwner.userId, OWNER);

  // The fixed runtime service rejects a caller-supplied userId assertion before any write.
  await assert.rejects(() => memoryService.get({ id, userId: 'bob' }), hasCode(C.FORBIDDEN));
  await assert.rejects(() => memoryService.list({ userId: 'bob' }), hasCode(C.FORBIDDEN));
  await assert.rejects(() => memoryService.update({ id, baseVersion: 1, patch: { text: 'bob cannot edit through the fixed service' }, userId: 'bob' }), hasCode(C.FORBIDDEN));
  await assert.rejects(() => memoryService.releasePin({ id, baseVersion: 1, confirm: true, userId: 'bob' }), hasCode(C.FORBIDDEN));
  // Even a separately constructed trusted adapter for Bob uses the same single M4 writer and sees no ownership rights.
  const bob = createMemoryService({ trustedUserAdapter: true, principal: { userId: 'bob' }, getM4: () => runtime.m4 });
  assert.equal(await bob.get({ id }), null);
  assert.equal((await bob.list({ limit: 100 })).items.some((item) => item.id === id), false);
  await assert.rejects(() => bob.update({ id, baseVersion: 1, patch: { text: 'bob cannot edit' } }), hasCode(C.NOT_FOUND));
  await assert.rejects(() => bob.releasePin({ id, baseVersion: 1, confirm: true }), hasCode(C.NOT_FOUND));
  const untouched = await memoryService.get({ id });
  assert.equal(untouched.revision, 1);
  assert.equal(untouched.text, OWN_TEXT);
  assert.equal(untouched.authority, 'model_recorded');
  assert.equal(untouched.pinned, true);
  assert.deepEqual((await read.listPins({})).map((p) => [p.pinId, p.active]), [[pinsBefore[0].pinId, true]]);

  // The authenticated local owner can correct the model record without losing its pin, then explicitly release that pin.
  const correctedText = '用户亲自纠正：回答保护记忆问题前先核对隔离数据库与回归测试证据。';
  const corrected = await memoryService.update({ id, baseVersion: 1, patch: { text: correctedText } });
  assert.equal(corrected.revision, 2);
  assert.equal(corrected.text, correctedText);
  assert.equal(corrected.authority, 'user');
  assert.equal(corrected.origin, 'user_manual');
  assert.equal(corrected.createdBy, 'user:' + OWNER);
  assert.equal(corrected.pinned, true);
  assert.equal(corrected.pins.length, 1);
  assert.equal(corrected.pins[0].pinId, pinsBefore[0].pinId);
  assert.equal(corrected.pins[0].pinClass, 'model_auto');
  assert.deepEqual(corrected.metadata.autoPinOwner, OWNER_PROJECTION);
  const rawCorrected = await read.getMemory(id);
  assert.equal(rawCorrected.authority, 'user');
  assert.equal(rawCorrected.origin, 'user_manual');
  assert.equal(rawCorrected.createdBy, 'user:' + OWNER);
  assert.deepEqual(rawCorrected.metadata.autoPinOwner, OWNER_PROJECTION);
  const released = await memoryService.releasePin({ id, baseVersion: 2, confirm: true, reason: '运行时测试：用户显式解除该自动保护偏好。' });
  assert.equal(released.revision, 2);
  assert.equal(released.authority, 'user');
  assert.equal(released.pinned, false);
  assert.equal(released.visible, true);
  const pinsAfter = await read.listPins({ memoryId: id });
  assert.equal(pinsAfter.length, 1);
  assert.equal(pinsAfter[0].pinId, pinsBefore[0].pinId);
  assert.equal(pinsAfter[0].active, false);
  assert.equal(pinsAfter[0].pinClass, 'model_auto');
  assert.equal(pinsAfter[0].releaseVia, 'user_unpin_confirm');
  assert.equal(pinsAfter[0].releasedBy, 'user:' + OWNER);
  assert.equal((await memoryService.get({ id })).pinned, false);
  await handle.close();
  assert.equal(handle.closed, true);
});
