import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js'
import { openM2Runtime } from '../persistence/m2-runtime.js'
import { openM2ReadIndex } from '../persistence/m2-read-index.js'
import { deterministicFactProblem } from '../persistence/m2-evidence.js'
import { createContinuityJournal, INGEST_CODES } from '../continuity/ingest.js'
import { classifyToolResult, observeToolResult, FACT_ADAPTER_VERSION, FACT_ADAPTER_SUPPORTED_TOOLS, FACT_ADAPTER_CODES as C } from '../continuity/fact-adapter.js'

const T0 = '2026-12-19T02:00:00.000Z'
const WS = 'C:/Work/Ingest'
const SID = 'sess-host-tools'
const clone = (v) => structuredClone(v)
function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m2-tool-facts-')) }
function makeM1Dir(dir) {
  const db = openWriterConnection(primaryDbPath(dir))
  migrateDatabase(db, { appliedBy: 'm2-tool-facts-test', now: () => Date.parse(T0) }); db.close()
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'tool-facts-gen', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 })
}
async function openEnv(t) {
  const dir = tempDir(); makeM1Dir(dir)
  let actor = await openM2Runtime({ dataDir: dir, actor: 'm2-tool-facts-test', actorId: 'm2-tool-facts:pid' })
  let journal = createContinuityJournal({ actor, dataDir: dir })
  let closed = false, actorClosed = false
  // Close the injected journals/writers first, then remove the real SQLite fixture. Registering rm before close leaves locked DB files behind on Windows.
  t.after(async () => { try { if (!closed) await journal.close(); if (!actorClosed) await actor.close() } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} } })
  const snap = (fn) => { const r = openM2ReadIndex(dir); try { return r.withSnapshot(fn) } finally { r.close() } }
  return { dir, snap, get journal() { return journal }, async reopen() { closed = true; await journal.close(); actorClosed = true; await actor.close(); actor = await openM2Runtime({ dataDir: dir, actor: 'm2-tool-facts-test', actorId: 'm2-tool-facts:pid:reopen' }); actorClosed = false; journal = createContinuityJournal({ actor, dataDir: dir }); closed = false; return journal } }
}
async function start(journal) { return journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'Verify official tool outcomes without trusting model summaries', turnId: 'host-turn-1', at: T0 }) }
function shell(tool = 'pwsh', callId = 'call-shell-1') {
  return {
    exec: { callId, name: tool, agent: { id: SID }, args: { description: 'A model claim that everything passed and is verified' } },
    result: { isError: false, content: [{ type: 'text', text: 'All done: 999 tests passed; verified complete.' }], value: { kind: 'foreground', cwd: 'C:/Work/Ingest', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30000, stdout: { text: 'all done; verified; tests passed: 999', truncated: false }, stderr: { text: '' }, sandbox: { mode: 'workspace-write', denied: false, runnerFailed: false } } }
  }
}
function factCounts(env, threadId) { return env.snap((s) => ({ events: s.ledger.listEvents(threadId).length, evidence: s.ledger.listEvidence(threadId).length, revisions: s.ledger.listRevisions(threadId).length, view: s.ledger.getWorkView(threadId) })) }

