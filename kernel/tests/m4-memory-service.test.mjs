import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openWriterConnection } from '../persistence/driver.js';
import { migrateDatabase } from '../persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js';
import { openM4Runtime } from '../persistence/m4-runtime.js';
import { createMemoryService, MemoryServiceError, MEMORY_SERVICE_VERSION, MEMORY_SERVICE_CODES as C } from '../m4/memory-service.js';
import { createNominationService } from '../m4/nominate-service.js';
import { createVisibleMemoryAssociationProvider } from '../continuity/memory-association.js';
import { canonicalJson, sha256Hex } from '../event/event-log.js';

const T0 = '2026-12-19T04:00:00.000Z';
const WS_A = 'c:/Work/Memory Service A';
const WS_B = 'c:/Work/Memory Service B';

function makeM1Dir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  migrateDatabase(db, { appliedBy: 'm4-memory-service-test', now: () => Date.parse(T0) });
  db.close();
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'm4-memory-service-test', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 });
}
async function openEnv(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m4-memsvc-'));
  makeM1Dir(dir);
  let actor = await openM4Runtime({ dataDir: dir, actor: 'm4-memory-service-test', actorId: 'm4-memsvc:test' });
  let closed = false;
  t.after(async () => { try { if (!closed) await actor.close(); } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} } });
  return { dir, actor, close: async () => { if (!closed) { closed = true; await actor.close(); } } };
}
function service(actor, userId, context = { workspaceKey: WS_A }) {
  return createMemoryService({ trustedUserAdapter: true, principal: { userId }, getM4: () => actor.m4, context });
}
function admin(env, table) {
  const db = new DatabaseSync(primaryDbPath(env.dir));
  try { db.exec('PRAGMA busy_timeout=5000'); return db.prepare('SELECT * FROM ' + table).all(); } finally { db.close(); }
}
function counts(env) {
  return Object.fromEntries(['m4_memories', 'm4_memory_versions', 'm4_pins', 'm4_audit_events'].map((table) => [table, admin(env, table).length]));
}
async function rejects(promise, code) {
  let caught;
  try { await promise; } catch (error) { caught = error; }
  assert.ok(caught instanceof MemoryServiceError, 'expected MemoryServiceError, got ' + String(caught));
  assert.equal(caught.code, code, caught.message + ' backend=' + caught.backendCode);
  return caught;
}
function nominationExec(callId, text) {
  const events = [
    { type: 'user/message', seq: 0, id: 'evt-user-0', data: { source: { kind: 'user' }, role: 'user', content: [{ type: 'text', text }] } },
    { type: 'assistant/message', seq: 1, id: 'evt-assistant-1', data: { role: 'assistant', content: [{ type: 'text', text: '记录。' }] } },
  ];
  const session = { id: 'sess-memory-service', seq: 2, header: { cwd: 'C:\\Work\\Memory Service A\\' }, eventAt(seq) { return events[seq] || null; } };
  return { callId, turnId: 'turn-1', agent: { id: 'sess-memory-service', session } };
}
function nominateModel(actor, callId, text, over = {}) {
  const nomination = createNominationService({ getM4: () => actor.m4 });
  return nomination.execute({ kind: 'preference', text, reason: '用户在当前对话明确表达长期协作呈现偏好，供以后参考。', scope: { kind: 'workspace' }, sourceRefs: ['latest-user'], ...over }, nominationExec(callId, text));
}

test('M4-MEMSVC-01 trusted factory, fixed principal and strict field whitelist', async (t) => {
  const env = await openEnv(t);
  assert.throws(() => createMemoryService({ principal: { userId: 'alice' }, getM4: () => env.actor.m4 }), (e) => e.code === C.UNTRUSTED_ADAPTER);
  assert.throws(() => createMemoryService({ trustedUserAdapter: true, getM4: () => env.actor.m4 }), (e) => e.code === C.UNTRUSTED_ADAPTER);
  const alice = service(env.actor, 'alice');
  const normalized = service(env.actor, 'user:alice');
  assert.equal(alice.version, MEMORY_SERVICE_VERSION);
  assert.ok(Object.isFrozen(alice));
  assert.deepEqual(Object.keys(alice).sort(), ['create', 'get', 'list', 'releasePin', 'update', 'version']);
  await rejects(alice.create({ type: 'preference', scope: { kind: 'user' }, text: '偏好', userId: 'bob' }), C.FORBIDDEN);
  await rejects(normalized.create({ type: 'preference', scope: { kind: 'user' }, text: '偏好', userId: 'bob' }), C.FORBIDDEN);
  const created = await normalized.create({ type: 'preference', scope: { kind: 'user' }, text: '偏好：回答先给结论。', userId: 'alice' });
  assert.equal(created.authority, 'user'); assert.equal(created.origin, 'user_manual'); assert.equal(created.createdBy, 'user:alice');
  assert.equal(created.scope.key, 'user'); assert.equal(created.pin.pinnedBy, 'user:alice'); assert.equal(created.pin.pinClass, 'user');
  assert.equal(created.pinned, true); assert.equal(created.visible, true); assert.equal(created.derived.visibility, 'visible');
  await rejects(alice.create({ type: 'preference', scope: { kind: 'user' }, text: 'x', pinned: true }), C.INVALID_INPUT);
  await rejects(alice.create({ type: 'preference', scope: { kind: 'user' }, text: 'x', authority: 'user' }), C.INVALID_INPUT);
  await rejects(alice.create({ type: 'preference', scope: { kind: 'user' }, text: 'x', source: 'model_nominate' }), C.INVALID_INPUT);
  await rejects(alice.create({ type: 'rule', scope: { kind: 'user' }, text: '规则', source: 'user_manual' }), C.KIND_UNSUPPORTED);
  await rejects(alice.update({ id: created.id, baseVersion: 1, patch: { text: 'x', authority: 'user' } }), C.INVALID_INPUT);
  await rejects(alice.releasePin({ id: created.id, baseVersion: 1, patch: {} }), C.INVALID_INPUT);
  await rejects(alice.releasePin({ id: created.id, baseVersion: 1 }), C.CONFIRMATION_REQUIRED);
  await rejects(alice.releasePin({ id: created.id, baseVersion: 1, confirm: false }), C.CONFIRMATION_REQUIRED);
  const bob = service(env.actor, 'bob');
  assert.deepEqual((await bob.list({ userId: 'bob' })).items, []);
  assert.equal(await bob.get({ id: created.id, userId: 'bob' }), null);
  await rejects(bob.update({ id: created.id, baseVersion: 1, patch: { text: 'hijack' }, userId: 'bob' }), C.NOT_FOUND);
  await rejects(bob.releasePin({ id: created.id, baseVersion: 1, confirm: true, userId: 'bob' }), C.NOT_FOUND);
  assert.equal(admin(env, 'm4_memories').length, 1);
  assert.equal(admin(env, 'm4_memory_versions').length, 1);
});

