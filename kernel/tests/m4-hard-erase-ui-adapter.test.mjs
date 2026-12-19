import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  openEngramRuntime, openWriterConnection, openReadOnly, writeStoreStateAtomic,
  primaryDbPath, migrateDatabase, detectActiveWriter,
} from '../persistence/index.js'
import { canonicalJson, sha256Hex } from '../event/event-log.js'
import {
  createHardEraseUiAdapter, HardEraseUiError, HARD_ERASE_UI_CODES,
  HARD_ERASE_UI_VERSION, HARD_ERASE_UI_DEFAULT_TTL_MS,
} from '../m4/hard-erase-ui-adapter.js'

const roots = []
process.on('exit', () => { for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} } })
const FIXED_POLICY = { version: 'm4-hard-erase-fixture-v1', autoPinKinds: ['preference'], maxAutoPinsPerSessionHour: 20, maxAutoPinsPerTurn: 5 }
const shaFile = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const shaText = (text) => crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')

function nominateArgs(callId, text, kind, scopeKind, scopeKey) {
  const args = { kind, text, reason: 'm4 hard erase ui adapter fixture' }
  return { version: 1, sourceToolCallId: callId, rawArgs: args, rawArgsHash: sha256Hex(canonicalJson(args)), sessionId: 'sess-m4erase-ui', turnId: 'turn-m4erase-ui', workspaceKey: 'workspace:w', mode: 'on', actorKind: 'model', actorId: 'model:' + callId, policy: FIXED_POLICY, validation: { decision: 'auto_pin', normalized: { kind, text, reason: args.reason, scope: { kind: scopeKind, key: scopeKey }, sourceRefs: ['user:sql'] } } }
}
async function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m4eraseui-'))
  roots.push(base)
  const data = path.join(base, 'data')
  fs.mkdirSync(data, { recursive: true })
  const seed = openWriterConnection(primaryDbPath(data))
  migrateDatabase(seed, { appliedBy: 'm4-hard-erase-ui-test', targetVersion: 5 })
  seed.close()
  writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-m4-hard-erase-ui', schemaVersion: 5 })
  let actor = await openEngramRuntime({ dataDir: data, actor: 'm4-erase-ui-test', actorId: 'erase-ui:fixture', processEpoch: 'mep_erase_ui_fixture' })
  const put = async (callId, text, kind = 'fact', scopeKind = 'workspace', scopeKey = 'workspace:w') => {
    const r = await actor.m4.candidates.nominate(nominateArgs(callId, text, kind, scopeKind, scopeKey))
    assert.equal(typeof r.memoryId, 'string', JSON.stringify(r))
    return r
  }
  return { base, data, actor, put }
}
async function reopen(data, tag) {
  return openEngramRuntime({ dataDir: data, actor: 'm4-erase-ui-test', actorId: 'erase-ui:' + tag, processEpoch: 'mep_erase_ui_' + tag })
}
function listFilesRecursive(dir) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFilesRecursive(full))
    else if (entry.isFile()) out.push(full)
  }
  return out
}
function anyFileContains(dir, needle) {
  const bytes = Buffer.from(needle, 'utf8')
  return listFilesRecursive(dir).some((file) => fs.readFileSync(file).includes(bytes))
}
const VISIBLE_CODES = new Set(Object.values(HARD_ERASE_UI_CODES))
async function expectUiError(action, code, secrets = []) {
  let error = null
  try { await (typeof action === 'function' ? action() : action) } catch (e) { error = e }
  assert.ok(error, 'expected ' + code)
  assert.ok(error instanceof HardEraseUiError, 'must be a HardEraseUiError instance')
  assert.equal(error.name, 'HardEraseUiError')
  assert.equal(error.code, code)
  assert.equal(error.exposeMemoryError, true)
  assert.ok(VISIBLE_CODES.has(error.code), 'code must be exposed by ui/api-m4.js MEMORY_ERRORS: ' + error.code)
  assert.equal(typeof error.message, 'string')
  assert.ok(error.message.length > 0 && error.message.length <= 500)
  for (const secret of secrets) {
    assert.equal(error.message.includes(secret), false, 'error message must not include secret material')
    assert.equal(String(error.stack || '').includes(secret), false, 'error stack must not include secret material')
  }
  return error
}
function activePinIds(data, memoryId) {
  const db = openReadOnly(primaryDbPath(data))
  try { return db.prepare('SELECT pin_id FROM m4_pins WHERE memory_id=? AND active=1').all(memoryId).map((r) => r.pin_id) } finally { db.close() }
}

