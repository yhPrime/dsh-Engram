import { createHash, randomUUID } from 'node:crypto'
import { CONTINUATION_SOURCE_KIND } from './card.js'
import { PROTECTED_RULES_SOURCE_KIND, getContinuityAssemblyTrace } from './assembler.js'

export const METER_OBSERVER_VERSION = 1
export const HOST_USAGE_EVENT_TYPES = Object.freeze(['assistant/message', 'assistant/attempt'])
export const HOST_DISPATCH_TRANSPORT = 'host-llm-stream'
export const HOST_DISPATCH_PURPOSE = 'agent-loop'

// These are identity claims about the bundled tokenizer asset, not a claim
// that an online service version is byte-for-byte equivalent to that asset.
export const REAL_TOKENIZER_REGISTRATION = Object.freeze({
  tokenizerId: 'deepseek-v4-tokenizer',
  kind: 'model_asset',
  modelFamily: 'deepseek-v4',
  modelRevision: 'deepseek-v4-tokenizer-package-unverified-against-live-endpoint',
  assetSha256: '89085f12ef79460ac5f66d1119325ddfc694b4ab209d80bbd81d35f081dc9614',
  encoding: 'BPE',
  implementation: 'dsh-engram/kernel/continuity/tokenizer.js',
  implementationVersion: '1.0.0',
  metadata: Object.freeze({
    assetFile: 'kernel/continuity/tokenizer-assets/deepseek-v4/tokenizer.json',
    assetBytes: 6367096,
    license: 'not-stated-in-inspected-upstream-artifacts',
    serviceEquivalence: 'not-proven',
  }),
})

const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const isRecordLike = (value) => value !== null && (typeof value === 'object' || typeof value === 'function') && !Array.isArray(value)
const isNonNegativeInt = (value) => Number.isSafeInteger(value) && value >= 0
const sha256Text = (text) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
const short = (value, max = 500) => String(value && value.message ? value.message : value).slice(0, max)
const errorCode = (error) => error && typeof error.code === 'string' ? error.code : 'ERROR'

function copyRawUsage(raw) {
  try {
    const serialized = JSON.stringify(raw)
    return serialized === undefined ? undefined : JSON.parse(serialized)
  } catch {
    return undefined
  }
}

/** Strictly normalize a reported DeepSeek usage record. Never fills missing counters with zero. */
export function normalizeReportedUsage(raw) {
  if (!isRecordLike(raw)) return { ok: false, reason: 'usage-not-object' }
  const readOptional = (name) => {
    // The host usage normalizer emits explicit nulls for optional buckets it
    // cannot observe (notably reasoningTokens). Absence, undefined and null all
    // mean "not reported"; a present non-null value is still validated strictly.
    if (!hasOwn(raw, name) || raw[name] === undefined || raw[name] === null) return undefined
    if (!isNonNegativeInt(raw[name])) throw new Error(name + '-not-nonnegative-safe-integer')
    return raw[name]
  }
  let inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, totalTokens
  try {
    if (!isNonNegativeInt(raw.inputTokens)) return { ok: false, reason: 'inputTokens-not-nonnegative-safe-integer' }
    if (!isNonNegativeInt(raw.outputTokens)) return { ok: false, reason: 'outputTokens-not-nonnegative-safe-integer' }
    inputTokens = raw.inputTokens
    outputTokens = raw.outputTokens
    cacheReadTokens = readOptional('cacheReadTokens')
    cacheWriteTokens = readOptional('cacheWriteTokens')
    reasoningTokens = readOptional('reasoningTokens')
    totalTokens = readOptional('totalTokens')
  } catch (error) {
    return { ok: false, reason: error.message }
  }
  if (reasoningTokens !== undefined && reasoningTokens > outputTokens) return { ok: false, reason: 'reasoning-exceeds-output' }
  const knownPrompt = inputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
  if (!Number.isSafeInteger(knownPrompt)) return { ok: false, reason: 'prompt-sum-not-safe' }
  if (totalTokens !== undefined) {
    const exactPrompt = totalTokens - outputTokens
    if (!Number.isSafeInteger(exactPrompt) || exactPrompt < 0) return { ok: false, reason: 'total-minus-output-invalid' }
    if (exactPrompt < knownPrompt) return { ok: false, reason: 'total-smaller-than-known-prompt' }
    if (cacheReadTokens !== undefined && cacheWriteTokens !== undefined && exactPrompt !== knownPrompt) {
      return { ok: false, reason: 'total-disagrees-with-prompt-components' }
    }
  }
  const usage = { inputTokens, outputTokens }
  if (cacheReadTokens !== undefined) usage.cacheReadTokens = cacheReadTokens
  if (cacheWriteTokens !== undefined) usage.cacheWriteTokens = cacheWriteTokens
  if (reasoningTokens !== undefined) usage.reasoningTokens = reasoningTokens
  if (totalTokens !== undefined) usage.totalTokens = totalTokens
  return { ok: true, usage }
}