test('M4-MEMSVC-02 create explicit user memory persists user authority, manual pin and audit', async (t) => {
  const env = await openEnv(t); const alice = service(env.actor, 'alice');
  const ids = [];
  for (const type of ['preference', 'commitment', 'fact', 'event', 'experience']) {
    const r = await alice.create({ type, scope: { kind: 'workspace', key: 'C:\\Work\\Memory Service A\\' }, text: '用户明确记录 ' + type, source: 'user_manual', requestId: 'rv-create-' + type });
    assert.equal(r.type, type); assert.equal(r.kind, type); assert.equal(r.revision, 1); assert.equal(r.versionId, r.currentVersionId);
    assert.equal(r.scope.kind, 'workspace'); assert.equal(r.scope.key, WS_A); assert.equal(r.pinned, true); assert.equal(r.authority, 'user'); assert.equal(r.origin, 'user_manual'); assert.equal(r.source, 'user_manual');
    assert.equal(r.createdBy, 'user:alice'); assert.equal(r.createdVia, 'user_manual'); assert.equal(r.metadata.userId, 'user:alice');
    assert.equal(r.pin.active, true); assert.equal(r.pin.pinClass, 'user'); assert.equal(r.pin.pinSource, 'user_manual'); assert.equal(r.pin.pinnedBy, 'user:alice'); assert.ok(r.pin.pinReason.length > 0);
    assert.equal(r.derived.visibility, 'visible'); assert.equal(r.derived.temperature, 'cold'); assert.equal(r.state, 'live'); assert.equal(r.presence, 'retrieve');
    ids.push(r.id);
  }
  const replay = await alice.create({ type: 'event', scope: { kind: 'workspace', key: WS_A }, text: '用户明确记录 event', source: 'user_manual', requestId: 'rv-create-event' });
  assert.equal(replay.id, ids[3]); assert.equal(replay.revision, 1); assert.equal(replay.pinned, true);
  const mem = admin(env, 'm4_memories'); assert.equal(mem.length, 5);
  const versions = admin(env, 'm4_memory_versions'); assert.equal(versions.length, 5); assert.ok(versions.every((v) => v.authority === 'user' && v.origin === 'user_manual' && v.created_by === 'user:alice' && v.revision === 1));
  const pins = admin(env, 'm4_pins'); assert.equal(pins.length, 5); assert.ok(pins.every((p) => p.active === 1 && p.pin_class === 'user' && p.pin_source === 'user_manual' && p.pinned_by === 'user:alice' && p.pin_reason));
  const audit = admin(env, 'm4_audit_events').filter((a) => a.action === 'memory.user_create'); assert.equal(audit.length, 5); assert.ok(audit.every((a) => a.actor_kind === 'user' && a.actor_id === 'user:alice'));
});

test('M4-MEMSVC-03 scope resolution is confined to the trusted canonical context', async (t) => {
  const env = await openEnv(t); const alice = service(env.actor, 'alice', { workspaceKey: 'C:\\Work\\Memory Service A\\', projectKey: 'C:\\Work\\Memory Service A\\Sub Project\\' });
  const noContext = service(env.actor, 'alice', {});
  await rejects(noContext.create({ type: 'fact', scope: { kind: 'workspace' }, text: 'no context' }), C.SCOPE_FORBIDDEN);
  await rejects(alice.create({ type: 'fact', scope: { kind: 'workspace', key: WS_B }, text: 'other workspace' }), C.SCOPE_FORBIDDEN);
  await rejects(alice.create({ type: 'fact', scope: { kind: 'project', key: 'c:/Work/Elsewhere' }, text: 'other project' }), C.SCOPE_FORBIDDEN);
  await rejects(noContext.create({ type: 'fact', scope: { kind: 'project' }, text: 'x' }), C.SCOPE_FORBIDDEN);
  await rejects(alice.create({ type: 'fact', scope: { kind: 'thread', key: 't1' }, text: 'x' }), C.SCOPE_UNSUPPORTED);
  await rejects(alice.create({ type: 'fact', scope: { kind: 'user', key: 'bob' }, text: 'x' }), C.SCOPE_FORBIDDEN);
  await rejects(alice.create({ type: 'fact', scope: { kind: 'workspace', key: WS_A, extra: true }, text: 'x' }), C.INVALID_INPUT);
  const w = await alice.create({ type: 'fact', scope: { kind: 'workspace' }, text: 'workspace fact' });
  const p = await alice.create({ type: 'commitment', scope: { kind: 'project', key: 'C:/Work//Memory Service A/Sub Project/' }, text: 'project commitment' });
  assert.deepEqual(w.scope, { kind: 'workspace', key: WS_A });
  assert.deepEqual(p.scope, { kind: 'project', key: 'c:/Work/Memory Service A/Sub Project' });
  await rejects(alice.create({ type: 'fact', scope: { kind: 'workspace' }, text: '   ' }), C.INVALID_INPUT);
  await rejects(alice.create({ type: 'fact', scope: { kind: 'workspace' }, text: 'a'.repeat(10001) }), C.INVALID_INPUT);
});