test('M4-HARD-ERASE-UI-01 trusted factory principal and strictly read-only preview; pinned warning, rule refusal, field matches ui/api-m4.js', async () => {
  const { data, actor, put } = await fixture()
  let actorAfter = null
  const TARGET = 'UI-ADAPTER-TARGET-PREVIEW 普通事实的预览全文不可泄露进日志或影响说明。'
  const PINNED = 'UI-ADAPTER-PINNED-PREVIEW 受保护偏好必须先明确解除。'
  const RULE = 'UI-ADAPTER-RULE-PREVIEW 规则不能从硬擦除入口删除。'
  try {
    const targetNom = await put('ui-preview-target', TARGET)
    const targetId = targetNom.memoryId
    const pinned = await put('ui-preview-pinned', PINNED, 'preference')
    const rule = await actor.m4.rule.createPending({ originalText: RULE, scope: { kind: 'workspace', key: 'workspace:w' }, origin: 'user_manual', authority: 'user', createdBy: 'user:alice' })
    await expectUiError(() => createHardEraseUiAdapter({ dataDir: data }), HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER)
    await expectUiError(() => createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' }, getOperatorId: () => 'alice' }), HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER)
    await expectUiError(() => createHardEraseUiAdapter({ dataDir: data, getOperatorId: 'not-a-function' }), HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER)
    await expectUiError(() => createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' }, admin: true }), HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER)
    await expectUiError(() => createHardEraseUiAdapter({ dataDir: data, principal: { userId: '' } }), HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER)
    await expectUiError(() => createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' }, tokenTtlMs: 0 }), HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER)
    await expectUiError(() => createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' }, tokenTtlMs: 1800001 }), HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER)
    await expectUiError(() => createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' }, backupPolicy: 'delete-everything' }), HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER)
    let fixedNow = 1766000000000
    const adapter = createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'user:alice' }, now: () => fixedNow })
    assert.equal(adapter.version, HARD_ERASE_UI_VERSION)
    assert.equal(adapter.policy.tokenTtlMs, HARD_ERASE_UI_DEFAULT_TTL_MS)
    assert.equal(adapter.policy.backupPolicy, 'preserve-and-report')
    assert.equal(adapter.policy.scope, 'local-active-store-only')
    assert.equal(adapter.policy.mediaLevelSanitisation, false)
    assert.equal(adapter.policy.externalCopies, 'untouched')
    assert.equal(Object.isFrozen(adapter), true)
    assert.equal(Object.isFrozen(adapter.policy), true)
    assert.deepEqual(Object.keys(adapter).sort(), ['confirm', 'policy', 'preview', 'version'])

    const mainPath = primaryDbPath(data)
    const beforeMainSha = shaFile(mainPath)
    const beforeEntries = fs.readdirSync(data).sort()
    const beforePins = activePinIds(data, pinned.memoryId)
    assert.equal(beforePins.length, 1)
    const pv = await adapter.preview({ id: targetId })
    assert.equal(pv.memoryId, targetId)
    assert.equal(pv.baseVersion, 1)
    assert.equal(pv.type, 'fact')
    assert.deepEqual(pv.scope, { kind: 'workspace', key: 'workspace:w' })
    assert.equal(pv.text, TARGET)
    assert.equal(pv.pinned, false)
    assert.equal(pv.ruleActive, false)
    assert.equal(pv.irreversible, true)
    assert.match(pv.eraseToken, /^m4et_[A-Za-z0-9_-]{40,}$/)
    assert.equal(pv.expiresAt, new Date(fixedNow + HARD_ERASE_UI_DEFAULT_TTL_MS).toISOString())
    assert.equal(typeof pv.impact, 'object')
    const impactKeys = Object.keys(pv.impact)
    for (const key of ['概述', '目标版本', '关联清理', '保护状态', '备份与残留', '范围边界']) assert.ok(impactKeys.includes(key), 'impact includes ' + key)
    assert.ok(impactKeys.length <= 16)
    for (const line of Object.values(pv.impact)) {
      assert.equal(typeof line, 'string')
      assert.ok(line.length > 0 && line.length <= 240, 'impact line <= 240 chars for ui/api-m4.js memoryImpactLines')
      assert.equal(line.includes(TARGET), false)
    }
    assert.match(pv.impact['保护状态'], /没有活动的永久保护/)
    assert.match(pv.impact['备份与残留'], /保留.*备份.*残留/)
    assert.equal(shaFile(mainPath), beforeMainSha, 'preview with active writer must not rewrite main DB')
    assert.deepEqual(fs.readdirSync(data).sort(), beforeEntries, 'preview must not create .erase sidecars')
    assert.equal(fs.existsSync(path.join(data, '.erase')), false)
    assert.deepEqual(activePinIds(data, pinned.memoryId), beforePins, 'preview must not release pins')
    assert.equal(anyFileContains(data, pv.eraseToken), false, 'raw eraseToken must not be persisted anywhere in the data directory')
    assert.equal(detectActiveWriter(data).active, true)

    // Body userId is only an assertion, never authority.
    await expectUiError(() => adapter.preview({ id: targetId, userId: 'bob' }), HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, [TARGET])
    await expectUiError(() => adapter.preview({ id: targetId, userId: 'user:bob' }), HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, [TARGET])
    await expectUiError(() => adapter.preview({ id: targetId, userId: 7 }), HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, [TARGET])
    const pvSame = await adapter.preview({ id: targetId, userId: 'user:alice' })
    assert.equal(pvSame.text, TARGET)
    assert.notEqual(pvSame.eraseToken, pv.eraseToken, 'each preview issues a fresh token')

    const pvPinned = await adapter.preview({ id: pinned.memoryId })
    assert.equal(pvPinned.pinned, true)
    assert.equal(pvPinned.type, 'preference')
    assert.equal(pvPinned.text, PINNED)
    assert.match(pvPinned.impact['保护状态'], /永久保护/)
    assert.match(pvPinned.impact['保护状态'], /明确解除保护/)
    assert.match(pvPinned.impact['保护状态'], /不会自动解除保护/)
    assert.deepEqual(activePinIds(data, pinned.memoryId), beforePins)
    assert.equal(fs.existsSync(path.join(data, '.erase')), false)

    const pvPolicy = createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' }, backupPolicy: 'erase-verified-local' })
    const pv2 = await pvPolicy.preview({ id: targetId })
    assert.match(pv2.impact['备份与残留'], /经过校验.*m1-\*.*备份/)
    assert.match(pv2.impact['备份与残留'], /外部副本.*不会自动清除/)
    assert.equal(pvPolicy.policy.backupPolicy, 'erase-verified-local')

    await expectUiError(() => adapter.preview({ id: rule.ruleId }), HARD_ERASE_UI_CODES.KIND_UNSUPPORTED)
    await expectUiError(() => adapter.preview({ id: 'm4m_does_not_exist_adapter' }), HARD_ERASE_UI_CODES.NOT_FOUND)
    await expectUiError(() => adapter.preview({ id: 'bad id' }), HARD_ERASE_UI_CODES.INVALID_INPUT)
    await expectUiError(() => adapter.preview({ id: targetId, extra: true }), HARD_ERASE_UI_CODES.INVALID_INPUT)
    await expectUiError(() => adapter.preview(null), HARD_ERASE_UI_CODES.INVALID_INPUT)
    await expectUiError(() => adapter.preview({ id: targetId, eraseToken: 'attacker-supplied' }), HARD_ERASE_UI_CODES.INVALID_INPUT)

    // Nothing was erased or even requested by preview-only calls.
    const stillTarget = await actor.m4.read.getMemory(targetId)
    assert.equal(stillTarget.text, TARGET)
    assert.ok(await actor.m4.read.getMemory(pinned.memoryId))
    assert.ok(await actor.m4.read.getRule(rule.ruleId))
    await actor.close()
    actorAfter = await reopen(data, 'preview-after')
    assert.equal((await actorAfter.m4.read.getMemory(targetId)).text, TARGET)
  } finally {
    try { await actor.close() } catch {}
    try { if (actorAfter) await actorAfter.close() } catch {}
  }
})

test('M4-HARD-ERASE-UI-02 confirmation guards: explicit confirm:true, principal/token/id binding, expiry, unknown/tampered token fail closed without consuming or modifying the target', async () => {
  const { data, actor, put } = await fixture()
  const TARGET = 'UI-ADAPTER-GUARD-TARGET 未经明确确认不可擦除。'
  const OTHER = 'UI-ADAPTER-GUARD-OTHER 另一条记忆供错配测试。'
  try {
    const t = await put('ui-guard-target', TARGET)
    const other = await put('ui-guard-other', OTHER)
    let clock = 1766000100000
    const adapter = createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' }, now: () => clock, tokenTtlMs: 1000 })
    const pv = await adapter.preview({ id: t.memoryId })
    const token = pv.eraseToken
    const mainPath = primaryDbPath(data)
    const beforeMainSha = shaFile(mainPath)
    const beforeEntries = fs.readdirSync(data).sort()
    // target is still present and the active writer prevents low-level work anyway;
    // every assertion below must be rejected before reaching it.
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice' }), HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: false }), HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: 'true' }), HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'bob', confirm: true }), HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'user:bob', confirm: true }), HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: other.memoryId, eraseToken: token, userId: 'alice', confirm: true }), HARD_ERASE_UI_CODES.INVALID_INPUT, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: 'm4et_' + 'A'.repeat(43), userId: 'alice', confirm: true }), HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token + 'x', userId: 'alice', confirm: true }), HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: '   ', userId: 'alice', confirm: true }), HARD_ERASE_UI_CODES.INVALID_INPUT, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: true, extra: 'x' }), HARD_ERASE_UI_CODES.INVALID_INPUT, [TARGET, token])
    await expectUiError(() => adapter.confirm(null), HARD_ERASE_UI_CODES.INVALID_INPUT, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: true, actorKind: 'model' }), HARD_ERASE_UI_CODES.INVALID_INPUT, [TARGET, token])
    assert.equal(shaFile(mainPath), beforeMainSha, 'rejected local guards must not touch the main DB')
    assert.deepEqual(fs.readdirSync(data).sort(), beforeEntries, 'rejected local guards must not create sidecars')
    clock += 1000
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: true }), HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: true }), HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, [TARGET, token])
    assert.equal(anyFileContains(data, token), false, 'token never persisted')
    assert.equal((await actor.m4.read.getMemory(t.memoryId)).text, TARGET)
    assert.equal((await actor.m4.read.getMemory(other.memoryId)).text, OTHER)
    assert.equal(shaFile(mainPath), beforeMainSha)
  } finally { try { await actor.close() } catch {} }
})

