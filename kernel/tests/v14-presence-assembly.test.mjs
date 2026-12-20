import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js'
import { openM2Runtime } from '../persistence/m2-runtime.js'
import { createContinuityAssembler, getContinuityAssemblyTrace, PROTECTED_RULES_SOURCE_KIND, V14_PRESENCE_SOURCE_KIND } from '../continuity/assembler.js'
import { CONTINUATION_SOURCE_KIND } from '../continuity/card.js'
import { V14_PRESENCE_HEADER } from '../continuity/v14-presence-provider.js'

const T0 = '2026-12-20T12:00:00.000Z'
const WS = 'C:\\Work\\V14Presence'
const SESSION = 'sess-v14-presence'
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-v14-assembler-'))
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  const db = openWriterConnection(primaryDbPath(dir))
  migrateDatabase(db, { appliedBy: 'v14-presence-assembly-test', now: () => Date.parse(T0) })
  db.close()
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'v14-presence-test-gen', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 })
  const actor = await openM2Runtime({ dataDir: dir, actor: 'v14-presence-assembly-test', actorId: 'v14-presence-assembly:test' })
  t.after(async () => { try { await actor.close() } catch {} })
  return { dir, actor }
}
async function seedThread(t, dir, actor) {
  const view = { goal: '验证用户固定的在场上下文', constraints: [], plan: [], done: [], decisions: [], deliverables: [], blockers: [], next_steps: [] }
  const started = await actor.m2.startThread({ threadId: 'th_v14_presence', workspaceKey: WS, title: '在场层装配测试', userText: '继续当前工作', view, at: T0 })
  await actor.m2.applyBinding({ sessionId: SESSION, workspaceKey: WS, currentUserFact: { explicitThreadId: 'th_v14_presence' }, at: T0 })
  return started
}
function payload() { return { agent: { id: SESSION, session: { id: SESSION, header: { cwd: WS } } }, messages: [] } }
function decision() {
  const messages = [{ id: 'real-user', role: 'user', content: [{ type: 'text', text: '继续' }], source: { kind: 'human-input' } }]
  return { kind: 'accept', messages, systemPrompt: '宿主系统提示不改', history: [{ role: 'assistant', content: '旧历史不改' }], metadata: { host: 'synthetic' } }
}
function reading(text) {
  return {
    materials: [{ materialId: 'presence-fixed-1', slot: 'always_present', text, contentHash: 'content-hash-fixed', itemRefs: [{ itemId: 'm4-memory-1', kind: 'preference', scope: 'user', version: 1, instructionStatus: 'reference-not-user-instruction', userInstruction: false }] }],
    trace: { status: 'selected', warnings: [] },
  }
}
async function openAssembly(t, fx, options = {}) {
  const asm = await createContinuityAssembler({ dataDir: fx.dir, runtime: fx.actor, ...options })
  t.after(async () => { try { await asm.close() } catch {} })
  assert.equal(asm.enabled, true)
  assert.equal(asm.initError, null)
  return asm
}