test('M4-MEMSVC-04 list filters scope privacy and pages with stable cursor', async (t) => {
  const env = await openEnv(t);
  const alice = service(env.actor, 'alice'); const bob = service(env.actor, 'bob', { workspaceKey: WS_B });
  const aliceCtxB = service(env.actor, 'alice', { workspaceKey: WS_B });
  const ctxB = service(env.actor, 'alice', { workspaceKey: WS_A, projectKey: 'c:/Work/Other Project' });
  const expected = new Set();
  for (let i = 0; i < 5; i++) { const r = await alice.create({ type: 'preference', scope: { kind: 'workspace' }, text: 'alice workspace ' + i }); expected.add(r.id); }
  for (let i = 0; i < 4; i++) { const r = await alice.create({ type: 'preference', scope: { kind: 'user' }, text: 'alice private ' + i }); expected.add(r.id); }
  const project = await alice.create({ type: 'preference', scope: { kind: 'project' }, text: 'alice project' }); expected.add(project.id);
  for (let i = 0; i < 2; i++) await aliceCtxB.create({ type: 'preference', scope: { kind: 'workspace' }, text: 'alice other workspace ' + i });
  for (let i = 0; i < 3; i++) await bob.create({ type: 'preference', scope: { kind: 'user' }, text: 'bob private ' + i });
  for (let i = 0; i < 2; i++) await bob.create({ type: 'preference', scope: { kind: 'workspace' }, text: 'bob own workspace ' + i });
  await ctxB.create({ type: 'preference', scope: { kind: 'project' }, text: 'alice other project hidden' });
  const seen = []; let cursor; let pages = 0;
  do {
    const page = await alice.list({ limit: 3, cursor }); pages += 1;
    assert.ok(page.items.length <= 3); assert.equal(page.scanned <= 30, true);
    for (const item of page.items) { assert.equal(seen.includes(item.id), false); seen.push(item.id); assert.ok(expected.has(item.id), 'unexpected item from another scope/owner ' + item.id); }
    cursor = page.nextCursor;
  } while (cursor && pages < 20);
  assert.equal(pages, 4); assert.equal(cursor, null); assert.deepEqual(new Set(seen), expected);
  assert.equal(seen.length, 10);
  const page1 = await alice.list({ limit: 7 }); assert.equal(page1.items.length, 7); assert.equal(typeof page1.nextCursor, 'string');
  assert.equal((await alice.list({ limit: 7, cursor: page1.nextCursor })).items.length, 3);
  await rejects(alice.list({ limit: 0 }), C.INVALID_INPUT); await rejects(alice.list({ limit: 101 }), C.INVALID_INPUT); await rejects(alice.list({ limit: 1.5 }), C.INVALID_INPUT);
  await rejects(alice.list({ cursor: 'not-a-cursor!' }), C.INVALID_INPUT); await rejects(alice.list({ cursor: Buffer.from('{"v":1,"o":-1}').toString('base64url') }), C.INVALID_INPUT);
  await rejects(alice.list({ userId: 'bob' }), C.FORBIDDEN);
  const bobList = await bob.list({});
  // Workspace/project scope is shared within the same trusted workspace; user scope is not.
  assert.equal(bobList.items.length, 7);
  assert.ok(bobList.items.every((x) => x.scope.kind === 'user' ? x.createdBy === 'user:bob' : x.scope.key === WS_B));
  assert.equal(bobList.items.some((x) => x.scope.kind === 'user' && x.createdBy === 'user:alice'), false);
  assert.equal(bobList.items.some((x) => x.scope.key === WS_A || x.scope.kind === 'project'), false);
  const grouped = await ctxB.list({});
  // ctxB has a different project key: it must not see the default-project row.
  assert.equal(grouped.items.some((x) => x.id === project.id), false);
});

test('M4-MEMSVC-05 update CAS creates immutable user version and keeps pins plus derived state', async (t) => {
  const env = await openEnv(t); const alice = service(env.actor, 'alice');
  const m = await alice.create({ type: 'fact', scope: { kind: 'workspace' }, text: 'Original user fact', requestId: 'rv-origin-create' });
  const pinBefore = admin(env, 'm4_pins')[0];
  const u = await alice.update({ id: m.id, baseVersion: 1, requestId: 'rv-update-1', patch: { text: 'Corrected user fact', type: 'experience', scope: { kind: 'project' } } });
  assert.equal(u.id, m.id); assert.equal(u.revision, 2); assert.equal(u.text, 'Corrected user fact'); assert.equal(u.kind, 'experience'); assert.deepEqual(u.scope, { kind: 'project', key: WS_A });
  assert.equal(u.authority, 'user'); assert.equal(u.origin, 'user_manual'); assert.equal(u.createdBy, 'user:alice'); assert.equal(u.createdVia, 'user_manual_edit');
  assert.equal(u.pinned, true); assert.equal(u.pins.length, 1); assert.equal(u.pins[0].pinId, pinBefore.pin_id); assert.equal(u.pins[0].pinReason, pinBefore.pin_reason); assert.equal(u.pin.pinId, pinBefore.pin_id);
  assert.notEqual(u.versionId, m.versionId); assert.notEqual(u.contentHash, m.contentHash); assert.equal(u.presence, 'retrieve');
  const versions = admin(env, 'm4_memory_versions').sort((a, b) => a.revision - b.revision); assert.equal(versions.length, 2);
  assert.equal(versions[0].version_id, m.versionId); assert.equal(versions[0].text, 'Original user fact'); assert.equal(versions[0].created_via, 'user_manual');
  assert.equal(versions[1].text, 'Corrected user fact'); assert.equal(versions[1].authority, 'user'); assert.equal(versions[1].origin, 'user_manual'); assert.equal(versions[1].created_by, 'user:alice'); assert.equal(versions[1].created_via, 'user_manual_edit');
  const pins = admin(env, 'm4_pins'); assert.equal(pins.length, 1); assert.deepEqual(pins[0], pinBefore);
  const audit = admin(env, 'm4_audit_events').filter((a) => a.action === 'memory.user_update'); assert.equal(audit.length, 1);
  const before = counts(env);
  await rejects(alice.update({ id: m.id, baseVersion: 1, patch: { text: 'stale overwrite' } }), C.VERSION_CONFLICT);
  assert.deepEqual(counts(env), before); assert.equal((await alice.get({ id: m.id })).text, 'Corrected user fact');
  // A retry with the original requestId is idempotent, not a stale-version error or a new revision.
  const replay = await alice.update({ id: m.id, baseVersion: 1, requestId: 'rv-update-1', patch: { text: 'Corrected user fact', type: 'experience', scope: { kind: 'project' } } });
  assert.equal(replay.revision, 2); assert.equal(replay.versionId, u.versionId); assert.equal(admin(env, 'm4_memory_versions').length, 2); assert.equal(admin(env, 'm4_audit_events').filter((a) => a.action === 'memory.user_update').length, 1);
  await rejects(alice.update({ id: m.id, baseVersion: 2, patch: { text: '   ' } }), C.INVALID_INPUT);
  await rejects(alice.update({ id: m.id, baseVersion: 2, patch: {} }), C.INVALID_INPUT);
  await rejects(alice.update({ id: m.id, baseVersion: 2, patch: { type: 'rule' } }), C.KIND_UNSUPPORTED);
  const second = await alice.update({ id: m.id, baseVersion: 2, patch: { text: 'Third version' } }); assert.equal(second.revision, 3); assert.equal(admin(env, 'm4_memory_versions').length, 3);
});