test('M4-HARD-ERASE-UI-03 active single writer: confirm fails closed M4_UNAVAILABLE before data changes; the same still-valid token succeeds after the runtime closes; replay is erased:true alreadyErased:true', async () => {
  const initial = await fixture()
  const { data, put } = initial
  let actor = initial.actor
  let actorAfter = null
  const TARGET = 'UI-ADAPTER-ACTIVE-SECRET 活跃写者存在时不能硬擦除，关闭后同一确认才可继续。'
  const OTHER = 'UI-ADAPTER-ACTIVE-KEEP 无关记忆必须保持。'
  try {
    const t = await put('ui-active-target', TARGET)
    const o = await put('ui-active-other', OTHER)
    const adapter = createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' } })
    const pv = await adapter.preview({ id: t.memoryId })
    const token = pv.eraseToken
    const mainPath = primaryDbPath(data)
    const activeErr = await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: true }), HARD_ERASE_UI_CODES.UNAVAILABLE, [TARGET, token, OTHER])
    assert.equal(activeErr.backendCode, 'STORE_WRITER_LOCKED')
    assert.equal(activeErr.retryable, true)
    assert.match(activeErr.message, /活跃写者.*未修改任何记忆/)
    assert.equal(detectActiveWriter(data).active, true)
    assert.equal(listFilesRecursive(path.join(data, '.erase', 'requests')).length, 0, 'no low-level request may be persisted while active writer refused it')
    assert.equal(listFilesRecursive(path.join(data, '.erase', 'certificates')).length, 0)
    assert.equal((await actor.m4.read.getMemory(t.memoryId)).text, TARGET)
    assert.equal((await actor.m4.read.getMemory(o.memoryId)).text, OTHER)
    assert.equal(fs.existsSync(mainPath + '-wal'), true, 'active actor still holds its WAL before fail-closed confirm')
    assert.equal(fs.readFileSync(mainPath + '-wal').includes(Buffer.from(TARGET, 'utf8')), true, 'active store (main+WAL) still contains target after fail-closed confirm')
    await actor.close()
    assert.equal(detectActiveWriter(data).active, false)
    const receipt = await adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: true })
    assert.equal(receipt.erased, true)
    assert.equal(receipt.alreadyErased, false)
    assert.equal(receipt.memoryId, t.memoryId)
    assert.deepEqual(receipt.scope, { kind: 'workspace', key: 'workspace:w' })
    assert.equal(receipt.textHash, shaText(TARGET))
    assert.match(receipt.requestId, /^m4er_[0-9a-f-]{36}$/)
    assert.equal(typeof receipt.completedAt, 'string')
    assert.equal(Number.isNaN(Date.parse(receipt.completedAt)), false)
    assert.equal(receipt.backupPolicy, 'preserve-and-report')
    assert.equal(receipt.mediaLevelSanitisation, false)
    assert.equal(receipt.externalCopies, 'untouched')
    assert.equal(fs.existsSync(mainPath + '-wal'), false, 'old WAL must not remain')
    assert.equal(fs.existsSync(mainPath + '-shm'), false, 'old SHM must not remain')
    const activeBytes = fs.readFileSync(mainPath)
    assert.equal(activeBytes.includes(Buffer.from(TARGET, 'utf8')), false, 'target raw bytes must not remain in active DB')
    assert.equal(activeBytes.includes(Buffer.from(OTHER, 'utf8')), true, 'surviving memory must remain')
    const certFile = path.join(data, '.erase', 'certificates', receipt.requestId + '.json')
    assert.equal(fs.existsSync(certFile), true)
    assert.equal(fs.readFileSync(certFile, 'utf8').includes(TARGET), false, 'certificate must not copy raw text')
    const reqFiles = listFilesRecursive(path.join(data, '.erase', 'requests'))
    assert.equal(reqFiles.length, 1)
    assert.equal(fs.readFileSync(reqFiles[0], 'utf8').includes(TARGET), false, 'request sidecar must not copy raw text')
    const reqJson = JSON.parse(fs.readFileSync(reqFiles[0], 'utf8'))
    assert.equal(reqJson.status, 'scrubbed')
    assert.equal(reqJson.eraseId, receipt.requestId)
    assert.equal(anyFileContains(data, token), false, 'raw token must never be persisted')
    let db = openReadOnly(mainPath)
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
      assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id=?').get(t.memoryId).n, 0)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_audit_events WHERE action=?').get('memory.hard_erase').n, 1)
    } finally { db.close() }
    const mainShaAfter = shaFile(mainPath)
    const replay = await adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: true })
    assert.equal(replay.erased, true)
    assert.equal(replay.alreadyErased, true)
    assert.equal(replay.memoryId, t.memoryId)
    assert.equal(replay.requestId, receipt.requestId)
    assert.equal(replay.completedAt, receipt.completedAt)
    assert.equal(shaFile(mainPath), mainShaAfter, 'idempotent replay must not rewrite DB')
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'bob', confirm: true }), HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, [TARGET, token])
    actor = await reopen(data, 'active-after')
    actorAfter = actor
    assert.equal(await actor.m4.read.getMemory(t.memoryId), null)
    assert.equal((await actor.m4.read.getMemory(o.memoryId)).text, OTHER)
    assert.equal((await actor.m4.read.listAudit({ action: 'memory.hard_erase' })).length, 1)
  } finally {
    try { await actor.close() } catch {}
    try { if (actorAfter) await actorAfter.close() } catch {}
  }
})

