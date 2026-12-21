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
import { createVisibleMemoryAssociationProvider } from './memory-association.js'
import { createStorageRetrievalReader } from './storage-retrieval-reader.js'
import { createRuleReviewProvider } from '../rules/rule-review-provider.js'
import { createRuleService } from '../rules/rule-service.js'
import { createPolishProvider } from './polish-provider.js'
import { createNominationService } from '../m4/nominate-service.js'
import { createLifecycleGovernor } from '../m4/lifecycle-governor.js'
import { createMemoryService } from '../m4/memory-service.js'
import { createArtifactIndexer } from './artifact-indexer.js'
import { createLocalEmbeddingProvider, LOCAL_EMBEDDING_MODEL } from './embedding-local-provider.js'
import { createEmbeddingIndexCoordinator } from './embedding-index-coordinator.js'
import { createPinnedMemoryPresenceProvider } from './v14-presence-provider.js'
import { createSoftMemoryExtractor } from '../m4/soft-memory-extractor.js'
import { createSoftMemoryService } from '../m4/soft-memory-service.js'
import { createTaskContinuityRuntime } from '../v14/task-continuity-runtime.js'
import { createV14ControlFacade } from '../v14/control-facade.js'
import { createTaskToolEvidenceBridge } from '../v14/task-tool-evidence.js'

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
  // v1.4 channels are explicit trusted opt-ins. Missing flags keep every new channel off; model/tool input never reaches these fields.
  const rawV14 = options.v14Options === undefined ? {} : options.v14Options
  if (!rawV14 || typeof rawV14 !== 'object' || Array.isArray(rawV14)) throw new Error('v14Options must be a plain object')
  for (const key of Object.keys(rawV14)) if (!['autoSoftMemory', 'alwaysPresent', 'taskContinuity', 'extractor', 'policy', 'route', 'resolveContextFor', 'presenceOptions', 'observerFactory', 'taskTtlMs', 'taskThreadId', 'maxTaskProjectionChars', 'taskClock'].includes(key)) throw new Error('unsupported v14Options field: ' + key)
  for (const flag of ['autoSoftMemory', 'alwaysPresent', 'taskContinuity']) if (rawV14[flag] !== undefined && typeof rawV14[flag] !== 'boolean') throw new Error('v14Options.' + flag + ' must be a plain boolean')
  const v14Soft = rawV14.autoSoftMemory === true; const v14Presence = rawV14.alwaysPresent === true; const v14Task = rawV14.taskContinuity === true
  // v1.4 owns the memory product path. Its legacy M2 semantic working-memory extractor and continuation cards are disabled together; otherwise a forgotten ordinary note can survive as a paraphrase in an old work_revisions row and be injected again.
  const v14OwnsMemoryPath = v14Soft || v14Presence || v14Task
  if (rawV14.taskClock !== undefined && typeof rawV14.taskClock !== 'function') throw new Error('v14Options.taskClock must be a trusted function')
  if (rawV14.resolveContextFor !== undefined && typeof rawV14.resolveContextFor !== 'function') throw new Error('v14Options.resolveContextFor must be a trusted function')
  if (rawV14.observerFactory !== undefined && typeof rawV14.observerFactory !== 'function') throw new Error('v14Options.observerFactory must be a trusted function')
  let runtime = null; let journal = null; let assembler = null; let bridge = null; let provider = null; let meterObserver = null; let realTokenizer = null
  let rulesProvider = null; let associationProvider = null; let associationHandle = null; let visibleAssociation = null; let ruleReviewer = null; let ruleService = null; let polisher = null; let nominationService = null
  let lifecycleGovernor = null; let memoryService = null
  let presenceProvider = null; let softMemoryExtractor = null; let softMemoryService = null; let softTurnObserver = null; let softObserverStopping = null
  let taskContinuityRuntime = null; let v14ControlFacade = null
  let taskToolEvidenceBridge = null
  const pendingSoftRuns = new Set()
  // A bounded, in-process handoff queue. The observer acknowledges completed-turn delivery to this queue, not to a model. Only one extraction runs at once; later turns wait here instead of being silently lost on busy.
  const softPendingTurns = []; const softPendingTurnKeys = new Set(); const SOFT_PENDING_TURN_LIMIT = 16; let softDrainTask = null
  let artifactIndexer = null
  let localEmbeddingOption = null; let localEmbeddingProvider = null; let embeddingCoordinator = null; let embeddingModels = null
  let embeddingStartup = null; let embeddingDrain = null; let embeddingNeed = false
  let pendingUsageAppends = new Set()
  let pendingLifecycleRuns = new Set()
  const artifactIndexQueue = new Set()
  let artifactBackfillNeeded = false
  let artifactIndexDrain = null
  // closed: no longer accepts new work after close() begins. shut: underlying resources are being/have been released.
  // Keeping them separate lets close() drain tool-fact and semantic queue work before journal/actor shutdown.
  let closed = false; let shut = false; let closingPromise = null; let flushing = false; let flushScheduled = false; let idleWaiters = []
  // Hot-erase quiescence: stop admitting host events, then wait for every
  // already-admitted listener invocation (and all local background work) to
  // settle BEFORE close() releases the single SQLite writer. Never a timeout
  // here: the supervisor bounds the wait and fails closed without stealing locks.
  let quiescing = false; let quiescePromise = null
  const activeInvocations = new Set()
  function registerGatedListener(target, eventName, listener) {
    return target.on(eventName, function gatedContinuityListener(...args) {
      if (closed || quiescing) {
        // A pre-step waterfall must still reach the rest of the pipeline. While
        // quiescing this plugin contributes no memory work and no writes.
        if (eventName === 'agent/pre-step') {
          const next = args.length > 0 && typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null
          if (next) return next(...args)
        }
        return undefined
      }
      const result = listener.apply(this, args)
      if (result && typeof result.then === 'function') {
        const tracked = Promise.resolve(result).finally(() => { activeInvocations.delete(tracked); wakeIdle() })
        activeInvocations.add(tracked)
        return tracked
      }
      return result
    })
  }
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
      finally { artifactIndexDrain = null; wakeIdle(); if (!shut && !closed && embeddingCoordinator) scheduleEmbeddingIndex() }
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
    // Trusted local-console principal, identical to the UI's documented default.
    // No context is inferred from HTTP scope keys: without a host-supplied
    // trusted workspace/project identity only the fixed user scope is available.
    const baseMemoryService = createMemoryService({ trustedUserAdapter: true, principal: { userId: 'local-desktop-user' }, getM4: () => runtime ? runtime.m4 : null })
    // The console wire format stringifies versions. Convert only its canonical
    // positive-integer form at this trust boundary; all authority remains in the
    // fixed principal and backend CAS, never in a client-supplied version.
    const baseVersionForKernel = (value) => { if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) { const number = Number(value); if (Number.isSafeInteger(number)) return number } return value }
    memoryService = Object.freeze({ ...baseMemoryService, update: (input = {}) => baseMemoryService.update({ ...input, baseVersion: baseVersionForKernel(input.baseVersion) }), releasePin: (input = {}) => baseMemoryService.releasePin({ ...input, baseVersion: baseVersionForKernel(input.baseVersion) }) })
    rulesProvider = createProtectedRulesProvider({ dataDir, onError: (error) => auditSafe(audit, `continuity: protected rules read failed: ${short(error && (error.code || error.message) || error)}`) })
    const m3Reader = createStorageRetrievalReader({ dataDir })
    localEmbeddingOption = options.localEmbedding && typeof options.localEmbedding === 'object' && !Array.isArray(options.localEmbedding) && options.localEmbedding.enabled !== false ? Object.freeze({ ...options.localEmbedding }) : null
    if (localEmbeddingOption) {
      // Dynamically advertises the opt-in dense index only while durable vectors are
      // complete for this exact model. Warmup/indexing never runs in pre-step.
      embeddingModels = Object.freeze({
        get modelId() { return LOCAL_EMBEDDING_MODEL.modelId }, get modelVersion() { return LOCAL_EMBEDDING_MODEL.modelVersion }, get dim() { return LOCAL_EMBEDDING_MODEL.dim },
        get available() { return !closed && !shut && !!embeddingCoordinator && embeddingCoordinator.status().available === true },
        get reason() { if (closed || shut) return 'embedding-runtime-closed'; if (!embeddingCoordinator) return 'embedding-index-starting'; return embeddingCoordinator.status().available ? null : 'embedding-index-' + embeddingCoordinator.status().state },
        embed(text, embedOptions) { if (!embeddingCoordinator || !embeddingCoordinator.models.available) return Promise.reject(Object.assign(new Error('embedding index is not ready'), { code: 'EMBEDDING_INDEX_CLOSED' })); return embeddingCoordinator.models.embed(text, embedOptions) },
      })
    }
    // Production recall includes the conservative read-only legacy GAM/experience
    // source. Its rows are lexical historical associations only; they never act as
    // current verified facts or dense vectors. Direct provider callers stay opt-in.
    associationHandle = createM3AssociationProvider({ dataDir, reader: m3Reader, tokenize: tokenizerFunction, tokenizerId: TOKENIZER_ID, ...(options.associationOptions || {}), legacyMemory: { enabled: true }, ...(embeddingModels ? { models: embeddingModels } : {}) })
    visibleAssociation = createVisibleMemoryAssociationProvider({ dataDir, baseProvider: associationHandle.provider, onError: (error, info) => auditSafe(audit, `continuity: visible memory association ${short(info && info.stage || 'unknown')} ${short(error && (error.code || error.message) || error)}`) })
    associationProvider = visibleAssociation
    const defaultPolishRoute = async (sessionId) => { try { if (typeof options.getSessionRoute === 'function' && sessionId) { const selected = await options.getSessionRoute(sessionId); if (selected && selected.provider && selected.model) return { provider: selected.provider, model: selected.model } } } catch { /* fall through to host default route */ } return undefined }
    const polishFn = createPolishProvider({ ...(options.polishOptions || {}), ctx, getRoute: defaultPolishRoute })
    polisher = Object.freeze({ optimize: polishFn, getLastRunMetadata: () => typeof polishFn.getLastRunMetadata === 'function' ? polishFn.getLastRunMetadata() : null })
    // Auto-pinned user memories inherit the same fixed local-console principal as memoryService.
    // This is a trusted runtime projection, never model output or a client-supplied owner.
    // v1.4 forbids model-initiated permanent protection. Do not even construct the legacy
    // nominator in that mode, so a stale tool reference or direct getter cannot auto-pin.
    // (Legacy continuity-only deployments are unchanged and retain their existing tests.)
    nominationService = (v14Soft || v14Presence || v14Task) ? null : createNominationService({ getM4: () => runtime ? runtime.m4 : null, ...(options.nominationOptions || {}), autoPinOwnerUserId: 'local-desktop-user' })
    lifecycleGovernor = createLifecycleGovernor({ ...(options.lifecycleOptions || {}), runtime, ...(typeof options.getLifecycleConfig === 'function' ? { getConfig: options.getLifecycleConfig } : {}) })
    // Trusted workspace mapping shared by background soft extraction and verified task state. Never read it from message text or model output.
    const defaultScopeFor = (observed) => {
      const key = sessionScopes.get(observed.sessionId); if (key) return { workspaceKey: key }
      try { const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions; const session = sessions && typeof sessions.get === 'function' ? sessions.get(observed.sessionId) : null; const raw = session && session.header && session.header.cwd; if (typeof raw === 'string' && raw.trim()) return { workspaceKey: normalizeWorkspaceKey(raw) } } catch { /* fail closed below */ }
      return null
    }
    // v1.4 automatic soft notes: untrusted extraction output is validated and persisted only as ordinary model_recorded memories. No pin/rule authority; off unless explicitly enabled by trusted host configuration.
    if (v14Soft) {
      softMemoryExtractor = rawV14.extractor !== undefined ? rawV14.extractor : createSoftMemoryExtractor({ enabled: true, ctx, ...(options.hostChat ? { hostChat: options.hostChat } : {}), ...(rawV14.route !== undefined ? { route: rawV14.route } : {}), ...(rawV14.policy !== undefined ? { policy: rawV14.policy } : {}) })
      const rawPolicy = rawV14.policy || softMemoryExtractor.policy || {}
      const servicePolicy = {}
      for (const key of ['maxItems', 'maxTextChars', 'minConfidence', 'maxMessages', 'maxMessageChars', 'maxInputChars']) if (rawPolicy[key] !== undefined) servicePolicy[key] = rawPolicy[key]
      const softDefaultScopeFor = (observed) => {
        const key = sessionScopes.get(observed.sessionId); if (key) return { workspaceKey: key }
        // First completed turn may precede any cached pre-step observation. Resolve only through the official host session object by observed id; never from message text or model output.
        try { const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions; const session = sessions && typeof sessions.get === 'function' ? sessions.get(observed.sessionId) : null; const raw = session && session.header && session.header.cwd; if (typeof raw === 'string' && raw.trim()) return { workspaceKey: normalizeWorkspaceKey(raw) } } catch { /* fail closed below */ }
        return null
      }
      softMemoryService = createSoftMemoryService({ enabled: true, getM4: () => runtime ? runtime.m4 : null, extractor: softMemoryExtractor, policy: servicePolicy, resolveContextFor: rawV14.resolveContextFor || softDefaultScopeFor })
    }
    // v1.4 deterministic presence reads only explicit user-pinned ordinary memories; it is independent of binding and similarity.
    if (v14Presence) {
      if (rawV14.presenceOptions !== undefined && (!rawV14.presenceOptions || typeof rawV14.presenceOptions !== 'object' || Array.isArray(rawV14.presenceOptions))) throw new Error('v14Options.presenceOptions must be a plain object')
      presenceProvider = createPinnedMemoryPresenceProvider({ ...(rawV14.presenceOptions || {}), dataDir, tokenizer: tokenizerFunction, onError: (error, info) => auditSafe(audit, `continuity: v14 presence unavailable ${short(info && info.stage || 'unknown')} ${short(error && (error.code || error.message) || error)}`) })
    }
    // v1.4 verified task continuity: durable goal progress is produced only by explicit trusted directives and host-minted verified evidence. No assistant claims, automatic natural-language completion inference, or model writes.
    if (v14Task) {
      taskContinuityRuntime = createTaskContinuityRuntime({ actor: runtime, scopeForSession: defaultScopeFor, clock: rawV14.taskClock || options.now || Date.now, ...(rawV14.taskTtlMs !== undefined ? { ttlMs: rawV14.taskTtlMs } : {}), ...(rawV14.taskThreadId !== undefined ? { threadId: rawV14.taskThreadId } : {}), ...(rawV14.maxTaskProjectionChars !== undefined ? { maxProjectionChars: rawV14.maxTaskProjectionChars } : {}) })
      taskToolEvidenceBridge = createTaskToolEvidenceBridge({ runtime: taskContinuityRuntime })
      auditSafe(audit, 'continuity: v14 verified task continuity enabled; explicit opt-in')
    }
    // Narrow console control plane: only trusted session -> workspace mapping, ordinary soft-note text edits and structured task directives. No writer/actor/evidence or pin API is exposed.
    v14ControlFacade = createV14ControlFacade({ soft: v14Soft, tasks: taskContinuityRuntime, getM4: () => runtime ? runtime.m4 : null, ...(v14Soft ? { resolveWorkspaceForSession: (observed) => (rawV14.resolveContextFor || defaultScopeFor)(observed) } : {}) })
    if (v14OwnsMemoryPath) {
      // Do not invoke the old semantic extractor (or an injected legacy provider) in v1.4 mode.
      provider = null
      auditSafe(audit, 'continuity: v1.4 owns memory path; legacy M2 semantic extraction and continuation cards disabled')
    } else if (typeof options.candidateProvider === 'function') provider = options.candidateProvider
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
      ...(v14OwnsMemoryPath ? { legacyContinuationCardsEnabled: false } : {}),
      ...((options.assemblerOptions && Object.prototype.hasOwnProperty.call(options.assemblerOptions, 'rulesProvider')) ? {} : { rulesProvider }),
      ...((options.assemblerOptions && Object.prototype.hasOwnProperty.call(options.assemblerOptions, 'associationProvider')) ? {} : { associationProvider }),
      ...(presenceProvider && !(options.assemblerOptions && Object.prototype.hasOwnProperty.call(options.assemblerOptions, 'alwaysPresentProvider')) ? { alwaysPresentProvider: presenceProvider } : {}),
      ...(taskContinuityRuntime && !(options.assemblerOptions && Object.prototype.hasOwnProperty.call(options.assemblerOptions, 'taskContinuityProvider')) ? { taskContinuityProvider: (ctxArg) => taskContinuityRuntime.provider(ctxArg) } : {}),
      audit: (line) => auditSafe(audit, `continuity: assembler ${short(line, 4000)}`),
    })
    if (!assembler || assembler.enabled !== true) throw new Error('continuity assembler did not become enabled')
    if (v14Soft) {
      let observerFactory = rawV14.observerFactory
      if (!observerFactory) { const observerModule = await import('./soft-memory-turn-observer.js'); observerFactory = observerModule.createSoftMemoryTurnObserver }
      if (typeof observerFactory !== 'function') throw new Error('v14 soft-memory turn observer factory is unavailable')
      softTurnObserver = observerFactory({ enabled: true, ctx, onCompletedTurn: (snapshot) => onSoftTurnCompleted(snapshot), onError: (info) => auditSafe(audit, `continuity: v14 turn observer scope=${short(info && info.scope || '')} code=${short(info && info.error && info.error.code || '')}`) })
      if (!softTurnObserver || typeof softTurnObserver.start !== 'function' || typeof softTurnObserver.stop !== 'function') throw new Error('v14 soft-memory turn observer did not expose start/stop')
      const subscribed = await softTurnObserver.start()
      if (subscribed !== true) throw Object.assign(new Error('v14 soft-memory turn observer could not subscribe'), { code: 'V14_SOFT_OBSERVER_SUBSCRIBE_FAILED' })
      auditSafe(audit, 'continuity: v14 automatic soft memory enabled; observer started')
    }
    // Follow-up projection of already-persisted verified facts; never runs in pre-step and never promotes claimed data.
    artifactIndexer = createArtifactIndexer({ runtime, dataDir, ...(options.artifactIndexerOptions || {}) })
    if (localEmbeddingOption) scheduleLocalEmbeddingStartup()
  } catch (error) {
    const failure = error && (error.message || String(error)) || String(error)
    closed = true
    try { if (softTurnObserver && typeof softTurnObserver.stop === 'function') await softTurnObserver.stop() } catch {}
    try { if (softMemoryService) await softMemoryService.close({ cancel: true }) } catch {}
    try { if (presenceProvider) presenceProvider.close() } catch {}
    try { if (taskContinuityRuntime) taskContinuityRuntime.close() } catch {}
    try { if (assembler && typeof assembler.close === 'function') await assembler.close() } catch {}
    try { if (bridge && typeof bridge.close === 'function') await bridge.close() } catch {}
    try { if (meterObserver && typeof meterObserver.close === 'function') await meterObserver.close() } catch {}
    try { if (visibleAssociation && typeof visibleAssociation.close === 'function') visibleAssociation.close() } catch {}
    try { if (associationHandle && typeof associationHandle.close === 'function') await associationHandle.close() } catch {}
    try { if (rulesProvider && typeof rulesProvider.close === 'function') rulesProvider.close() } catch {}
    try { if (journal && typeof journal.close === 'function') await journal.close({ closeActor: false }) } catch {}
    try { if (runtime && typeof runtime.close === 'function') await runtime.close() } catch {}
    closed = true
    auditSafe(audit, `continuity: init failed closed: ${short(failure, 1200)}`)
    const initError = { code: error && error.code || error && error.name || 'CONTINUITY_INIT_ERROR', message: failure }
    return Object.freeze({ enabled: false, initError, getRuntime: () => null, getJournal: () => null, getAssembler: () => null, getBridge: () => null, getMeterObserver: () => null, getRealTokenizer: () => null, register: () => () => {}, close: async () => {}, whenIdle: async () => {}, getRuleService: () => null, getRuleReviewer: () => null, getRulesProvider: () => null, getAssociationProvider: () => null, getPolisher: () => null, getNominationService: () => null, getTaskContinuityRuntime: () => null, getM4Dependencies: () => null })
  }

  // v1.4 background extraction is single-flight and never enters pre-step. The observer hands us only a bounded completed-turn snapshot; the service maps its session to trusted host scope.
  function softTurnKey(snapshot) { return String(snapshot && snapshot.sessionId || '') + '\u0000' + String(snapshot && snapshot.turnId || '') }
  function clearPendingSoftTurns(reason) {
    if (softPendingTurns.length > 0) auditSafe(audit, `continuity: v14 soft memory pending turns dropped=${softPendingTurns.length} reason=${reason}`)
    softPendingTurns.length = 0; softPendingTurnKeys.clear()
  }
  function onSoftTurnCompleted(snapshot) {
    if (closed || quiescing || !softMemoryService) return Object.freeze({ accepted: false, reason: 'closed' })
    const sessionId = snapshot && snapshot.sessionId; const turnId = snapshot && snapshot.turnId
    if (typeof sessionId !== 'string' || !sessionId || typeof turnId !== 'string' || !turnId) return Object.freeze({ accepted: false, reason: 'invalid-input' })
    const key = softTurnKey(snapshot)
    if (softPendingTurnKeys.has(key)) return Object.freeze({ accepted: true, duplicateQueued: true })
    if (softPendingTurns.length >= SOFT_PENDING_TURN_LIMIT) {
      const dropped = softPendingTurns.shift(); softPendingTurnKeys.delete(softTurnKey(dropped))
      auditSafe(audit, `continuity: v14 soft memory queue dropped oldest session=${short(dropped && dropped.sessionId || '')} turn=${short(dropped && dropped.turnId || '')} reason=capacity`)
    }
    softPendingTurns.push(snapshot); softPendingTurnKeys.add(key); wakeIdle(); startSoftDrain()
    return Object.freeze({ accepted: true })
  }
  function startSoftDrain() {
    if (softDrainTask || closed || quiescing || !softMemoryService || softPendingTurns.length === 0) return
    const task = (async () => {
      while (!closed && !quiescing && softPendingTurns.length > 0) {
        const snapshot = softPendingTurns.shift(); softPendingTurnKeys.delete(softTurnKey(snapshot))
        let scheduled
        try { scheduled = softMemoryService.schedule(snapshot) } catch (error) { auditSafe(audit, `continuity: v14 soft memory schedule failed code=${short(error && error.code || 'SOFT_MEMORY_SCHEDULE_FAILED')}`); continue }
        if (!scheduled || scheduled.accepted !== true) { auditSafe(audit, `continuity: v14 soft memory skipped reason=${short(scheduled && scheduled.reason || 'not-accepted')} code=${short(scheduled && scheduled.code || '')}`); continue }
        let report
        try { report = await scheduled.done } catch (error) { report = { status: 'error', error: { code: short(error && error.code || 'SOFT_MEMORY_TASK_FAILED') }, counts: {} } }
        const c = report && report.counts || {}
        auditSafe(audit, `continuity: v14 soft memory status=${short(report && report.status || 'unknown')} proposed=${short(c.proposed ?? 0)} recorded=${short(c.recorded ?? 0)} duplicates=${short(c.duplicates ?? 0)} suppressed=${short(c.suppressed ?? 0)} belowThreshold=${short(c.belowThreshold ?? 0)} error=${short(report && report.error && report.error.code || '')}`)
        // Provider usage is otherwise only held in memory and lost when the job ends. Persist a
        // bounded, auditable receipt without model output or message text. Reported numbers are
        // provider measurements, not a claim that the extraction was beneficial or correct.
        try {
          const m = softMemoryExtractor && typeof softMemoryExtractor.getLastRunMetadata === 'function' ? softMemoryExtractor.getLastRunMetadata() : null
          if (m && typeof m === 'object') {
            const u = m.usage && typeof m.usage === 'object' ? m.usage : null
            const num = (key) => u && Number.isInteger(u[key]) && u[key] >= 0 ? u[key] : 'null'
            const finish = short(JSON.stringify(m.finish === undefined ? null : m.finish), 160)
            auditSafe(audit, `continuity: v14 soft memory extraction status=${short(m.status || 'unknown')} invocation=${short(m.invocationId || '')} provider=${short(m.provider || '')} model=${short(m.model || '')} finish=${finish} usage input=${num('inputTokens')} output=${num('outputTokens')} reasoning=${num('reasoningTokens')} total=${num('totalTokens')} latencyMs=${short(m.latencyMs ?? 'null')} itemCount=${short(m.itemCount ?? 'null')} error=${short(m.errorCode || '')}`)
          }
        } catch { auditSafe(audit, 'continuity: v14 soft memory extraction metadata unavailable') }
      }
    })().catch((error) => { auditSafe(audit, `continuity: v14 soft memory drain failed code=${short(error && error.code || 'SOFT_MEMORY_DRAIN_FAILED')}`) }).finally(() => {
      softDrainTask = null; pendingSoftRuns.delete(task); wakeIdle()
      if (!closed && !quiescing && softPendingTurns.length > 0) startSoftDrain()
    })
    softDrainTask = task; pendingSoftRuns.add(task); wakeIdle()
  }
  function stopSoftObserver() {
    if (softObserverStopping) return softObserverStopping
    if (!softTurnObserver || typeof softTurnObserver.stop !== 'function') return Promise.resolve()
    softObserverStopping = Promise.resolve().then(() => softTurnObserver.stop()).catch((error) => { auditSafe(audit, `continuity: v14 turn observer stop failed: ${short(error && (error.code || error.message) || error)}`) })
    return softObserverStopping
  }

  // Opt-in real local embeddings: startup and all inference/index writes run off the
  // pre-step path. Any unavailable/failed asset leaves the dense channel explicit
  // unavailable; M3 lexical recall remains the existing independent channel.
  function scheduleLocalEmbeddingStartup() {
    if (embeddingStartup || shut || closed || !localEmbeddingOption) return
    embeddingStartup = (async () => {
      let candidateProvider = null
      try {
        const factory = typeof options.createLocalEmbeddingProvider === 'function' ? options.createLocalEmbeddingProvider : createLocalEmbeddingProvider
        const cfg = {}
        for (const key of ['runtimeDir', 'modelDir', 'nodePath', 'maxPending', 'maxInputChars', 'maxInputTokens', 'requestTimeoutMs', 'startupTimeoutMs']) if (localEmbeddingOption[key] !== undefined) cfg[key] = localEmbeddingOption[key]
        cfg.onAudit = (entry) => { if (entry && entry.type !== 'embed.completed') auditSafe(audit, `continuity: local embedding ${short({ type: entry.type, code: entry.code || null, reason: entry.reason || null, loadMs: entry.loadMs ?? null })}`) }
        candidateProvider = await factory(cfg)
        if (closed || shut) { try { if (candidateProvider && typeof candidateProvider.close === 'function') await candidateProvider.close() } catch { /* ignore */ } return }
        localEmbeddingProvider = candidateProvider
        if (!candidateProvider || candidateProvider.available !== true) { auditSafe(audit, `continuity: embedding index unavailable reason=${short(candidateProvider && candidateProvider.reason || 'provider-unavailable')}; dense disabled`); return }
        embeddingCoordinator = createEmbeddingIndexCoordinator({ runtime, dataDir, provider: candidateProvider, audit: (line) => auditSafe(audit, line), ...(options.embeddingIndexOptions || {}) })
        scheduleEmbeddingIndex()
      } catch (error) {
        auditSafe(audit, `continuity: embedding startup failed closed: ${short(error && (error.code || error.message) || error)}`)
        if (candidateProvider && candidateProvider !== localEmbeddingProvider) { try { if (typeof candidateProvider.close === 'function') await candidateProvider.close() } catch { /* ignore */ } }
      } finally { embeddingStartup = null; wakeIdle() }
    })()
  }
  function scheduleEmbeddingIndex() {
    if (shut || closed || !embeddingCoordinator) return
    embeddingCoordinator.notifyChanged(); embeddingNeed = true
    if (embeddingDrain) return
    embeddingDrain = (async () => {
      try {
        while (!shut && !closed && embeddingNeed) {
          embeddingNeed = false
          const status = await embeddingCoordinator.ensureIndexed()
          auditSafe(audit, `continuity: embedding index state=${short(status.state)} available=${short(status.available)} indexedNew=${short(status.lastScan && status.lastScan.embedded)} reused=${short(status.lastScan && status.lastScan.fresh)} remaining=${short(status.lastScan && status.lastScan.remaining)} failed=${short(status.lastScan && status.lastScan.failed)}`)
        }
      } catch (error) { auditSafe(audit, `continuity: embedding index drain failed closed: ${short(error && (error.code || error.message) || error)}`) }
      finally { embeddingDrain = null; wakeIdle() }
    })()
  }

  function onToolResult(exec, result) {
    if (closed || quiescing) return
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
          if (taskToolEvidenceBridge !== null) {
            try {
              const bridged = await taskToolEvidenceBridge.observe(observation)
              if (bridged.status === 'applied' || bridged.status === 'idempotent') auditSafe(audit, `v14: task tool evidence ${short(bridged.status)} evidence=${short(bridged.evidenceId)}`)
            } catch (error) {
              auditSafe(audit, `v14: task tool evidence failed closed: ${short(error && (error.code || error.message) || error)}`)
            }
          }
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
        return registerGatedListener(target, eventName, function meterAwarePreStep(...args) {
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
    // Every runtime-owned listener goes through the admission gate, including
    // bridge/meter listeners that write through the actor.
    const gatedTarget = new Proxy(target, { get(t, prop) { if (prop === 'on') return (eventName, listener) => registerGatedListener(t, eventName, listener); const value = Reflect.get(t, prop, t); return typeof value === 'function' ? value.bind(t) : value } })
    try { const offB = bridge.attach(gatedTarget); if (typeof offB === 'function') disposers.push(offB) } catch (error) { auditSafe(audit, `continuity: host bridge attach failed: ${short(error && error.message || error)}`) }
    try { const offMeter = meterObserver.attach(gatedTarget); if (typeof offMeter === 'function') disposers.push(offMeter) } catch (error) { auditSafe(audit, `continuity: meter observer attach failed: ${short(error && error.message || error)}`) }
    try {
      const offTools = registerGatedListener(target, 'tools/result', onToolResult)
      if (typeof offTools === 'function') disposers.push(offTools)
    } catch (error) { auditSafe(audit, `continuity: tools/result attach failed: ${short(error && error.message || error)}`) }
    // Governance is a post-turn, single-flight maintenance task, never in pre-step.
    // runOnce reads live settings itself; off is a no-op, shadow only records a report.
    try {
      const offGovernance = registerGatedListener(target, 'agent/turn-stopping', () => {
        if (closed || quiescing || !lifecycleGovernor) return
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
      if (softTurnObserver && typeof softTurnObserver.whenIdle === 'function') { try { await softTurnObserver.whenIdle() } catch { /* observer diagnostics do not block host */ } }
      if (closed) return
      if (flushScheduled || flushing || pendingTools.size > 0 || pendingSoftRuns.size > 0 || artifactIndexDrain || embeddingStartup || embeddingDrain || embeddingNeed) {
        await new Promise((resolve) => { idleWaiters.push(() => resolve()) })
        continue
      }
      return
    }
  }

  function quiesce() {
    if (closed) return closingPromise || Promise.reject(Object.assign(new Error('continuity runtime is already closed'), { code: 'CONTINUITY_RUNTIME_CLOSED' }))
    if (quiescePromise) return quiescePromise
    quiescing = true
    // Stop admitting turn handoffs and cancel the in-flight extraction. The service checks the abort signal before any record; queued turns are intentionally dropped on a hot-erase quiesce.
    clearPendingSoftTurns('quiesce')
    try { if (softMemoryService && typeof softMemoryService.cancelActive === 'function') softMemoryService.cancelActive() } catch { /* cancellation is best effort; the service still checks abort before writes */ }
    // Stop admitting host events immediately; disposers are idempotent.
    for (const off of [...activeUnsubscribers]) { try { off() } catch { /* best effort */ } }
    void stopSoftObserver()
    wakeIdle()
    quiescePromise = (async () => {
      await stopSoftObserver()
      if (softMemoryService && typeof softMemoryService.cancelActive !== 'function') return false
      for (;;) {
        if (activeInvocations.size > 0) { await Promise.allSettled([...activeInvocations]); continue }
        await whenIdle()
        if (activeInvocations.size > 0) continue
        if (pendingTools.size > 0 || pendingSoftRuns.size > 0 || flushing || flushScheduled || artifactIndexDrain || embeddingStartup || embeddingDrain || embeddingNeed) continue
        return true
      }
    })().catch((error) => { quiescePromise = null; throw error })
    return quiescePromise
  }

  function close() {
    if (closingPromise) return closingPromise
    closed = true; quiescing = true
    clearPendingSoftTurns('close')
    // Direct API callers may not have retained/invoked the disposer returned by register().
    // Unsubscribe all still-active registrations before draining; off() remains idempotent.
    for (const off of [...activeUnsubscribers]) { try { off() } catch { /* best effort */ } }
    void stopSoftObserver()
    wakeIdle()
    closingPromise = (async () => {
      await stopSoftObserver()
      if (softMemoryService) { try { await softMemoryService.close({ cancel: true }) } catch (error) { auditSafe(audit, `continuity: v14 soft memory close failed: ${short(error && (error.code || error.message) || error)}`) } }
      await Promise.allSettled([...pendingSoftRuns])
      await Promise.allSettled([...pendingTools])
      await Promise.allSettled([...pendingLifecycleRuns])
      while (artifactIndexDrain && !shut) { await artifactIndexDrain; wakeIdle() }
      if (embeddingStartup) { try { await embeddingStartup } catch { /* startup audits its own failure */ } }
      if (embeddingCoordinator) { try { await embeddingCoordinator.close() } catch (error) { auditSafe(audit, `continuity: embedding index close: ${short(error && error.message || error)}`) } }
      if (embeddingDrain) { try { await embeddingDrain } catch { /* drain audits its own failure */ } }
      if (localEmbeddingProvider) { try { await localEmbeddingProvider.close() } catch (error) { auditSafe(audit, `continuity: local embedding provider close: ${short(error && error.message || error)}`) } }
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
      try { if (taskContinuityRuntime) taskContinuityRuntime.close() } catch (error) { auditSafe(audit, `continuity: task continuity close failed: ${short(error && (error.code || error.message) || error)}`) }
      try { await bridge.close() } catch (error) { auditSafe(audit, `continuity: bridge close: ${short(error && error.message || error)}`) }
      try { await assembler.close() } catch (error) { auditSafe(audit, `continuity: assembler close: ${short(error && error.message || error)}`) }
      try { if (visibleAssociation && typeof visibleAssociation.close === 'function') visibleAssociation.close() } catch (error) { auditSafe(audit, `continuity: visible association close: ${short(error && error.message || error)}`) }
      try { if (associationHandle && typeof associationHandle.close === 'function') associationHandle.close() } catch (error) { auditSafe(audit, `continuity: association provider close: ${short(error && error.message || error)}`) }
      try { if (rulesProvider && typeof rulesProvider.close === 'function') rulesProvider.close() } catch (error) { auditSafe(audit, `continuity: rules provider close: ${short(error && error.message || error)}`) }
      try { if (presenceProvider) presenceProvider.close() } catch (error) { auditSafe(audit, `continuity: presence provider close: ${short(error && error.message || error)}`) }
      try { await journal.close({ closeActor: false }) } catch (error) { auditSafe(audit, `continuity: journal close: ${short(error && error.message || error)}`) }
      try { await runtime.close() } catch (error) { auditSafe(audit, `continuity: runtime close: ${short(error && error.message || error)}`) }
    })()
    return closingPromise
  }

  return Object.freeze({ enabled: true, initError: null, semanticProviderAvailable: typeof provider === 'function', register, quiesce, close, whenIdle, getRuntime: () => runtime, getJournal: () => journal, getAssembler: () => assembler, getBridge: () => bridge, getMeterObserver: () => meterObserver, getRealTokenizer: () => realTokenizer, getSemanticProvider: () => provider, getLastSemanticMetadata: () => lastSemanticMetadata, getRuleService: () => closed || quiescing ? null : ruleService, getRuleReviewer: () => closed || quiescing ? null : ruleReviewer, getRulesProvider: () => closed || quiescing ? null : rulesProvider, getAssociationProvider: () => closed || quiescing ? null : associationProvider, getPolisher: () => closed || quiescing ? null : polisher, getNominationService: () => closed || quiescing ? null : nominationService, getLifecycleGovernor: () => closed || quiescing ? null : lifecycleGovernor, getEmbeddingProvider: () => closed || quiescing ? null : localEmbeddingProvider, getEmbeddingIndex: () => embeddingCoordinator ? embeddingCoordinator.status() : null, getEmbeddingModels: () => embeddingModels, getMemoryService: () => closed || quiescing ? null : memoryService, getSoftMemoryService: () => closed || quiescing ? null : softMemoryService, getSoftMemoryExtractor: () => closed || quiescing ? null : softMemoryExtractor, getSoftTurnObserver: () => closed || quiescing ? null : softTurnObserver, getPresenceProvider: () => closed || quiescing ? null : presenceProvider, getTaskContinuityRuntime: () => closed || quiescing ? null : taskContinuityRuntime, getM4Dependencies: () => closed || quiescing ? null : ({ enabled: true, migrated: true, ruleService, polishService: polisher, memoryService, readService: runtime ? runtime.m4.read : null, flags: { continuityAssembly: true, softMemories: Boolean(v14ControlFacade && v14ControlFacade.flags.softMemories), taskContinuity: Boolean(v14ControlFacade && v14ControlFacade.flags.taskContinuity) }, v14: v14ControlFacade }), get closed() { return closed }, get quiescing() { return quiescing } })
}

export default createContinuityPluginRuntime
