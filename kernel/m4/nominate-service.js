/**
 * M4 model nomination service (trusted adapter boundary).
 *
 * Integration:
 *   const service = createNominationService({
 *     getM4: () => runtime.m4,          // or { actor } / { runtime } / { m4 }
 *     mode: 'on' | 'shadow', policy?: {...},
 *     resolveHostContext?: async (exec) => hostContext, // optional trusted override
 *     resolveEvidence?: async (refs, { hostContext, exec }) => Map|object|function,
 *     autoPinOwnerUserId?: 'local-desktop-user', // trusted runtime-only owner projection
 *   })
 *
 * autoPinOwnerUserId is never read from untrusted args or hostContext. When
 * supplied it is passed only as a top-level trusted input to the M4 backend;
 * the backend stamps metadata.autoPinOwner solely on a real auto-pinned
 * ordinary memory in the fixed private user scope. It does not turn a model
 * record into a user confirmation, verified fact, or ordinary pinned memory
 * for any other principal.
 * The model receives only service.execute(args, exec), wired on
 * engram_memory_nominate. The returned object has only status, memory_id or
 * candidate_id, and a short safe message; never validation internals.
 */
import { canonicalJson, sha256Hex } from '../event/event-log.js'
import { normalizeWorkspaceKey } from '../continuity/bind.js'
import { validateNomination, normalizeNominationPolicy, NOMINATION_POLICY_VERSION } from './validate-nomination.js'
import { nominationHostContextOf, createHostEvidenceLookup } from './host-adapter.js'

export const NOMINATION_SERVICE_VERSION = 'm4-nomination-service-v1'

const SAFE_MESSAGES = Object.freeze({
  auto_pinned: '已作为模型记录的记忆提名并自动保护；这不代表内容已验证，也不代表用户已确认。',
  accepted: '已记录这条提名；它没有被自动保护。',
  created_unpinned: '已记录为普通记忆；它没有被自动保护。',
  created: '已记录为普通记忆；它没有被自动保护。',
  recorded_unpinned: '已记录为普通记忆；它没有被自动保护。',
  registered_pending_rule: '规则已登记为待审查原文，不会自动生效或自动保护。',
  shadow_would_auto_pin: '仅记录灰度候选，未写入记忆或自动保护。',
  duplicate_noop: '同一作用域已有相同内容，未重复添加或重复保护。',
  rejected: '该提名未写入受保护记忆；只保留必要的拒绝审计。',
})

function pickString(value, max = 512) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > max || /[\u0000-\u001F\u007F]/u.test(trimmed)) return ''
  return trimmed
}

function safeId(value) { return typeof value === 'string' && value.length <= 256 && /^[A-Za-z0-9_.:-]+$/u.test(value) ? value : null }

function trustedAutoPinOwner(value) {
  if (value === undefined) return null
  if (typeof value !== 'string') throw new TypeError('autoPinOwnerUserId must be a fixed principal string supplied by the trusted runtime')
  let principal = value.trim()
  while (principal.startsWith('user:')) principal = principal.slice(5).trim()
  if (principal.length === 0 || principal.length > 200 || /[\u0000-\u001F\u007F]/u.test(principal)) {
    throw new TypeError('autoPinOwnerUserId must be a non-empty trusted principal without control characters')
  }
  return principal
}

function rawArgsClone(args) {
  const source = args === undefined ? {} : args
  try {
    const json = canonicalJson(source)
    if (typeof json !== 'string' || json.length > 262144) return { ok: false, rawArgs: {}, rawArgsHash: sha256Hex('invalid-oversize-args') }
    const rawArgs = JSON.parse(json)
    return { ok: true, rawArgs, rawArgsHash: sha256Hex(rawArgs) }
  } catch {
    return { ok: false, rawArgs: {}, rawArgsHash: sha256Hex('invalid-unserializable-args') }
  }
}

async function trustedHost(options, exec) {
  let host = nominationHostContextOf(exec)
  if (options.hostContext && typeof options.hostContext === 'object') host = { ...host, ...options.hostContext }
  if (typeof options.resolveHostContext === 'function') {
    try {
      const resolved = await options.resolveHostContext(exec)
      if (resolved === null || typeof resolved !== 'object') return {}
      host = { ...host, ...resolved }
    } catch { return {} }
  }
  return host && typeof host === 'object' ? host : {}
}