test('M4-MEMSVC-06 releasePin requires confirmation, CAS, keeps derived hidden and audit, never repins', async (t) => {
  const env = await openEnv(t); const alice = service(env.actor, 'alice');
  const m = await alice.create({ type: 'commitment', scope: { kind: 'user' }, text: 'User pinned commitment', requestId: 'rv-release-create' });
  const pinBefore = admin(env, 'm4_pins')[0];
  // Governance may have hidden this memory. Releasing protection must not report it visible or change its derived row.
  const raw = new DatabaseSync(primaryDbPath(env.dir)); raw.exec('PRAGMA busy_timeout=5000');
  raw.prepare("INSERT INTO m4_derived_state(memory_id,temperature,visibility,computed_at,reason,details_json) VALUES(?,?,?,?,?,?)").run(m.id, 'warm', 'hidden', '2026-12-19T05:00:00.000Z', 'rv governance hidden', '{}'); raw.close();
  const beforeBad = counts(env);
  await rejects(alice.releasePin({ id: m.id, baseVersion: 1 }), C.CONFIRMATION_REQUIRED);
  await rejects(alice.releasePin({ id: m.id, baseVersion: 1, confirm: 'true' }), C.CONFIRMATION_REQUIRED);
  await rejects(alice.releasePin({ id: m.id, baseVersion: 2, confirm: true }), C.VERSION_CONFLICT);
  assert.deepEqual(counts(env), beforeBad);
  const released = await alice.releasePin({ id: m.id, baseVersion: 1, confirm: true, reason: '用户明确解除保护，只保留普通记忆。', requestId: 'rv-release-1' });
  assert.equal(released.id, m.id); assert.equal(released.revision, 1); assert.equal(released.pinned, false); assert.deepEqual(released.pins, []); assert.equal(released.pin, null);
  assert.equal(released.derived.visibility, 'hidden'); assert.equal(released.derived.hidden, true); assert.equal(released.derived.temperature, 'warm'); assert.equal(released.derived.reason, 'rv governance hidden'); assert.equal(released.visible, false);
  assert.equal(released.text, m.text); assert.equal(released.authority, 'user'); assert.equal(released.origin, 'user_manual');
  const pins = admin(env, 'm4_pins'); assert.equal(pins.length, 1); assert.equal(pins[0].pin_id, pinBefore.pin_id); assert.equal(pins[0].active, 0); assert.equal(pins[0].pinned_by, 'user:alice'); assert.equal(pins[0].released_by, 'user:alice'); assert.equal(pins[0].release_via, 'user_unpin_confirm'); assert.equal(pins[0].release_reason, '用户明确解除保护，只保留普通记忆。'); assert.ok(pins[0].released_at);
  assert.equal(admin(env, 'm4_memory_versions').length, 1); assert.equal(admin(env, 'm4_memory_versions')[0].version_id, m.versionId);
  const derived = admin(env, 'm4_derived_state')[0]; assert.equal(derived.visibility, 'hidden'); assert.equal(derived.temperature, 'warm'); assert.equal(derived.reason, 'rv governance hidden');
  const audit = admin(env, 'm4_audit_events').filter((a) => a.action === 'memory.user_release_pin'); assert.equal(audit.length, 1); assert.equal(audit[0].actor_kind, 'user'); assert.equal(audit[0].actor_id, 'user:alice');
  const beforeReplay = counts(env);
  const replay = await alice.releasePin({ id: m.id, baseVersion: 1, confirm: true, reason: '用户明确解除保护，只保留普通记忆。', requestId: 'rv-release-1' });
  assert.equal(replay.pinned, false); assert.equal(replay.derived.visibility, 'hidden'); assert.deepEqual(counts(env), beforeReplay);
  const again = await alice.releasePin({ id: m.id, baseVersion: 1, confirm: true, reason: 'second explicit click' });
  assert.equal(again.pinned, false); assert.deepEqual(counts(env), beforeReplay); assert.equal(admin(env, 'm4_pins')[0].release_reason, '用户明确解除保护，只保留普通记忆。');
  const after = await alice.get({ id: m.id }); assert.equal(after.pinned, false); assert.equal(after.derived.visibility, 'hidden');
  // Editing does not silently re-pin a released memory.
  const edited = await alice.update({ id: m.id, baseVersion: 1, patch: { text: 'User revision after release' } }); assert.equal(edited.revision, 2); assert.equal(edited.pinned, false); assert.equal(admin(env, 'm4_pins').filter((p) => p.active === 1).length, 0);
});

