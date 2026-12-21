/**
 * M2 continuity assembler (single pre-step owner, v1).
 *
 * Order: await next() exactly once -> validate host decision -> optional awaited
 * synchronous beforeAssemble/observe hook -> resolve explicit scope -> render and
 * append full protected rules on every valid pre-step -> read-only M2 snapshot of
 * the current active binding/revision -> render card + budget -> reserve prepared ->
 * append one continuation message identical to the reserved material.
 *
 * Protected rules are a stable user-role prefix (PROTECTED_RULES_SOURCE_KIND)
 * independent of binding/thread/revision; optional evidence/association failures
 * are reported and ignored, never allowed to displace rules or the card.
 *
 * A hook return is never treated as host acknowledgement: this module never
 * writes delivered/adopted. Injected runtime/actor is shared and never closed
 * here; only a runtime opened by this assembler is closed by close().
 */
import { randomUUID, createHash } from 'node:crypto'
import { openM2Runtime } from '../persistence/m2-runtime.js'
import { openM2ReadIndex } from '../persistence/m2-read-index.js'
import { canonicalDeliveryScope } from './delivery-policy.js'
import { normalizeWorkspaceKey } from './bind.js'
import { M2_BUDGETS, planAssemblyMaterials } from './budget.js'
import {
  CARD_SCHEMA_VERSION,
  CONTINUATION_SOURCE_KIND,
  defaultPreflightTokenizer,
  classifyChange,
  renderContinuationCard,
  renderProtectedRules,
  tokenizerIdOf,
} from './card.js'

export const M2_ASSEMBLER_VERSION = 1
export const M2_ASSEMBLER_DEFAULT_CONTEXT_EPOCH = 0
export const M2_ASSEMBLER_DEFAULT_OPTIONAL_TIMEOUT_MS = 250
export const PROTECTED_RULES_SOURCE_KIND = 'engram-protected-rules'
export const ASSOCIATION_SOURCE_KIND = 'engram-association'
export const CLARIFY_SOURCE_KIND = 'engram-clarify'
export const V14_PRESENCE_SOURCE_KIND = 'engram-always-present'
export const V14_TASK_CONTINUITY_SOURCE_KIND = 'engram-task-continuity'
export const CONTINUITY_TRACE_SYMBOL = Symbol.for('dsh.engram.m2-continuity-trace')
const traces = new WeakMap()

function isPlain(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

// Host-owned payload/agent/session/header values may be class instances.
// This broader predicate is only for those trusted host objects; model/provider
// options, materials, injected runtimes and managed hook returns stay strict.
function isRecordLike(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && !Array.isArray(value)
}

function asmError(code, message, details) {
  const error = new Error(message)
  error.name = 'M2AssemblerError'
  error.code = code
  if (details !== undefined) error.details = details
  return error
}

function errorInfo(error) {
  const code = error && typeof error.code === 'string' && error.code
    ? error.code
    : (error && typeof error.name === 'string' && error.name ? error.name : 'M2_ASM_ERROR')
  let message
  try { message = String(error && error.message !== undefined ? error.message : error).slice(0, 600) } catch { message = code }
  return { code, message }
}

function safeAudit(audit, event, detail) {
  if (typeof audit !== 'function') return
  try {
    audit(JSON.stringify({ component: 'm2-continuity-assembler', event, ...detail }))
  } catch { /* audit failure never breaks the host pre-step */ }
}

function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function addTraceWarnings(trace, ...groups) {
  const merged = Array.from(new Set([...(trace.warnings || []), ...groups.flat().filter((w) => typeof w === 'string' && w !== '')]))
  trace.warnings = merged
}

function timestampOf(clock) {
  let value
  try { value = typeof clock === 'function' ? clock() : new Date().toISOString() } catch { value = new Date().toISOString() }
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return new Date().toISOString()
    return value.toISOString()
  }
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString()
  if (typeof value === 'string' && value.trim() !== '') return value
  return new Date().toISOString()
}

function callProviderWithTimeout(provider, context, timeoutMs, label) {
  const invocation = Promise.resolve().then(() => provider(context))
  if (!(timeoutMs > 0)) return invocation
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(asmError('M2_ASM_PROVIDER_TIMEOUT', label + ' timed out after ' + timeoutMs + 'ms'))
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    invocation.then((value) => {
      if (settled) return
      settled = true; clearTimeout(timer); resolve(value)
    }, (error) => {
      if (settled) return
      settled = true; clearTimeout(timer); reject(error)
    })
  })
}

function messageIdOf(ids) {
  let id
  if (typeof ids === 'function') id = ids()
  else if (isPlain(ids) && typeof ids.messageId === 'function') id = ids.messageId()
  else if (isPlain(ids) && typeof ids.next === 'function') id = ids.next()
  else id = 'm2-continuation-' + randomUUID()
  if (typeof id !== 'string' || id.trim() === '') throw asmError('M2_ASM_MESSAGE_ID_INVALID', 'ids provider must return a non-empty message id')
  return id
}

function uniqueMessageId(ids, messages) {
  const base = messageIdOf(ids)
  const taken = new Set()
  for (const message of messages) {
    if (message && typeof message.id === 'string') taken.add(message.id)
  }
  if (!taken.has(base)) return base
  // A deterministic/constant injected generator must never make protected rules
  // and the card (or any host message) share an id within one decision.
  for (let suffix = 2; suffix < 100000; suffix++) {
    const candidate = base + '#' + suffix
    if (!taken.has(candidate)) return candidate
  }
  throw asmError('M2_ASM_MESSAGE_ID_INVALID', 'ids provider cannot produce a unique message id')
}

function pending() { return undefined }
async function passThrough(...args) {
  const next = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null
  if (next === null) return undefined
  return await next()
}

function failureHandle(audit, error) {
  const info = errorInfo(error)
  safeAudit(audit, 'init.failed', { enabled: false, error: info })
  return Object.freeze({
    enabled: false,
    initError: info,
    listener: passThrough,
    lifecycleListener: pending,
    register() { return () => {} },
    close: async () => {},
    getRuntime() { return null },
    runtime: null,
    version: M2_ASSEMBLER_VERSION,
    ownsRuntime: false,
  })
}

/** The only supported way to read the stable assembly trace of a returned host decision. */
export function getContinuityAssemblyTrace(decision) {
  if ((typeof decision !== 'object' || decision === null) && typeof decision !== 'function') return null
  const trace = traces.get(decision)
  if (trace) return trace
  try { return decision[CONTINUITY_TRACE_SYMBOL] || null } catch { return null }
}

function extractSessionInfo(payload) {
  const p = isRecordLike(payload) ? payload : {}
  const agent = isRecordLike(p.agent) ? p.agent : null
  const agentSession = agent && isRecordLike(agent.session) ? agent.session : null
  const payloadSession = isRecordLike(p.session) ? p.session : null
  let sessionId = ''
  if (agent && typeof agent.id === 'string' && agent.id.trim() !== '') sessionId = agent.id
  else if (agentSession && typeof agentSession.id === 'string' && agentSession.id.trim() !== '') sessionId = agentSession.id
  else if (payloadSession && typeof payloadSession.id === 'string' && payloadSession.id.trim() !== '') sessionId = payloadSession.id
  else if (typeof p.sessionId === 'string' && p.sessionId.trim() !== '') sessionId = p.sessionId
  return { sessionId, agent, agentSession, payloadSession }
}