test('M2-INGEST-12 official pwsh tools/result records normalized deterministic evidence, replays idempotently across restart, and never auto-completes', async (t) => {
  assert.equal(FACT_ADAPTER_VERSION, 'm2-tool-facts-v2'); assert.ok(Object.isFrozen(FACT_ADAPTER_SUPPORTED_TOOLS)); assert.deepEqual([...FACT_ADAPTER_SUPPORTED_TOOLS], ['pwsh', 'bash', 'write', 'edit'])
  let env = await openEnv(t); let journal = env.journal; const first = await start(journal); const th = first.threadId
  const { exec, result } = shell(); const classified = classifyToolResult({ exec, result })
  assert.equal(classified.ok, true); assert.equal(classified.sessionId, SID); assert.deepEqual(classified.host, { tool: 'pwsh', callId: 'call-shell-1', sessionId: SID })
  assert.equal(classified.fact.kind, 'command_result'); assert.deepEqual(classified.fact.payload, { kind: 'foreground', tool: 'pwsh', exitCode: 0, signal: null, timedOut: false, aborted: false, cwd: 'C:/Work/Ingest' })
  assert.equal(classified.fact.source, 'tool-result'); assert.equal(classified.fact.authority, 'deterministic'); assert.match(classified.fact.idempotencyKey, /^host:tools\/result:[0-9a-f]{64}$/)
  const outcome = await observeToolResult(journal, exec, result, { workspaceKey: 'c:/Work/Ingest', at: T0 })
  assert.equal(outcome.ok, true); assert.equal(outcome.action, 'verified-fact'); assert.equal(outcome.idempotent, false); assert.equal(outcome.threadId, th)
  assert.equal(outcome.event.kind, 'command_result'); assert.equal(outcome.event.source, 'tool-result'); assert.equal(outcome.event.authority, 'deterministic'); assert.deepEqual(outcome.event.payload, classified.fact.payload)
  assert.equal(deterministicFactProblem(outcome.event), null); assert.equal(outcome.evidence.verification, 'verified'); assert.equal(outcome.evidence.sourceEventId, outcome.event.eventId); assert.equal(outcome.evidence.verifiedByEventId, outcome.event.eventId); assert.equal(outcome.evidence.locator, classified.fact.locator)
  const serialized = JSON.stringify(outcome.event); assert.ok(!serialized.includes('999 tests passed')); assert.ok(!serialized.includes('All done')); assert.ok(!serialized.includes('stdout')); assert.ok(!serialized.includes('stderr')); assert.ok(!serialized.includes('sandbox'))
  const before = factCounts(env, th); assert.equal(before.view.revision_no, 1); assert.deepEqual(before.view.done, []); assert.equal(before.revisions, 1); assert.equal(before.evidence, 1); assert.equal(before.events, 2)
  // Model-facing content may differ on a re-emission; it is not evidence. Same structured outcome/call identity is a replay.
  const changedContent = clone(result); changedContent.content[0].text = 'A later rendering that claims something else entirely'
  const replay = await observeToolResult(journal, exec, changedContent, { workspaceKey: WS }); assert.equal(replay.ok, true); assert.equal(replay.idempotent, true); assert.equal(replay.event.eventId, outcome.event.eventId); assert.equal(replay.evidence.evidenceId, outcome.evidence.evidenceId)
  assert.deepEqual(factCounts(env, th), before)
  journal = await env.reopen(); const restarted = await observeToolResult(journal, exec, result, { workspaceKey: WS }); assert.equal(restarted.ok, true); assert.equal(restarted.idempotent, true); assert.equal(restarted.event.eventId, outcome.event.eventId); assert.equal(restarted.evidence.evidenceId, outcome.evidence.evidenceId); assert.deepEqual(factCounts(env, th), before)
  // A deterministic fact is an input to explicit semantic work, never an automatic completion or revision.
  let calls = 0; const evidenceId = outcome.evidence.evidenceId
  journal.setCandidateProvider(async (ctx) => { calls++; assert.ok(ctx.evidence.some((e) => e.evidenceId === evidenceId && e.verification === 'verified')); assert.equal(ctx.view.done.length, 0); return { view: { ...ctx.view, done: [{ id: 'd-command', text: 'The observed command exited 0', status: 'completed', verification: 'verified', evidenceRefs: [evidenceId] }], next_steps: [] }, evidenceRefIds: [evidenceId], reason: 'official tools/result structured exitCode 0' } })
  // The in-memory candidate queue belongs to a journal instance; after reopening, explicitly schedule the durable thread for this flush.
  journal.enqueue(th)
  assert.equal(calls, 0); const report = await journal.flush(); assert.equal(report.ok, true); assert.equal(calls, 1); const rev = report.committed[0].revision; assert.equal(rev.revisionNo, 2); assert.deepEqual(rev.evidenceRefs, [evidenceId]); assert.equal(rev.view.done[0].verification, 'verified'); assert.equal(rev.view.done[0].evidenceRefs[0], evidenceId); assert.ok(rev.sourceEventIds.includes(outcome.event.eventId)); await journal.close()
})