export function classifyReportedUsage(raw) {
  if (raw === undefined || raw === null) return { status: 'missing', reason: 'usage-absent' }
  const normalized = normalizeReportedUsage(raw)
  if (!normalized.ok) {
    const rawUsage = copyRawUsage(raw)
    return rawUsage === undefined ? { status: 'malformed', reason: normalized.reason } : { status: 'malformed', reason: normalized.reason, rawUsage }
  }
  const rawUsage = copyRawUsage(raw)
  return rawUsage === undefined ? { status: 'reported', usage: normalized.usage } : { status: 'reported', usage: normalized.usage, rawUsage }
}

/** Extract one durable assistant settlement's usage. Top-level and stream copies are the same bill, never summed. */
export function classifyDurableAssistantUsage(data) {
  if (!isRecordLike(data)) return { status: 'missing', reason: 'event-data-absent' }
  const topPresent = hasOwn(data, 'usage') && data.usage !== undefined
  let streamFound = false
  let streamRaw
  if (Array.isArray(data.stream)) {
    for (const item of data.stream) {
      const chunk = isRecordLike(item) ? item.chunk : null
      if (isRecordLike(chunk) && chunk.type === 'usage' && hasOwn(chunk, 'usage') && chunk.usage !== undefined) {
        streamFound = true
        streamRaw = chunk.usage
      }
    }
  }
  if (!topPresent && !streamFound) return { status: 'missing', reason: 'no-usage-recorded' }
  let top
  if (topPresent) {
    top = classifyReportedUsage(data.usage)
    if (top.status !== 'reported') return { status: 'malformed', reason: 'top-' + (top.reason || top.status), ...(top.rawUsage === undefined ? {} : { rawUsage: top.rawUsage }) }
  }
  let stream
  if (streamFound) {
    stream = classifyReportedUsage(streamRaw)
    if (stream.status !== 'reported') {
      const raw = stream.rawUsage === undefined ? { stream: null } : { stream: stream.rawUsage }
      return { status: 'malformed', reason: 'stream-' + (stream.reason || stream.status), rawUsage: raw }
    }
  }
  if (topPresent && streamFound && JSON.stringify(top.usage) !== JSON.stringify(stream.usage)) {
    return { status: 'malformed', reason: 'top-and-stream-disagree', rawUsage: { top: top.rawUsage ?? null, stream: stream.rawUsage ?? null } }
  }
  const chosen = topPresent ? top : stream
  return chosen.rawUsage === undefined ? { status: 'reported', usage: chosen.usage } : { status: 'reported', usage: chosen.usage, rawUsage: chosen.rawUsage }
}