function rawWorkspaceOf(payload, info = extractSessionInfo(payload)) {
  const p = isRecordLike(payload) ? payload : {}
  const s = info.agentSession || info.payloadSession || {}
  const obj = (value) => isRecordLike(value) ? value : {}
  const candidates = [
    s.cwd,
    obj(s.header).cwd,
    obj(s.meta).cwd,
    obj(s.config).cwd,
    obj(s.workspace).cwd,
    s.workspaceCwd,
    p.cwd,
    p.workspaceCwd,
    typeof p.workspace === 'string' ? p.workspace : obj(p.workspace).cwd,
    obj(p.header).cwd,
    info.payloadSession ? info.payloadSession.cwd : '',
    info.payloadSession ? obj(info.payloadSession.header).cwd : '',
    info.agent ? info.agent.cwd : '',
    info.agent ? obj(info.agent.header).cwd : '',
    info.agent ? obj(info.agent.workspace).cwd : '',
    info.agent ? obj(info.agent.config).cwd : '',
    info.agent && info.agent.session ? obj(info.agent.session.header).cwd : '',
    info.agent && info.agent.session ? obj(info.agent.session.meta).cwd : '',
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return normalizeWorkspaceKey(candidate)
  }
  return ''
}

function normalizeProviderList(value, label) {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) return value
  if (isPlain(value)) {
    for (const key of [label, 'materials', 'items']) {
      if (Array.isArray(value[key])) return value[key]
    }
  }
  throw asmError('M2_ASM_PROVIDER_INVALID', label + ' provider must return an array of materials')
}

function normalizeProviderRules(value) {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) return value
  if (isPlain(value) && Array.isArray(value.rules)) return value.rules
  throw asmError('M2_ASM_PROVIDER_INVALID', 'rules provider must return an array of rules')
}

function countMaterialTokens(tokenizer, text, label, index) {
  if (typeof text !== 'string') throw asmError('M2_ASM_PROVIDER_INVALID', label + '[' + index + '] must have string text')
  let tokens
  try { tokens = tokenizer(text) } catch (error) { throw asmError('M2_ASM_PROVIDER_INVALID', label + ' tokenizer failed: ' + errorInfo(error).message) }
  if (!Number.isSafeInteger(tokens) || tokens < 0) throw asmError('M2_ASM_PROVIDER_INVALID', label + ' tokenizer must return a non-negative safe integer')
  return tokens
}

function prepareMaterials(value, label, tokenizer, tokenizerId) {
  const list = normalizeProviderList(value, label)
  return list.map((raw, index) => {
    if (!isPlain(raw)) throw asmError('M2_ASM_PROVIDER_INVALID', label + '[' + index + '] must be a plain material object')
    const tokens = countMaterialTokens(tokenizer, raw.text, label, index)
    return { ...raw, tokens, tokenizerId }
  })
}

function messagesWritable(messages) {
  if (!Array.isArray(messages) || !Object.isExtensible(messages)) return false
  const descriptor = Object.getOwnPropertyDescriptor(messages, 'length')
  return !descriptor || descriptor.writable !== false
}

function rememberTrace(decision, trace) {
  Object.freeze(trace)
  traces.set(decision, trace)
  try {
    if (Object.isExtensible(decision) && !Object.prototype.hasOwnProperty.call(decision, CONTINUITY_TRACE_SYMBOL)) {
      Object.defineProperty(decision, CONTINUITY_TRACE_SYMBOL, { value: trace, enumerable: false, configurable: true, writable: false })
    }
  } catch { /* WeakMap still carries the trace for frozen/non-extensible decisions */ }
}