function unwrapM4(candidate) {
  if (!candidate || typeof candidate !== 'object') return null
  if (candidate.candidates && typeof candidate.candidates.nominate === 'function') return candidate
  if (candidate.m4 && candidate.m4.candidates && typeof candidate.m4.candidates.nominate === 'function') return candidate.m4
  if (candidate.actor && candidate.actor.m4 && candidate.actor.m4.candidates && typeof candidate.actor.m4.candidates.nominate === 'function') return candidate.actor.m4
  return null
}

async function resolveM4(options) {
  try {
    if (options.getM4 !== undefined) {
      const value = typeof options.getM4 === 'function' ? await options.getM4() : options.getM4
      return unwrapM4(value)
    }
    if (options.m4 !== undefined) return unwrapM4(options.m4)
    if (options.actor !== undefined) return unwrapM4(options.actor)
    if (options.runtime !== undefined) {
      const runtime = options.runtime
      const direct = unwrapM4(runtime)
      if (direct) return direct
      if (typeof runtime.getRuntime === 'function') return unwrapM4(await runtime.getRuntime())
      if (typeof runtime.getM4 === 'function') return unwrapM4(await runtime.getM4())
    }
  } catch { /* unavailable is reported without leaking internals */ }
  return null
}

function responseFor(result) {
  if (!result || typeof result !== 'object' || typeof result.outcome !== 'string') {
    return { status: 'rejected', memory_id: null, candidate_id: null, message: '提名结果不可用；未声称任何记忆已写入或保护。' }
  }
  const outcome = result.outcome
  const candidateId = safeId(result.candidateId)
  const memoryId = safeId(result.memoryId ?? result.ruleId)
  if (outcome === 'auto_pinned') return { status: 'auto_pinned', memory_id: memoryId, ...(candidateId ? { candidate_id: candidateId } : {}), message: SAFE_MESSAGES.auto_pinned }
  if (outcome === 'registered_pending_rule') return { status: 'registered_pending_rule', ...(memoryId ? { memory_id: memoryId } : {}), ...(candidateId ? { candidate_id: candidateId } : {}), message: SAFE_MESSAGES.registered_pending_rule }
  if (outcome === 'shadow_would_auto_pin') return { status: 'shadow_would_auto_pin', ...(candidateId ? { candidate_id: candidateId } : {}), message: SAFE_MESSAGES.shadow_would_auto_pin }
  if (outcome === 'duplicate_noop') return { status: 'accepted', ...(memoryId || safeId(result.duplicateOf) ? { memory_id: memoryId || safeId(result.duplicateOf) } : {}), ...(candidateId ? { candidate_id: candidateId } : {}), message: SAFE_MESSAGES.duplicate_noop }
  if (outcome === 'accepted' || outcome === 'created_unpinned' || outcome === 'created' || outcome === 'recorded_unpinned') {
    return { status: 'accepted', ...(memoryId ? { memory_id: memoryId } : {}), ...(candidateId ? { candidate_id: candidateId } : {}), message: SAFE_MESSAGES[outcome] || SAFE_MESSAGES.accepted }
  }
  if (outcome === 'rejected') return { status: 'rejected', ...(candidateId ? { candidate_id: candidateId } : {}), message: SAFE_MESSAGES.rejected }
  return { status: 'rejected', ...(candidateId ? { candidate_id: candidateId } : {}), message: '该提名未被接受；未声称任何记忆已写入或保护。' }
}

