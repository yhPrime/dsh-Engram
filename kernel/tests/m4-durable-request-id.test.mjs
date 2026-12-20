import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, openM4Runtime } from '../persistence/index.js';

// Regression for the P0 seen in the native GUI: a fresh actor-worker used to restart
// its local nextId at 1 and persist `req_1`, `req_2`, ... as durable M4 request IDs.
// m4_rule_confirmations.request_id is UNIQUE across runtimes, so a restarted process
// collided with an old confirmation. Actor-derived request IDs now carry the fresh
// per-runtime lockToken UUID; explicit payload requestIds keep their idempotency contract.
const USER = 'user:request-namespace-test';
const UUID_PART = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const RUNTIME_REQUEST_ID = new RegExp('^req_' + UUID_PART + '_\\d+$');
const roots = [];
process.on('exit', () => { for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m4-request-id-'));
  roots.push(root);
  const data = path.join(root, 'data');
  fs.mkdirSync(data, { recursive: true });
  const db = openWriterConnection(path.join(data, 'engram.sqlite3'));
  migrateDatabase(db, { appliedBy: 'm4-request-id-test', targetVersion: 2 });
  db.close();
  writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-' + randomUUID(), schemaVersion: 2 });
  return { root, data };
}

async function open(data, label) {
  return openM4Runtime({ dataDir: data, actor: 'm4-request-id-test', actorId: label });
}

async function createPending(runtime, originalText, extra = {}) {
  return runtime.m4.rule.createPending({
    originalText,
    scope: { kind: 'workspace', key: 'workspace:request-namespace' },
    origin: 'user_manual',
    authority: 'user',
    createdBy: USER,
    ...extra,
  });
}

async function submitInitial(runtime, created, extra = {}) {
  return runtime.m4.rule.submitInitial({
    ruleId: created.ruleId,
    versionId: created.versionId,
    userId: USER,
    textHash: created.version.originalTextHash,
    userGesture: 'rules_request_id_test_submit',
    ...extra,
  });
}

async function confirmFinal(runtime, ruleId, baseVersionId, confirmedText, extra = {}) {
  return runtime.m4.rule.confirmFinal({
    ruleId,
    baseVersionId,
    confirmedText,
    userId: USER,
    userGesture: 'rules_request_id_test_confirm',
    ...extra,
  });
}

function confirmations(runtime, ruleId) {
  return runtime.m4.read.listRuleConfirmations({ ruleId });
}

test('durable request IDs survive a real actor restart with legacy req_N rows: old confirmations remain readable and new rules submit+confirm without UNIQUE collisions', async () => {
  const { data } = await fixture();
  const legacyText = '规则B：旧运行时写下的历史规则。';
  const legacyTextHash = (await import('node:crypto')).createHash('sha256').update(legacyText, 'utf8').digest('hex');
  let first = null;
  let second = null;
  let ruleA;
  let ruleB;
  let oldACons;
  let oldBCons;
  let oldBAudit;
  let legacyId;
  try {
    first = await open(data, 'request-id-runtime-a');
    ruleA = await createPending(first, '规则A：回答先给结论。');
    const aSubmit = await submitInitial(first, ruleA);
    assert.equal(aSubmit.idempotent, false);
    const aFinal = await confirmFinal(first, ruleA.ruleId, ruleA.versionId, '规则A：回答先给结论，再列证据。');
    assert.equal(aFinal.idempotent, false);
    assert.notEqual(aFinal.versionId, ruleA.versionId);
    oldACons = await confirmations(first, ruleA.ruleId);
    assert.deepEqual(oldACons.map((c) => c.action), ['submit_initial', 'confirm_final']);
    assert.equal(oldACons.length, 2);
    for (const row of oldACons) {
      assert.match(row.requestId, RUNTIME_REQUEST_ID, 'actor-derived confirmation requestId must be runtime-scoped, got ' + row.requestId);
      assert.notEqual(row.requestId, 'req_1');
    }
    assert.notEqual(oldACons[0].requestId, oldACons[1].requestId);
    const auditA = await first.m4.read.listAudit({ targetId: ruleA.ruleId });
    assert.ok(auditA.some((a) => a.action === 'rule.submit_initial' && a.request_id === oldACons[0].requestId));
    assert.ok(auditA.some((a) => a.action === 'rule.confirm_final' && a.request_id === oldACons[1].requestId));

    // Seed a pre-fix history row through the supported explicit requestId contract.
    ruleB = await createPending(first, legacyText, { ruleId: 'm4r_01legacyhistory000000000000', versionId: 'm4rv_01legacyhistory00000000000' });
    await submitInitial(first, ruleB, { requestId: 'req_9' });
    oldBCons = await confirmations(first, ruleB.ruleId);
    assert.equal(oldBCons.length, 1);
    assert.equal(oldBCons[0].requestId, 'req_9');
    assert.equal(oldBCons[0].action, 'submit_initial');
    legacyId = oldBCons[0].confirmationId;
    oldBAudit = await first.m4.read.listAudit({ targetId: ruleB.ruleId });
    assert.ok(oldBAudit.some((a) => a.action === 'rule.submit_initial' && a.request_id === 'req_9'));
    await first.close();
    first = null;

    // A completely new actor/worker on the same real SQLite database; its local id counter restarts at 1.
    // With the pre-fix fallback, this ordering makes ruleC submitInitial reuse req_9 (the legacy row above) and fail on the durable request key.
    second = await open(data, 'request-id-runtime-b');
    assert.deepEqual(await confirmations(second, ruleA.ruleId), oldACons, 'old runtime-A confirmations must stay readable and unchanged');
    assert.deepEqual(await confirmations(second, ruleB.ruleId), oldBCons, 'legacy req_9 history must stay readable and unchanged');
    assert.deepEqual(await second.m4.read.listAudit({ targetId: ruleB.ruleId }), oldBAudit);
    assert.equal((await second.m4.read.getRule(ruleA.ruleId)).activationState, 'pending_review');
    assert.equal((await second.m4.read.getRule(ruleB.ruleId)).confirmedText ?? (await second.m4.read.listRuleVersions({ ruleId: ruleB.ruleId }))[0].confirmedText, legacyText);

    // New rule C uses only actor-derived requestIds, exactly like the native create_pending -> submit -> confirm flow.
    const ruleC = await createPending(second, '规则C：新运行时的新规则。');
    const cSubmit = await submitInitial(second, ruleC);
    assert.equal(cSubmit.idempotent, false);
    const cFinal = await confirmFinal(second, ruleC.ruleId, ruleC.versionId, '规则C：新运行时的新规则，并注明来源。');
    assert.equal(cFinal.idempotent, false);
    const cCons = await confirmations(second, ruleC.ruleId);
    assert.deepEqual(cCons.map((c) => c.action), ['submit_initial', 'confirm_final']);
    for (const row of cCons) {
      assert.match(row.requestId, RUNTIME_REQUEST_ID, 'new runtime must mint its own namespaced requestId, got ' + row.requestId);
      assert.notEqual(row.requestId, 'req_9');
      assert.ok(!oldACons.some((old) => old.requestId === row.requestId));
    }
    assert.notEqual(cCons[0].requestId, cCons[1].requestId);
    const versionsC = await second.m4.read.listRuleVersions({ ruleId: ruleC.ruleId });
    assert.equal(versionsC.length, 2);
    assert.ok(versionsC.every((v) => RUNTIME_REQUEST_ID.test(v.requestId)));
    assert.equal(versionsC[1].confirmedText, '规则C：新运行时的新规则，并注明来源。');
    assert.equal(cFinal.versionId, versionsC[1].versionId);
    // Old rows are still intact after the new writes.
    assert.deepEqual(await confirmations(second, ruleB.ruleId), oldBCons);
    assert.deepEqual(await confirmations(second, ruleA.ruleId), oldACons);
    assert.equal((await second.m4.read.listAudit({ targetId: ruleB.ruleId })).length, oldBAudit.length);

    // The DB-level uniqueness protection is still real: explicitly reusing legacy req_9 for a different confirmation fails.
    const ruleE = await createPending(second, '规则E：显式复用旧键必须冲突。');
    await assert.rejects(() => submitInitial(second, ruleE, { requestId: 'req_9' }), (err) => {
      assert.equal(err.code, 'M4_IDEMPOTENCY_CONFLICT');
      assert.match(err.message, /different confirmation/);
      return true;
    });
    assert.equal((await confirmations(second, ruleE.ruleId)).length, 0);
    assert.deepEqual(await confirmations(second, ruleB.ruleId), oldBCons);
    // Unrelated sanity: legacy text hash matches the durable confirmed text.
    assert.equal(oldBCons[0].confirmedTextHash, legacyTextHash);
    assert.equal(legacyId, oldBCons[0].confirmationId);
  } finally {
    try { await first?.close(); } catch {}
    try { await second?.close(); } catch {}
  }
});

test('same-runtime explicit requestId keeps idempotent replay and cross-subject conflict protection for submit and confirm', async () => {
  const { data } = await fixture();
  const runtime = await open(data, 'request-id-runtime-idempotency');
  try {
    const ruleD = await createPending(runtime, '规则D：显式幂等键测试。');
    const submitReq = 'req_' + randomUUID() + '_42';
    const s1 = await submitInitial(runtime, ruleD, { requestId: submitReq });
    assert.equal(s1.idempotent, false);
    const afterFirst = await confirmations(runtime, ruleD.ruleId);
    assert.equal(afterFirst.length, 1);
    assert.equal(afterFirst[0].requestId, submitReq);
    const s2 = await submitInitial(runtime, ruleD, { requestId: submitReq });
    assert.equal(s2.idempotent, true);
    assert.equal(s2.confirmationId, s1.confirmationId);
    const afterReplay = await confirmations(runtime, ruleD.ruleId);
    assert.equal(afterReplay.length, 1, 'identical submit replay must not insert a second confirmation');
    assert.deepEqual(afterReplay, afterFirst);

    const confirmReq = 'req_' + randomUUID() + '_43';
    const confirmedText = '规则D：用户最终确认的文本。';
    const f1 = await confirmFinal(runtime, ruleD.ruleId, ruleD.versionId, confirmedText, { requestId: confirmReq });
    assert.equal(f1.idempotent, false);
    assert.notEqual(f1.versionId, ruleD.versionId);
    const afterConfirm = (await confirmations(runtime, ruleD.ruleId)).filter((c) => c.action === 'confirm_final');
    assert.equal(afterConfirm.length, 1);
    assert.equal(afterConfirm[0].requestId, confirmReq);
    const f2 = await confirmFinal(runtime, ruleD.ruleId, f1.versionId, confirmedText, { requestId: confirmReq });
    assert.equal(f2.idempotent, true);
    assert.equal(f2.versionId, f1.versionId);
    assert.equal(f2.confirmationId, f1.confirmationId);
    const afterConfirmReplay = (await confirmations(runtime, ruleD.ruleId)).filter((c) => c.action === 'confirm_final');
    assert.equal(afterConfirmReplay.length, 1, 'identical confirm replay must not create another version or confirmation');
    assert.equal((await runtime.m4.read.listRuleVersions({ ruleId: ruleD.ruleId })).length, 2);

    // Same key with a different confirmation subject must still be rejected, not silently replayed.
    await assert.rejects(() => confirmFinal(runtime, ruleD.ruleId, f1.versionId, '规则D：不同的最终文本。', { requestId: confirmReq }), (err) => {
      assert.equal(err.code, 'M4_IDEMPOTENCY_CONFLICT');
      assert.match(err.message, /different confirmation/);
      return true;
    });
    const ruleE = await createPending(runtime, '规则E：提交复用D的幂等键应冲突。');
    await assert.rejects(() => submitInitial(runtime, ruleE, { requestId: submitReq }), (err) => {
      assert.equal(err.code, 'M4_IDEMPOTENCY_CONFLICT');
      return true;
    });
    // No accidental extra writes from the rejected calls.
    assert.equal((await confirmations(runtime, ruleD.ruleId)).length, 2);
    assert.equal((await confirmations(runtime, ruleE.ruleId)).length, 0);
    assert.equal((await runtime.m4.read.listRuleVersions({ ruleId: ruleD.ruleId })).length, 2);
  } finally {
    try { await runtime.close(); } catch {}
  }
});