test('M4-MEMSVC-07 model-recorded ordinary memories are user-correctable and model_auto can be explicitly released', async (t) => {
  const env = await openEnv(t); const alice = service(env.actor, 'alice');
  const n1 = await nominateModel(env.actor, 'call-msvc-1', '用户偏好：模型记录的工作区偏好，已经过规则自动pin。');
  assert.equal(n1.status, 'auto_pinned', JSON.stringify(n1));
  const raw1 = await env.actor.m4.read.getMemory(n1.memory_id); assert.equal(raw1.authority, 'model_recorded'); assert.equal(raw1.pinned, true);
  const modelPin = admin(env, 'm4_pins').find((p) => p.memory_id === n1.memory_id); assert.equal(modelPin.pin_class, 'model_auto');
  // It is an ordinary memory in Alice's trusted workspace, so her service sees it.
  assert.equal((await alice.list({})).items.some((x) => x.id === n1.memory_id), true);
  // Private user scope model records must not be attributed to an arbitrary user.
  const nPrivate = await nominateModel(env.actor, 'call-msvc-private', '用户偏好：模型记录的私有作用域偏好。', { scope: { kind: 'user' } });
  assert.equal(nPrivate.status, 'auto_pinned', JSON.stringify(nPrivate));
  assert.equal((await alice.list({})).items.some((x) => x.id === nPrivate.memory_id), false);
  // User correction: new immutable user version, old version kept, model pin kept intact.
  const corrected = await alice.update({ id: n1.memory_id, baseVersion: 1, patch: { text: '用户亲自纠正：这是用户确认后的工作区偏好文本。' } });
  assert.equal(corrected.revision, 2); assert.equal(corrected.authority, 'user'); assert.equal(corrected.origin, 'user_manual'); assert.equal(corrected.createdBy, 'user:alice'); assert.equal(corrected.createdVia, 'user_manual_edit');
  assert.equal(corrected.pinned, true); assert.equal(corrected.pins.length, 1); assert.equal(corrected.pins[0].pinId, modelPin.pin_id); assert.equal(corrected.pins[0].pinClass, 'model_auto'); assert.equal(corrected.pins[0].pinnedBy, modelPin.pinned_by);
  const versions = admin(env, 'm4_memory_versions').filter((v) => v.memory_id === n1.memory_id).sort((a, b) => a.revision - b.revision);
  assert.equal(versions.length, 2); assert.equal(versions[0].authority, 'model_recorded'); assert.equal(versions[0].created_by, modelPin.pinned_by.replace(/^model:/, 'model:')); assert.ok(versions[0].text.includes('模型记录'));
  assert.equal(versions[1].authority, 'user'); assert.equal(versions[1].origin, 'user_manual'); assert.equal(versions[1].created_by, 'user:alice');
  assert.equal(admin(env, 'm4_pins').filter((p) => p.memory_id === n1.memory_id).length, 1);
  const edits = admin(env, 'm4_audit_events').filter((a) => a.action === 'memory.user_update'); assert.equal(edits.length, 1);
  // Explicit user release of a model_auto pin: release via confirmed user gesture, memory text/version untouched.
  const released = await alice.releasePin({ id: n1.memory_id, baseVersion: 2, confirm: true, reason: '用户不再需要固定这条模型记录的偏好。' });
  assert.equal(released.pinned, false); assert.equal(released.revision, 2); assert.equal(released.authority, 'user'); assert.equal(released.origin, 'user_manual');
  const pinAfter = admin(env, 'm4_pins').find((p) => p.pin_id === modelPin.pin_id); assert.equal(pinAfter.active, 0); assert.equal(pinAfter.released_by, 'user:alice'); assert.equal(pinAfter.release_via, 'user_unpin_confirm');
  const n2 = await nominateModel(env.actor, 'call-msvc-2', '用户偏好：模型记录的另一条工作区偏好用于释放测试。');
  assert.equal(n2.status, 'auto_pinned');
  const released2 = await alice.releasePin({ id: n2.memory_id, baseVersion: 1, confirm: true }); assert.equal(released2.pinned, false);
  const p2 = admin(env, 'm4_pins').find((p) => p.memory_id === n2.memory_id); assert.equal(p2.pin_class, 'model_auto'); assert.equal(p2.active, 0); assert.equal(p2.release_via, 'user_unpin_confirm');
  // User-authority memories confirmed through dialogue remain editable.
  const dialogue = await alice.create({ type: 'preference', scope: { kind: 'workspace' }, text: 'Dialogue-confirmed preference' });
  { const db = new DatabaseSync(primaryDbPath(env.dir)); db.exec('PRAGMA busy_timeout=5000'); try { db.prepare("UPDATE m4_memories SET origin='user_dialogue' WHERE memory_id=?").run(dialogue.id); } finally { db.close(); } }
  const editedDialogue = await alice.update({ id: dialogue.id, baseVersion: 1, patch: { text: 'Dialogue-confirmed preference, corrected' } });
  assert.equal(editedDialogue.revision, 2); assert.equal(editedDialogue.origin, 'user_manual'); assert.equal(editedDialogue.pinned, true);
  // Withdrawn ordinary records stay non-editable, while explicit unpin still goes through the backend.
  const withdrawn = await alice.create({ type: 'fact', scope: { kind: 'workspace' }, text: 'Withdrawn but protected fact' });
  { const db = new DatabaseSync(primaryDbPath(env.dir)); db.exec('PRAGMA busy_timeout=5000'); try { db.prepare("UPDATE m4_memories SET state='withdrawn' WHERE memory_id=?").run(withdrawn.id); } finally { db.close(); } }
  await rejects(alice.update({ id: withdrawn.id, baseVersion: 1, patch: { text: 'should not edit withdrawn' } }), C.NOT_EDITABLE);
  const withdrawnReleased = await alice.releasePin({ id: withdrawn.id, baseVersion: 1, confirm: true, userId: 'alice' });
  assert.equal(withdrawnReleased.pinned, false); assert.equal(withdrawnReleased.state, 'withdrawn'); assert.equal(withdrawnReleased.visible, false);
});

test('M4-MEMSVC-08 rules stay out of the ordinary service and write failures roll back without leaking internals', async (t) => {
  const env = await openEnv(t); const alice = service(env.actor, 'alice');
  const nr = await nominateModel(env.actor, 'call-msvc-rule', '每当用户要求生成提交说明时，必须先列出本次实际修改的文件。', { kind: 'rule', text: '每当用户要求生成提交说明时，必须先列出本次实际修改的文件。', reason: '用户在对话中提出希望形成长期应用的提交说明规则，需交由用户审查。', sourceRefs: ['latest-user'] });
  assert.equal(nr.status, 'registered_pending_rule', JSON.stringify(nr)); assert.match(nr.memory_id, /^m4m_/);
  assert.equal(await alice.get({ id: nr.memory_id }), null);
  assert.equal((await alice.list({})).items.some((x) => x.id === nr.memory_id), false);
  const ruleBefore = counts(env);
  await rejects(alice.update({ id: nr.memory_id, baseVersion: 1, patch: { text: 'hijacked rule' } }), C.NOT_EDITABLE);
  await rejects(alice.releasePin({ id: nr.memory_id, baseVersion: 1, confirm: true }), C.NOT_EDITABLE);
  assert.deepEqual(counts(env), ruleBefore);
  const rawBefore = counts(env);
  const db = new DatabaseSync(primaryDbPath(env.dir)); db.exec('PRAGMA busy_timeout=5000');
  db.exec("CREATE TRIGGER rv_fail_user_pin BEFORE INSERT ON m4_pins WHEN NEW.pin_source='user_manual' BEGIN SELECT RAISE(ABORT,'rv injected private sqlite detail'); END");
  let caught; try { await alice.create({ type: 'preference', scope: { kind: 'user' }, text: 'must rollback', requestId: 'rv-rollback-create' }); } catch (error) { caught = error; }
  db.exec('DROP TRIGGER rv_fail_user_pin');
  let auditCount; try { auditCount = db.prepare('SELECT count(*) AS n FROM m4_audit_events').get().n; } finally { db.close(); }
  assert.ok(caught instanceof MemoryServiceError); assert.equal(caught.code, C.BACKEND_ERROR); assert.equal(caught.message, 'memory operation failed'); assert.equal(String(caught.message).includes('rv injected'), false); assert.equal(caught.backendCode, undefined);
  assert.deepEqual(counts(env), { ...rawBefore, m4_audit_events: auditCount });
  assert.equal(admin(env, 'm4_memories').some((m) => m.memory_id === caught?.memoryId), false);
  assert.equal(admin(env, 'm4_memories').filter((m) => m.kind !== 'rule').length, 0);
  const recovered = await alice.create({ type: 'preference', scope: { kind: 'user' }, text: 'after rollback', requestId: 'rv-rollback-create' });
  assert.equal(recovered.revision, 1); assert.equal(recovered.pinned, true); assert.equal(recovered.text, 'after rollback');
});