test('v1.4-A presence is appended for a generic unbound turn after rules and without a binding or card', async (t) => {
  const fx = await fixture(t)
  const events = []
  const auditLocal = []
  const text = V14_PRESENCE_HEADER + '\n[用户固定参考|preference|user|m4-memory-1|v1]\n回答先给结论。'
  let observedContext = null
  const asm = await openAssembly(t, fx, {
    audit: (line) => { auditLocal.push(JSON.parse(line)) },
    rulesProvider: async () => { events.push('rules'); return { rules: [{ id: 'rule-still-first', versionHash: 'rv1', text: '受保护规则仍在此。' }] } },
    alwaysPresentProvider: async (ctx) => { events.push('presence'); observedContext = ctx; return reading(text) },
  })
  const dec = decision()
  const result = await asm.listener(payload(), async () => dec)
  assert.equal(result, dec)
  assert.deepEqual(events, ['rules', 'presence'])
  assert.equal(dec.messages.length, 3)
  assert.equal(dec.messages[0].source.kind, 'human-input')
  const ruleMsg = dec.messages[1]
  const presenceMsg = dec.messages[2]
  assert.equal(ruleMsg.source.kind, PROTECTED_RULES_SOURCE_KIND)
  assert.ok(ruleMsg.content[0].text.includes('受保护规则仍在此'))
  assert.equal(presenceMsg.role, 'user')
  assert.deepEqual(presenceMsg.content, [{ type: 'text', text }])
  assert.equal(presenceMsg.source.kind, V14_PRESENCE_SOURCE_KIND)
  assert.equal(presenceMsg.source.kind, 'engram-always-present')
  assert.notEqual(presenceMsg.source.kind, PROTECTED_RULES_SOURCE_KIND)
  assert.equal(presenceMsg.source.form, 'always-present')
  assert.equal(presenceMsg.source.slot, 'always_present')
  assert.equal(presenceMsg.source.materialId, 'presence-fixed-1')
  assert.equal(presenceMsg.source.contentHash, 'content-hash-fixed')
  assert.equal(presenceMsg.source.textSha256, sha256(text))
  assert.equal(presenceMsg.source.tokenizerId, 'preflight')
  assert.equal(presenceMsg.source.deliveryId, undefined)
  assert.deepEqual(presenceMsg.source.itemRefs[0], reading(text).materials[0].itemRefs[0])
  assert.equal(Object.isFrozen(presenceMsg), true)
  assert.equal(Object.isFrozen(presenceMsg.source), true)
  const trace = getContinuityAssemblyTrace(result)
  assert.equal(trace.protectedRules.appended, true)
  assert.equal(trace.protectedRules.messageIndex, 1)
  assert.equal(trace.alwaysPresent.state, 'appended')
  assert.equal(trace.alwaysPresent.appended, true)
  assert.equal(trace.alwaysPresent.messageId, presenceMsg.id)
  assert.equal(trace.alwaysPresent.messageIndex, 2)
  assert.equal(trace.alwaysPresent.textSha256, sha256(text))
  assert.equal(trace.alwaysPresent.tokens, trace.providers.presence.tokens)
  assert.ok(trace.alwaysPresent.tokens > 0)
  assert.equal(trace.providers.presence.selected, true)
  assert.equal(trace.providers.presence.appended, true)
  assert.equal(trace.providers.presence.materialId, 'presence-fixed-1')
  assert.equal(trace.card, null)
  assert.equal(trace.threadId, null)
  assert.equal(trace.outcome !== 'appended', true)
  assert.equal(observedContext.sessionId, SESSION)
  assert.equal(observedContext.contextEpoch, 0)
  assert.equal(observedContext.threadId, null)
  assert.equal(Object.isFrozen(observedContext), true)
  assert.equal(JSON.stringify(dec.systemPrompt), JSON.stringify('宿主系统提示不改'))
  assert.equal(JSON.stringify(dec.history), JSON.stringify([{ role: 'assistant', content: '旧历史不改' }]))
  assert.equal(JSON.stringify(dec.metadata), JSON.stringify({ host: 'synthetic' }))
  assert.equal(trace.warnings.includes('always-present-unavailable'), false)
})