export async function createContinuityAssembler(options = {}) {
  const audit = isPlain(options) && typeof options.audit === 'function' ? options.audit : null
  try {
    if (!isPlain(options)) throw asmError('M2_ASM_INVALID_OPTIONS', 'createContinuityAssembler requires an options object')
    if (typeof options.dataDir !== 'string' || options.dataDir.trim() === '') throw asmError('M2_ASM_INVALID_OPTIONS', 'dataDir is required')
    for (const name of ['rulesProvider', 'alwaysPresentProvider', 'taskContinuityProvider', 'evidenceProvider', 'associationProvider', 'scopeProvider', 'epochProvider', 'beforeAssemble', 'observe']) {
      if (options[name] !== undefined && options[name] !== null && typeof options[name] !== 'function') throw asmError('M2_ASM_INVALID_OPTIONS', name + ' must be a function')
    }
    if (options.tokenizer !== undefined && typeof options.tokenizer !== 'function') throw asmError('M2_ASM_INVALID_OPTIONS', 'tokenizer must be a function')
    if (options.legacyContinuationCardsEnabled !== undefined && typeof options.legacyContinuationCardsEnabled !== 'boolean') throw asmError('M2_ASM_INVALID_OPTIONS', 'legacyContinuationCardsEnabled must be a boolean')
    if (options.budgets !== undefined && !isPlain(options.budgets)) throw asmError('M2_ASM_INVALID_OPTIONS', 'budgets must be a plain object')
    if (options.optionalProviderTimeoutMs !== undefined && (!Number.isSafeInteger(options.optionalProviderTimeoutMs) || options.optionalProviderTimeoutMs < 0)) throw asmError('M2_ASM_INVALID_OPTIONS', 'optionalProviderTimeoutMs must be a non-negative integer (0 disables the timer)')
    if (options.rulesTimeoutMs !== undefined && (!Number.isSafeInteger(options.rulesTimeoutMs) || options.rulesTimeoutMs < 0)) throw asmError('M2_ASM_INVALID_OPTIONS', 'rulesTimeoutMs must be a non-negative integer (0 disables the timer)')
    if (options.maxPresenceTokens !== undefined && (!Number.isSafeInteger(options.maxPresenceTokens) || options.maxPresenceTokens < 1 || options.maxPresenceTokens > 2000)) throw asmError('M2_ASM_INVALID_OPTIONS', 'maxPresenceTokens must be an integer in 1..2000')
    if (options.maxTaskTokens !== undefined && (!Number.isSafeInteger(options.maxTaskTokens) || options.maxTaskTokens < 1 || options.maxTaskTokens > 3000)) throw asmError('M2_ASM_INVALID_OPTIONS', 'maxTaskTokens must be an integer in 1..3000')
    if (options.runtimeOptions !== undefined && !isPlain(options.runtimeOptions)) throw asmError('M2_ASM_INVALID_OPTIONS', 'runtimeOptions must be a plain object')
  } catch (error) {
    return failureHandle(audit, error)
  }

  let runtime = null
  let ownsRuntime = false
  let reader = null
  try {
    const injected = options.runtime !== undefined && options.runtime !== null ? options.runtime : options.actor
    if (injected !== undefined && injected !== null) {
      if (!isPlain(injected) || !isPlain(injected.m2) || typeof injected.m2.reserveDelivery !== 'function') {
        throw asmError('M2_ASM_RUNTIME_INVALID', 'injected runtime/actor must be an openM2Runtime handle with m2.reserveDelivery')
      }
      runtime = injected
    } else {
      const runtimeOptions = { ...(options.runtimeOptions || {}), dataDir: options.dataDir }
      if (runtimeOptions.actor === undefined) runtimeOptions.actor = 'm2-continuity-assembler'
      if (runtimeOptions.actorId === undefined && options.actorId !== undefined) runtimeOptions.actorId = options.actorId
      runtime = await openM2Runtime(runtimeOptions)
      ownsRuntime = true
    }
    reader = openM2ReadIndex(options.dataDir)
  } catch (error) {
    try { if (reader) reader.close() } catch { /* ignore */ }
    if (ownsRuntime && runtime && typeof runtime.close === 'function') { try { await runtime.close() } catch { /* ignore */ } }
    return failureHandle(audit, error)
  }

  const legacyContinuationCardsEnabled = options.legacyContinuationCardsEnabled !== false
  const tokenizer = options.tokenizer || defaultPreflightTokenizer
  const auditHook = audit
  const scopeProvider = options.scopeProvider || null
  const epochProvider = options.epochProvider || null
  const rulesProvider = options.rulesProvider || null
  const alwaysPresentProvider = options.alwaysPresentProvider || null
  const taskContinuityProvider = options.taskContinuityProvider || null
  const evidenceProvider = options.evidenceProvider || null
  const associationProvider = options.associationProvider || null
  const beforeAssemble = options.beforeAssemble || null
  const observe = options.observe || null
  const optionalProviderTimeoutMs = options.optionalProviderTimeoutMs === undefined ? M2_ASSEMBLER_DEFAULT_OPTIONAL_TIMEOUT_MS : options.optionalProviderTimeoutMs
  const rulesTimeoutMs = options.rulesTimeoutMs === undefined ? 1000 : options.rulesTimeoutMs
  const maxPresenceTokens = options.maxPresenceTokens === undefined ? 800 : options.maxPresenceTokens
  const maxTaskTokens = options.maxTaskTokens === undefined ? 800 : options.maxTaskTokens
  const budgets = options.budgets
  const clock = options.clock
  const ids = options.ids
  const registered = new Set()
  const inflight = new Set()
  let closing = false
  let closed = false
  let closePromise = null

  function traceBase() {
    return {
      v: M2_ASSEMBLER_VERSION,
      component: 'm2-continuity-assembler',
      outcome: 'processing',
      assembledAt: null,
      sessionId: null,
      workspaceKey: null,
      contextEpoch: null,
      epochReason: null,
      binding: null,
      threadId: null,
      revisionId: null,
      revisionNo: null,
      revisionHash: null,
      previousRevisionId: null,
      kind: null,
      change: null,
      providers: { rules: null, presence: null, taskContinuity: null, evidence: null, association: null },
      warnings: [],
      budget: null,
      card: null,
      protectedRules: null,
      alwaysPresent: null,
      taskContinuity: null,
      delivery: null,
      reserved: false,
      appended: false,
      hostAcknowledged: false,
      error: null,
    }
  }

  function budgetSummary(plan, tokenizerId) {
    return {
      tokenizerId,
      bySlot: plan.bySlot,
      newAddedTokens: plan.newAddedTokens,
      protectedRulesTokens: plan.protectedRulesTokens,
      totalSelectedTokens: plan.totalSelectedTokens,
      warnings: plan.warnings,
      excluded: plan.excluded,
      // Other selected slots are accounted for by the budget. Only the card is
      // reserved/appended here; protected rules are appended verbatim earlier and
      // evidence/association are accounted for without becoming host messages.
      nonCardSelected: plan.selected.filter((item) => item.slot !== 'continuation_full' && item.slot !== 'continuation_incremental').map((item) => ({
        slot: item.slot, materialId: item.materialId, tokens: item.tokens, textSha256: item.textSha256,
      })),
    }
  }

  async function processDecision(decision, payload) {
    const trace = traceBase()
    let phase = 'decision'
    try {
      if (!isPlain(decision) || decision.kind === 'reject' || !Array.isArray(decision.messages) || !messagesWritable(decision.messages)) {
        trace.outcome = 'invalid-decision'
        return decision
      }
      if (closing || closed) { trace.outcome = 'closed'; return decision }

      phase = 'observe'
      const hookContext = { actor: runtime, runtime, assemblerVersion: M2_ASSEMBLER_VERSION }
      if (beforeAssemble) {
        const result = beforeAssemble(payload, hookContext)
        if (result && typeof result.then === 'function') {
          try { await result } catch (error) { throw asmError('M2_ASM_OBSERVE_FAILED', 'beforeAssemble failed: ' + errorInfo(error).message) }
        }
      }
      if (observe) {
        const result = observe(payload, hookContext)
        if (result && typeof result.then === 'function') {
          try { await result } catch (error) { throw asmError('M2_ASM_OBSERVE_FAILED', 'observe failed: ' + errorInfo(error).message) }
        }
      }
      if (closing || closed) { trace.outcome = 'closed'; return decision }
      trace.assembledAt = timestampOf(clock)

      phase = 'scope'
      let scopeInfo = {}
      if (scopeProvider) {
        const scoped = await scopeProvider({ payload, actor: runtime })
        if (scoped !== undefined && scoped !== null) {
          if (!isPlain(scoped)) throw asmError('M2_ASM_SCOPE_INVALID', 'scopeProvider must return {sessionId, workspaceKey?, contextEpoch?, epochReason?}')
          scopeInfo = { ...scoped }
        }
      } else if (isRecordLike(payload) && isRecordLike(payload.scope)) {
        scopeInfo = { ...payload.scope }
      }
      const hostInfo = extractSessionInfo(payload)
      const rawSessionId = scopeInfo.sessionId !== undefined ? scopeInfo.sessionId : hostInfo.sessionId
      const sessionId = typeof rawSessionId === 'string' ? rawSessionId.trim() : rawSessionId
      const workspaceKey = scopeInfo.workspaceKey !== undefined
        ? normalizeWorkspaceKey(scopeInfo.workspaceKey)
        : rawWorkspaceOf(payload, hostInfo)
      let contextEpoch = scopeInfo.contextEpoch
      let epochReason = scopeInfo.epochReason
      trace.sessionId = sessionId === '' ? null : sessionId
      trace.workspaceKey = workspaceKey || null
      if (epochProvider && contextEpoch === undefined) {
        phase = 'epoch'
        const resolved = await epochProvider({ payload, sessionId, workspaceKey, actor: runtime })
        if (isPlain(resolved) && Object.prototype.hasOwnProperty.call(resolved, 'contextEpoch')) {
          contextEpoch = resolved.contextEpoch
          if (resolved.epochReason !== undefined) epochReason = resolved.epochReason
        } else if (resolved !== undefined) contextEpoch = resolved
      }
      if (contextEpoch === undefined) contextEpoch = M2_ASSEMBLER_DEFAULT_CONTEXT_EPOCH
      if (epochReason !== undefined && epochReason !== null && typeof epochReason !== 'string') throw asmError('M2_ASM_SCOPE_INVALID', 'epochReason must be a string when provided')
      const canonical = canonicalDeliveryScope({ sessionId, contextEpoch })
      trace.sessionId = canonical.sessionId
      trace.contextEpoch = canonical.contextEpoch
      trace.epochReason = typeof epochReason === 'string' ? epochReason : null

      // Protected rules are a stable prefix independent of binding/thread/revision.
      // They are evaluated and appended on every valid pre-step branch, including
      // no-binding, duplicate-revision, no-change and excluded-card branches.
      phase = 'rules'
      let preparedRules = null
      if (rulesProvider) {
        try {
          const rulesContext = Object.freeze({ payload, actor: runtime, sessionId: canonical.sessionId, contextEpoch: canonical.contextEpoch, workspaceKey, epochReason: trace.epochReason, threadId: null, revisionId: null, revisionNo: null, revisionHash: null, kind: null, view: null })
          const rawRules = normalizeProviderRules(await callProviderWithTimeout(rulesProvider, rulesContext, rulesTimeoutMs, 'rulesProvider'))
          if (closing || closed) { trace.outcome = 'closed'; trace.providers.rules = { selected: false, count: 0, available: true, skipped: 'closing' }; return decision }
          if (rawRules.length > 0) {
            const rendered = renderProtectedRules({ rules: rawRules, tokenizer })
            if (rendered.ruleRefs.length > 0 && rendered.text.length > 0) preparedRules = rendered
            addTraceWarnings(trace, rendered.warnings || [])
            trace.providers.rules = {
              selected: preparedRules !== null, available: true, count: rawRules.length, tokens: rendered.tokens,
              materialId: rendered.materialId, contentHash: rendered.contentHash, textSha256: sha256Text(rendered.text),
              schemaVersion: CARD_SCHEMA_VERSION, tokenizerId: rendered.tokenizerId, ruleCount: rendered.ruleRefs.length, warnings: Array.from(rendered.warnings || []),
            }
          } else {
            trace.providers.rules = { selected: false, available: true, count: 0, tokens: 0 }
          }
          if (!preparedRules) {
            trace.protectedRules = { state: 'none', selected: false, appended: false, ruleCount: 0 }
          }
        } catch (error) {
          const info = errorInfo(error)
          preparedRules = null
          trace.providers.rules = { selected: false, count: 0, available: false, error: info }
          trace.protectedRules = { state: 'unavailable', selected: false, appended: false, error: info }
          addTraceWarnings(trace, 'protected-rules-unavailable')
          safeAudit(auditHook, 'rules.unavailable', { error: info })
        }
      }
      if (preparedRules) {
        try {
          if (!messagesWritable(decision.messages)) throw asmError('M2_ASM_MESSAGES_READONLY', 'decision.messages is not writable for protected rules')
          const ruleText = preparedRules.text
          const ruleTextSha256 = sha256Text(ruleText)
          const ruleMessageId = uniqueMessageId(ids, decision.messages)
          const ruleRefs = Object.freeze(preparedRules.ruleRefs.map((rule) => Object.freeze({ id: rule.id, versionHash: rule.versionHash })))
          const ruleSource = Object.freeze({
            kind: PROTECTED_RULES_SOURCE_KIND, form: 'protected-rules', schemaVersion: CARD_SCHEMA_VERSION,
            slot: 'protected_rules', materialId: preparedRules.materialId, contentHash: preparedRules.contentHash,
            textSha256: ruleTextSha256, tokenizerId: preparedRules.tokenizerId, tokens: preparedRules.tokens, ruleRefs,
          })
          const ruleMessage = Object.freeze({ id: ruleMessageId, role: 'user', content: Object.freeze([Object.freeze({ type: 'text', text: ruleText })]), source: ruleSource })
          decision.messages.push(ruleMessage)
          const ruleState = {
            state: 'appended', selected: true, appended: true, schemaVersion: CARD_SCHEMA_VERSION, form: 'protected-rules',
            slot: 'protected_rules', materialId: preparedRules.materialId, contentHash: preparedRules.contentHash, textSha256: ruleTextSha256,
            tokenizerId: preparedRules.tokenizerId, tokens: preparedRules.tokens, ruleCount: ruleRefs.length, ruleRefs,
            warnings: Array.from(preparedRules.warnings || []), messageId: ruleMessageId, messageIndex: decision.messages.length - 1,
          }
          trace.providers.rules = { ...trace.providers.rules, appended: true, textSha256: ruleTextSha256, messageId: ruleMessageId }
          trace.protectedRules = Object.freeze({ ...ruleState })
        } catch (error) {
          const info = errorInfo(error)
          trace.providers.rules = { ...(trace.providers.rules || {}), appended: false, error: info }
          trace.protectedRules = { state: 'append-failed', selected: true, appended: false, materialId: preparedRules.materialId, contentHash: preparedRules.contentHash, error: info }
          addTraceWarnings(trace, 'protected-rules-unavailable')
          safeAudit(auditHook, 'rules.unavailable', { error: info })
        }
      }

      // v1.4 deterministic presence is independent of rules, binding, or similarity.
      // It is appended only when explicitly configured and never displaces rules.
      phase = 'presence'
      let preparedPresence = null
      if (alwaysPresentProvider) {
        try {
          const presenceContext = Object.freeze({ payload, actor: runtime, sessionId: canonical.sessionId, contextEpoch: canonical.contextEpoch, workspaceKey, epochReason: trace.epochReason, threadId: null, revisionId: null, revisionNo: null, revisionHash: null, kind: null, view: null })
          const rawPresence = await callProviderWithTimeout(alwaysPresentProvider, presenceContext, rulesTimeoutMs, 'alwaysPresentProvider')
          if (closing || closed) { trace.outcome = 'closed'; return decision }
          const rawMaterials = isPlain(rawPresence) && Array.isArray(rawPresence.materials) ? rawPresence.materials : (Array.isArray(rawPresence) ? rawPresence : [])
          if (rawMaterials.length > 1) throw asmError('M2_ASM_PROVIDER_INVALID', 'alwaysPresentProvider may return at most one bounded material')
          if (rawMaterials.length === 1) {
            const material = rawMaterials[0]
            if (!isPlain(material) || typeof material.text !== 'string' || material.text.trim() === '') throw asmError('M2_ASM_PROVIDER_INVALID', 'always-present material requires text')
            const counted = countMaterialTokens(tokenizer, material.text, 'always_present', 0)
            const warnings = rawPresence && isPlain(rawPresence.trace) && Array.isArray(rawPresence.trace.warnings) ? rawPresence.trace.warnings.map(String).slice(0, 16) : []
            if (counted > maxPresenceTokens) {
              trace.providers.presence = { selected: false, available: true, count: 0, candidateTokens: counted, maxPresenceTokens, reason: 'presence-token-budget-exceeded', warnings, ...(rawPresence.trace ? { traceStatus: rawPresence.trace.status ?? null } : {}) }
              trace.alwaysPresent = { state: 'budget-excluded', selected: false, appended: false, candidateTokens: counted, maxPresenceTokens, warnings }
              addTraceWarnings(trace, 'presence-token-budget-exceeded')
            } else if (counted > 0) {
              preparedPresence = { ...material, tokens: counted }
              trace.providers.presence = { selected: true, available: true, count: 1, tokens: counted, materialId: material.materialId ?? null, contentHash: material.contentHash ?? null, warnings, ...(rawPresence.trace ? { traceStatus: rawPresence.trace.status ?? null, traceWarnings: warnings } : {}) }
            } else {
              trace.providers.presence = { selected: false, available: true, count: 0, tokens: 0, reason: 'empty-token-material', warnings }
            }
          } else trace.providers.presence = { selected: false, available: true, count: 0, tokens: 0, ...(rawPresence && isPlain(rawPresence.trace) ? { traceStatus: rawPresence.trace.status ?? null } : {}) }
        } catch (error) {
          trace.providers.presence = { selected: false, count: 0, available: false, error: errorInfo(error) }
          trace.alwaysPresent = { state: 'unavailable', selected: false, appended: false, error: errorInfo(error) }
          addTraceWarnings(trace, 'always-present-unavailable')
          safeAudit(auditHook, 'presence.unavailable', { error: errorInfo(error) })
        }
      }
      if (preparedPresence) {
        try {
          if (!messagesWritable(decision.messages)) throw asmError('M2_ASM_MESSAGES_READONLY', 'decision.messages is not writable for always-present material')
          const presenceText = preparedPresence.text
          const presenceSha = sha256Text(presenceText)
          const presenceMessageId = uniqueMessageId(ids, decision.messages)
          const presenceRefs = (Array.isArray(preparedPresence.itemRefs) ? preparedPresence.itemRefs : []).map((ref) => Object.freeze({ ...ref }))
          const presenceMaterialId = preparedPresence.materialId || ('v14-presence-' + presenceSha.slice(0, 20))
          const presenceHash = preparedPresence.contentHash || presenceSha
          const presenceSource = Object.freeze({ kind: V14_PRESENCE_SOURCE_KIND, form: 'always-present', schemaVersion: CARD_SCHEMA_VERSION, slot: 'always_present', materialId: presenceMaterialId, contentHash: presenceHash, textSha256: presenceSha, tokenizerId: tokenizerIdOf(tokenizer), tokens: preparedPresence.tokens, itemRefs: presenceRefs })
          const presenceMessage = Object.freeze({ id: presenceMessageId, role: 'user', content: Object.freeze([Object.freeze({ type: 'text', text: presenceText })]), source: presenceSource })
          decision.messages.push(presenceMessage)
          trace.alwaysPresent = Object.freeze({ state: 'appended', selected: true, appended: true, schemaVersion: CARD_SCHEMA_VERSION, form: 'always-present', slot: 'always_present', materialId: presenceMaterialId, contentHash: presenceHash, textSha256: presenceSha, tokenizerId: presenceSource.tokenizerId, tokens: preparedPresence.tokens, itemRefs: presenceRefs, messageId: presenceMessageId, messageIndex: decision.messages.length - 1 })
          trace.providers.presence = { ...(trace.providers.presence || {}), appended: true, messageId: presenceMessageId, textSha256: presenceSha }
        } catch (error) {
          trace.providers.presence = { ...(trace.providers.presence || {}), appended: false, error: errorInfo(error) }
          trace.alwaysPresent = { state: 'append-failed', selected: false, appended: false, error: errorInfo(error) }
          addTraceWarnings(trace, 'always-present-append-failed')
          safeAudit(auditHook, 'presence.append-failed', { error: errorInfo(error) })
        }
      }

      // v1.4 verified task progress is a separate bounded data channel. Only host-observed goals/evidence feed it; failures never displace rules, pinned memories or the card.
      phase = 'task-continuity'
      let preparedTask = null
      if (taskContinuityProvider) {
        try {
          const taskContext = Object.freeze({ payload, actor: runtime, sessionId: canonical.sessionId, contextEpoch: canonical.contextEpoch, workspaceKey, epochReason: trace.epochReason, threadId: null, revisionId: null, revisionNo: null, revisionHash: null, kind: null, view: null })
          const rawTask = await callProviderWithTimeout(taskContinuityProvider, taskContext, rulesTimeoutMs, 'taskContinuityProvider')
          if (closing || closed) { trace.outcome = 'closed'; return decision }
          const rawTaskMaterials = isPlain(rawTask) && Array.isArray(rawTask.materials) ? rawTask.materials : (Array.isArray(rawTask) ? rawTask : [])
          if (rawTaskMaterials.length > 1) throw asmError('M2_ASM_PROVIDER_INVALID', 'taskContinuityProvider may return at most one bounded material')
          if (rawTaskMaterials.length === 1) {
            const material = rawTaskMaterials[0]
            if (!isPlain(material) || typeof material.text !== 'string' || material.text.trim() === '') throw asmError('M2_ASM_PROVIDER_INVALID', 'task-continuity material requires text')
            const counted = countMaterialTokens(tokenizer, material.text, 'task_continuity', 0)
            const warnings = rawTask && isPlain(rawTask.trace) && Array.isArray(rawTask.trace.warnings) ? rawTask.trace.warnings.map(String).slice(0, 16) : []
            if (counted > maxTaskTokens) {
              trace.providers.taskContinuity = { selected: false, available: true, count: 0, candidateTokens: counted, maxTaskTokens, reason: 'task-continuity-token-budget-exceeded', warnings, ...(rawTask.trace ? { traceStatus: rawTask.trace.status ?? null } : {}) }
              trace.taskContinuity = { state: 'budget-excluded', selected: false, appended: false, candidateTokens: counted, maxTaskTokens, warnings }
              addTraceWarnings(trace, 'task-continuity-token-budget-exceeded')
            } else if (counted > 0) {
              preparedTask = { ...material, tokens: counted }
              trace.providers.taskContinuity = { selected: true, available: true, count: 1, tokens: counted, materialId: material.materialId ?? null, contentHash: material.contentHash ?? null, warnings, ...(rawTask.trace ? { traceStatus: rawTask.trace.status ?? null, traceWarnings: warnings } : {}) }
            } else {
              trace.providers.taskContinuity = { selected: false, available: true, count: 0, tokens: 0, reason: 'empty-token-material', warnings }
            }
          } else trace.providers.taskContinuity = { selected: false, available: true, count: 0, tokens: 0, ...(rawTask && isPlain(rawTask.trace) ? { traceStatus: rawTask.trace.status ?? null } : {}) }
        } catch (error) {
          trace.providers.taskContinuity = { selected: false, count: 0, available: false, error: errorInfo(error) }
          trace.taskContinuity = { state: 'unavailable', selected: false, appended: false, error: errorInfo(error) }
          addTraceWarnings(trace, 'task-continuity-unavailable')
          safeAudit(auditHook, 'task-continuity.unavailable', { error: errorInfo(error) })
        }
      }
      if (preparedTask) {
        try {
          if (!messagesWritable(decision.messages)) throw asmError('M2_ASM_MESSAGES_READONLY', 'decision.messages is not writable for task-continuity material')
          const taskText = preparedTask.text
          const taskSha = sha256Text(taskText)
          const taskMessageId = uniqueMessageId(ids, decision.messages)
          const taskRefs = (Array.isArray(preparedTask.itemRefs) ? preparedTask.itemRefs : []).map((ref) => Object.freeze({ ...ref }))
          const taskMaterialId = preparedTask.materialId || ('v14-task-' + taskSha.slice(0, 20))
          const taskHash = preparedTask.contentHash || taskSha
          const taskSource = Object.freeze({ kind: V14_TASK_CONTINUITY_SOURCE_KIND, form: 'task-continuity', schemaVersion: CARD_SCHEMA_VERSION, slot: 'task_continuity', materialId: taskMaterialId, contentHash: taskHash, textSha256: taskSha, tokenizerId: tokenizerIdOf(tokenizer), tokens: preparedTask.tokens, itemRefs: taskRefs })
          const taskMessage = Object.freeze({ id: taskMessageId, role: 'user', content: Object.freeze([Object.freeze({ type: 'text', text: taskText })]), source: taskSource })
          decision.messages.push(taskMessage)
          trace.taskContinuity = Object.freeze({ state: 'appended', selected: true, appended: true, schemaVersion: CARD_SCHEMA_VERSION, form: 'task-continuity', slot: 'task_continuity', materialId: taskMaterialId, contentHash: taskHash, textSha256: taskSha, tokenizerId: taskSource.tokenizerId, tokens: preparedTask.tokens, itemRefs: taskRefs, messageId: taskMessageId, messageIndex: decision.messages.length - 1 })
          trace.providers.taskContinuity = { ...(trace.providers.taskContinuity || {}), appended: true, messageId: taskMessageId, textSha256: taskSha }
        } catch (error) {
          trace.providers.taskContinuity = { ...(trace.providers.taskContinuity || {}), appended: false, error: errorInfo(error) }
          trace.taskContinuity = { state: 'append-failed', selected: false, appended: false, error: errorInfo(error) }
          addTraceWarnings(trace, 'task-continuity-append-failed')
          safeAudit(auditHook, 'task-continuity.append-failed', { error: errorInfo(error) })
        }
      }

      phase = 'snapshot'
      const observed = reader.withSnapshot((snapshot) => {
        const ledger = snapshot.ledger
        // v1.4 explicitly disables legacy M2 continuation cards. Presence and verified task state are independent providers appended above; never inject old working-memory constraints when this path is off.
        const evaluated = legacyContinuationCardsEnabled ? ledger.evaluateBinding({ sessionId: canonical.sessionId, workspaceKey }) : null
        const candidate = evaluated && evaluated.existingBinding ? evaluated.existingBinding : (evaluated && evaluated.binding ? evaluated.binding : null)
        const active = candidate && candidate.active !== false && candidate.status === 'active' && typeof candidate.threadId === 'string' && candidate.threadId !== '' ? candidate : null
        const baseBinding = { evaluatedAction: evaluated && evaluated.decision ? evaluated.decision.action : null, bindingId: active ? active.bindingId : null, threadId: active ? active.threadId : null }
        if (!active) return { binding: baseBinding, existingBinding: null }
        const thread = ledger.getThread(active.threadId)
        if (!thread) return { binding: baseBinding, existingBinding: active, missingThread: true }
        if (thread.status !== 'open') return { binding: baseBinding, existingBinding: active, archived: true }
        const view = ledger.getWorkView(active.threadId)
        if (!view || typeof view.revision_id !== 'string' || view.revision_id === '') return { binding: baseBinding, existingBinding: active, view, noRevision: true }
        const revision = ledger.getRevision(view.revision_id)
        if (!revision) throw asmError('M2_ASM_REVISION_MISSING', 'current view revision was not found')
        const listed = ledger.listDeliveries({ sessionId: canonical.sessionId, contextEpoch: canonical.contextEpoch, threadId: active.threadId })
        const deliveries = listed && Array.isArray(listed.items) ? listed.items : []
        const current = deliveries.find((item) => item.revisionId === view.revision_id) || null
        if (current) return { binding: baseBinding, existingBinding: active, view, revision, currentDelivery: current }
        const previousDelivery = deliveries
          .filter((item) => item.revisionId !== view.revision_id && Number.isSafeInteger(item.revisionNo) && item.revisionNo < view.revision_no)
          .sort((a, b) => (b.revisionNo - a.revisionNo) || String(b.preparedAt || '').localeCompare(String(a.preparedAt || '')) || String(b.deliveryId || '').localeCompare(String(a.deliveryId || '')))[0] || null
        let previousRevision = null
        if (previousDelivery) {
          previousRevision = ledger.getRevision(previousDelivery.revisionId)
          if (!previousRevision) throw asmError('M2_ASM_REVISION_MISSING', 'previous delivered revision was not found')
        }
        return { binding: baseBinding, existingBinding: active, view, revision, previousDelivery, previousRevision }
      })

      trace.binding = observed.binding
      if (!observed.existingBinding) { trace.outcome = 'no-binding'; return decision }
      if (observed.missingThread) { trace.outcome = 'missing-thread'; return decision }
      if (observed.archived) { trace.outcome = 'archived-thread'; return decision }
      if (observed.noRevision) { trace.outcome = 'no-revision'; return decision }
      const revision = observed.revision
      const view = observed.view
      trace.threadId = revision.threadId || view.thread_id || observed.existingBinding.threadId
      trace.revisionId = view.revision_id
      trace.revisionNo = view.revision_no
      trace.revisionHash = view.revision_hash
      if (observed.currentDelivery) {
        const d = observed.currentDelivery
        trace.kind = d.kind || null
        trace.delivery = { deliveryId: d.deliveryId, state: d.state, kind: d.kind, materialId: d.materialId, textSha256: d.textSha256, fingerprint: d.fingerprint, created: false, idempotent: true }
        trace.outcome = 'duplicate-revision'
        return decision
      }

      let kind = 'full'
      let baseRevision = null
      let baseRevisionId = null
      if (observed.previousDelivery && observed.previousRevision) {
        phase = 'classify'
        const prev = observed.previousRevision
        trace.previousRevisionId = prev.revisionId || observed.previousDelivery.revisionId
        const change = classifyChange(prev.view, view)
        trace.change = { kind: change.kind, changedFields: Array.from(change.changedFields || []), reason: change.reason || null }
        if (change.kind === 'none') { trace.outcome = 'no-change'; return decision }
        if (change.kind === 'incremental') {
          kind = 'incremental'
          baseRevisionId = prev.revisionId || observed.previousDelivery.revisionId
          baseRevision = { revisionId: baseRevisionId, revisionNo: prev.revisionNo, revisionHash: prev.revisionHash, view: prev.view }
        } else {
          kind = 'full'
        }
      } else {
        trace.change = { kind: 'full', changedFields: [], reason: 'new-scope-or-no-prior-delivery' }
      }
      trace.kind = kind

      phase = 'providers'
      const providerContext = Object.freeze({
        payload, actor: runtime, sessionId: canonical.sessionId, contextEpoch: canonical.contextEpoch,
        workspaceKey, threadId: trace.threadId, revisionId: revision.revisionId, revisionNo: revision.revisionNo,
        revisionHash: revision.revisionHash, kind, view,
      })
      // Evidence and association are optional enhancements only. A rejection,
      // timeout or malformed payload is reported and treated as no materials;
      // it never displaces already-appended rules or the rendered card.
      const optionalLists = { evidence: { raw: [], available: true }, association: { raw: [], available: true } }
      let associationTrace = null
      let associationClarificationsRaw = []
      const markOptionalUnavailable = (label, error) => {
        const info = errorInfo(error)
        optionalLists[label].raw = []
        optionalLists[label].available = false
        trace.providers[label] = { count: 0, available: false, error: info }
        addTraceWarnings(trace, label + '-unavailable')
        safeAudit(auditHook, 'provider.unavailable', { provider: label, error: info, outcome: 'ignored-optional-materials' })
      }
      if (evidenceProvider) {
        try { optionalLists.evidence.raw = normalizeProviderList(await callProviderWithTimeout(evidenceProvider, providerContext, optionalProviderTimeoutMs, 'evidenceProvider'), 'evidence') }
        catch (error) { markOptionalUnavailable('evidence', error) }
      }
      if (associationProvider) {
        try {
          const assocReturned = await callProviderWithTimeout(associationProvider, providerContext, optionalProviderTimeoutMs, 'associationProvider')
          optionalLists.association.raw = normalizeProviderList(assocReturned, 'association')
          if (isPlain(assocReturned)) {
            if (isPlain(assocReturned.trace)) associationTrace = assocReturned.trace
            if (Array.isArray(assocReturned.clarification)) associationClarificationsRaw = assocReturned.clarification
          }
        }
        catch (error) { markOptionalUnavailable('association', error) }
      }
      if (closing || closed) { trace.outcome = 'closed'; return decision }

      phase = 'render-budget'
      const card = renderContinuationCard({ view, kind, baseRevision, tokenizer })
      trace.card = { schemaVersion: card.schemaVersion, kind: card.kind, materialId: card.materialId, contentHash: card.contentHash, textSha256: card.textSha256, tokens: card.tokens, tokenizerId: card.tokenizerId, warnings: card.warnings }
      const renderedRules = preparedRules
      let evidenceMaterials = []
      let associationMaterials = []
      let clarificationMaterials = []
      if (optionalLists.evidence.available) {
        try {
          evidenceMaterials = prepareMaterials(optionalLists.evidence.raw, 'evidence', tokenizer, card.tokenizerId)
          trace.providers.evidence = { count: evidenceMaterials.length, available: true }
        } catch (error) { markOptionalUnavailable('evidence', error) }
      }
      if (optionalLists.association.available) {
        try {
          associationMaterials = prepareMaterials(optionalLists.association.raw, 'association', tokenizer, card.tokenizerId)
          trace.providers.association = { count: associationMaterials.length, available: true }
          if (associationClarificationsRaw.length > 0) {
            try { clarificationMaterials = prepareMaterials(associationClarificationsRaw, 'association-clarification', tokenizer, card.tokenizerId) }
            catch (clarifyError) {
              addTraceWarnings(trace, 'association-clarification-invalid')
              safeAudit(auditHook, 'association.clarification-invalid', { error: errorInfo(clarifyError) })
            }
          }
        } catch (error) { markOptionalUnavailable('association', error) }
      }
      addTraceWarnings(trace, card.warnings || [])
      let plan = planAssemblyMaterials({
        ...(renderedRules ? { protectedRules: renderedRules } : {}),
        continuation: card,
        evidence: evidenceMaterials,
        association: associationMaterials,
        tokenizerId: card.tokenizerId,
        ...(budgets ? { budgets } : {}),
      })
      trace.budget = budgetSummary(plan, card.tokenizerId)
      addTraceWarnings(trace, plan.warnings || [])
      // M3: optional association must also fit the residual of the new-added target
      // after protected rules + continuation card + evidence. Rules/card are never displaced.
      const effectiveBudgets = { ...M2_BUDGETS, ...(budgets || {}) }
      const associationSelected = plan.selected.filter((item) => item.slot === 'association')
      if (associationSelected.length > 0) {
        const baseNewTokens = plan.newAddedTokens - plan.bySlot.association
        const remainingTarget = Math.max(0, effectiveBudgets.newAddedTarget - baseNewTokens)
        let kept = 0
        let usedTarget = 0
        for (const item of associationSelected) {
          if (usedTarget + item.tokens > remainingTarget) break
          usedTarget += item.tokens
          kept += 1
        }
        if (kept < associationSelected.length) {
          const residualExcluded = associationSelected.length - kept
          associationMaterials = associationMaterials.slice(0, kept)
          plan = planAssemblyMaterials({
            ...(renderedRules ? { protectedRules: renderedRules } : {}),
            continuation: card,
            evidence: evidenceMaterials,
            association: associationMaterials,
            tokenizerId: card.tokenizerId,
            ...(budgets ? { budgets } : {}),
          })
          trace.budget = budgetSummary(plan, card.tokenizerId)
          trace.budget.association = { residualExcluded, remainingTarget }
          addTraceWarnings(trace, 'association-new-added-target-exceeded')
        }
      }
      // Presence is appended as its own bounded, non-card material. Keep its
      // tokens visible in the overall selected budget without pretending that
      // it is part of the continuation card's new-added budget.
      if (preparedPresence && trace.budget) {
        trace.budget = {
          ...trace.budget,
          alwaysPresentTokens: preparedPresence.tokens,
          bySlot: { ...trace.budget.bySlot, always_present: preparedPresence.tokens },
          totalSelectedTokens: trace.budget.totalSelectedTokens + preparedPresence.tokens,
          nonCardSelected: trace.budget.nonCardSelected.concat([{ slot: 'always_present', materialId: trace.alwaysPresent.materialId, tokens: preparedPresence.tokens, textSha256: trace.alwaysPresent.textSha256 }]),
        }
      }
      if (preparedTask && trace.budget) {
        trace.budget = {
          ...trace.budget,
          taskContinuityTokens: preparedTask.tokens,
          bySlot: { ...trace.budget.bySlot, task_continuity: preparedTask.tokens },
          totalSelectedTokens: trace.budget.totalSelectedTokens + preparedTask.tokens,
          nonCardSelected: trace.budget.nonCardSelected.concat([{ slot: 'task_continuity', materialId: trace.taskContinuity.materialId, tokens: preparedTask.tokens, textSha256: trace.taskContinuity.textSha256 }]),
        }
      }
      const selectedCard = plan.selected.find((item) => item.slot === 'continuation_full' || item.slot === 'continuation_incremental') || null
      if (!selectedCard) {
        const excludedCard = plan.excluded.find((item) => item.slot === 'continuation_full' || item.slot === 'continuation_incremental') || null
        trace.outcome = 'card-excluded'
        if (excludedCard) trace.budget.cardExclusion = { reason: excludedCard.reason, tokens: excludedCard.tokens }
        safeAudit(auditHook, 'card.excluded', { trace })
        return decision
      }
      if (selectedCard.textSha256 !== card.textSha256 || selectedCard.materialId !== card.materialId) {
        throw asmError('M2_ASM_BUDGET_PASSTHROUGH_MISMATCH', 'budget did not preserve the rendered card identity')
      }
      if (!messagesWritable(decision.messages)) { trace.outcome = 'invalid-decision'; return decision }
      const messageId = uniqueMessageId(ids, decision.messages)

      phase = 'reserve'
      const reserved = await runtime.m2.reserveDelivery({
        sessionId: canonical.sessionId,
        contextEpoch: canonical.contextEpoch,
        ...(trace.epochReason !== null ? { epochReason: trace.epochReason } : {}),
        revisionId: revision.revisionId,
        threadId: trace.threadId,
        kind,
        materialId: card.materialId,
        textSha256: card.textSha256,
        schemaVersion: card.schemaVersion,
      })
      if (!reserved || !reserved.delivery || typeof reserved.delivery.deliveryId !== 'string') throw asmError('M2_ASM_RESERVE_INVALID', 'reserveDelivery returned no delivery')
      const d = reserved.delivery
      trace.reserved = reserved.created === true
      trace.delivery = { deliveryId: d.deliveryId, state: d.state, kind: d.kind, materialId: d.materialId, textSha256: d.textSha256, fingerprint: d.fingerprint, created: reserved.created === true, idempotent: reserved.idempotent === true }
      if (reserved.created !== true) {
        // Another listener/process owns the effective reservation for this K.
        trace.outcome = 'duplicate-reservation'
        return decision
      }
      if (d.materialId !== card.materialId || d.textSha256 !== card.textSha256 || d.sessionId !== canonical.sessionId || d.contextEpoch !== canonical.contextEpoch || d.revisionId !== revision.revisionId || d.kind !== kind) {
        throw asmError('M2_ASM_RESERVATION_MISMATCH', 'stored reservation does not match the planned material/scope')
      }
      if (closing || closed) {
        // Prepared already exists but nothing was handed to the host; never replay. Reconciler owns outcome.
        trace.outcome = 'closed-after-reserve'
        return decision
      }

      phase = 'append'
      const source = {
        kind: CONTINUATION_SOURCE_KIND,
        form: 'continuation-card',
        schemaVersion: card.schemaVersion,
        materialId: card.materialId,
        contentHash: card.contentHash,
        textSha256: card.textSha256,
        deliveryId: d.deliveryId,
        fingerprint: d.fingerprint || null,
        threadId: trace.threadId,
        revisionId: revision.revisionId,
        revisionNo: revision.revisionNo,
        revisionHash: revision.revisionHash,
        ...(kind === 'incremental' ? { baseRevisionId: card.baseRevisionId || baseRevisionId } : {}),
        cardKind: kind,
        sessionId: canonical.sessionId,
        contextEpoch: canonical.contextEpoch,
        tokens: card.tokens,
        tokenizerId: card.tokenizerId,
        asOfSeq: view.as_of_seq === undefined ? null : view.as_of_seq,
      }
      const message = Object.freeze({
        id: messageId,
        role: 'user',
        content: Object.freeze([Object.freeze({ type: 'text', text: selectedCard.text })]),
        source: Object.freeze(source),
      })
      decision.messages.push(message)
      trace.appended = true
      trace.outcome = 'appended'
      // The successful hook return proves preparation/append-in-decision only, never host acknowledgement.
      trace.hostAcknowledged = false
      // M3: gated optional association is appended after the card as ordinary user-role
      // reference material. Failure here never removes or invalidates rules/card.
      if (associationProvider || associationTrace !== null || clarificationMaterials.length > 0) {
        try {
          const appendedAssociations = []
          for (const assoc of plan.selected.filter((item) => item.slot === 'association')) {
            const assocId = uniqueMessageId(ids, decision.messages)
            const assocSource = {
              kind: ASSOCIATION_SOURCE_KIND,
              form: 'association-memory',
              schemaVersion: 1,
              provider: typeof assoc.provider === 'string' ? assoc.provider : 'caller',
              materialId: assoc.materialId,
              textSha256: assoc.textSha256,
              tokens: assoc.tokens,
              tokenizerId: assoc.tokenizerId,
              sessionId: canonical.sessionId,
              contextEpoch: canonical.contextEpoch,
              threadId: trace.threadId,
              revisionId: revision.revisionId,
            }
            for (const key of ['itemRefs', 'queryId', 'bundleHash', 'scopeKey', 'asOfSeq', 'modelKey', 'crossScope', 'legacy']) {
              if (assoc[key] !== undefined && assoc[key] !== null) assocSource[key] = assoc[key]
            }
            const assocMessage = Object.freeze({
              id: assocId,
              role: 'user',
              content: Object.freeze([Object.freeze({ type: 'text', text: assoc.text })]),
              source: Object.freeze(assocSource),
            })
            decision.messages.push(assocMessage)
            appendedAssociations.push({ messageId: assocId, messageIndex: decision.messages.length - 1, materialId: assoc.materialId, tokens: assoc.tokens })
          }
          const appendedClarifications = []
          let clarifyTokensUsed = 0
          const clarifyResidual = Math.max(0, effectiveBudgets.newAddedTarget - plan.newAddedTokens)
          for (const cl of clarificationMaterials) {
            if (clarifyTokensUsed + cl.tokens > clarifyResidual) { addTraceWarnings(trace, 'association-clarification-deferred'); break }
            const clId = uniqueMessageId(ids, decision.messages)
            const clSource = {
              kind: CLARIFY_SOURCE_KIND,
              form: 'reference-clarification',
              schemaVersion: 1,
              provider: 'm3-reference-resolver',
              materialId: cl.materialId,
              textSha256: cl.textSha256,
              tokens: cl.tokens,
              tokenizerId: cl.tokenizerId,
              sessionId: canonical.sessionId,
              contextEpoch: canonical.contextEpoch,
              threadId: trace.threadId,
              revisionId: revision.revisionId,
              candidates: Array.isArray(cl.candidates) ? cl.candidates : [],
              scopeKey: cl.scopeKey ?? null,
              bundleHash: cl.bundleHash ?? null,
              asOfSeq: cl.asOfSeq ?? null,
            }
            decision.messages.push(Object.freeze({
              id: clId,
              role: 'user',
              content: Object.freeze([Object.freeze({ type: 'text', text: cl.text })]),
              source: Object.freeze(clSource),
            }))
            clarifyTokensUsed += cl.tokens
            appendedClarifications.push({ messageId: clId, messageIndex: decision.messages.length - 1, materialId: cl.materialId, tokens: cl.tokens })
          }
          const assocTrace = {
            ...(isPlain(trace.providers.association) ? trace.providers.association : { count: associationMaterials.length, available: true }),
            appended: appendedAssociations.length > 0,
            messages: appendedAssociations,
            messageId: appendedAssociations.length > 0 ? appendedAssociations[0].messageId : null,
            messageIndex: appendedAssociations.length > 0 ? appendedAssociations[0].messageIndex : -1,
          }
          if (appendedClarifications.length > 0) assocTrace.clarification = { appended: true, messages: appendedClarifications, messageId: appendedClarifications[0].messageId, messageIndex: appendedClarifications[0].messageIndex }
          if (associationTrace !== null) assocTrace.providerTrace = associationTrace
          trace.providers.association = assocTrace
          if (appendedAssociations.length > 0) safeAudit(auditHook, 'association.appended', { threadId: trace.threadId, revisionId: revision.revisionId, messages: appendedAssociations })
        } catch (assocError) {
          const info = errorInfo(assocError)
          trace.providers.association = { ...(isPlain(trace.providers.association) ? trace.providers.association : { count: 0, available: true }), appended: false, messages: [], messageId: null, messageIndex: -1, error: info }
          if (associationTrace !== null) trace.providers.association.providerTrace = associationTrace
          addTraceWarnings(trace, 'association-append-failed')
          safeAudit(auditHook, 'association.append-failed', { error: info })
        }
      }
      safeAudit(auditHook, 'card.reserved-appended', { trace })
      return decision
    } catch (error) {
      const info = errorInfo(error)
      trace.error = info
      trace.outcome = phase + '-error'
      trace.hostAcknowledged = false
      safeAudit(auditHook, 'assembly.failed', { phase, error: info, trace })
      return decision
    } finally {
      if (trace.assembledAt === null) trace.assembledAt = timestampOf(clock)
      if (trace.outcome === 'processing') trace.outcome = 'unchanged'
      rememberTrace(decision, trace)
    }
  }

  const listener = async (...args) => {
    const next = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null
    if (next === null) return undefined
    const payload = isRecordLike(args[0]) ? args[0] : {}
    if (closing || closed) return await next()
    let task
    task = (async () => {
      const decision = await next()
      if (closing || closed) return decision
      return await processDecision(decision, payload)
    })()
    inflight.add(task)
    try { return await task } finally { inflight.delete(task) }
  }

  // Lifecycle observation is intentionally passive: no official ack is inferred here.
  const lifecycleListener = () => undefined

  function register(target) {
    if (closed || closing || !target || typeof target.on !== 'function') return () => {}
    let offStep = null
    let offLife = null
    let on = true
    try { offStep = target.on('agent/pre-step', listener) } catch (error) {
      safeAudit(auditHook, 'register.failed', { event: 'agent/pre-step', error: errorInfo(error) })
      return () => {}
    }
    try { offLife = target.on('session/event', lifecycleListener) } catch (error) {
      safeAudit(auditHook, 'register.failed', { event: 'session/event', error: errorInfo(error) })
    }
    const off = () => {
      if (!on) return
      on = false
      registered.delete(off)
      try { if (typeof offStep === 'function') offStep() } catch { /* best effort unsubscribe */ }
      try { if (typeof offLife === 'function') offLife() } catch { /* best effort unsubscribe */ }
    }
    registered.add(off)
    return off
  }

  function close() {
    if (closePromise) return closePromise
    closing = true
    closePromise = (async () => {
      for (const off of Array.from(registered)) { try { off() } catch { /* ignore */ } }
      registered.clear()
      await Promise.allSettled(Array.from(inflight))
      try { reader.close() } catch (error) { safeAudit(auditHook, 'close.reader-failed', { error: errorInfo(error) }) }
      if (ownsRuntime && runtime && typeof runtime.close === 'function') {
        try { await runtime.close() } catch (error) { safeAudit(auditHook, 'close.runtime-failed', { error: errorInfo(error) }) }
      }
      closed = true
      safeAudit(auditHook, 'closed', { ownedRuntime: ownsRuntime })
    })()
    return closePromise
  }

  const handle = {
    enabled: true,
    initError: null,
    version: M2_ASSEMBLER_VERSION,
    listener,
    lifecycleListener,
    register,
    close,
    getRuntime() { return runtime },
    get runtime() { return runtime },
    get ownsRuntime() { return ownsRuntime },
    get closed() { return closed },
  }
  return Object.freeze(handle)
}

export default { createContinuityAssembler, getContinuityAssemblyTrace, CONTINUITY_TRACE_SYMBOL, M2_ASSEMBLER_VERSION, M2_ASSEMBLER_DEFAULT_CONTEXT_EPOCH }
