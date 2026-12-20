import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js'
import { createContinuityPluginRuntime } from '../continuity/plugin-runtime.js'
import { createTaskToolEvidenceBridge } from '../v14/task-tool-evidence.js'

const WS = 'C:\\Work\\V14TaskBridge', SID = 'sess-v14-task-bridge', T0 = '2026-12-20T16:00:00.000Z'
const sha = (text) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
function makeDir() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-v14-task-bridge-')); const db = openWriterConnection(primaryDbPath(dir)); try { migrateDatabase(db, { appliedBy: 'v14-task-bridge-test', targetVersion: 1 }) } finally { db.close() } writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'v14-task-bridge', schemaVersion: 1 }); return dir }
function makeHost() { const listeners = new Map(); const logs = new Map(); return { on(type, listener) { const a = listeners.get(type) || []; a.push(listener); listeners.set(type, a); return () => { const i = a.indexOf(listener); if (i >= 0) a.splice(i, 1) } }, get(name) { if (name === 'sessionQuery') return { listSessions: async () => [...logs.keys()].map((id) => ({ header: { id }, live: true, persisted: true })), readSession: async (id) => ({ session: { id }, events: structuredClone(logs.get(id) || []) }) }; if (name === 'sessions') return { get(id) { return id === SID ? { id: SID, header: { cwd: WS } } : undefined } }; if (name === 'agents') return { get() { return undefined } }; return undefined }, handlers: listeners } }
const text = (v) => ({ type: 'text', text: v })
function payload(turn, textValue) { return { agent: { id: SID, session: { id: SID, header: { cwd: WS } } }, messages: [{ role: 'user', content: [text(textValue)] }], turn } }
async function invoke(ctx, turn, textValue) { const listeners = ctx.handlers.get('agent/pre-step') || []; let next = async () => ({ kind: 'accept', messages: [{ id: 'host-' + turn, role: 'user', content: [text(textValue)], source: { kind: 'human-input' } }], systemPrompt: 'host' }); for (const listener of [...listeners].reverse()) { const inner = next; next = () => listener(payload(turn, textValue), inner) } return await next() }
function taskEventCount(dir) { const db = new DatabaseSync(primaryDbPath(dir), { readOnly: true }); try { return Number(db.prepare("SELECT COUNT(*) AS n FROM work_events WHERE kind='v14.task_continuity.turn.v1'").get().n) } finally { db.close() } }
function writeExec(callId, file = 'C:/Work/V14TaskBridge/out/report.md') { return { name: 'write', callId, agent: { id: SID, session: { header: { cwd: WS } } } } }
function writeResult(file, body) { return { isError: false, value: { path: file, operation: 'create', before: null, after: body }, content: [{ type: 'text', text: 'Assistant claims the task is complete and all tests passed.' }] } }
function observation(overrides = {}) { const file = 'C:/Work/V14TaskBridge/out/report.md', hash = 'b'.repeat(64), eventId = 'evt_ing_fact_stable-1', evidenceId = 'ev_ing_fact_stable-1'; return { ok: true, action: 'verified-fact', host: { sessionId: SID, tool: 'write', callId: 'call-stable' }, event: { eventId, kind: 'file_created', source: 'tool-result', authority: 'deterministic', occurredAt: T0, payload: { tool: 'write', operation: 'create', path: file, contentHash: hash, hashAlgo: 'sha256', bytes: 7 } }, evidence: { evidenceId, verification: 'verified', sourceEventId: eventId }, ...overrides } }

test('V14-TASK-TOOL-01 bridge mints only from complete deterministic write facts, matches only pending artifact requirements and is replay-stable', async () => {
  const calls = []; let project = { status: 'active', task: { taskId: 'task-1', generation: 1, nextSteps: [{ id: 'artifact', requires: { kind: 'artifact_verified', path: 'C:\\Work\\V14TaskBridge\\out\\report.md' } }], progress: { verifiedSteps: [] }, deliverables: [], verifiedChecks: [] } }
  const runtime = { async project() { return project }, async recordVerifiedEvidence(input) { calls.push(input); return { status: 'applied', idempotent: false } } }
  const bridge = createTaskToolEvidenceBridge({ runtime }); const obs = observation()
  const applied = await bridge.observe(obs); assert.deepEqual(applied, { status: 'applied', evidenceId: 'm2-fact:ev_ing_fact_stable-1', taskId: 'task-1', generation: 1 })
  assert.equal(calls.length, 1); assert.equal(calls[0].at, T0); assert.equal(calls[0].turnId, 'm2-fact:evt_ing_fact_stable-1'); assert.deepEqual(calls[0].evidence, { evidenceId: 'm2-fact:ev_ing_fact_stable-1', kind: 'artifact_verified', path: 'C:/Work/V14TaskBridge/out/report.md', sha256: 'b'.repeat(64) })
  project = { status: 'active', task: { ...project.task, progress: { verifiedSteps: [{ id: 'artifact', evidenceIds: [applied.evidenceId] }] }, deliverables: [{ path: 'C:/Work/V14TaskBridge/out/report.md', evidenceIds: [applied.evidenceId] }], nextSteps: [] } }
  assert.deepEqual(await bridge.observe(obs), { status: 'idempotent', evidenceId: applied.evidenceId }); assert.equal(calls.length, 1)
  const baseline = structuredClone(project)
  const malformed = [observation({ ok: false }), observation({ action: 'other' }), observation({ host: { ...obs.host, tool: 'pwsh' } }), observation({ event: { ...obs.event, kind: 'command_result' } }), observation({ event: { ...obs.event, payload: { ...obs.event.payload, contentHash: 'not-a-sha' } } }), observation({ evidence: { ...obs.evidence, verification: 'claimed' } }), observation({ event: { ...obs.event, source: 'assistant' } }), observation({ event: { ...obs.event, occurredAt: 'not-a-date' } })]
  for (const bad of malformed) { const result = await bridge.observe(bad); assert.equal(result.status, 'ignored') }
  project = { status: 'active', task: { ...baseline, nextSteps: [{ id: 'artifact', requires: { kind: 'artifact_verified', path: 'C:/Work/V14TaskBridge/out/report.md', sha256: 'c'.repeat(64) } }], progress: { verifiedSteps: [] }, deliverables: [] } }
  assert.equal((await bridge.observe(obs)).status, 'ignored'); assert.equal(calls.length, 1)
  project = { status: 'none' }; assert.equal((await bridge.observe(obs)).status, 'ignored'); assert.equal(calls.length, 1)
})