test('v1.4-B presence is ordered between rules and card; card identity and new-added budget are unchanged', async (t) => {
  const fx = await fixture(t)
  await seedThread(t, fx.dir, fx.actor)
  const eventsA = []
  const baseline = await openAssembly(t, fx, {
    ids: () => 'same-id',
    rulesProvider: async () => { eventsA.push('rules'); return { rules: [{ id: 'rule-order', versionHash: 'rv1', text: '规则先出现。' }] } },
    evidenceProvider: async () => { eventsA.push('evidence'); return [{ materialId: 'ev-1', text: '证据：本地验证记录。' }] },
    associationProvider: async () => { eventsA.push('association'); return [{ materialId: 'as-1', text: '联想：相关旧偏好。' }] },
  })
  const decA = decision()
  await baseline.listener(payload(), async () => decA)
  const traceA = getContinuityAssemblyTrace(decA)
  assert.deepEqual(eventsA, ['rules', 'evidence', 'association'])
  assert.equal(traceA.outcome, 'appended')
  assert.ok(traceA.card)
  const text = V14_PRESENCE_HEADER + '\n[用户固定参考|preference|user|m4-memory-1|v1]\n回答先给结论。'
  const fxB = await fixture(t)
  await seedThread(t, fxB.dir, fxB.actor)
  const eventsB = []
  const withPresence = await openAssembly(t, fxB, {
    ids: () => 'same-id',
    rulesProvider: async () => { eventsB.push('rules'); return { rules: [{ id: 'rule-order', versionHash: 'rv1', text: '规则先出现。' }] } },
    alwaysPresentProvider: async () => { eventsB.push('presence'); return reading(text) },
    evidenceProvider: async () => { eventsB.push('evidence'); return [{ materialId: 'ev-1', text: '证据：本地验证记录。' }] },
    associationProvider: async () => { eventsB.push('association'); return [{ materialId: 'as-1', text: '联想：相关旧偏好。' }] },
  })
  const decB = decision()
  const resB = await withPresence.listener(payload(), async () => decB)
  const traceB = getContinuityAssemblyTrace(resB)
  assert.deepEqual(eventsB, ['rules', 'presence', 'evidence', 'association'])
  assert.deepEqual(decB.messages.slice(1).map((m) => m.source.kind), [PROTECTED_RULES_SOURCE_KIND, V14_PRESENCE_SOURCE_KIND, CONTINUATION_SOURCE_KIND, 'engram-association'])
  assert.equal(new Set(decB.messages.map((m) => m.id)).size, decB.messages.length)
  const cardMessageA = decA.messages.find((m) => m.source.kind === CONTINUATION_SOURCE_KIND)
  const cardMessageB = decB.messages.find((m) => m.source.kind === CONTINUATION_SOURCE_KIND)
  assert.equal(cardMessageB.content[0].text, cardMessageA.content[0].text)
  assert.equal(decB.messages.find((m) => m.source.kind === V14_PRESENCE_SOURCE_KIND).id, 'same-id#2')
  assert.equal(cardMessageB.id, 'same-id#3')
  assert.equal(traceB.card.textSha256, traceA.card.textSha256)
  assert.equal(traceB.card.tokens, traceA.card.tokens)
  assert.equal(traceB.outcome, 'appended')
  assert.equal(traceB.protectedRules.appended, true)
  assert.equal(traceB.alwaysPresent.appended, true)
  assert.equal(traceB.protectedRules.messageIndex, 1)
  assert.equal(traceB.alwaysPresent.messageIndex, 2)
  assert.equal(traceB.delivery.materialId, traceB.card.materialId)
  assert.equal(traceB.delivery.textSha256, traceB.card.textSha256)
  assert.equal(traceB.budget.alwaysPresentTokens, traceB.alwaysPresent.tokens)
  assert.equal(traceB.budget.bySlot.always_present, traceB.alwaysPresent.tokens)
  assert.equal(traceB.budget.newAddedTokens, traceA.budget.newAddedTokens)
  assert.equal(traceB.budget.totalSelectedTokens, traceA.budget.totalSelectedTokens + traceB.alwaysPresent.tokens)
  assert.deepEqual(traceB.budget.nonCardSelected.find((x) => x.slot === 'always_present'), { slot: 'always_present', materialId: 'presence-fixed-1', tokens: traceB.alwaysPresent.tokens, textSha256: sha256(text) })
  assert.equal(traceA.budget.nonCardSelected.some((x) => x.slot === 'always_present'), false)
})