test('M4-HARD-ERASE-UI-04 pinned target: preview warns and confirm refuses M4_RELEASE_NOT_EFFECTIVE without auto-unpin; after explicit user releasePin a fresh preview/confirm succeeds', async () => {
  const initial = await fixture()
  const { data, put } = initial
  let actor = initial.actor
  let actorAfter = null
  const TARGET = 'UI-ADAPTER-PINNED-SECRET 必须先由用户明确解除保护才可物理擦除。'
  const OTHER = 'UI-ADAPTER-PINNED-KEEP 另一条无关事实不受影响。'
  try {
    const pinned = await put('ui-pinned-target', TARGET, 'preference')
    const other = await put('ui-pinned-other', OTHER)
    assert.equal(activePinIds(data, pinned.memoryId).length, 1)
    const adapter = createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' } })
    const pv1 = await adapter.preview({ id: pinned.memoryId })
    assert.equal(pv1.pinned, true)
    const token1 = pv1.eraseToken
    assert.match(pv1.impact['保护状态'], /明确解除保护/)
    assert.equal(activePinIds(data, pinned.memoryId).length, 1)
    await actor.close()
    const refused = await expectUiError(() => adapter.confirm({ id: pinned.memoryId, eraseToken: token1, userId: 'alice', confirm: true }), HARD_ERASE_UI_CODES.RELEASE_NOT_EFFECTIVE, [TARGET, token1])
    assert.equal(refused.backendCode, 'M4_ERASE_PIN_RELEASE_REQUIRED')
    assert.equal(refused.retryable, false)
    assert.match(refused.message, /仍处于永久保护状态.*未执行擦除.*明确解除保护/)
    assert.equal(activePinIds(data, pinned.memoryId).length, 1, 'adapter confirm must never release the pin itself')
    assert.equal(fs.readFileSync(primaryDbPath(data)).includes(Buffer.from(TARGET, 'utf8')), true)
    assert.equal(listFilesRecursive(path.join(data, '.erase', 'certificates')).length, 0)
    const req1 = listFilesRecursive(path.join(data, '.erase', 'requests'))
    assert.equal(req1.length, 1)
    const req1Json = JSON.parse(fs.readFileSync(req1[0], 'utf8'))
    assert.equal(req1Json.status, 'requested')
    assert.equal(req1Json.requiresPinRelease, true)
    assert.equal(fs.readFileSync(req1[0], 'utf8').includes(TARGET), false)
    // The failed token is consumed; retrying it does not silently erase after a later release.
    await expectUiError(() => adapter.confirm({ id: pinned.memoryId, eraseToken: token1, userId: 'alice', confirm: true }), HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, [TARGET, token1])

    // Explicit user gesture through the normal protected-memory API releases protection.
    actor = await reopen(data, 'pinned-release')
    const rel = await actor.m4.memory.releasePin({ memoryId: pinned.memoryId, baseVersion: 1, userId: 'user:alice', confirm: true, reason: 'explicit user release before hard erase' })
    assert.equal(rel.released, true)
    assert.equal(rel.idempotent, false)
    assert.equal(activePinIds(data, pinned.memoryId).length, 0)
    await actor.close()

    const pv2 = await adapter.preview({ id: pinned.memoryId })
    assert.equal(pv2.pinned, false)
    assert.equal(pv2.text, TARGET)
    assert.match(pv2.impact['保护状态'], /没有活动的永久保护/)
    assert.notEqual(pv2.eraseToken, token1)
    const receipt = await adapter.confirm({ id: pinned.memoryId, eraseToken: pv2.eraseToken, userId: 'alice', confirm: true })
    assert.equal(receipt.erased, true)
    assert.equal(receipt.alreadyErased, false)
    assert.equal(receipt.memoryId, pinned.memoryId)
    assert.equal(receipt.textHash, shaText(TARGET))
    const mainPath = primaryDbPath(data)
    assert.equal(fs.existsSync(mainPath + '-wal'), false)
    assert.equal(fs.existsSync(mainPath + '-shm'), false)
    const bytes = fs.readFileSync(mainPath)
    assert.equal(bytes.includes(Buffer.from(TARGET, 'utf8')), false)
    assert.equal(bytes.includes(Buffer.from(OTHER, 'utf8')), true)
    const certs = listFilesRecursive(path.join(data, '.erase', 'certificates'))
    assert.equal(certs.length, 1)
    assert.equal(path.basename(certs[0], '.json'), receipt.requestId)
    assert.equal(fs.readFileSync(certs[0], 'utf8').includes(TARGET), false)
    const reqs = listFilesRecursive(path.join(data, '.erase', 'requests'))
    assert.equal(reqs.length, 2, 'failed requested attempt history plus scrubbed successful request')
    for (const file of reqs) assert.equal(fs.readFileSync(file, 'utf8').includes(TARGET), false)
    let db = openReadOnly(mainPath)
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id=?').get(pinned.memoryId).n, 0)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_pins WHERE memory_id=?').get(pinned.memoryId).n, 0)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_audit_events WHERE action=?').get('memory.hard_erase').n, 1)
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
      assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
    } finally { db.close() }
    actorAfter = await reopen(data, 'pinned-after')
    assert.equal(await actorAfter.m4.read.getMemory(pinned.memoryId), null)
    assert.equal((await actorAfter.m4.read.getMemory(other.memoryId)).text, OTHER)
    assert.equal((await actorAfter.m4.read.listPins({ active: true })).length, 0)
  } finally {
    try { await actor.close() } catch {}
    try { if (actorAfter) await actorAfter.close() } catch {}
  }
})

