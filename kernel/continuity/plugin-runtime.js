/**
 * Plugin runtime glue for v1.3 M2 continuity: one M2 actor/read path, journal,
 * host bridge and the sole pre-step assembler. No legacy passive hook is
 * spawned here, and semantic work is scheduled off the synchronous pre-step.
 */
import { openMeterRuntime } from '../persistence/meter-runtime.js'
import { createContinuityJournal, createContinuityObserveHook, extractPreStepObservation } from './ingest.js'
import { normalizeWorkspaceKey } from './bind.js'
import { createContinuityAssembler } from './assembler.js'
import { createHostBridge } from './host-bridge.js'
import { createSemanticProvider } from './semantic-provider.js'
import { observeToolResult, FACT_ADAPTER_SUPPORTED_TOOLS } from './fact-adapter.js'
import { createRealTokenizer, TOKENIZER_ID } from './tokenizer.js'
import { createMeterObserver, REAL_TOKENIZER_REGISTRATION } from './meter-observer.js'

function auditSafe(audit, line) { try { if (typeof audit === 'function') audit(line) } catch { /* observer containment */ } }
function short(value, limit = 600) { try { const text = typeof value === 'string' ? value : JSON.stringify(value); return text.length > limit ? text.slice(0, limit) + '…' : text } catch { return String(value).slice(0, limit) } }

/**
 * @param {{dataDir:string,ctx:object,audit?:(line:string)=>void,isAgentLoopRequest?:Function,
 *   candidateProvider?:Function,hostChat?:Function,semanticOptions?:object,assemblerOptions?:object,
 *   runtimeOptions?:object,actorId?:string}} options
 */