function subscribe(target, eventName, listener) {
  const returned = target.on(eventName, listener)
  return () => {
    try {
      if (typeof returned === 'function') returned()
      else if (returned && typeof returned.dispose === 'function') returned.dispose()
      else if (typeof target.off === 'function') target.off(eventName, listener)
      else if (typeof target.removeListener === 'function') target.removeListener(eventName, listener)
    } catch { /* teardown is best effort */ }
  }
}

function nonEmpty(value) { return typeof value === 'string' && value.length > 0 }
function optionalString(target, key, value) { if (nonEmpty(value)) target[key] = value }

export function createMeterObserver(options = {}) {
  const { actor, tokenizer, isAgentLoopRequest } = options
  const audit = typeof options.audit === 'function' ? options.audit : () => {}
  const meter = actor && actor.meter
  if (!meter || !nonEmpty(meter.processEpoch)) throw new Error('METER_OBSERVER_ACTOR_REQUIRED')
  for (const name of ['issueReceipt', 'listReceipts', 'reserveDispatch', 'observeDispatch', 'recordUsage', 'recordSemanticInvocation']) {
    if (typeof meter[name] !== 'function') throw new Error('METER_OBSERVER_METHOD_REQUIRED:' + name)
  }
  if (!tokenizer || typeof tokenizer.countTokens !== 'function' || !nonEmpty(tokenizer.tokenizerId)) throw new Error('METER_OBSERVER_TOKENIZER_REQUIRED')
  const epoch = meter.processEpoch
  const tokenizerId = tokenizer.tokenizerId
  const inflight = new Set()
  let closed = false
  let issued = 0
  let dispatches = 0
  let receivedUsage = 0
  let semanticInvocations = 0

  function auditLine(line) { try { audit(line) } catch { /* audit is diagnostic */ } }
  function track(label, fn) {
    let base
    try { base = Promise.resolve().then(fn) } catch (error) { base = Promise.reject(error) }
    const task = base.catch((error) => auditLine('meter: ' + label + ' failed code=' + errorCode(error) + ' detail=' + short(error))).finally(() => { inflight.delete(task) })
    inflight.add(task)
    return task
  }
  async function whenIdle() {
    while (inflight.size > 0) await Promise.allSettled([...inflight])
  }

  async function recordUsageForEvent(session, event) {
    if (!isRecordLike(session) || !nonEmpty(session.id) || !isRecordLike(event)) return
    if (typeof event.type !== 'string' || !HOST_USAGE_EVENT_TYPES.includes(event.type) || !Number.isSafeInteger(event.seq)) return
    const sessionId = session.id
    const classified = classifyDurableAssistantUsage(event.data)
    const input = {
      observerEpoch: epoch,
      evidenceKey: 'host-assistant-usage:' + sessionId + ':' + event.seq,
      evidence: { kind: 'host-assistant-settlement', sessionId, eventType: event.type, eventSeq: event.seq },
      status: classified.status,
      sessionId,
    }
    if (classified.usage) input.usage = classified.usage
    if (classified.rawUsage !== undefined) input.rawUsage = classified.rawUsage
    const data = event.data
    if (isRecordLike(data)) {
      if (isNonNegativeInt(data.turn)) input.turn = data.turn
      if (isNonNegativeInt(data.step)) input.step = data.step
    }
    // No provider/model claim and no claimedRequestId: usage stays explicitly unbound,
    // never guessed from transient stream order or FIFO request pairing.
    track('usage ' + event.type + ' seq=' + event.seq, async () => {
      await meter.recordUsage(input)
      receivedUsage += 1
      auditLine('meter: usage recorded session=' + sessionId + ' event=' + event.type + ' seq=' + event.seq + ' status=' + classified.status + (classified.reason ? ' reason=' + classified.reason : ''))
    })
  }

  function snapshotEngramMessage(message, messageIndex) {
    if (!isRecordLike(message)) return null
    const source = message.source
    if (!isRecordLike(source)) return null
    const isCard = source.kind === CONTINUATION_SOURCE_KIND
    const isRules = source.kind === PROTECTED_RULES_SOURCE_KIND
    if (!isCard && !isRules) return null
    if (!nonEmpty(message.id)) throw new Error('engram-message-id-missing-at-index-' + messageIndex)
    const content = message.content
    if (!Array.isArray(content) || content.length !== 1 || !isRecordLike(content[0]) || content[0].type !== 'text' || typeof content[0].text !== 'string') {
      throw new Error('engram-message-content-not-single-text-at-index-' + messageIndex)
    }
    const text = content[0].text
    return { messageIndex, hostMessageId: message.id, textSha256: sha256Text(text), textBytes: Buffer.byteLength(text, 'utf8'), sourceKind: source.kind }
  }

  function snapshotRequest(requestOptions) {
    const items = []
    for (let index = 0; index < requestOptions.messages.length; index += 1) {
      try {
        const item = snapshotEngramMessage(requestOptions.messages[index], index)
        if (item) items.push(item)
      } catch (error) {
        return { ok: false, error }
      }
    }
    return { ok: true, sessionId: requestOptions.sessionId, items }
  }

  async function resolveMaterials(snapshot) {
    const materials = []
    for (const item of snapshot.items) {
      const listed = await meter.listReceipts({ sessionId: snapshot.sessionId, hostMessageId: item.hostMessageId, limit: 10 })
      const rows = listed && Array.isArray(listed.items) ? listed.items : []
      const matches = rows.filter((row) => row && row.hostMessageId === item.hostMessageId && row.sessionId === snapshot.sessionId)
      if (matches.length !== 1) throw new Error('METER_OBSERVER_RECEIPT_MISSING:' + item.hostMessageId)
      const receipt = matches[0]
      if (receipt.textSha256 !== item.textSha256 || receipt.textBytes !== item.textBytes || receipt.sourceKind !== item.sourceKind) {
        throw new Error('METER_OBSERVER_RECEIPT_MISMATCH:' + item.hostMessageId)
      }
      materials.push({ receiptId: receipt.receiptId, messageIndex: item.messageIndex, textSha256: item.textSha256, textBytes: item.textBytes, messageId: item.hostMessageId })
    }
    return materials
  }

  async function recordDispatch(snapshot) {
    const materials = await resolveMaterials(snapshot)
    const descriptor = { observerEpoch: epoch, sessionId: snapshot.sessionId, purpose: HOST_DISPATCH_PURPOSE, transportSource: HOST_DISPATCH_TRANSPORT }
    const reserved = await meter.reserveDispatch(descriptor)
    const requestId = reserved && reserved.requestId
    if (!nonEmpty(requestId)) throw new Error('METER_OBSERVER_RESERVE_NO_REQUEST_ID')
    await meter.observeDispatch({ ...descriptor, requestId, materials })
    dispatches += 1
    auditLine('meter: dispatch observed session=' + snapshot.sessionId + ' request=' + requestId + ' materials=' + materials.length + ' copies=' + materials.length)
  }

  function onLlmStream(requestOptions, next) {
    let marked = false
    if (!closed && typeof isAgentLoopRequest === 'function' && isRecordLike(requestOptions) && nonEmpty(requestOptions.sessionId) && Array.isArray(requestOptions.messages)) {
      try { marked = isAgentLoopRequest(requestOptions) === true } catch { marked = false }
    }
    if (!marked) return next()
    // Snapshot synchronously, before returning next()'s stream. The host may own or reuse options asynchronously.
    const snapshot = snapshotRequest(requestOptions)
    const result = next()
    if (!snapshot.ok) {
      auditLine('meter: marked request not measured code=METER_OBSERVER_MESSAGE_MALFORMED detail=' + short(snapshot.error))
      return result
    }
    track('dispatch session=' + snapshot.sessionId, () => recordDispatch(snapshot))
    return result
  }

  function recordSemanticMetadata(meta) {
    if (!isRecordLike(meta) || !nonEmpty(meta.invocationId)) {
      auditLine('meter: semantic invocation missing invocationId; not recorded')
      return
    }
    const classified = classifyReportedUsage(meta.usage)
    const failed = meta.status === 'error'
    const outcome = meta.status === 'ok' || meta.status === 'no-change' ? 'success' : failed ? ((meta.errorCode === 'SEMANTIC_PROVIDER_TIMEOUT' || meta.errorCode === 'SEMANTIC_PROVIDER_ABORTED') ? 'unknown' : 'failed') : 'unknown'
    const input = {
      observerEpoch: epoch,
      evidenceKey: meta.invocationId,
      purpose: 'semantic-continuity-candidate',
      status: classified.status,
      outcome,
      evidence: {
        kind: 'semantic-provider-run', invocationId: meta.invocationId,
        provider: meta.provider ?? null, model: meta.model ?? null, status: meta.status ?? null,
        errorCode: meta.errorCode ?? null, startedAt: meta.startedAt ?? null, finishedAt: meta.finishedAt ?? null,
        latencyMs: Number.isFinite(meta.latencyMs) ? meta.latencyMs : null,
        finish: meta.finish ?? null, usageScope: meta.usageScope ?? null,
        countsTowardInjectionBudget: meta.countsTowardInjectionBudget === true,
      },
    }
    optionalString(input, 'provider', meta.provider)
    optionalString(input, 'model', meta.model)
    optionalString(input, 'errorCode', meta.errorCode)
    if (Number.isFinite(meta.latencyMs) && meta.latencyMs >= 0) input.latencyMs = meta.latencyMs
    if (classified.usage) input.usage = classified.usage
    if (classified.rawUsage !== undefined) input.rawUsage = classified.rawUsage
    track('semantic invocation ' + meta.invocationId, async () => {
      await meter.recordSemanticInvocation(input)
      semanticInvocations += 1
      auditLine('meter: semantic invocation recorded invocation=' + meta.invocationId + ' usageStatus=' + classified.status + ' outcome=' + outcome)
    })
  }

  function onSessionEvent(session, event) {
    if (closed) return
    try { recordUsageForEvent(session, event) } catch (error) { auditLine('meter: usage callback failed code=' + errorCode(error) + ' detail=' + short(error)) }
  }

  function attach(target) {
    if (closed) throw new Error('METER_OBSERVER_CLOSED')
    if (!target || typeof target.on !== 'function') throw new Error('METER_OBSERVER_TARGET_REQUIRED')
    const offs = [subscribe(target, 'llm/stream', onLlmStream), subscribe(target, 'session/event', onSessionEvent)]
    return () => { for (const off of offs.reverse()) { try { off() } catch { /* contained */ } } }
  }

  /** Issue measured receipts for newly appended Engram messages; trim any message that cannot be evidenced. */
  async function recordInjectedMessages(decision, originalLength) {
    const trace = getContinuityAssemblyTrace(decision)
    const messages = decision && Array.isArray(decision.messages) ? decision.messages : null
    const failures = []
    const receipts = []
    if (!messages || !Number.isInteger(originalLength) || originalLength < 0 || originalLength > messages.length) throw new Error('METER_OBSERVER_APPEND_RANGE_INVALID')
    for (let index = originalLength; index < messages.length; index += 1) {
      const message = messages[index]
      const source = isRecordLike(message) && isRecordLike(message.source) ? message.source : null
      if (!source) continue
      const isCard = source.kind === CONTINUATION_SOURCE_KIND
      const isRules = source.kind === PROTECTED_RULES_SOURCE_KIND
      if (!isCard && !isRules) continue
      try {
        if (!trace || !nonEmpty(trace.sessionId)) throw new Error('METER_OBSERVER_TRACE_SESSION_REQUIRED')
        if (!nonEmpty(message.id)) throw new Error('METER_OBSERVER_MESSAGE_ID_REQUIRED')
        const parts = message.content
        if (!Array.isArray(parts) || parts.length !== 1 || !isRecordLike(parts[0]) || parts[0].type !== 'text' || typeof parts[0].text !== 'string') throw new Error('METER_OBSERVER_MESSAGE_TEXT_REQUIRED')
        const text = parts[0].text
        const textSha256 = sha256Text(text)
        const textBytes = Buffer.byteLength(text, 'utf8')
        if (source.textSha256 !== textSha256) throw new Error('METER_OBSERVER_SOURCE_TEXT_SHA_MISMATCH')
        const measuredCount = tokenizer.countTokens(text)
        if (!isNonNegativeInt(measuredCount)) throw new Error('METER_OBSERVER_TOKEN_COUNT_INVALID')
        if (source.tokenizerId !== tokenizerId || source.tokens !== measuredCount) throw new Error('METER_OBSERVER_ASSEMBLER_NOT_MEASURED_BY_SAME_TOKENIZER')
        if (!Number.isSafeInteger(source.schemaVersion) || source.schemaVersion < 0) throw new Error('METER_OBSERVER_SCHEMA_VERSION_REQUIRED')
        if (!nonEmpty(source.form) || !nonEmpty(source.materialId)) throw new Error('METER_OBSERVER_SOURCE_IDENTITY_REQUIRED')
        let slot
        if (isRules) {
          slot = 'protected_rules'
          if (source.slot !== 'protected_rules') throw new Error('METER_OBSERVER_RULES_SLOT_INVALID')
        } else {
          if (source.cardKind === 'full') slot = 'continuation_full'
          else if (source.cardKind === 'incremental') slot = 'continuation_incremental'
          else throw new Error('METER_OBSERVER_CARD_KIND_INVALID')
        }
        const sessionId = trace.sessionId
        if (nonEmpty(source.sessionId) && source.sessionId !== sessionId) throw new Error('METER_OBSERVER_SESSION_MISMATCH')
        const receipt = {
          issuerEpoch: epoch, sessionId, hostMessageId: message.id, slot, materialId: source.materialId,
          form: source.form, schemaVersion: source.schemaVersion, sourceKind: source.kind,
          textSha256, textBytes, countState: 'measured', tokenizerId, tokenCount: measuredCount,
        }
        optionalString(receipt, 'contentHash', source.contentHash)
        optionalString(receipt, 'deliveryId', source.deliveryId)
        optionalString(receipt, 'threadId', source.threadId || (trace.threadId || undefined))
        optionalString(receipt, 'revisionId', source.revisionId || (trace.revisionId || undefined))
        optionalString(receipt, 'contextEpoch', source.contextEpoch || trace.contextEpoch)
        const saved = await meter.issueReceipt(receipt)
        receipts.push(saved)
        issued += 1
        auditLine('meter: receipt issued slot=' + slot + ' hostMessageId=' + message.id + ' tokens=' + measuredCount + ' receiptId=' + (saved && saved.receiptId))
      } catch (error) {
        failures.push({ index, code: errorCode(error), reason: short(error) })
        auditLine('meter: receipt failed index=' + index + ' code=' + errorCode(error) + ' detail=' + short(error))
      }
    }
    // A physical message without a measured receipt must not remain in the request.
    for (const failure of failures.slice().reverse()) messages.splice(failure.index, 1)
    return { issued: receipts.length, receipts, removed: failures.length, failures }
  }

  return {
    version: METER_OBSERVER_VERSION, get epoch() { return epoch }, get closed() { return closed },
    get stats() { return { issued, dispatches, receivedUsage, semanticInvocations, inflight: inflight.size } },
    attach, onLlmStream, onSessionEvent, recordInjectedMessages, recordSemanticMetadata, whenIdle,
    async close() { closed = true; await whenIdle() },
  }
}