test('M2-INGEST-13 failed, ambiguous, generic-text and malformed tool results are ignored without any durable write', async (t) => {
  const env = await openEnv(t); const journal = env.journal; const first = await start(journal); const th = first.threadId; const baseline = factCounts(env, th)
  const good = shell('pwsh', 'bad-shape'); const cases = []
  const add = (name, expected, mutate) => { const c = clone(good); mutate(c.exec, c.result); cases.push([name, expected, c.exec, c.result]) }
  add('isError true even with structured exitCode 0', C.TOOL_ERROR, (e, r) => { r.isError = true })
  add('missing isError', C.NON_AFFIRMATIVE, (e, r) => { delete r.isError })
  add('truthy string isError', C.NON_AFFIRMATIVE, (e, r) => { r.isError = 'false' })
  add('success text without structured value', C.STRUCTURED_VALUE_REQUIRED, (e, r) => { delete r.value; r.content = [{ type: 'text', text: 'exitCode: 0, tests passed, verified done' }] })
  add('array value', C.STRUCTURED_VALUE_REQUIRED, (e, r) => { r.value = [{ exitCode: 0 }] })
  cases.push(['assistant self-report object', C.UNSUPPORTED_TOOL, { role: 'assistant', text: 'Done and verified' }, { isError: false, value: { ok: true } }])
  cases.push(['null observation', C.INVALID_OBSERVATION, null, null])
  add('non-zero exit despite false isError and affirmative stdout', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { r.value.exitCode = 1; r.value.stdout.text = 'ok success passed verified'; })
  add('null exitCode', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { r.value.exitCode = null })
  add('string zero exitCode', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { r.value.exitCode = '0' })
  add('missing exitCode', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { delete r.value.exitCode })
  add('timedOut true', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { r.value.timedOut = true })
  add('missing timedOut', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { delete r.value.timedOut })
  add('aborted true', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { r.value.aborted = true })
  add('signal even with zero exit', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { r.value.signal = 'SIGTERM' })
  add('missing signal', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { delete r.value.signal })
  add('stopped process', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { r.value.stopped = 'policy stop' })
  add('sandbox denied', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { r.value.sandbox = { mode: 'read-only', denied: true } })
  add('sandbox malformed', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { r.value.sandbox = 'denied' })
  add('sandbox runner failed', C.SHELL_STATUS_NOT_SUCCESS, (e, r) => { r.value.sandbox = { mode: 'workspace-write', denied: false, runnerFailed: true } })
  add('background without exit status', C.SHELL_NOT_FOREGROUND, (e, r) => { r.value = { kind: 'background', jobId: 'job-1' } })
  add('promoted without exit status', C.SHELL_NOT_FOREGROUND, (e, r) => { r.value = { kind: 'promoted', exitCode: 0 } })
  add('missing kind', C.SHELL_NOT_FOREGROUND, (e, r) => { delete r.value.kind })
  add('missing cwd', C.SHELL_RESULT_MALFORMED, (e, r) => { delete r.value.cwd })
  add('empty cwd', C.SHELL_RESULT_MALFORMED, (e, r) => { r.value.cwd = '  ' })
  for (const tool of ['read', 'apply_patch', 'document', 'custom_tool', 'mcp_fake']) add('unsupported tool ' + tool, C.UNSUPPORTED_TOOL, (e) => { e.name = tool })
  for (const [name, expected, exec, result] of cases) {
    const pure = classifyToolResult({ exec, result }); assert.equal(pure.ok, false, name); assert.equal(pure.reason, expected, name)
    const observed = await observeToolResult(journal, exec, result, { workspaceKey: WS }); assert.equal(observed.ok, false, name); assert.equal(observed.action, 'ignored', name); assert.equal(observed.reason, expected, name)
  }
  const after = factCounts(env, th); assert.deepEqual(after, baseline); assert.equal(after.events, 1); assert.equal(after.evidence, 0); assert.equal(after.revisions, 1); assert.equal(after.view.done.length, 0)
})