test('v1.4-C presence is whole-item bounded: over maxPresenceTokens it is omitted with an audit warning, never trimmed or letting it displace rules/card', async (t) => {
  const fx = await fixture(t)
  await seedThread(t, fx.dir, fx.actor)
  const text = V14_PRESENCE_HEADER + '\n' + '这是一条很长的固定记忆，不应被截断后仍送入模型。'.repeat(8)
  const asm = await openAssembly(t, fx, {
    maxPresenceTokens: 3,
    rulesProvider: async () => ({ rules: [{ id: 'rule-still-delivered', versionHash: 'rv1', text: '规则仍完整送达。' }] }),
    alwaysPresentProvider: async () => reading(text),
  })
  const dec = decision()
  await asm.listener(payload(), async () => dec)
  const trace = getContinuityAssemblyTrace(dec)
  assert.equal(trace.alwaysPresent.state, 'budget-excluded')
  assert.equal(trace.alwaysPresent.appended, false)
  assert.equal(trace.alwaysPresent.selected, false)
  assert.ok(trace.alwaysPresent.candidateTokens > 3)
  assert.equal(trace.alwaysPresent.candidateTokens, trace.providers.presence.candidateTokens)
  assert.equal(trace.providers.presence.selected, false)
  assert.equal(trace.providers.presence.reason, 'presence-token-budget-exceeded')
  assert.equal(trace.providers.presence.appended, undefined)
  assert.ok(trace.warnings.includes('presence-token-budget-exceeded'))
  assert.equal(dec.messages.some((m) => m.source.kind === V14_PRESENCE_SOURCE_KIND), false)
  assert.equal(dec.messages.some((m) => JSON.stringify(m).includes(text)), false)
  assert.equal(trace.protectedRules.appended, true)
  assert.equal(trace.appended, true)
  assert.ok(trace.card)
  assert.equal(trace.outcome, 'appended')
  assert.equal(trace.budget.alwaysPresentTokens, undefined)
  assert.equal(trace.budget.nonCardSelected.some((x) => x.slot === 'always_present'), false)
})

test('v1.4-D presence provider failures and malformed multi-material replies are optional and fail-soft', async (t) => {
  for (const mode of ['throws', 'two', 'empty']) {
    await t.test(mode, async (st) => {
      const fx = await fixture(st)
      await seedThread(st, fx.dir, fx.actor)
      const auditLocal = []
      const asm = await openAssembly(st, fx, {
        audit: (line) => auditLocal.push(JSON.parse(line)),
        rulesProvider: async () => ({ rules: [{ id: 'rule-geom', versionHash: 'rv1', text: '规则始终保留。' }] }),
        alwaysPresentProvider: async () => {
          if (mode === 'throws') throw Object.assign(new Error('synthetic presence backend down'), { code: 'V14_TEST_DOWN' })
          if (mode === 'two') return { materials: [reading('甲').materials[0], reading('乙').materials[0]] }
          return { materials: [], trace: { status: 'empty', warnings: [] } }
        },
      })
      const dec = decision()
      await asm.listener(payload(), async () => dec)
      const trace = getContinuityAssemblyTrace(dec)
      assert.equal(trace.outcome, 'appended')
      assert.equal(trace.protectedRules.appended, true)
      assert.equal(trace.appended, true)
      assert.ok(trace.card)
      assert.equal(dec.messages.some((m) => m.source.kind === V14_PRESENCE_SOURCE_KIND), false)
      assert.equal(trace.budget.alwaysPresentTokens, undefined)
      if (mode === 'empty') {
        assert.equal(trace.alwaysPresent, null)
        assert.equal(trace.providers.presence.selected, false)
        assert.equal(trace.providers.presence.available, true)
        assert.equal(trace.providers.presence.count, 0)
        assert.equal(trace.providers.presence.traceStatus, 'empty')
      } else {
        assert.equal(trace.alwaysPresent.appended, false)
        assert.equal(trace.alwaysPresent.state, 'unavailable')
        assert.equal(trace.providers.presence.available, false)
        assert.ok(trace.providers.presence.error.code.startsWith('M2_ASM_') || trace.providers.presence.error.code === 'V14_TEST_DOWN')
        assert.ok(trace.warnings.includes('always-present-unavailable'))
        assert.ok(auditLocal.some((x) => x.event === 'presence.unavailable'))
      }
      if (mode === 'two') assert.equal(trace.providers.presence.error.code, 'M2_ASM_PROVIDER_INVALID')
      if (mode === 'throws') assert.equal(trace.providers.presence.error.code, 'V14_TEST_DOWN')
    })
  }
})