test('M4-HARD-ERASE-UI-05 concurrent confirmation of one token is single-flight: exactly one low-level erase, both callers receive the same receipt, one alreadyErased; third replay stays idempotent', async () => {
  const { data, actor, put } = await fixture()
  let actorAfter = null
  const TARGET = 'UI-ADAPTER-SINGLE-FLIGHT-SECRET 并发确认只允许执行一次。'
  const OTHER = 'UI-ADAPTER-SINGLE-FLIGHT-KEEP 其他内容保持。'
  try {
    const t = await put('ui-flight-target', TARGET)
    const o = await put('ui-flight-other', OTHER)
    await actor.close()
    const adapter = createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' } })
    const pv = await adapter.preview({ id: t.memoryId })
    const token = pv.eraseToken
    const mainPath = primaryDbPath(data)
    const [first, second] = await Promise.all([
      adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: true }),
      adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: true }),
    ])
    assert.equal(first.erased, true)
    assert.equal(second.erased, true)
    assert.equal(first.alreadyErased, false)
    assert.equal(second.alreadyErased, true)
    assert.equal(first.memoryId, t.memoryId)
    assert.equal(second.memoryId, t.memoryId)
    assert.equal(first.requestId, second.requestId)
    assert.equal(first.completedAt, second.completedAt)
    assert.equal(first.textHash, shaText(TARGET))
    assert.match(first.requestId, /^m4er_/)
    assert.equal(fs.existsSync(mainPath + '-wal'), false)
    assert.equal(fs.existsSync(mainPath + '-shm'), false)
    const bytes = fs.readFileSync(mainPath)
    assert.equal(bytes.includes(Buffer.from(TARGET, 'utf8')), false)
    assert.equal(bytes.includes(Buffer.from(OTHER, 'utf8')), true)
    assert.equal(listFilesRecursive(path.join(data, '.erase', 'certificates')).length, 1)
    assert.equal(listFilesRecursive(path.join(data, '.erase', 'requests')).length, 1)
    let db = openReadOnly(mainPath)
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id=?').get(t.memoryId).n, 0)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_audit_events WHERE action=?').get('memory.hard_erase').n, 1)
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
      assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
    } finally { db.close() }
    const beforeReplaySha = shaFile(mainPath)
    const third = await adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: true })
    assert.equal(third.erased, true)
    assert.equal(third.alreadyErased, true)
    assert.equal(third.requestId, first.requestId)
    assert.equal(third.completedAt, first.completedAt)
    assert.equal(shaFile(mainPath), beforeReplaySha)
    actorAfter = await reopen(data, 'flight-after')
    assert.equal(await actorAfter.m4.read.getMemory(t.memoryId), null)
    assert.equal((await actorAfter.m4.read.getMemory(o.memoryId)).text, OTHER)
  } finally {
    try { await actor.close() } catch {}
    try { if (actorAfter) await actorAfter.close() } catch {}
  }
})