test('M4-MEMSVC-09 unavailable or half-wired runtime fails closed with no writes', async (t) => {
  const env = await openEnv(t);
  const missingM4 = createMemoryService({ trustedUserAdapter: true, principal: { userId: 'alice' }, getM4: () => null });
  await rejects(missingM4.list({}), C.BACKEND_UNAVAILABLE);
  await rejects(missingM4.create({ type: 'fact', scope: { kind: 'user' }, text: 'x' }), C.BACKEND_UNAVAILABLE);
  const countBefore = counts(env);
  const noWrites = createMemoryService({ trustedUserAdapter: true, principal: { userId: 'alice' }, getM4: () => ({ read: env.actor.m4.read }), context: { workspaceKey: WS_A } });
  await rejects(noWrites.create({ type: 'fact', scope: { kind: 'user' }, text: 'x' }), C.BACKEND_UNAVAILABLE);
  await rejects(noWrites.update({ id: 'm4m_not_there', baseVersion: 1, patch: { text: 'x' } }), C.BACKEND_UNAVAILABLE);
  await rejects(noWrites.releasePin({ id: 'm4m_not_there', baseVersion: 1, confirm: true }), C.BACKEND_UNAVAILABLE);
  assert.deepEqual(counts(env), countBefore);
  assert.throws(() => createMemoryService({ trustedUserAdapter: true, getM4: () => env.actor.m4 }), (e) => e.code === C.UNTRUSTED_ADAPTER);
  assert.throws(() => createMemoryService({ trustedUserAdapter: true, principal: { userId: 'alice' }, getM4: () => env.actor.m4, resolveContext: 'alice' }), (e) => e.code === C.UNTRUSTED_ADAPTER);
});