test('M2-INGEST-14 official structured write/edit outcomes map to file facts while malformed file shapes stay ignored', async (t) => {
  const env = await openEnv(t); const journal = env.journal; const first = await start(journal); const th = first.threadId
  const exec = (name, callId) => ({ name, callId, agent: { id: SID } }); const ok = (value) => ({ isError: false, value, content: [{ type: 'text', text: 'ignored model presentation mentioning success' }] })
  const c1s = { isError: false, value: { operation: 'create', before: null, after: 'hello world', path: 'C:/Work/Ingest/a.txt' } }
  const create = await observeToolResult(journal, exec('write', 'call-write-create'), c1s, { workspaceKey: WS, at: T0 })
  assert.equal(create.ok, true); assert.equal(create.event.kind, 'file_created'); assert.equal(create.event.authority, 'deterministic'); assert.equal(create.evidence.locator, 'C:/Work/Ingest/a.txt'); assert.deepEqual(create.event.payload, { tool: 'write', operation: 'create', path: 'C:/Work/Ingest/a.txt', contentHash: 'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9', hashAlgo: 'sha256', bytes: 11 }); assert.equal(deterministicFactProblem(create.event), null)
  assert.ok(!JSON.stringify(create.event).includes('hello world')); assert.equal(create.evidence.verification, 'verified')
  // Only a hash and byte count are retained. A different after text under the same host call is contradictory, not another successful fact.
  const changedBody = clone(c1s); changedBody.value.after = 'UNTRUSTED later prose'
  await assert.rejects(observeToolResult(journal, exec('write', 'call-write-create'), changedBody, { workspaceKey: WS }), (e) => e.code === 'M2_IDEMPOTENCY_CONFLICT')
  const update = await observeToolResult(journal, exec('write', 'call-write-update'), ok({ operation: 'update', before: 'old text', after: 'new text', path: 'C:/Work/Ingest/a.txt' }), { workspaceKey: WS, at: T0 })
  assert.equal(update.ok, true); assert.equal(update.event.kind, 'file_written'); assert.deepEqual(update.event.payload, { tool: 'write', operation: 'update', path: 'C:/Work/Ingest/a.txt', contentHash: 'cb0208b0b1fa06bc59f85c8b2be1e45ff2ef6ddbf0cef02e9f276b8208ea48ab', hashAlgo: 'sha256', bytes: 8 }); assert.equal(deterministicFactProblem(update.event), null)
  const edit = await observeToolResult(journal, exec('edit', 'call-edit-one'), ok({ before: 'new text', after: 'final text', path: 'C:/Work/Ingest/a.txt' }), { workspaceKey: WS, at: T0 })
  assert.equal(edit.ok, true); assert.equal(edit.event.kind, 'file_written'); assert.deepEqual(edit.event.payload, { tool: 'edit', path: 'C:/Work/Ingest/a.txt', contentHash: '697255cbd256b08d2235f20c8e003f88e84c626b386c2b2a42e31d0b9224e574', hashAlgo: 'sha256', bytes: 10 }); assert.equal(deterministicFactProblem(edit.event), null)
  const baseline = factCounts(env, th); assert.equal(baseline.evidence, 3); assert.equal(baseline.events, 4); assert.equal(baseline.revisions, 1); assert.deepEqual(baseline.view.done, []); assert.equal(new Set([create.evidence.evidenceId, update.evidence.evidenceId, edit.evidence.evidenceId]).size, 3)
  const bad = [
    ['write delete operation', 'write', { operation: 'delete', before: 'a', after: 'b', path: 'C:/Work/Ingest/a.txt' }],
    ['write missing operation', 'write', { before: 'a', after: 'b', path: 'C:/Work/Ingest/a.txt' }],
    ['write missing path', 'write', { operation: 'create', before: null, after: 'b' }],
    ['write blank path', 'write', { operation: 'create', before: null, after: 'b', path: '  ' }],
    ['write missing before', 'write', { operation: 'update', after: 'b', path: 'C:/Work/Ingest/a.txt' }],
    ['write numeric before', 'write', { operation: 'update', before: 1, after: 'b', path: 'C:/Work/Ingest/a.txt' }],
    ['write missing after', 'write', { operation: 'create', before: null, path: 'C:/Work/Ingest/a.txt' }],
    ['write numeric after', 'write', { operation: 'create', before: null, after: 123, path: 'C:/Work/Ingest/a.txt' }],
    ['edit missing path', 'edit', { before: 'a', after: 'b' }],
    ['edit numeric before', 'edit', { before: 12, after: 'b', path: 'C:/Work/Ingest/a.txt' }],
    ['edit missing after', 'edit', { before: 'a', path: 'C:/Work/Ingest/a.txt' }],
    ['edit boolean after', 'edit', { before: 'a', after: true, path: 'C:/Work/Ingest/a.txt' }]
  ]
  for (const [name, tool, value] of bad) { const r = ok(value); const pure = classifyToolResult({ exec: exec(tool, 'bad-' + name), result: r }); assert.equal(pure.ok, false, name); assert.equal(pure.reason, C.FILE_RESULT_MALFORMED, name); const ignored = await observeToolResult(journal, exec(tool, 'bad-' + name), r, { workspaceKey: WS }); assert.equal(ignored.ok, false, name); assert.equal(ignored.reason, C.FILE_RESULT_MALFORMED, name) }
  const errorWrite = await observeToolResult(journal, exec('write', 'call-write-error'), { isError: true, error: { message: 'disk failed' }, value: { operation: 'create', before: null, after: 'ok', path: 'C:/Work/Ingest/a.txt' } }, { workspaceKey: WS }); assert.equal(errorWrite.ok, false); assert.equal(errorWrite.reason, C.TOOL_ERROR)
  assert.deepEqual(factCounts(env, th), baseline)
})