test('M4-HARD-ERASE-UI-06 CAS version/content change after preview rejects the old token M4_VERSION_CONFLICT and preserves the newer version; fresh preview targets new version and erases all target history', async () => {
  const { data, actor, put } = await fixture()
  let actorAfter = null
  const OLD = 'UI-ADAPTER-CAS-OLD-VERSION 旧版本的原文。'
  const NEW = 'UI-ADAPTER-CAS-NEW-VERSION 并发产生的新版本必须保留。'
  const KEEP = 'UI-ADAPTER-CAS-KEEP 无关事实保持。'
  try {
    const t = await put('ui-cas-target', OLD)
    const keep = await put('ui-cas-keep', KEEP)
    await actor.close()
    const adapter = createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' } })
    const pvOld = await adapter.preview({ id: t.memoryId })
    assert.equal(pvOld.baseVersion, 1)
    assert.equal(pvOld.text, OLD)
    const tokenOld = pvOld.eraseToken
    const w = openWriterConnection(primaryDbPath(data))
    const now = new Date().toISOString()
    const newVer = 'm4v_adapter_stale_' + crypto.randomUUID()
    w.prepare('INSERT INTO m4_memory_versions(version_id,memory_id,revision,text,content_hash,normalized_text_hash,authority,origin,created_by,created_via,source_refs_json,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(newVer, t.memoryId, 2, NEW, shaText(NEW), shaText(NEW), 'user', 'user_manual', 'user:alice', 'fixture-concurrent-update', '[]', '{}', now)
    w.prepare('UPDATE m4_memories SET current_version_no=2,updated_at=? WHERE memory_id=?').run(now, t.memoryId)
    w.close()
    const mainPath = primaryDbPath(data)
    const afterUpdateSha = shaFile(mainPath)
    const staleErr = await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: tokenOld, userId: 'alice', confirm: true }), HARD_ERASE_UI_CODES.VERSION_CONFLICT, [OLD, NEW, tokenOld])
    assert.equal(staleErr.backendCode, 'M4_ERASE_VERSION_CONFLICT')
    assert.equal(staleErr.retryable, false)
    assert.match(staleErr.message, /预览后发生了变化.*重新预览.*未完成擦除/)
    assert.equal(shaFile(mainPath), afterUpdateSha, 'stale confirmation must not replace the DB generation')
    const bytesAfterReject = fs.readFileSync(mainPath)
    assert.equal(bytesAfterReject.includes(Buffer.from(NEW, 'utf8')), true)
    assert.equal(bytesAfterReject.includes(Buffer.from(OLD, 'utf8')), true, 'old version history remains because erase was not executed')
    assert.equal(bytesAfterReject.includes(Buffer.from(KEEP, 'utf8')), true)
    assert.equal(listFilesRecursive(path.join(data, '.erase', 'certificates')).length, 0)
    assert.equal(listFilesRecursive(path.join(data, '.erase', 'requests')).length, 0, 'stale request rejected before sidecar was persisted')
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: tokenOld, userId: 'alice', confirm: true }), HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, [OLD, NEW, tokenOld])
    const fresh = await adapter.preview({ id: t.memoryId })
    assert.equal(fresh.baseVersion, 2)
    assert.equal(fresh.text, NEW)
    assert.notEqual(fresh.eraseToken, tokenOld)
    const receipt = await adapter.confirm({ id: t.memoryId, eraseToken: fresh.eraseToken, userId: 'alice', confirm: true })
    assert.equal(receipt.erased, true)
    assert.equal(receipt.alreadyErased, false)
    assert.equal(receipt.textHash, shaText(NEW))
    const finalBytes = fs.readFileSync(mainPath)
    assert.equal(finalBytes.includes(Buffer.from(NEW, 'utf8')), false)
    assert.equal(finalBytes.includes(Buffer.from(OLD, 'utf8')), false, 'all target versions are part of the erase scope')
    assert.equal(finalBytes.includes(Buffer.from(KEEP, 'utf8')), true)
    assert.equal(fs.existsSync(mainPath + '-wal'), false)
    assert.equal(fs.existsSync(mainPath + '-shm'), false)
    let db = openReadOnly(mainPath)
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_memory_versions WHERE memory_id=?').get(t.memoryId).n, 0)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_memories WHERE memory_id=?').get(t.memoryId).n, 0)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM m4_audit_events WHERE action=?').get('memory.hard_erase').n, 1)
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    } finally { db.close() }
    actorAfter = await reopen(data, 'cas-after')
    assert.equal(await actorAfter.m4.read.getMemory(t.memoryId), null)
    assert.equal((await actorAfter.m4.read.getMemory(keep.memoryId)).text, KEEP)
  } finally {
    try { await actor.close() } catch {}
    try { if (actorAfter) await actorAfter.close() } catch {}
  }
})