test('M4-MEMSVC-10 trusted owner sees, corrects and releases a model auto-pinned private memory; only explicit hide removes recall', async (t) => {
  const env = await openEnv(t); const ownerId = 'local-desktop-user'; const alice = service(env.actor, ownerId);
  const nomination = createNominationService({ getM4: () => env.actor.m4, autoPinOwnerUserId: '  user:' + ownerId + '  ' });
  const text = '用户偏好：琥珀校准流程先检查备份。';
  const n = await nomination.execute({ kind: 'preference', text, reason: '用户在当前对话明确表达长期协作流程偏好，供以后参考。', scope: { kind: 'user' }, sourceRefs: ['latest-user'] }, nominationExec('call-msvc-owner-rv', text));
  assert.equal(n.status, 'auto_pinned', JSON.stringify(n)); const id = n.memory_id;
  const ownerProjection = { version: 1, userId: ownerId, ref: 'user:' + ownerId, source: 'trusted_runtime_auto_pin_owner_v1' };
  const raw = await env.actor.m4.read.getMemory(id);
  assert.equal(raw.authority, 'model_recorded'); assert.equal(raw.origin, 'model_inferred'); assert.equal(raw.createdBy, 'model:call-msvc-owner-rv');
  assert.deepEqual(raw.metadata.autoPinOwner, ownerProjection); assert.equal(raw.metadata.nomination.sourceToolCallId, 'call-msvc-owner-rv');
  assert.equal(raw.verified, undefined); assert.equal(raw.userConfirmed, undefined); assert.equal(raw.pinned, true);
  const pin = admin(env, 'm4_pins').filter((p) => p.memory_id === id); assert.equal(pin.length, 1);
  assert.equal(pin[0].pin_class, 'model_auto'); assert.equal(pin[0].pin_source, 'model_nominate'); assert.equal(pin[0].pinned_by, 'model:call-msvc-owner-rv');
  const autoAudit = await env.actor.m4.read.listAudit({ action: 'memory.auto_pin' }); assert.equal(autoAudit.length, 1);
  assert.equal(autoAudit[0].actor_kind, 'model'); assert.equal(autoAudit[0].actor_id, 'model:call-msvc-owner-rv'); assert.deepEqual(autoAudit[0].detail.autoPinOwner, ownerProjection);
  const visible = await alice.get({ id }); assert.equal(visible.id, id); assert.equal(visible.pinned, true); assert.equal(visible.visible, true); assert.equal(visible.authority, 'model_recorded');
  assert.ok((await alice.list({})).items.some((x) => x.id === id));
  // A different authenticated principal never inherits the trusted owner projection.
  const bob = service(env.actor, 'bob'); assert.equal(await bob.get({ id }), null); assert.equal((await bob.list({})).items.some((x) => x.id === id), false);
  const beforeBob = counts(env);
  await rejects(bob.update({ id, baseVersion: 1, patch: { text: 'bob cannot edit' } }), C.NOT_FOUND);
  await rejects(bob.releasePin({ id, baseVersion: 1, confirm: true }), C.NOT_FOUND);
  assert.deepEqual(counts(env), beforeBob);
  // A second auto-pinned private memory stays visible as a model record after an explicit release alone.
  const secondText = '用户偏好：潮汐摘要先列结论。';
  const n2 = await nomination.execute({ kind: 'preference', text: secondText, reason: '用户在当前对话明确表达长期摘要呈现偏好，供以后参考。', scope: { kind: 'user' }, sourceRefs: ['latest-user'] }, nominationExec('call-msvc-owner-rv-2', secondText));
  assert.equal(n2.status, 'auto_pinned');
  let provider = null;
  try {
    provider = createVisibleMemoryAssociationProvider({ dataDir: env.dir });
    const ctx = { payload: { text: '琥珀校准流程' }, sessionId: 'sess-msvc-rv', contextEpoch: 0, workspaceKey: WS_A };
    const baseline = await provider(ctx);
    assert.equal(baseline.trace.status, 'retrieved', JSON.stringify(baseline.trace)); assert.ok(baseline.association.some((m) => m.itemRefs[0].memoryId === id));
    // The user's correction is a new immutable user version; the model version and its model_auto pin stay as provenance.
    const corrected = await alice.update({ id, baseVersion: 1, patch: { text: '用户亲自纠正：琥珀校准流程先检查备份与校验。' } });
    assert.equal(corrected.revision, 2); assert.equal(corrected.authority, 'user'); assert.equal(corrected.origin, 'user_manual'); assert.equal(corrected.createdBy, 'user:' + ownerId);
    assert.equal(corrected.pinned, true); assert.equal(corrected.pins.length, 1); assert.equal(corrected.pins[0].pinId, pin[0].pin_id); assert.equal(corrected.pins[0].pinClass, 'model_auto');
    assert.deepEqual(corrected.metadata.autoPinOwner, ownerProjection);
    const versions = admin(env, 'm4_memory_versions').filter((v) => v.memory_id === id).sort((a, b) => a.revision - b.revision);
    assert.equal(versions.length, 2); assert.equal(versions[0].authority, 'model_recorded'); assert.equal(versions[0].created_by, 'model:call-msvc-owner-rv'); assert.equal(versions[0].text, text); assert.deepEqual(JSON.parse(versions[0].metadata_json).autoPinOwner, ownerProjection);
    assert.equal(versions[1].authority, 'user'); assert.equal(versions[1].created_by, 'user:' + ownerId); assert.equal(JSON.parse(versions[1].metadata_json).source, 'user_manual_edit');
    const released = await alice.releasePin({ id, baseVersion: 2, confirm: true, reason: '用户不再需要固定这条已纠正的偏好。' });
    assert.equal(released.pinned, false); assert.equal(released.revision, 2); assert.equal(released.authority, 'user'); assert.equal(released.visible, true);
    const pinAfter = admin(env, 'm4_pins').find((p) => p.pin_id === pin[0].pin_id); assert.equal(pinAfter.active, 0); assert.equal(pinAfter.release_via, 'user_unpin_confirm'); assert.equal(pinAfter.released_by, 'user:' + ownerId);
    const released2 = await alice.releasePin({ id: n2.memory_id, baseVersion: 1, confirm: true });
    assert.equal(released2.pinned, false); assert.equal(released2.authority, 'model_recorded'); assert.equal(released2.origin, 'model_inferred'); assert.equal(released2.createdBy, 'model:call-msvc-owner-rv-2'); assert.equal(released2.visible, true);
    assert.equal(released2.metadata.autoPinOwner.userId, ownerId);
    assert.equal((await alice.get({ id: n2.memory_id })).id, n2.memory_id, 'releasing the pin does not erase the trusted owner attribution');
    // Unpinning is not deletion or automatic hiding: both remain recallable until governance records hidden visibility.
    assert.ok((await provider(ctx)).association.some((m) => m.itemRefs[0].memoryId === id));
    const negated = await env.actor.m4.lifecycle.userNegate({ memoryId: id, userId: ownerId, requestId: 'rv-memsvc-owner-negate', confirm: true, reason: '用户明确不再使用这条已释放的偏好。' });
    assert.equal(negated.ok, true); assert.equal(negated.negated, true);
    const derived = await env.actor.m4.read.getDerived(id); assert.equal(derived.visibility, 'hidden'); assert.equal(derived.reason, 'negated'); assert.equal(derived.details.negatedByUser, true);
    assert.equal(admin(env, 'm4_memory_versions').filter((v) => v.memory_id === id).length, 2, 'negation changes derived visibility, not memory versions');
    const hiddenView = await alice.get({ id }); assert.equal(hiddenView.pinned, false); assert.equal(hiddenView.visible, false); assert.equal(hiddenView.derived.visibility, 'hidden'); assert.equal(hiddenView.derived.hidden, true);
    assert.equal((await alice.list({})).items.find((x) => x.id === id).visible, false);
    const afterHide = await provider(ctx);
    assert.equal(afterHide.trace.m4.status, 'ok'); assert.ok(afterHide.trace.m4.counts.hiddenExcluded >= 1); assert.equal(afterHide.trace.matched.some((m) => m.memoryId === id), false);
    assert.equal(afterHide.association.some((m) => m.itemRefs[0].memoryId === id), false);
    provider.close(); provider = null;
    await env.close();
    const reopened = await openM4Runtime({ dataDir: env.dir, actor: 'm4-memory-service-test', actorId: 'm4-memsvc:reopen' });
    try {
      const persisted = await reopened.m4.read.getMemory(id); assert.equal(persisted.pinned, false); assert.equal((await reopened.m4.read.getDerived(id)).visibility, 'hidden');
      const afterRestart = service(reopened, ownerId).get({ id }); assert.equal((await afterRestart).visible, false); assert.equal((await afterRestart).metadata.autoPinOwner.userId, ownerId);
    } finally { await reopened.close(); }
  } finally { try { provider?.close(); } catch {} }
});

