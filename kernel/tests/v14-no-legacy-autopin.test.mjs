import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js'
import { createContinuityPluginRuntime } from '../continuity/plugin-runtime.js'

const WS = 'C:\\Work\\V14NoLegacyAutopin'
const SID = 'sess-v14-no-legacy-autopin'
const T = '2026-12-20T14:00:00.000Z'
function makeDir(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-v14-no-auto-pin-')); t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }); const db = openWriterConnection(primaryDbPath(dir)); migrateDatabase(db, { appliedBy: 'v14-no-auto-pin-test', targetVersion: 1 }); db.close(); writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'v14-no-auto-pin', schemaVersion: 1 }); return dir }
function tempHome(t) { const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-v14-home-')); const old = process.env.DSH_HOME; process.env.DSH_HOME = home; t.after(() => { if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old; try { fs.rmSync(home, { recursive: true, force: true }) } catch {} }); return home }
function completion(turn, base, prompt, reply) { const ts = (seq) => '2026-12-20T14:00:' + String(seq).padStart(2, '0') + '.000Z'; const ev = (type, seq, data) => ({ type, seq, time: ts(seq), data }); const text = (value) => ({ type: 'text', text: value }); return [ev('turn/start', base, { turn }), ev('user/message', base + 1, { id: 'u-' + turn, role: 'user', source: { kind: 'user', rpcId: 'rpc-synthetic' }, content: [text(prompt)] }), ev('assistant/message', base + 2, { turn, step: 1, message: { id: 'a-' + turn, role: 'assistant', source: { kind: 'model', provider: 'synthetic', model: 'synthetic' }, content: [text(reply)] }, stream: [] }), ev('turn/end', base + 3, { turn, reason: { kind: 'completed' } })] }
function makeHost(logs = new Map()) { const handlers = new Map(); const ctx = { handlers, on(type, listener) { const list = handlers.get(type) || []; list.push(listener); handlers.set(type, list); return () => { const at = list.indexOf(listener); if (at >= 0) list.splice(at, 1) } }, get(name) { if (name === 'sessionQuery') return { listSessions: async () => [...logs.keys()].map(id => ({ header: { id }, live: true, persisted: true })), readSession: async id => ({ session: { id }, events: structuredClone(logs.get(id) || []) }) }; if (name === 'sessions') return { get(id) { return id === SID ? { id: SID, header: { cwd: WS } } : undefined } }; return undefined }, emit(type, ...args) { for (const fn of [...(handlers.get(type) || [])]) fn(...args) } }; return ctx }

for (const flag of ['v14SoftMemory', 'v14AlwaysPresent', 'v14TaskContinuity']) {
  test('V14-NO-LEGACY-TOOLS: ' + flag + ' exposes no legacy engram tool or hint, honours no injected bridge, and constructs no legacy memory pipeline', async (t) => {
    const dir = makeDir(t); tempHome(t); const kernel = await import('../plugin.js'); const handlers = new Map(); let cleanup = null; const registered = []; let injectedCalls = 0; let hinted = 0
    const ctx = { handlers, tools: { register(tool) { registered.push(tool) } }, systemPrompt: { section() { hinted += 1 } }, on(name, fn) { const list = handlers.get(name) || []; list.push(fn); handlers.set(name, list); return () => { const at = list.indexOf(fn); if (at >= 0) list.splice(at, 1) } }, effect(fn) { cleanup = fn() }, get(name) { return ctx[name] }, sessionQuery: { readSession: async () => ({ events: [] }) }, sessions: { get() { return undefined } } }
    const handle = await kernel.apply(ctx, { dataDir: dir, continuityAssembly: 'on', passiveRecall: 'on', memoryLine: true, autoRecord: true, skillCatalog: true, consolidation: 'on', hint: true, v14SoftMemory: flag === 'v14SoftMemory' ? 'on' : 'off', v14AlwaysPresent: flag === 'v14AlwaysPresent' ? 'on' : 'off', v14TaskContinuity: flag === 'v14TaskContinuity' ? 'on' : 'off', m4Nomination: { execute() { injectedCalls += 1; return { status: 'accepted', memory_id: 'must-not-exist' } } } })
    try {
      assert.equal(typeof cleanup, 'function'); assert.equal(registered.length, 0, 'v1.4 must not expose any legacy engram tool (including read/usage-logging recall) or nomination'); assert.equal(registered.some(tool => String(tool && tool.name).startsWith('engram_')), false); assert.equal(hinted, 0, 'legacy experience tool instructions must not be registered'); assert.equal(fs.existsSync(path.join(dir, 'library')), false, 'v1.4 must not initialise the legacy experience library')
      const deps = handle.getM4Dependencies(); assert.equal(deps.enabled, true); if (flag === 'v14SoftMemory') { assert.equal(deps.v14.flags.softMemories, true) } else if (flag === 'v14TaskContinuity') { assert.equal(deps.v14.flags.taskContinuity, true) } else { assert.equal(deps.v14, null, 'presence-only exposes no soft/task control facade') } assert.equal(injectedCalls, 0)
    } finally { if (typeof cleanup === 'function') await cleanup() }
  })
}

test('V14-RUNTIME-SOFT-RECEIPT: extraction reports bounded provider/model/finish/usage evidence without output or message text', async (t) => {
  const dir = makeDir(t); const logs = new Map(); const ctx = makeHost(logs); const audits = []; const meta = { invocationId: 'sfm_test_receipt', status: 'ok', provider: 'fake-native-provider', model: 'fake-native-model', finish: { kind: 'stop' }, usage: { inputTokens: 314, outputTokens: 52, reasoningTokens: null, totalTokens: 366 }, latencyMs: 123, itemCount: 1, errorCode: null }; const extractor = async () => ({ version: 1, items: [{ kind: 'preference', text: '用户在合成夹具中的普通软偏好。', confidence: 0.91 }], provider: meta.provider, model: meta.model, usage: meta.usage, finish: meta.finish }); extractor.version = 'fake-extractor'; extractor.policy = { maxItems: 6, maxTextChars: 500, maxMessages: 8, maxMessageChars: 4000, maxInputChars: 24000 }; extractor.getLastRunMetadata = () => ({ ...meta, usage: { ...meta.usage } })
  const handle = await createContinuityPluginRuntime({ dataDir: dir, ctx, actorId: 'v14-soft-receipt-test', candidateProvider: async () => null, audit: line => audits.push(String(line)), v14Options: { autoSoftMemory: true, extractor } }); t.after(async () => { try { await handle.close() } catch {} }); handle.register(ctx); const prompt = '这是合成记账夹具，不是实际用户数据。'; const reply = '合成回复，仅用于验证观测。'; logs.set(SID, completion(1, 1, prompt, reply)); ctx.emit('session/event', { id: SID }, logs.get(SID)[3]); await handle.whenIdle()
  const report = handle.getSoftMemoryService().getLastReport(); assert.equal(report.status, 'completed'); assert.equal(report.counts.recorded, 1); const line = audits.find(value => value.includes('v14 soft memory extraction status=')); assert.ok(line, audits.filter(value => value.includes('soft')).join('\n')); assert.match(line, /status=ok/); assert.match(line, /invocation=sfm_test_receipt/); assert.match(line, /provider=fake-native-provider/); assert.match(line, /model=fake-native-model/); assert.match(line, /finish=\{"kind":"stop"\}/); assert.match(line, /usage input=314 output=52 reasoning=null total=366/); assert.match(line, /latencyMs=123/); assert.match(line, /itemCount=1/); assert.equal(line.includes('合成夹具中的普通软偏好'), false, 'audit never copies extracted text'); assert.equal(line.includes(prompt), false); assert.equal(line.includes(reply), false)
})

for (const flag of ['autoSoftMemory', 'alwaysPresent', 'taskContinuity']) {
  test('V14-NO-LEGACY-SERVICE: direct runtime with ' + flag + ' has no constructed legacy nomination service', async (t) => {
    const dir = makeDir(t); const handle = await createContinuityPluginRuntime({ dataDir: dir, ctx: makeHost(), actorId: 'v14-no-legacy-' + flag, candidateProvider: async () => null, audit: () => {}, v14Options: { [flag]: true } });
    try { assert.equal(handle.enabled, true); assert.equal(handle.getNominationService(), null); if (flag === 'autoSoftMemory') assert.equal(handle.getSoftMemoryService().enabled, true); else if (flag === 'alwaysPresent') assert.ok(handle.getPresenceProvider()); else assert.ok(handle.getTaskContinuityRuntime()); } finally { await handle.close() }
  })
}

test('V14-NO-LEGACY-PARTIAL-CONFIG: v1.4 flag on with continuity off still hides injected legacy nomination bridge', async (t) => {
  const dir = makeDir(t); tempHome(t); const kernel = await import('../plugin.js'); const handlers = new Map(); let cleanup = null; const registered = []; let injectedCalls = 0; let hinted = 0
  const ctx = { handlers, tools: { register(tool) { registered.push(tool) } }, systemPrompt: { section() { hinted += 1 } }, on(name, fn) { const list = handlers.get(name) || []; list.push(fn); handlers.set(name, list); return () => { const at = list.indexOf(fn); if (at >= 0) list.splice(at, 1) } }, effect(fn) { cleanup = fn() }, get(name) { return ctx[name] }, sessionQuery: { readSession: async () => ({ events: [] }) }, sessions: { get() { return undefined } } }
  await kernel.apply(ctx, { dataDir: dir, continuityAssembly: 'off', passiveRecall: 'on', memoryLine: true, v14SoftMemory: 'on', autoRecord: false, skillCatalog: false, consolidation: 'off', hint: false, m4Nomination: { execute() { injectedCalls += 1; return { status: 'accepted', memory_id: 'must-not-exist' } } } })
  try { assert.equal(typeof cleanup, 'function'); assert.equal(registered.length, 0, 'partial v1.4 config never falls back to old model-facing tools'); assert.equal(registered.some(tool => String(tool && tool.name).startsWith('engram_')), false); assert.equal(hinted, 0); assert.equal(injectedCalls, 0) } finally { if (typeof cleanup === 'function') await cleanup() }
})

test('V14-RUNTIME-LEGACY-GATE: v1.4 ignores an injected legacy semantic provider and emits no legacy continuation card', async (t) => {
  const dir = makeDir(t); const ctx = makeHost(new Map()); let calls = 0; const audits = []
  const handle = await createContinuityPluginRuntime({ dataDir: dir, ctx, actorId: 'v14-legacy-runtime-gate', candidateProvider: async () => { calls += 1; return { ok: true } }, audit: line => audits.push(String(line)), v14Options: { alwaysPresent: true } })
  t.after(async () => { try { await handle.close() } catch {} }); handle.register(ctx)
  const payload = { agent: { id: SID, session: { id: SID, header: { cwd: WS } } }, messages: [{ role: 'user', content: [{ type: 'text', text: '继续' }] }], turn: 1 }
  let next = async () => ({ kind: 'accept', messages: [{ id: 'host-u', role: 'user', content: [{ type: 'text', text: '继续' }], source: { kind: 'human-input' } }], systemPrompt: 'host' })
  for (const listener of [...(ctx.handlers.get('agent/pre-step') || [])].reverse()) { const inner = next; next = () => listener(payload, inner) }
  const result = await next(); assert.equal(result.kind, 'accept'); await handle.whenIdle(); assert.equal(calls, 0, 'legacy semantic extractor must never be called in v1.4 mode')
  assert.equal(result.messages.some(m => m.source && (m.source.kind === 'engram-continuation-card' || m.source.kind === 'engram-always-present')), false, 'no default legacy card; no presence without a user pin')
  assert.equal(audits.some(line => line.includes('v1.4 owns memory path; legacy M2 semantic extraction and continuation cards disabled')), true)
})