test('M4-HARD-ERASE-UI-07 dynamic trusted getOperatorId principal: wrong or absent principal cannot spend a token, resolver failures are sanitized, token is bound to the principal that previewed, and a later valid principal can erase its own preview', async () => {
  const { data, actor, put } = await fixture()
  let actorAfter = null
  const TARGET = 'UI-ADAPTER-OPERATOR-TARGET 固定可信解析器绑定令牌归属。'
  const OTHER = 'UI-ADAPTER-OPERATOR-OTHER 第二个主体稍后可擦除自己的目标。'
  try {
    const t = await put('ui-operator-target', TARGET)
    const o = await put('ui-operator-other', OTHER)
    await actor.close()
    let current = 'user:alice'
    const adapter = createHardEraseUiAdapter({ dataDir: data, getOperatorId: async () => current })
    const pv = await adapter.preview({ id: t.memoryId })
    assert.equal(pv.text, TARGET)
    const token = pv.eraseToken
    current = 'user:bob'
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'bob', confirm: true }), HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'user:bob', confirm: true }), HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, [TARGET, token])
    await expectUiError(() => adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: true }), HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, [TARGET, token])
    assert.equal(fs.readFileSync(primaryDbPath(data)).includes(Buffer.from(TARGET, 'utf8')), true)
    current = 'user:alice'
    const receipt = await adapter.confirm({ id: t.memoryId, eraseToken: token, userId: 'alice', confirm: true })
    assert.equal(receipt.erased, true)
    assert.equal(receipt.alreadyErased, false)
    assert.equal(fs.readFileSync(primaryDbPath(data)).includes(Buffer.from(TARGET, 'utf8')), false)

    let mode = 'throw'
    const adapter2 = createHardEraseUiAdapter({ dataDir: data, getOperatorId: async () => {
      if (mode === 'throw') throw new Error('SECRET-RESOLVER-DIAGNOSTIC raw failure')
      if (mode === 'null') return null
      if (mode === 'blank') return '   '
      if (mode === 'number') return 42
      return 'user:carol'
    } })
    const thrown = await expectUiError(() => adapter2.preview({ id: o.memoryId }), HARD_ERASE_UI_CODES.UNAVAILABLE, ['SECRET-RESOLVER-DIAGNOSTIC', OTHER])
    assert.equal(thrown.backendCode, null)
    assert.equal(thrown.cause, undefined)
    mode = 'null'
    await expectUiError(() => adapter2.preview({ id: o.memoryId }), HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, ['SECRET-RESOLVER-DIAGNOSTIC', OTHER])
    mode = 'blank'
    await expectUiError(() => adapter2.preview({ id: o.memoryId }), HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, ['SECRET-RESOLVER-DIAGNOSTIC', OTHER])
    mode = 'number'
    await expectUiError(() => adapter2.preview({ id: o.memoryId }), HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, ['SECRET-RESOLVER-DIAGNOSTIC', OTHER])
    mode = 'carol'
    const pvCarol = await adapter2.preview({ id: o.memoryId })
    assert.equal(pvCarol.text, OTHER)
    const receiptCarol = await adapter2.confirm({ id: o.memoryId, eraseToken: pvCarol.eraseToken, userId: 'carol', confirm: true })
    assert.equal(receiptCarol.erased, true)
    assert.equal(receiptCarol.alreadyErased, false)
    assert.equal(receiptCarol.memoryId, o.memoryId)
    assert.equal(receiptCarol.textHash, shaText(OTHER))
    const bytes = fs.readFileSync(primaryDbPath(data))
    assert.equal(bytes.includes(Buffer.from(OTHER, 'utf8')), false)
    actorAfter = await reopen(data, 'operator-after')
    assert.equal(await actorAfter.m4.read.getMemory(t.memoryId), null)
    assert.equal(await actorAfter.m4.read.getMemory(o.memoryId), null)
  } finally {
    try { await actor.close() } catch {}
    try { if (actorAfter) await actorAfter.close() } catch {}
  }
})