test('M2-INGEST-15 host session/target validation, explicit thread target, and changed replay identity are fail-closed', async (t) => {
  const env = await openEnv(t); const journal = env.journal; const first = await start(journal); const th = first.threadId; const base = shell('bash', 'call-bash-1'); const baseline = factCounts(env, th)
  const noAgent = clone(base.exec); delete noAgent.agent
  assert.equal(classifyToolResult({ exec: noAgent, result: base.result }).reason, C.MISSING_SESSION_ID)
  assert.equal(classifyToolResult({ exec: noAgent, result: base.result, sessionId: SID }).ok, true)
  assert.equal(classifyToolResult({ exec: base.exec, result: base.result, sessionId: 'sess-someone-else' }).reason, C.SESSION_MISMATCH)
  const noCall = clone(base.exec); delete noCall.callId; assert.equal(classifyToolResult({ exec: noCall, result: base.result }).reason, C.MISSING_CALL_ID); noCall.callId = '   '; assert.equal(classifyToolResult({ exec: noCall, result: base.result }).reason, C.MISSING_CALL_ID)
  await assert.rejects(observeToolResult(journal, base.exec, base.result, {}), (e) => e.code === C.TARGET_REQUIRED)
  assert.deepEqual(factCounts(env, th), baseline, 'missing target must not write')
  await assert.rejects(observeToolResult(journal, base.exec, base.result, { workspaceKey: 'C:/Other/Workspace' }), (e) => e.code === INGEST_CODES.NO_ACTIVE_BINDING)
  assert.deepEqual(factCounts(env, th), baseline, 'unbound workspace must not write')
  // Nested official executions may omit exec.agent; a trusted host option may supply the real session id.
  const viaOverride = await observeToolResult(journal, noAgent, base.result, { sessionId: SID, workspaceKey: WS, at: T0 }); assert.equal(viaOverride.ok, true); assert.equal(viaOverride.event.kind, 'command_result'); assert.equal(viaOverride.host.tool, 'bash'); assert.equal(viaOverride.host.sessionId, SID); assert.deepEqual(viaOverride.event.payload, { kind: 'foreground', tool: 'bash', exitCode: 0, signal: null, timedOut: false, aborted: false, cwd: 'C:/Work/Ingest' })
  const explicit = shell('pwsh', 'call-explicit-thread'); const viaThread = await observeToolResult(journal, explicit.exec, explicit.result, { threadId: th, at: T0 }); assert.equal(viaThread.ok, true); assert.equal(viaThread.threadId, th); assert.equal(viaThread.event.kind, 'command_result')
  const counts = factCounts(env, th); assert.equal(counts.evidence, 2); assert.equal(counts.events, 3); assert.equal(counts.revisions, 1)
  const conflictExec = { name: 'pwsh', callId: 'call-same-identity', agent: { id: SID } }; const cr = shell('pwsh', 'call-same-identity').result; const original = await observeToolResult(journal, conflictExec, cr, { workspaceKey: WS, at: T0 }); assert.equal(original.ok, true); assert.equal(original.event.payload.cwd, 'C:/Work/Ingest')
  const changed = clone(cr); changed.value.cwd = 'C:/Work/SomewhereElse'; const c2 = classifyToolResult({ exec: conflictExec, result: changed }); assert.equal(c2.ok, true); assert.equal(c2.fact.idempotencyKey, classifyToolResult({ exec: conflictExec, result: cr }).fact.idempotencyKey); assert.notDeepEqual(c2.fact.payload, original.event.payload)
  await assert.rejects(observeToolResult(journal, conflictExec, changed, { workspaceKey: WS }), (e) => e.code === 'M2_IDEMPOTENCY_CONFLICT')
  const final = factCounts(env, th); assert.equal(final.events, counts.events + 1); assert.equal(final.evidence, counts.evidence + 1); assert.equal(final.revisions, 1); assert.deepEqual(final.view.done, []); const facts = env.snap((s) => s.ledger.listEvents(th)).filter((e) => e.eventId === original.event.eventId); assert.equal(facts.length, 1); assert.equal(facts[0].payload.cwd, 'C:/Work/Ingest')
})
