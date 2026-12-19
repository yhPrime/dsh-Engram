/**
 * Plugin runtime glue for v1.3 M2 continuity: one M2 actor/read path, journal,
 * host bridge and the sole pre-step assembler. No legacy passive hook is
 * spawned here, and semantic work is scheduled off the synchronous pre-step.
 */
import { openEngramRuntime } from '../persistence/engram-runtime.js'
import { createContinuityJournal, createContinuityObserveHook, extractPreStepObservation } from './ingest.js'
import { normalizeWorkspaceKey } from './bind.js'
import { createContinuityAssembler } from './assembler.js'
import { createHostBridge } from './host-bridge.js'
import { createSemanticProvider } from './semantic-provider.js'
import { observeToolResult, FACT_ADAPTER_SUPPORTED_TOOLS } from './fact-adapter.js'
import { createRealTokenizer, TOKENIZER_ID } from './tokenizer.js'
import { createMeterObserver, REAL_TOKENIZER_REGISTRATION } from './meter-observer.js'
import { createProtectedRulesProvider } from './rules-provider.js'
import { createM3AssociationProvider } from './association-provider.js'
import { createStorageRetrievalReader } from './storage-retrieval-reader.js'
import { createRuleReviewProvider } from '../rules/rule-review-provider.js'
import { createRuleService } from '../rules/rule-service.js'
import { createPolishProvider } from './polish-provider.js'
import { createNominationService } from '../m4/nominate-service.js'
import { createLifecycleGovernor } from '../m4/lifecycle-governor.js'
import { createArtifactIndexer } from './artifact-indexer.js'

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
  let rulesProvider = null; let associationProvider = null; let associationHandle = null; let ruleReviewer = null; let ruleService = null; let polisher = null; let nominationService = null
  let lifecycleGovernor = null
  let artifactIndexer = null
  let pendingUsageAppends = new Set()
  let pendingLifecycleRuns = new Set()
  const artifactIndexQueue = new Set()
  let artifactBackfillNeeded = false
  let artifactIndexDrain = null
  // closed: no longer accepts new work after close() begins. shut: underlying resources are being/have been released.
  // Keeping them separate lets close() drain tool-fact and semantic queue work before journal/actor shutdown.
  let closed = false; let shut = false; let closingPromise = null; let flushing = false; let flushScheduled = false; let idleWaiters = []
  const pendingTools = new Set()
  const activeUnsubscribers = new Set()
  let lastSemanticMetadata = null
  // Trusted pre-step scope cache for official tools/result observations whose exec lacks the session cwd. Never derived from tool text/args.
  const sessionScopes = new Map()
  function wakeIdle() { const waiters = idleWaiters; idleWaiters = []; for (const resolve of waiters) resolve() }
  function auditArtifactReport(report) {
    if (!report) return
    const c = report.counts || {}
    auditSafe(audit, `continuity: artifact-index status=${short(report.status || report.ok)} threads=${short(c.threadsSucceeded)} items=${short(c.itemsCreated)}/${short(c.itemsUpdated)} links=${short(c.linksCreated)} unsupported=${short((report.unsupported || []).length)} failures=${short((report.failures || []).length)}`)
  }
  function drainArtifactIndex() {
    if (artifactIndexDrain || shut || !artifactIndexer) return
    artifactIndexDrain = (async () => {
      try {
        if (artifactBackfillNeeded && !shut) {
          for (let page = 0; page < 1000 && artifactBackfillNeeded && !shut; page++) {
            const report = await artifactIndexer.backfill({ limit: 50, continueOnError: true })
            auditArtifactReport(report)
            if (report && report.done === true) artifactBackfillNeeded = false
            else if (!report || report.ok !== true) break
          }
        }
        while (artifactIndexQueue.size > 0 && !shut) {
          const threadId = artifactIndexQueue.values().next().value
          artifactIndexQueue.delete(threadId)
          try { auditArtifactReport(await artifactIndexer.indexThread(threadId)) } catch (indexError) { auditSafe(audit, `continuity: artifact-index thread failed: ${short(indexError && (indexError.code || indexError.message) || indexError)}`) }
        }
      } catch (error) { auditSafe(audit, `continuity: artifact-index drain failed: ${short(error && (error.code || error.message) || error)}`) }
      finally { artifactIndexDrain = null; wakeIdle() }
    })()
  }
  function scheduleArtifactIndex(threadId) {
    if (shut || !artifactIndexer || typeof threadId !== 'string' || threadId.length === 0) return
    artifactIndexQueue.add(threadId); drainArtifactIndex()
  }
  function scheduleArtifactBackfill() {
    if (shut || !artifactIndexer) return
    artifactBackfillNeeded = true; drainArtifactIndex()
  }
  async function runFlush() {
    if (shut || flushing || typeof provider !== 'function') return
    flushing = true
    try {
      for (let round = 0; round < 8 && !shut; round++) {
        const result = await journal.flush()
        if (result && Array.isArray(result.results)) for (const item of result.results) if (item && (item.status === 'committed' || item.status === 'already-committed')) scheduleArtifactIndex(item.threadId)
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
    // One dedicated writer for M2/M3/M4 and the meter ledger; v1→v5 additive migrations are applied in order by the trusted unified runtime.
    runtime = await openEngramRuntime(Object.freeze({ ...(options.runtimeOptions || {}), dataDir, actor: 'dsh-engram', actorId: options.actorId || 'dsh-engram:continuity' }))
    await runtime.meter.registerTokenizer(REAL_TOKENIZER_REGISTRATION)
    realTokenizer = createRealTokenizer()
    const tokenizerFunction = (text) => realTokenizer.countTokens(text)
    Object.defineProperty(tokenizerFunction, 'tokenizerId', { value: TOKENIZER_ID, enumerable: true })
    Object.defineProperty(tokenizerFunction, 'assetSha256', { value: REAL_TOKENIZER_REGISTRATION.assetSha256, enumerable: true })
    meterObserver = createMeterObserver({ actor: runtime, tokenizer: realTokenizer, isAgentLoopRequest: options.isAgentLoopRequest, audit: (line) => auditSafe(audit, line) })
    // M4: append-only rule review uses an independent read-only model call whose validated result is persisted by rule-service; only explicit user review/confirmation transitions can activate a rule.
    ruleReviewer = createRuleReviewProvider({ ...(options.ruleReviewOptions || {}), ctx, onMetadata: (meta) => { auditSafe(audit, `continuity: rule review ${short(meta && meta.status || 'unknown')} ${short(meta && meta.errorCode || '')} invocation=${short(meta && meta.invocationId || '')} latencyMs=${short(meta && meta.latencyMs || '')}`); try { if (ruleService && meta && meta.usage) { const task = runtime.m4.usage.append({ scope: 'rule_review', provider: String((meta && meta.provider) || ''), model: String((meta && meta.model) || ''), startedAt: String(meta.startedAt || new Date().toISOString()), finishedAt: String(meta.finishedAt || new Date().toISOString()), latencyMs: Number(meta.latencyMs) || 0, status: meta.status === 'ok' ? 'ok' : (meta.errorCode === 'RULE_REVIEW_TIMEOUT' ? 'timeout' : (meta.errorCode === 'RULE_REVIEW_ABORTED' ? 'cancelled' : 'error')), errorCode: meta.errorCode || undefined, inputTokens: meta.usage.inputTokens ?? undefined, outputTokens: meta.usage.outputTokens ?? undefined, totalTokens: meta.usage.totalTokens ?? undefined, ruleId: meta.ruleId || undefined, reviewId: meta.reviewId || undefined }).catch((error) => { auditSafe(audit, `continuity: rule review usage append failed: ${short(error && (error.code || error.message) || error)}`) }).finally(() => { pendingUsageAppends.delete(task) }); pendingUsageAppends.add(task) } } catch { /* usage telemetry never blocks review */ } } })
    ruleService = createRuleService({ runtime, reviewer: ruleReviewer, ...(options.ruleServiceOptions || {}) })
    rulesProvider = createProtectedRulesProvider({ dataDir, onError: (error) => auditSafe(audit, `continuity: protected rules read failed: ${short(error && (error.code || error.message) || error)}`) })
    const m3Reader = createStorageRetrievalReader({ dataDir })
    associationHandle = createM3AssociationProvider({ dataDir, reader: m3Reader, tokenize: tokenizerFunction, tokenizerId: TOKENIZER_ID, ...(options.associationOptions || {}) })
    associationProvider = associationHandle.provider
    const defaultPolishRoute = async (sessionId) => { try { if (typeof options.getSessionRoute === 'function' && sessionId) { const selected = await options.getSessionRoute(sessionId); if (selected && selected.provider && selected.model) return { provider: selected.provider, model: selected.model } } } catch { /* fall through to host default route */ } return undefined }
    const polishFn = createPolishProvider({ ...(options.polishOptions || {}), ctx, getRoute: defaultPolishRoute })
    polisher = Object.freeze({ optimize: polishFn, getLastRunMetadata: () => typeof polishFn.getLastRunMetadata === 'function' ? polishFn.getLastRunMetadata() : null })
    nominationService = createNominationService({ getM4: () => runtime ? runtime.m4 : null, ...(options.nominationOptions || {}) })
    lifecycleGovernor = createLifecycleGovernor({ ...(options.lifecycleOptions || {}), runtime, ...(typeof options.getLifecycleConfig === 'function' ? { getConfig: options.getLifecycleConfig } : {}) })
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
      ...((options.assemblerOptions && Object.prototype.hasOwnProperty.call(options.assemblerOptions, 'rulesProvider')) ? {} : { rulesProvider }),
      ...((options.assemblerOptions && Object.prototype.hasOwnProperty.call(options.assemblerOptions, 'associationProvider')) ? {} : { associationProvider }),
      audit: (line) => auditSafe(audit, `continuity: assembler ${short(line, 4000)}`),
    })
    if (!assembler || assembler.enabled !== true) throw new Error('continuity assembler did not become enabled')
    // Follow-up projection of already-persisted verified facts; never runs in pre-step and never promotes claimed data.
    artifactIndexer = createArtifactIndexer({ runtime, dataDir, ...(options.artifactIndexerOptions || {}) })
  } catch (error) {
    const failure = error && (error.message || String(error)) || String(error)
    try { if (assembler && typeof assembler.close === 'function') await assembler.close() } catch {}
    try { if (bridge && typeof bridge.close === 'function') await bridge.close() } catch {}
    try { if (meterObserver && typeof meterObserver.close === 'function') await meterObserver.close() } catch {}
    try { if (associationHandle && typeof associationHandle.close === 'function') await associationHandle.close() } catch {}
    try { if (rulesProvider && typeof rulesProvider.close === 'function') rulesProvider.close() } catch {}
    try { if (journal && typeof journal.close === 'function') await journal.close({ closeActor: false }) } catch {}
    try { if (runtime && typeof runtime.close === 'function') await runtime.close() } catch {}
    closed = true
    auditSafe(audit, `continuity: init failed closed: ${short(failure, 1200)}`)
    const initError = { code: error && error.code || error && error.name || 'CONTINUITY_INIT_ERROR', message: failure }
    return Object.freeze({ enabled: false, initError, getRuntime: () => null, getJournal: () => null, getAssembler: () => null, getBridge: () => null, getMeterObserver: () => null, getRealTokenizer: () => null, register: () => () => {}, close: async () => {}, whenIdle: async () => {}, getRuleService: () => null, getRuleReviewer: () => null, getRulesProvider: () => null, getAssociationProvider: () => null, getPolisher: () => null, getNominationService: () => null, getM4Dependencies: () => null })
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
          scheduleArtifactIndex(observation.threadId)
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
    // Governance is a post-turn, single-flight maintenance task, never in pre-step.
    // runOnce reads live settings itself; off is a no-op, shadow only records a report.
    try {
      const offGovernance = target.on('agent/turn-stopping', () => {
        if (closed || !lifecycleGovernor) return
        const task = (async () => { await new Promise((resolve) => setImmediate(resolve)); if (shut) return; try { const report = await lifecycleGovernor.runOnce({}); if (report && report.skipped !== true) auditSafe(audit, `continuity: post-turn lifecycle mode=${short(report.effectiveMode)} scanned=${short(report.counts && report.counts.scanned)} applied=${short(report.counts && report.counts.applied)} warnings=${short(report.warnings || [])}`) } catch (error) { auditSafe(audit, `continuity: post-turn lifecycle failed: ${short(error && (error.code || error.message) || error)}`) } })()
        pendingLifecycleRuns.add(task)
        void task.finally(() => { pendingLifecycleRuns.delete(task); wakeIdle() })
      })
      if (typeof offGovernance === 'function') disposers.push(offGovernance)
    } catch (error) { auditSafe(audit, `continuity: lifecycle governor attach failed: ${short(error && error.message || error)}`) }
    let on = true
    const off = () => { if (!on) return; on = false; activeUnsubscribers.delete(off); for (const dispose of disposers.reverse()) { try { dispose() } catch { /* best effort */ } } }
    activeUnsubscribers.add(off)
    scheduleArtifactBackfill()
    return off
  }

  async function whenIdle() {
    // Recheck local work after bridge.whenIdle(): an already queued tools/result microtask may have
    // started while awaiting the bridge, and its semantic flush may still be scheduled/running.
    while (!closed) {
      if (bridge && typeof bridge.whenIdle === 'function') await bridge.whenIdle()
      if (meterObserver && typeof meterObserver.whenIdle === 'function') await meterObserver.whenIdle()
      if (closed) return
      if (flushScheduled || flushing || pendingTools.size > 0 || artifactIndexDrain) {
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
      await Promise.allSettled([...pendingLifecycleRuns])
      while (artifactIndexDrain && !shut) { await artifactIndexDrain; wakeIdle() }
      try { if (ruleService && typeof ruleService.whenIdle === 'function') await ruleService.whenIdle() } catch (error) { auditSafe(audit, `continuity: rule service drain failed: ${short(error && error.message || error)}`) }
      await Promise.allSettled([...pendingUsageAppends])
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
      try { if (associationHandle && typeof associationHandle.close === 'function') associationHandle.close() } catch (error) { auditSafe(audit, `continuity: association provider close: ${short(error && error.message || error)}`) }
      try { if (rulesProvider && typeof rulesProvider.close === 'function') rulesProvider.close() } catch (error) { auditSafe(audit, `continuity: rules provider close: ${short(error && error.message || error)}`) }
      try { await journal.close({ closeActor: false }) } catch (error) { auditSafe(audit, `continuity: journal close: ${short(error && error.message || error)}`) }
      try { await runtime.close() } catch (error) { auditSafe(audit, `continuity: runtime close: ${short(error && error.message || error)}`) }
    })()
    return closingPromise
  }

  return Object.freeze({ enabled: true, initError: null, semanticProviderAvailable: typeof provider === 'function', register, close, whenIdle, getRuntime: () => runtime, getJournal: () => journal, getAssembler: () => assembler, getBridge: () => bridge, getMeterObserver: () => meterObserver, getRealTokenizer: () => realTokenizer, getSemanticProvider: () => provider, getLastSemanticMetadata: () => lastSemanticMetadata, getRuleService: () => closed ? null : ruleService, getRuleReviewer: () => closed ? null : ruleReviewer, getRulesProvider: () => closed ? null : rulesProvider, getAssociationProvider: () => closed ? null : associationProvider, getPolisher: () => closed ? null : polisher, getNominationService: () => closed ? null : nominationService, getLifecycleGovernor: () => closed ? null : lifecycleGovernor, getM4Dependencies: () => closed ? null : ({ enabled: true, migrated: true, ruleService, polishService: polisher, readService: runtime ? runtime.m4.read : null, flags: { continuityAssembly: true } }), get closed() { return closed } })
}

export default createContinuityPluginRuntime