export function createNominationService(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('createNominationService requires a trusted options object')
  const safeOptions = { ...options }
  // Configuration only: untrusted args and the per-call host context cannot choose or overwrite the owner.
  const autoPinOwnerUserId = trustedAutoPinOwner(safeOptions.autoPinOwnerUserId)
  async function execute(untrustedArgs, exec) {
    const cloned = rawArgsClone(untrustedArgs)
    const args = untrustedArgs === undefined ? {} : untrustedArgs
    const host = await trustedHost(safeOptions, exec)
    const rawPolicy = safeOptions.policy && typeof safeOptions.policy === 'object' && !Array.isArray(safeOptions.policy) ? safeOptions.policy : {}
    const effectiveMode = safeOptions.mode === undefined ? (rawPolicy.mode === undefined ? 'on' : rawPolicy.mode) : safeOptions.mode
    const policyInput = { ...rawPolicy, mode: effectiveMode, ...(safeOptions.enabled === false ? { enabled: false } : {}) }
    const normalizedPolicy = normalizeNominationPolicy(policyInput)
    let evidenceLookup = null
    if (typeof safeOptions.resolveEvidence === 'function') {
      const refs = Array.isArray(args && args.sourceRefs) ? args.sourceRefs : []
      try { evidenceLookup = await safeOptions.resolveEvidence(refs, { hostContext: host, exec }) } catch { evidenceLookup = null }
    } else if (safeOptions.evidenceLookup !== undefined) {
      evidenceLookup = safeOptions.evidenceLookup
    } else if (options.evidenceLookup === undefined) {
      evidenceLookup = createHostEvidenceLookup(exec, host)
    }
    // validateNomination treats args as untrusted and reads only its five-field whitelist.
    const validation = validateNomination({ args, hostContext: host, mode: effectiveMode, policy: policyInput, evidenceLookup })
    const invokingToolId = pickString(host.invokingToolId, 256)
    if (invokingToolId === '') {
      return { status: 'rejected', memory_id: null, candidate_id: null, message: '缺少可信宿主工具调用标识，提名未受理。' }
    }
    const sessionId = pickString(host.sessionId, 256) || null
    const workspaceKey = typeof host.workspaceKey === 'string' ? normalizeWorkspaceKey(host.workspaceKey) : ''
    const threadId = pickString(host.threadId, 512) || null
    const projectKey = pickString(host.projectKey, 512) || null
    let turnId = null
    if (typeof host.turnId === 'string' && host.turnId.trim() !== '' && host.turnId.length <= 128) turnId = host.turnId.trim()
    else if (Number.isSafeInteger(host.turnId)) turnId = String(host.turnId)
    const safePolicy = normalizedPolicy.ok
      ? { version: normalizedPolicy.policy.version, autoPinKinds: [...normalizedPolicy.policy.autoPinKinds], maxAutoPinsPerSessionHour: normalizedPolicy.policy.maxAutoPinsPerSessionHour, maxAutoPinsPerTurn: normalizedPolicy.policy.maxAutoPinsPerTurn }
      : { version: NOMINATION_POLICY_VERSION, autoPinKinds: ['preference', 'commitment'], maxAutoPinsPerSessionHour: 20, maxAutoPinsPerTurn: 5 }
    const storageMode = normalizedPolicy.ok && normalizedPolicy.policy.mode === 'shadow' ? 'shadow' : 'on'
    const normalized = validation.decision === 'reject' ? null : validation.normalized
    const input = {
      version: 1,
      sourceToolCallId: invokingToolId,
      rawArgsHash: cloned.rawArgsHash,
      rawArgs: cloned.rawArgs,
      sessionId,
      workspaceKey,
      threadId,
      projectKey,
      turnId,
      actorKind: 'model',
      actorId: 'model:' + invokingToolId,
      mode: storageMode,
      policy: safePolicy,
      validation: { decision: validation.decision, rejectCode: validation.rejectCode ?? null, normalized },
      ...(autoPinOwnerUserId === null ? {} : { autoPinOwnerUserId }),
    }
    const m4 = await resolveM4(safeOptions)
    if (!m4) return { status: 'rejected', memory_id: null, candidate_id: null, message: '提名服务暂不可用，未写入任何记忆。' }
    try {
      const result = await m4.candidates.nominate(input)
      return responseFor(result)
    } catch {
      return { status: 'rejected', memory_id: null, candidate_id: null, message: '提名未能完成，未声称任何记忆已写入或保护。' }
    }
  }
  return Object.freeze({ version: NOMINATION_SERVICE_VERSION, execute, nominate: execute })
}

export default createNominationService