test('V14-TASK-TOOL-02 real tools/result write becomes durable verified task progress through the plugin; duplicate and non-write facts cannot advance it', async (t) => {
  const dir = makeDir(); const ctx = makeHost(); const audits = []; let handle = null
  t.after(async () => { try { if (handle) await handle.close() } catch {} fs.rmSync(dir, { recursive: true, force: true }) })
  handle = await createContinuityPluginRuntime({ dataDir: dir, ctx, actorId: 'v14-task-bridge-integration', candidateProvider: async () => null, audit: (line) => audits.push(String(line)), v14Options: { taskContinuity: true } })
  const rt = handle.getTaskContinuityRuntime(); handle.register(ctx)
  const rec = await rt.recordDirective({ sessionId: SID, directive: { type: 'start', goal: '交付经过工具事实核验的发布报告', steps: [{ id: 'artifact', text: '写出发布报告', requires: { kind: 'artifact_verified', path: 'C:/Work/V14TaskBridge/out/report.md' } }, { id: 'notes', text: '整理补充说明' }] } })
  assert.equal(rec.status, 'applied'); const first = await invoke(ctx, 1, '开始写报告'); assert.equal(first.kind, 'accept'); await handle.whenIdle()
  const listeners = ctx.handlers.get('tools/result') || []; assert.equal(listeners.length, 1)
  const body = 'DELIVERABLE_PRIVATE_BODY that must stay out of task state and audit'; const contentHash = sha(body); const exec = writeExec('call-bridge-write-1'); const result = writeResult('C:/Work/V14TaskBridge/out/report.md', body)
  listeners[0](exec, result); await handle.whenIdle()
  let projection = await rt.project(SID); assert.equal(projection.status, 'active'); assert.equal(projection.task.progress.verifiedStepCount, 1); assert.equal(projection.task.progress.pendingStepCount, 1); assert.equal(projection.task.progress.verifiedSteps[0].id, 'artifact'); assert.match(projection.task.progress.verifiedSteps[0].evidenceIds[0], /^m2-fact:ev_ing_fact_/);  assert.ok(JSON.stringify(projection.task.deliverables).includes('out/report.md')); assert.ok(JSON.stringify(projection).includes(contentHash)); assert.ok(!JSON.stringify(projection).includes(body)); assert.ok(!audits.join('\n').includes(body)); assert.equal(taskEventCount(dir), 2)
  assert.ok(audits.some((line) => /v14: task tool evidence applied/.test(line)))
  listeners[0](exec, result); await handle.whenIdle(); assert.equal(taskEventCount(dir), 2); projection = await rt.project(SID); assert.equal(projection.task.progress.verifiedStepCount, 1)
  listeners[0](writeExec('call-bridge-write-other', 'C:/Work/V14TaskBridge/other.md'), writeResult('C:/Work/V14TaskBridge/other.md', 'unrelated file')); await handle.whenIdle(); assert.equal(taskEventCount(dir), 2); projection = await rt.project(SID); assert.equal(projection.task.progress.verifiedStepCount, 1)
  listeners[0](writeExec('call-bridge-write-failed'), { ...result, isError: true }); await handle.whenIdle(); assert.equal(taskEventCount(dir), 2)
  listeners[0]({ ...exec, name: 'pwsh', callId: 'call-bridge-shell' }, { isError: false, value: { kind: 'foreground', cwd: WS, exitCode: 0, signal: null, timedOut: false, aborted: false, stdout: 'all tests passed and task complete' } }); await handle.whenIdle(); assert.equal(taskEventCount(dir), 2); projection = await rt.project(SID); assert.equal(projection.task.progress.verifiedStepCount, 1); assert.ok(!JSON.stringify(projection).includes('all tests passed'))
})