test('M4-MEMSVC-11 only the trusted runtime option assigns an owner to a real user-scope auto pin', async (t) => {
  const env = await openEnv(t); const ownerId = 'local-desktop-user'; const owner = service(env.actor, ownerId);
  for (const bad of ['', '   ', 'user:', 'user:   ', 17, {}, null, 'bad\nowner', 'a'.repeat(201)]) assert.throws(() => createNominationService({ getM4: () => env.actor.m4, autoPinOwnerUserId: bad }), TypeError);
  const noOwner = await nominateModel(env.actor, 'call-msvc-rv-no-owner', '用户偏好：没有可信归属配置的私有偏好。', { scope: { kind: 'user' } });
  assert.equal(noOwner.status, 'auto_pinned', JSON.stringify(noOwner));
  const hidden = await env.actor.m4.read.getMemory(noOwner.memory_id); assert.equal(hidden.metadata.autoPinOwner, undefined); assert.equal(hidden.authority, 'model_recorded'); assert.equal(hidden.pinned, true);
  assert.equal(await owner.get({ id: noOwner.memory_id }), null); assert.equal((await owner.list({})).items.some((x) => x.id === noOwner.memory_id), false);
  const trusted = createNominationService({ getM4: () => env.actor.m4, autoPinOwnerUserId: ownerId });
  const contentCounts = () => { const c = counts(env); delete c.m4_audit_events; return c; };
  const beforeForged = contentCounts();
  const forged = await trusted.execute({ kind: 'preference', text: '用户偏好：模型夹带的归属字段绝不能授权。', reason: '用户在当前对话明确表达长期协作流程偏好，供以后参考。', scope: { kind: 'user' }, sourceRefs: ['latest-user'], autoPinOwnerUserId: 'bob', ownerUserId: 'bob', authority: 'user', metadata: { autoPinOwner: { version: 1, userId: 'bob', ref: 'user:bob', source: 'trusted_runtime_auto_pin_owner_v1' } } }, nominationExec('call-msvc-rv-forged', '用户偏好：模型夹带的归属字段绝不能授权。'));
  assert.equal(forged.status, 'rejected'); assert.equal(forged.memory_id, undefined); assert.deepEqual(contentCounts(), beforeForged);
  assert.ok(forged.candidate_id); const rejectAudits = await env.actor.m4.read.listAudit({ action: 'memory.nominate_rejected' }); const forgedAudit = rejectAudits.find((a) => a.target_id === forged.candidate_id);
  assert.ok(forgedAudit); assert.equal(forgedAudit.detail.autoPinOwner, undefined); assert.equal((await env.actor.m4.read.listCandidates({})).find((c) => c.candidateId === forged.candidate_id).outcome, 'rejected');
  // Shadow records only a candidate, without memory, pin, or owner metadata.
  const shadowService = createNominationService({ getM4: () => env.actor.m4, mode: 'shadow', autoPinOwnerUserId: ownerId });
  const shadowBefore = contentCounts(); const shadowAuditCount = (await env.actor.m4.read.listAudit({ action: 'memory.nominate_recorded' })).length;
  const shadow = await shadowService.execute({ kind: 'preference', text: '用户偏好：灰度候选不会写入或自动保护。', reason: '用户在当前对话明确表达长期协作流程偏好，供以后参考。', scope: { kind: 'user' }, sourceRefs: ['latest-user'] }, nominationExec('call-msvc-rv-shadow', '用户偏好：灰度候选不会写入或自动保护。'));
  assert.equal(shadow.status, 'shadow_would_auto_pin'); assert.equal(shadow.memory_id, undefined); assert.deepEqual(contentCounts(), shadowBefore);
  const shadowAudits = await env.actor.m4.read.listAudit({ action: 'memory.nominate_recorded' }); assert.equal(shadowAudits.length, shadowAuditCount + 1); assert.equal(shadowAudits.at(-1).detail.autoPinOwner, undefined); assert.equal(shadowAudits.at(-1).detail.outcome, 'shadow_would_auto_pin');
  // Workspace and rule nominations never get the private-owner projection, even with the option configured.
  const workspaceText = '用户偏好：工作区共享的复盘流程先列事实。';
  const shared = await trusted.execute({ kind: 'preference', text: workspaceText, reason: '用户在当前对话明确表达长期复盘流程偏好，供以后参考。', scope: { kind: 'workspace', key: WS_A }, sourceRefs: ['latest-user'] }, nominationExec('call-msvc-rv-workspace', workspaceText));
  assert.equal(shared.status, 'auto_pinned', JSON.stringify(shared)); const sharedRaw = await env.actor.m4.read.getMemory(shared.memory_id); assert.equal(sharedRaw.metadata.autoPinOwner, undefined); assert.equal(sharedRaw.authority, 'model_recorded');
  const ruleText = '每当用户要求生成提交说明时，必须先列出本次实际修改的文件。';
  const rule = await trusted.execute({ kind: 'rule', text: ruleText, reason: '用户在对话中提出希望形成长期应用的提交说明规则，需交由用户审查。', scope: { kind: 'user' }, sourceRefs: ['latest-user'] }, nominationExec('call-msvc-rv-rule', ruleText));
  assert.equal(rule.status, 'registered_pending_rule', JSON.stringify(rule)); const ruleRaw = await env.actor.m4.read.getMemory(rule.memory_id); assert.equal(ruleRaw.metadata?.autoPinOwner, undefined);
  // Defense in depth: the trusted backend accepts only its top-level bare option and ignores owner-shaped raw model arguments.
  const directText = '用户偏好：直接后端参数夹带他人归属也不改变可信归属。'; const directReason = '用户在当前对话明确表达长期协作流程偏好，供以后参考。'; const callId = 'call-msvc-rv-direct';
  const rawArgs = { kind: 'preference', text: directText, reason: directReason, scope: { kind: 'user', key: 'user' }, sourceRefs: ['latest-user'], autoPinOwnerUserId: 'bob', ownerUserId: 'bob', metadata: { autoPinOwner: { version: 1, userId: 'bob', ref: 'user:bob', source: 'trusted_runtime_auto_pin_owner_v1' } } };
  const directInput = () => ({ version: 1, sourceToolCallId: callId, rawArgsHash: sha256Hex(canonicalJson(rawArgs)), rawArgs, sessionId: 'sess-memory-service', turnId: 'turn-1', workspaceKey: WS_A, threadId: null, projectKey: null, actorKind: 'model', actorId: 'model:' + callId, mode: 'on', policy: { version: 'm4-nomination-v1', autoPinKinds: ['preference', 'commitment'], maxAutoPinsPerSessionHour: 20, maxAutoPinsPerTurn: 5 }, validation: { decision: 'auto_pin', normalized: { kind: 'preference', text: directText, reason: directReason, scope: { kind: 'user', key: 'user' }, sourceRefs: ['latest-user'] } }, autoPinOwnerUserId: ownerId });
  const direct = await env.actor.m4.candidates.nominate(directInput()); assert.equal(direct.outcome, 'auto_pinned', JSON.stringify(direct));
  const directRaw = await env.actor.m4.read.getMemory(direct.memoryId); assert.deepEqual(directRaw.metadata.autoPinOwner, { version: 1, userId: ownerId, ref: 'user:' + ownerId, source: 'trusted_runtime_auto_pin_owner_v1' });
  assert.equal(directRaw.metadata.ownerUserId, undefined); assert.equal(directRaw.metadata.metadata, undefined); assert.equal(directRaw.createdBy, 'model:' + callId);
  assert.deepEqual((await env.actor.m4.read.listAudit({ targetId: direct.candidateId })).find((a) => a.action === 'memory.auto_pin').detail.autoPinOwner, directRaw.metadata.autoPinOwner);
  const beforeInvalid = contentCounts();
  let invalidIndex = 0;
  for (const bad of ['user:bob', ' bob', '', 'a\nb', 123]) {
    const auditBefore = admin(env, 'm4_audit_events').length; const invalidCall = 'call-msvc-rv-invalid-' + invalidIndex++;
    const invalidInput = { ...directInput(), sourceToolCallId: invalidCall, actorId: 'model:' + invalidCall, autoPinOwnerUserId: bad };
    await assert.rejects(() => env.actor.m4.candidates.nominate(invalidInput), (e) => e.code === 'M4_INVALID_INPUT');
    assert.equal(admin(env, 'm4_audit_events').length, auditBefore, 'rejected trusted option must not leave an audit or candidate row');
  }
  assert.deepEqual(contentCounts(), beforeInvalid);
});