export async function createContinuityPluginRuntime(options = {}) {
  const { dataDir, ctx, audit } = options
  if (typeof dataDir !== 'string' || dataDir.trim() === '') throw new Error('continuity runtime requires dataDir')
  if (!ctx || typeof ctx !== 'object') throw new Error('continuity runtime requires host ctx')
  let runtime = null; let journal = null; let assembler = null; let bridge = null; let provider = null; let meterObserver = null; let realTokenizer = null
  // closed: no longer accepts new work after close() begins. shut: underlying resources are being/have been released.
  // Keeping them separate lets close() drain tool-fact and semantic queue work before journal/actor shutdown.
  let closed = false; let shut = false; let closingPromise = null; let flushing = false; let flushScheduled = false; let idleWaiters = []
  const pendingTools = new Set()
  const activeUnsubscribers = new Set()
  let lastSemanticMetadata = null
  // Trusted pre-step scope cache for official tools/result observations whose exec lacks the session cwd. Never derived from tool text/args.
  const sessionScopes = new Map()
  function wakeIdle() { const waiters = idleWaiters; idleWaiters = []; for (const resolve of waiters) resolve() }
  async function runFlush() {
    if (shut || flushing || typeof provider !== 'function') return
    flushing = true
    try {
      for (let round = 0; round < 8 && !shut; round++) {
        const result = await journal.flush()
        const remaining = result && Array.isArray(result.remaining) ? result.remaining.length : 0
        if (remaining === 0) break
      }
    } catch (error) { auditSafe(audit, `continuity: semantic flush failed: ${short(error && (error.code || error.message) || error)}`) }
    finally { flushing = false; wakeIdle(); if (!closed && !shut && typeof journal.pendingThreadIds === 'function' && journal.pendingThreadIds().length > 0) scheduleFlush() }
  }
  function scheduleFlush() {
    // During close(), closed is true but shut is false: explicitly scheduled draining is still allowed.
    if (shut || flushing || flushScheduled || typeof provider !== 'function') return
    flushScheduled = true
    setImmediate(() => { flushScheduled = false; if (!shut) void runFlush() })
  }
  try {
    runtime = await openMeterRuntime(Object.freeze({ ...(options.runtimeOptions || {}), dataDir, actor: 'dsh-engram', actorId: options.actorId || 'dsh-engram:continuity' }))
    await runtime.meter.registerTokenizer(REAL_TOKENIZER_REGISTRATION)
    realTokenizer = createRealTokenizer()
    const tokenizerFunction = (text) => realTokenizer.countTokens(text)
    Object.defineProperty(tokenizerFunction, 'tokenizerId', { value: TOKENIZER_ID, enumerable: true })
    Object.defineProperty(tokenizerFunction, 'assetSha256', { value: REAL_TOKENIZER_REGISTRATION.assetSha256, enumerable: true })
    meterObserver = createMeterObserver({ actor: runtime, tokenizer: realTokenizer, isAgentLoopRequest: options.isAgentLoopRequest, audit: (line) => auditSafe(audit, line) })
    if (typeof options.candidateProvider === 'function') provider = options.candidateProvider
    else {
      provider = createSemanticProvider({ ctx, ...(options.hostChat ? { hostChat: options.hostChat } : {}), ...(options.semanticOptions || {}), onMetadata: (meta) => {
        lastSemanticMetadata = meta
        auditSafe(audit, `continuity: semantic ${short(meta && meta.status)} ${short(meta && meta.errorCode || '')} ms=${short(meta && meta.latencyMs)} scope=${short(meta && meta.usageScope)} provider=${short(meta && meta.provider || '')} model=${short(meta && meta.model || '')} invocation=${short(meta && meta.invocationId || '')} usage=${short(JSON.stringify(meta && meta.usage || null), 300)} inputEvents=${short(meta && meta.inputEventCount)} inputEvidence=${short(meta && meta.inputEvidenceCount)} reason=${short(meta && meta.decisionReason || '')}`)
        try { meterObserver.recordSemanticMetadata(meta) } catch (error) { auditSafe(audit, `continuity: semantic meter failed: ${short(error && error.message || error)}`) }
      } })
    }
    journal = createContinuityJournal({ actor: runtime, dataDir, ...(provider ? { candidateProvider: provider } : {}), ownsActor: false, ...(options.journalOptions || {}) })
    const observe = createContinuityObserveHook(journal)
    const observeWithScope = async (payload, context) => {
      let result
      try { result = await observe(payload, context) } catch (error) {
        try {
          const a = payload && typeof payload === 'object' ? payload.agent : null
          const s = a && typeof a === 'object' ? a.session : null
          auditSafe(audit, `continuity: pre-step observe diagnostic ${short({payloadKeys:payload&&typeof payload==='object'?Object.keys(payload):[],agentType:typeof a,agentKeys:a&&typeof a==='object'?Object.keys(a):[],agentProto:a&&typeof a==='object'?Object.getPrototypeOf(a)?.constructor?.name:null,agentId:a&&typeof a==='object'?typeof a.id:null,sessionKeys:s&&typeof s==='object'?Object.keys(s):[],sessionId:s&&typeof s==='object'?typeof s.id:null,headerCwd:s&&s.header?typeof s.header.cwd:null},1200)}`)
        } catch { /* diagnostic only */ }
        throw error
      }
      try {
        const scope = extractPreStepObservation(payload, context)
        if (scope.sessionId && scope.workspaceKey) {
          sessionScopes.delete(scope.sessionId); sessionScopes.set(scope.sessionId, scope.workspaceKey)
          if (sessionScopes.size > 2048) sessionScopes.delete(sessionScopes.keys().next().value)
        }
      } catch { /* cache is only a fallback; host cwd on the tool event remains authoritative */ }
      scheduleFlush(); return result
    }
    bridge = createHostBridge({ ctx, runtime, dataDir, ...(typeof options.isAgentLoopRequest === 'function' ? { isAgentLoopRequest: options.isAgentLoopRequest } : {}), ...(options.now ? { now: options.now } : {}), audit: (record) => auditSafe(audit, `continuity: host ${short(record, 800)}`) })
    assembler = await createContinuityAssembler({
      ...(options.assemblerOptions || {}), dataDir, actor: runtime, epochProvider: bridge.epochProvider, observe: observeWithScope, tokenizer: tokenizerFunction,
      audit: (line) => auditSafe(audit, `continuity: assembler ${short(line, 4000)}`),
    })
    if (!assembler || assembler.enabled !== true) throw new Error('continuity assembler did not become enabled')
  } catch (error) {
    const failure = error && (error.message || String(error)) || String(error)
    try { if (assembler && typeof assembler.close === 'function') await assembler.close() } catch {}
    try { if (bridge && typeof bridge.close === 'function') await bridge.close() } catch {}
    try { if (meterObserver && typeof meterObserver.close === 'function') await meterObserver.close() } catch {}
    try { if (journal && typeof journal.close === 'function') await journal.close({ closeActor: false }) } catch {}
    try { if (runtime && typeof runtime.close === 'function') await runtime.close() } catch {}
    closed = true
    auditSafe(audit, `continuity: init failed closed: ${short(failure, 1200)}`)
    const initError = { code: error && error.code || error && error.name || 'CONTINUITY_INIT_ERROR', message: failure }
    return Object.freeze({ enabled: false, initError, getRuntime: () => null, getJournal: () => null, getAssembler: () => null, getBridge: () => null, getMeterObserver: () => null, getRealTokenizer: () => null, register: () => () => {}, close: async () => {}, whenIdle: async () => {} })
  }

  function onToolResult(exec, result) {
    if (closed) return
    // The host emits this as an observation, not an awaited lifecycle step. Never throw into the tool pipeline.
    const task = (async () => {
      try {
        const sessionId = exec && exec.agent && typeof exec.agent.id === 'string' ? exec.agent.id : ''
        const agent = exec && exec.agent && typeof exec.agent === 'object' ? exec.agent : null
        const header = agent && agent.session && agent.session.header
        const rawCwd = header && typeof header.cwd === 'string' ? header.cwd : ''
        const workspaceKey = (rawCwd ? normalizeWorkspaceKey(rawCwd) : '') || sessionScopes.get(sessionId) || ''
        const observation = await observeToolResult(journal, exec, result, workspaceKey ? { workspaceKey } : {})
        if (observation && observation.ok === true) {
          auditSafe(audit, `continuity: tool fact verified kind=${short(observation.event && observation.event.kind)} session=${short(observation.host && observation.host.sessionId)} idempotent=${observation.idempotent === true}`)
          scheduleFlush()
        } else if (observation && observation.host && FACT_ADAPTER_SUPPORTED_TOOLS.includes(observation.host.tool)) {
          auditSafe(audit, `continuity: tool fact ignored reason=${short(observation.reason)} tool=${short(observation.host.tool)}`)
        }
      } catch (error) {
        auditSafe(audit, `continuity: tool fact failed closed: ${short(error && (error.code || error.message) || error)}`)
      }
    })()
    pendingTools.add(task)
    void task.then(() => { pendingTools.delete(task); wakeIdle() }, () => { pendingTools.delete(task); wakeIdle() })
  }

  function register(target) {
    if (closed || !target || typeof target.on !== 'function') return () => {}
    const disposers = []
    // The assembler is the sole pre-step owner. Intercept only its registered
    // agent/pre-step listener so receipts are issued for exactly the messages it
    // actually appended; all host messages before that boundary stay untouched.
    const receiptTarget = {
      on(eventName, listener) {
        if (eventName !== 'agent/pre-step' || typeof listener !== 'function') return target.on(eventName, listener)
        return target.on(eventName, function meterAwarePreStep(...args) {
          const next = args.length > 0 && typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null
          let originalLength = null
          let wrappedNext = next
          if (next) {
            wrappedNext = async (...nextArgs) => {
              const decision = await next(...nextArgs)
              if (decision && Array.isArray(decision.messages)) originalLength = decision.messages.length
              return decision
            }
            args[args.length - 1] = wrappedNext
          }
          // The assembler's returned promise is awaited by Cordis; its wrapper
          // records receipts before resolving the decision to the host.
          const pending = listener.apply(this, args)
          return Promise.resolve(pending).then(async (decision) => {
            if (!meterObserver || originalLength === null || !decision || !Array.isArray(decision.messages) || decision.messages.length <= originalLength) return decision
            try {
              await meterObserver.recordInjectedMessages(decision, originalLength)
            } catch (error) {
              auditSafe(audit, `continuity: meter receipt stage failed: ${short(error && (error.code || error.message) || error)}`)
            }
            return decision
          })
        })
      },
    }
    const offA = assembler.register(receiptTarget)
    if (typeof offA === 'function') disposers.push(offA)
    try { const offB = bridge.attach(target); if (typeof offB === 'function') disposers.push(offB) } catch (error) { auditSafe(audit, `continuity: host bridge attach failed: ${short(error && error.message || error)}`) }
    try { const offMeter = meterObserver.attach(target); if (typeof offMeter === 'function') disposers.push(offMeter) } catch (error) { auditSafe(audit, `continuity: meter observer attach failed: ${short(error && error.message || error)}`) }
    try {
      const offTools = target.on('tools/result', onToolResult)
      if (typeof offTools === 'function') disposers.push(offTools)
    } catch (error) { auditSafe(audit, `continuity: tools/result attach failed: ${short(error && error.message || error)}`) }
    let on = true
    const off = () => { if (!on) return; on = false; activeUnsubscribers.delete(off); for (const dispose of disposers.reverse()) { try { dispose() } catch { /* best effort */ } } }
    activeUnsubscribers.add(off)
    return off
  }

  async function whenIdle() {
    // Recheck local work after bridge.whenIdle(): an already queued tools/result microtask may have
    // started while awaiting the bridge, and its semantic flush may still be scheduled/running.
    while (!closed) {
      if (bridge && typeof bridge.whenIdle === 'function') await bridge.whenIdle()
      if (meterObserver && typeof meterObserver.whenIdle === 'function') await meterObserver.whenIdle()
      if (closed) return
      if (flushScheduled || flushing || pendingTools.size > 0) {
        await new Promise((resolve) => { idleWaiters.push(() => resolve()) })
        continue
      }
      return
    }
  }

  function close() {
    if (closingPromise) return closingPromise
    closed = true
    // Direct API callers may not have retained/invoked the disposer returned by register().
    // Unsubscribe all still-active registrations before draining; off() remains idempotent.
    for (const off of [...activeUnsubscribers]) { try { off() } catch { /* best effort */ } }
    wakeIdle()
    closingPromise = (async () => {
      await Promise.allSettled([...pendingTools])
      if (meterObserver && typeof meterObserver.whenIdle === 'function') await meterObserver.whenIdle()
      // Tool facts may enqueue semantic thread work after close began. Drain it before journal.close(),
      // which would clear its in-memory queue. No new automatic retries are scheduled once closed;
      // each round here explicitly triggers at most one flush and waits for its completion.
      if (typeof provider === 'function' && journal && typeof journal.pendingThreadIds === 'function') {
        for (let round = 0; round < 8 && !shut; round++) {
          const pending = journal.pendingThreadIds().length
          if (pending === 0 && !flushing && !flushScheduled) break
          if (!flushing && !flushScheduled) scheduleFlush()
          await new Promise((resolve) => { idleWaiters.push(() => resolve()) })
        }
        if (journal.pendingThreadIds().length > 0) auditSafe(audit, `continuity: close left semantic work pending=${short(journal.pendingThreadIds().join(','))}`)
      }
      // Semantic onMetadata callbacks above may schedule a metering task. Drain
      // both before closing the actor; listeners are already unsubscribed.
      if (meterObserver && typeof meterObserver.whenIdle === 'function') await meterObserver.whenIdle()
      if (meterObserver && typeof meterObserver.close === 'function') await meterObserver.close()
      shut = true; wakeIdle()
      try { await bridge.close() } catch (error) { auditSafe(audit, `continuity: bridge close: ${short(error && error.message || error)}`) }
      try { await assembler.close() } catch (error) { auditSafe(audit, `continuity: assembler close: ${short(error && error.message || error)}`) }
      try { await journal.close({ closeActor: false }) } catch (error) { auditSafe(audit, `continuity: journal close: ${short(error && error.message || error)}`) }
      try { await runtime.close() } catch (error) { auditSafe(audit, `continuity: runtime close: ${short(error && error.message || error)}`) }
    })()
    return closingPromise
  }

  return Object.freeze({ enabled: true, initError: null, semanticProviderAvailable: typeof provider === 'function', register, close, whenIdle, getRuntime: () => runtime, getJournal: () => journal, getAssembler: () => assembler, getBridge: () => bridge, getMeterObserver: () => meterObserver, getRealTokenizer: () => realTokenizer, getSemanticProvider: () => provider, getLastSemanticMetadata: () => lastSemanticMetadata, get closed() { return closed } })
}

export default createContinuityPluginRuntime
