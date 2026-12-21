/**
 * m4-hard-erase-lifecycle — fail-closed orchestration for online hard erase.
 *
 * The controller owns ONLY the order of operations. It does not inspect or mutate
 * runtime internals, does not kill processes/workers and does not fabricate an
 * erased receipt. A trusted host supervisor supplies three narrow operations:
 *
 *   quiesce(session, ctx) -> atomically stop admitting new work, then wait until
 *                           all admitted work has drained (reject if not possible).
 *   close(session, ctx)   -> close the old runtime and its unique writer actor
 *                           (resolves only after release is complete).
 *   reopen(ctx)           -> create a FRESH runtime + writer, rebind all public
 *                           dependencies/event hooks, resume admission, return it.
 *
 * The supervisor must make reopen atomic: if it rejects, no partially opened
 * runtime may remain serving or holding the writer lock. quiesce must be safe to
 * call while work is arriving; a timeout is fail-closed and never retried here.
 *
 * After close the controller checks the on-disk writer lock. Any active OR
 * malformed lock stops the workflow; the controller never steals a lock or kills
 * a process. Only when no writer is active is adapter.confirm invoked.
 *
 * Recovery:
 * - A known pre-execution adapter rejection reopens a fresh runtime automatically.
 * - If erasure succeeded but reopen fails, state is recovery-required with
 *   reopenAllowed=true. retryReopen({confirm:true}) ONLY reopens; never repeats
 *   erasure and never needs the one-time erase token again.
 * - Ambiguous failures (quiesce/close/lock/erase timeout or unclassified error)
 *   stay closed and fail-closed; reopenAllowed=false. The operator must inspect
 *   the host and the hard-erase certificate/recovery state before starting over.
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { detectActiveWriter } from '../persistence/backup.js'
import { HARD_ERASE_UI_CODES } from './hard-erase-ui-adapter.js'

export const HARD_ERASE_LIFECYCLE_VERSION = 'm4-hard-erase-lifecycle-v1'
export const HARD_ERASE_LIFECYCLE_CODES = Object.freeze({
  INVALID_INPUT: 'M4_ERASE_LIFECYCLE_INVALID_INPUT',
  NOT_READY: 'M4_ERASE_LIFECYCLE_NOT_READY',
  BUSY: 'M4_ERASE_LIFECYCLE_BUSY',
  QUIESCE_FAILED: 'M4_ERASE_LIFECYCLE_QUIESCE_FAILED',
  QUIESCE_TIMEOUT: 'M4_ERASE_LIFECYCLE_QUIESCE_TIMEOUT',
  CLOSE_FAILED: 'M4_ERASE_LIFECYCLE_CLOSE_FAILED',
  CLOSE_TIMEOUT: 'M4_ERASE_LIFECYCLE_CLOSE_TIMEOUT',
  WRITER_STILL_ACTIVE: 'M4_ERASE_LIFECYCLE_WRITER_STILL_ACTIVE',
  ERASE_REJECTED: 'M4_ERASE_LIFECYCLE_ERASE_REJECTED',
  ERASE_INDETERMINATE: 'M4_ERASE_LIFECYCLE_ERASE_INDETERMINATE',
  REOPEN_FAILED: 'M4_ERASE_LIFECYCLE_REOPEN_FAILED',
  REOPEN_TIMEOUT: 'M4_ERASE_LIFECYCLE_REOPEN_TIMEOUT',
  REOPEN_VERIFY_FAILED: 'M4_ERASE_LIFECYCLE_REOPEN_VERIFY_FAILED',
  RECOVERY_REQUIRED: 'M4_ERASE_LIFECYCLE_RECOVERY_REQUIRED',
})

export const HARD_ERASE_LIFECYCLE_DEFAULT_TIMEOUTS = Object.freeze({
  quiesceMs: 15000, closeMs: 30000, eraseMs: 120000, reopenMs: 30000,
})
export const HARD_ERASE_LIFECYCLE_STATES = Object.freeze({
  READY: 'ready', BUSY: 'busy', RECOVERY_REQUIRED: 'recovery-required',
})

export class HardEraseLifecycleError extends Error {
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'HardEraseLifecycleError'
    this.code = code
    this.stage = options.stage || null
    this.backendCode = options.backendCode || null
    this.retryable = options.retryable === true
    this.recoveryRequired = options.recoveryRequired === true
    this.reopened = options.reopened === true
    if (options.receipt !== undefined && options.receipt !== null) this.erasedReceipt = clone(options.receipt)
    if (options.details !== undefined) this.details = deepFreeze(clone(options.details))
  }
}

const MESSAGES = Object.freeze({
  [HARD_ERASE_LIFECYCLE_CODES.NOT_READY]: '记忆运行时当前不可用于新的擦除确认；未修改任何记忆，请先核对控制器状态。',
  [HARD_ERASE_LIFECYCLE_CODES.BUSY]: '另一个硬擦除或重开操作正在进行；本次未修改任何记忆。',
  [HARD_ERASE_LIFECYCLE_CODES.QUIESCE_FAILED]: '未能确认运行时已停止接收新工作；本轮没有执行擦除，也不会自动重开。',
  [HARD_ERASE_LIFECYCLE_CODES.QUIESCE_TIMEOUT]: '等待运行时停止接收新工作超时；本轮没有执行擦除，状态需人工核对。',
  [HARD_ERASE_LIFECYCLE_CODES.CLOSE_FAILED]: '未能确认旧运行时与写者已关闭；本轮没有执行擦除，也不会自动重开。',
  [HARD_ERASE_LIFECYCLE_CODES.CLOSE_TIMEOUT]: '等待旧运行时与写者关闭超时；本轮没有执行擦除，状态需人工核对。',
  [HARD_ERASE_LIFECYCLE_CODES.WRITER_STILL_ACTIVE]: '旧写者锁仍显示活动；未执行擦除，不会强制结束任何进程或接管锁。',
  [HARD_ERASE_LIFECYCLE_CODES.ERASE_REJECTED]: '擦除被拒绝或前置校验未通过；本次未完成擦除，运行时已重新打开。',
  [HARD_ERASE_LIFECYCLE_CODES.ERASE_INDETERMINATE]: '擦除结果不确定或未确认完成；运行时保持关闭，未自动重开。请先核对证书与恢复状态，不要假定成功。',
  [HARD_ERASE_LIFECYCLE_CODES.REOPEN_FAILED]: '数据处理已完成，但新运行时未能重新打开并接回依赖；请显式重试重开，不要假定服务已恢复。',
  [HARD_ERASE_LIFECYCLE_CODES.REOPEN_TIMEOUT]: '等待新运行时重新打开超时；请先核对是否已有新写者，再显式重试重开。',
  [HARD_ERASE_LIFECYCLE_CODES.REOPEN_VERIFY_FAILED]: '新运行时未通过可用性或依赖接回校验；请先核对状态，再显式重试重开。',
  [HARD_ERASE_LIFECYCLE_CODES.RECOVERY_REQUIRED]: '运行时处于不可自动恢复的状态；请先按宿主诊断核对，控制器不会盲重试或假定成功。',
})

// HardEraseUiError codes which, by adapter construction, mean no erase was
// executed. VERSION_CONFLICT is included only with its explicit low-level
// version/scope conflict backend code; generic/ambiguous storage errors are not.
const PRE_EXECUTION_UI_CODES = new Set([
  HARD_ERASE_UI_CODES.INVALID_INPUT, HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED,
  HARD_ERASE_UI_CODES.NOT_FOUND, HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN,
  HARD_ERASE_UI_CODES.KIND_UNSUPPORTED, HARD_ERASE_UI_CODES.HASH_MISMATCH,
  HARD_ERASE_UI_CODES.RELEASE_NOT_EFFECTIVE, HARD_ERASE_UI_CODES.NOT_MIGRATED,
  HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER,
])
const PRE_EXECUTION_VERSION_BACKENDS = new Set(['M4_ERASE_VERSION_CONFLICT', 'M4_ERASE_SCOPE_MISMATCH'])
const ID_RE = /^[A-Za-z0-9_.:-]{6,160}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/

function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)) }
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}
function isPlain(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
function invalid(message) { return new HardEraseLifecycleError(HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT, message, { stage: 'validate' }) }
function assertOnlyKeys(value, allowed, what) {
  if (!isPlain(value)) throw invalid(what + '必须是普通对象。')
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw invalid(what + '包含不支持的字段。')
}
function normalizeTimeouts(raw) {
  if (raw === undefined) return { ...HARD_ERASE_LIFECYCLE_DEFAULT_TIMEOUTS }
  assertOnlyKeys(raw, Object.keys(HARD_ERASE_LIFECYCLE_DEFAULT_TIMEOUTS), '超时配置')
  const out = { ...HARD_ERASE_LIFECYCLE_DEFAULT_TIMEOUTS }
  for (const key of Object.keys(out)) {
    if (raw[key] === undefined) continue
    const n = raw[key]
    if (!Number.isSafeInteger(n) || n < 1 || n > 3600000) throw invalid('超时配置 ' + key + ' 必须是 1..3600000 毫秒的整数。')
    out[key] = n
  }
  return out
}
function normalizeId(value) {
  if (typeof value !== 'string') throw invalid('需要有效的记忆标识。')
  const id = value.trim()
  if (!ID_RE.test(id)) throw invalid('需要有效的记忆标识。')
  return id
}
function normalizeConfirmInput(input) {
  assertOnlyKeys(input, ['id', 'eraseToken', 'userId', 'confirm'], '擦除确认请求')
  if (input.confirm !== true) throw new HardEraseLifecycleError(HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT, '执行硬擦除需要明确确认 confirm:true；本次未修改任何记忆。', { stage: 'validate' })
  const id = normalizeId(input.id)
  if (typeof input.eraseToken !== 'string' || !input.eraseToken.trim() || input.eraseToken.length > 4096 || CONTROL_RE.test(input.eraseToken)) throw invalid('缺少有效的擦除确认令牌，请重新预览。')
  if (input.userId !== undefined && (typeof input.userId !== 'string' || input.userId.length > 260)) throw invalid('操作者标识格式无效。')
  return { id, eraseToken: input.eraseToken, ...(input.userId === undefined ? {} : { userId: input.userId }), confirm: true }
}
function sanitizeReceipt(receipt) {
  if (!isPlain(receipt)) return null
  const safe = clone(receipt)
  delete safe.eraseToken
  return safe
}
function safeStamp(nowFn) {
  try { const n = Number(nowFn()); return Number.isFinite(n) ? new Date(Math.floor(n)).toISOString() : null } catch { return null }
}
const TIMEOUT = Symbol('timeout')
async function bounded(promiseFactory, ms, controller) {
  let timer = null
  try {
    return await Promise.race([
      Promise.resolve().then(promiseFactory),
      new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(TIMEOUT) }, ms) }),
    ])
  } finally { if (timer !== null) clearTimeout(timer) }
}

/**
 * Create one in-process controller. The host must construct a fresh controller
 * after a process restart; durable erase evidence lives in the hard-erase service
 * certificates, not here.
 */
export function createHardEraseLifecycleController(options = {}) {
  const allowedOptions = ['dataDir', 'adapter', 'supervisor', 'session', 'verifyOpen', 'timeouts', 'now']
  if (!isPlain(options)) throw invalid('控制器配置必须是普通对象。')
  for (const key of Object.keys(options)) if (!allowedOptions.includes(key)) throw invalid('控制器配置包含不支持的字段。')
  if (typeof options.dataDir !== 'string' || !options.dataDir.trim()) throw invalid('控制器需要 dataDir。')
  const dataDir = path.resolve(options.dataDir)
  const adapter = options.adapter
  if (!adapter || typeof adapter !== 'object' || typeof adapter.preview !== 'function' || typeof adapter.confirm !== 'function') throw invalid('控制器需要提供 preview/confirm 的硬擦除适配器。')
  const supervisor = options.supervisor
  if (!supervisor || typeof supervisor !== 'object' || typeof supervisor.quiesce !== 'function' || typeof supervisor.close !== 'function' || typeof supervisor.reopen !== 'function') throw invalid('控制器需要提供 quiesce/close/reopen 的可信宿主监督器。')
  if (options.session === null || options.session === undefined || (typeof options.session !== 'object' && typeof options.session !== 'function')) throw invalid('控制器需要当前已打开的运行时会话。')
  if (options.verifyOpen !== undefined && typeof options.verifyOpen !== 'function') throw invalid('verifyOpen 必须是函数。')
  if (options.now !== undefined && typeof options.now !== 'function') throw invalid('now 必须是函数。')
  const verifyOpen = options.verifyOpen || null
  const nowFn = options.now || Date.now
  const timeouts = normalizeTimeouts(options.timeouts)
  const controllerId = 'm4el_' + crypto.randomUUID()
  let currentSession = options.session
  let sessionOpen = true
  let state = HARD_ERASE_LIFECYCLE_STATES.READY
  let phase = 'ready'
  let sessionEpoch = 0
  let totalErases = 0
  let lastStartedAt = null
  let lastCompletedAt = null
  let lastError = null
  let lastReceipt = null
  let pendingReceipt = null
  let reopenAllowed = false
  let lastReason = null
  // Only the latest authorized reopen attempt may verify a fresh session or
  // commit it. A timeout revokes that attempt before the public call rejects;
  // the underlying factory promise may still settle later and must be ignored.
  let reopenAttemptSerial = 0
  let currentReopenAttempt = null

  const policy = deepFreeze({ version: HARD_ERASE_LIFECYCLE_VERSION, scope: 'local-active-store-only', mediaLevelSanitisation: false, externalCopies: 'untouched', timeouts: { ...timeouts } })

  function status() {
    return deepFreeze({
      version: HARD_ERASE_LIFECYCLE_VERSION,
      controllerId,
      state,
      phase,
      busy: state === HARD_ERASE_LIFECYCLE_STATES.BUSY,
      sessionEpoch,
      totalErases,
      reopenAllowed: reopenAllowed === true && state === HARD_ERASE_LIFECYCLE_STATES.RECOVERY_REQUIRED && pendingReceipt !== null,
      lastStartedAt, lastCompletedAt, lastReason,
      lastError: lastError ? clone(lastError) : null,
      lastReceipt: lastReceipt ? clone(lastReceipt) : null,
    })
  }

  function makeError(code, stage, extra = {}) {
    const error = new HardEraseLifecycleError(code, MESSAGES[code] || MESSAGES[HARD_ERASE_LIFECYCLE_CODES.RECOVERY_REQUIRED], {
      stage, backendCode: extra.backendCode || null, retryable: extra.retryable === true,
      recoveryRequired: extra.recoveryRequired === true, reopened: extra.reopened === true,
      receipt: extra.receipt, details: extra.details,
    })
    lastError = { code: error.code, stage: error.stage, backendCode: error.backendCode, retryable: error.retryable, recoveryRequired: error.recoveryRequired, reopened: error.reopened, at: safeStamp(nowFn) }
    lastCompletedAt = lastError.at
    return error
  }

  async function stepCall(step, fn, ms, reason, operationId) {
    const ac = new AbortController()
    const ctx = { reason, operationId, controllerId, step, timeoutMs: ms, signal: ac.signal }
    return bounded(() => fn(currentSession, ctx), ms, ac)
  }

  function checkStepResult(value) {
    if (value && typeof value === 'object') {
      if (value.ok === false || value.drained === false || value.quiesced === false) return false
    }
    return true
  }

  function validFreshSession(candidate) {
    if (candidate === null || candidate === undefined) return false
    if (typeof candidate !== 'object' && typeof candidate !== 'function') return false
    if (candidate === options.session || candidate === currentSession) return false
    try { if (candidate.closed === true) return false } catch { return false }
    try {
      if (typeof candidate.getM4Dependencies === 'function' && candidate.getM4Dependencies() === null) return false
    } catch { return false }
    return true
  }

  async function reopenAndVerify(reason, operationId, priorReceipt) {
    if (currentReopenAttempt !== null) throw new HardEraseLifecycleError(HARD_ERASE_LIFECYCLE_CODES.BUSY, MESSAGES[HARD_ERASE_LIFECYCLE_CODES.BUSY], { stage: 'reopen', retryable: true })
    const attempt = {
      generation: ++reopenAttemptSerial,
      attemptId: 'm4era_' + crypto.randomUUID(),
      ac: new AbortController(),
      revoked: false,
    }
    currentReopenAttempt = attempt
    const isAuthorized = () => currentReopenAttempt === attempt && attempt.revoked !== true && attempt.ac.signal.aborted !== true
    const supersededError = () => new HardEraseLifecycleError(HARD_ERASE_LIFECYCLE_CODES.REOPEN_FAILED, MESSAGES[HARD_ERASE_LIFECYCLE_CODES.REOPEN_FAILED], { stage: 'reopen' })
    phase = 'reopening'
    let fresh
    try {
      const ctx = {
        reason, operationId, controllerId, step: 'reopen', timeoutMs: timeouts.reopenMs,
        signal: attempt.ac.signal, previousSessionClosed: true,
        reopenAttempt: attempt.generation, reopenAttemptId: attempt.attemptId,
      }
      fresh = await bounded(() => supervisor.reopen(ctx), timeouts.reopenMs, {
        abort() {
          // Revoke publication authority BEFORE the caller observes TIMEOUT.
          attempt.revoked = true
          if (currentReopenAttempt === attempt) currentReopenAttempt = null
          attempt.ac.abort()
        },
      })
    } catch (error) {
      // A newer authorized attempt (if any) owns state now; a stale rejection
      // must not overwrite its status or install an error from the old attempt.
      if (currentReopenAttempt !== null && currentReopenAttempt !== attempt) throw supersededError()
      attempt.revoked = true
      if (currentReopenAttempt === attempt) currentReopenAttempt = null
      const timedOut = error === TIMEOUT
      const err = makeError(timedOut ? HARD_ERASE_LIFECYCLE_CODES.REOPEN_TIMEOUT : HARD_ERASE_LIFECYCLE_CODES.REOPEN_FAILED, 'reopen', {
        recoveryRequired: true, receipt: priorReceipt, retryable: true, backendCode: safeBackendCode(error),
      })
      state = HARD_ERASE_LIFECYCLE_STATES.RECOVERY_REQUIRED
      phase = 'reopen-failed'
      reopenAllowed = priorReceipt !== null
      pendingReceipt = priorReceipt || null
      sessionOpen = false
      throw err
    }
    // If timeout/revocation raced with the factory reply, never call verifyOpen
    // and never mutate controller state. The production supervisor closes such
    // a late fresh runtime without registering or publishing it.
    if (!isAuthorized()) throw supersededError()
    let verified = validFreshSession(fresh)
    if (verified && verifyOpen) {
      try { verified = (await verifyOpen(fresh, { previousSession: options.session, sessionEpoch: sessionEpoch + 1, controllerId, status: status(), receipt: priorReceipt ? clone(priorReceipt) : null })) !== false } catch { verified = false }
    }
    if (!isAuthorized()) throw supersededError()
    if (!verified) {
      attempt.revoked = true
      if (currentReopenAttempt === attempt) currentReopenAttempt = null
      const err = makeError(HARD_ERASE_LIFECYCLE_CODES.REOPEN_VERIFY_FAILED, 'verify-reopen', { recoveryRequired: true, receipt: priorReceipt, retryable: true })
      state = HARD_ERASE_LIFECYCLE_STATES.RECOVERY_REQUIRED
      phase = 'reopen-failed'
      reopenAllowed = priorReceipt !== null
      pendingReceipt = priorReceipt || null
      sessionOpen = false
      throw err
    }
    // Synchronous commit: no await between the final authority check above and
    // ready/sessionEpoch becoming the caller's responsibility on return.
    attempt.revoked = true
    currentReopenAttempt = null
    currentSession = fresh
    sessionOpen = true
    sessionEpoch += 1
    return fresh
  }

  function safeBackendCode(error) {
    if (!error || typeof error !== 'object') return null
    if (typeof error.backendCode === 'string' && /^[A-Z][A-Z0-9_]{2,100}$/.test(error.backendCode)) return error.backendCode
    if (typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{2,100}$/.test(error.code)) return error.code
    return null
  }
  function isKnownPreExecutionRejection(error) {
    if (!error || typeof error !== 'object' || typeof error.code !== 'string') return false
    if (!PRE_EXECUTION_UI_CODES.has(error.code)) {
      if (error.code === HARD_ERASE_UI_CODES.VERSION_CONFLICT && PRE_EXECUTION_VERSION_BACKENDS.has(error.backendCode)) return true
      return false
    }
    // An adapter failure code is only trusted as pre-execution when it is an
    // actual exposeMemoryError UI error with a code from the fixed table.
    return error.exposeMemoryError === true && error.name === 'HardEraseUiError'
  }

  async function preview(input = {}) {
    if (state === HARD_ERASE_LIFECYCLE_STATES.BUSY) throw new HardEraseLifecycleError(HARD_ERASE_LIFECYCLE_CODES.BUSY, MESSAGES[HARD_ERASE_LIFECYCLE_CODES.BUSY], { stage: 'preview', retryable: true })
    if (state !== HARD_ERASE_LIFECYCLE_STATES.READY || !sessionOpen) throw new HardEraseLifecycleError(HARD_ERASE_LIFECYCLE_CODES.NOT_READY, MESSAGES[HARD_ERASE_LIFECYCLE_CODES.NOT_READY], { stage: 'preview', recoveryRequired: true })
    return adapter.preview(input)
  }

  async function retryReopen(input = {}) {
    assertOnlyKeys(input, ['confirm', 'reason'], '重开请求')
    if (input.confirm !== true) throw new HardEraseLifecycleError(HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT, '重开运行时需要明确确认 confirm:true；不会重复执行擦除。', { stage: 'validate' })
    if (input.reason !== undefined && (typeof input.reason !== 'string' || input.reason.length > 200 || CONTROL_RE.test(input.reason))) throw invalid('重开原因格式无效。')
    if (state === HARD_ERASE_LIFECYCLE_STATES.BUSY) throw new HardEraseLifecycleError(HARD_ERASE_LIFECYCLE_CODES.BUSY, MESSAGES[HARD_ERASE_LIFECYCLE_CODES.BUSY], { stage: 'reopen', retryable: true })
    if (state !== HARD_ERASE_LIFECYCLE_STATES.RECOVERY_REQUIRED || reopenAllowed !== true || pendingReceipt === null) throw new HardEraseLifecycleError(HARD_ERASE_LIFECYCLE_CODES.NOT_READY, MESSAGES[HARD_ERASE_LIFECYCLE_CODES.NOT_READY], { stage: 'reopen', recoveryRequired: true })
    const prior = pendingReceipt
    const operationId = 'm4elr_' + crypto.randomUUID()
    const reason = input.reason || 'retry-reopen-after-erase'
    state = HARD_ERASE_LIFECYCLE_STATES.BUSY
    phase = 'reopening'
    lastStartedAt = safeStamp(nowFn)
    lastReason = reason
    lastError = null
    try {
      await reopenAndVerify(reason, operationId, prior)
    } catch (error) {
      throw error instanceof HardEraseLifecycleError ? error : makeError(HARD_ERASE_LIFECYCLE_CODES.REOPEN_FAILED, 'reopen', { recoveryRequired: true, receipt: prior, retryable: true })
    }
    state = HARD_ERASE_LIFECYCLE_STATES.READY
    phase = 'done'
    reopenAllowed = false
    pendingReceipt = null
    lastReceipt = sanitizeReceipt(prior)
    lastCompletedAt = safeStamp(nowFn)
    return clone(lastReceipt)
  }

  async function confirm(input = {}) {
    if (state === HARD_ERASE_LIFECYCLE_STATES.BUSY) throw new HardEraseLifecycleError(HARD_ERASE_LIFECYCLE_CODES.BUSY, MESSAGES[HARD_ERASE_LIFECYCLE_CODES.BUSY], { stage: 'confirm', retryable: true })
    if (state !== HARD_ERASE_LIFECYCLE_STATES.READY || !sessionOpen) throw new HardEraseLifecycleError(HARD_ERASE_LIFECYCLE_CODES.NOT_READY, MESSAGES[HARD_ERASE_LIFECYCLE_CODES.NOT_READY], { stage: 'confirm', recoveryRequired: true })
    const normalized = normalizeConfirmInput(input)
    const operationId = 'm4elo_' + crypto.randomUUID()
    const reason = 'user-confirmed-local-hard-erase'
    state = HARD_ERASE_LIFECYCLE_STATES.BUSY
    phase = 'quiescing'
    lastStartedAt = safeStamp(nowFn)
    lastReason = reason
    lastError = null
    lastCompletedAt = null

    // 1. Atomically stop admission, then drain every admitted task.
    try {
      const result = await stepCall('quiesce', (s, ctx) => supervisor.quiesce(s, ctx), timeouts.quiesceMs, reason, operationId)
      if (!checkStepResult(result)) throw new Error('quiesce rejected')
    } catch (error) {
      const timedOut = error === TIMEOUT
      lastCompletedAt = safeStamp(nowFn)
      phase = 'quiesce-failed'
      state = HARD_ERASE_LIFECYCLE_STATES.RECOVERY_REQUIRED
      reopenAllowed = false
      throw makeError(timedOut ? HARD_ERASE_LIFECYCLE_CODES.QUIESCE_TIMEOUT : HARD_ERASE_LIFECYCLE_CODES.QUIESCE_FAILED, 'quiesce', { recoveryRequired: true })
    }

    // 2. Close the old runtime and its unique writer only after confirmed drain.
    phase = 'closing'
    try {
      const result = await stepCall('close', (s, ctx) => supervisor.close(s, ctx), timeouts.closeMs, reason, operationId)
      if (!checkStepResult(result)) throw new Error('close rejected')
    } catch (error) {
      const timedOut = error === TIMEOUT
      lastCompletedAt = safeStamp(nowFn)
      phase = 'close-failed'
      state = HARD_ERASE_LIFECYCLE_STATES.RECOVERY_REQUIRED
      reopenAllowed = false
      throw makeError(timedOut ? HARD_ERASE_LIFECYCLE_CODES.CLOSE_TIMEOUT : HARD_ERASE_LIFECYCLE_CODES.CLOSE_FAILED, 'close', { recoveryRequired: true })
    }
    sessionOpen = false

    // 3. On-disk lock evidence must show no writer. Never steal/kill.
    phase = 'verifying-writer'
    let writer
    try { writer = detectActiveWriter(dataDir) } catch { writer = { active: true, unknown: true } }
    if (!writer || writer.active !== false) {
      lastCompletedAt = safeStamp(nowFn)
      phase = 'writer-lock-still-active'
      state = HARD_ERASE_LIFECYCLE_STATES.RECOVERY_REQUIRED
      reopenAllowed = false
      throw makeError(HARD_ERASE_LIFECYCLE_CODES.WRITER_STILL_ACTIVE, 'verify-writer', { recoveryRequired: true })
    }

    // 4. Offline hard erase while the controller knows the writer is gone.
    phase = 'erasing'
    let receipt = null
    let eraseError = null
    try {
      const eraseAc = new AbortController()
      receipt = await bounded(() => adapter.confirm(normalized), timeouts.eraseMs, eraseAc)
    } catch (error) { eraseError = error }
    if (!eraseError && (!receipt || receipt.erased !== true || receipt.memoryId !== normalized.id || typeof receipt.requestId !== 'string' || !receipt.requestId)) {
      eraseError = new Error('invalid erase receipt')
      receipt = null
    }
    if (eraseError) {
      const timedOut = eraseError === TIMEOUT
      const backendCode = timedOut ? null : safeBackendCode(eraseError)
      const knownRejected = !timedOut && isKnownPreExecutionRejection(eraseError)
      lastCompletedAt = safeStamp(nowFn)
      if (!knownRejected) {
        phase = 'erase-indeterminate'
        state = HARD_ERASE_LIFECYCLE_STATES.RECOVERY_REQUIRED
        reopenAllowed = false
        pendingReceipt = null
        throw makeError(HARD_ERASE_LIFECYCLE_CODES.ERASE_INDETERMINATE, 'erase', { recoveryRequired: true, backendCode })
      }
      // Known pre-execution rejection: old data untouched; reopen a fresh runtime.
      try { await reopenAndVerify('reopen-after-rejected-erase', operationId, null) } catch (reopenError) {
        if (reopenError instanceof HardEraseLifecycleError) {
          reopenError.backendCode = backendCode || reopenError.backendCode
          throw reopenError
        }
        state = HARD_ERASE_LIFECYCLE_STATES.RECOVERY_REQUIRED
        phase = 'reopen-failed'
        throw makeError(HARD_ERASE_LIFECYCLE_CODES.REOPEN_FAILED, 'reopen', { recoveryRequired: true, retryable: true })
      }
      state = HARD_ERASE_LIFECYCLE_STATES.READY
      phase = 'ready'
      reopenAllowed = false
      pendingReceipt = null
      lastCompletedAt = safeStamp(nowFn)
      throw makeError(HARD_ERASE_LIFECYCLE_CODES.ERASE_REJECTED, 'erase', { backendCode, retryable: false, recoveryRequired: false, reopened: true })
    }

    // 5. Erasure was confirmed by a certificate. Reopen + rebind or retain a
    //    recoverable state that can ONLY retry reopen, never repeat erase.
    const sanitized = sanitizeReceipt(receipt)
    totalErases += 1
    try { await reopenAndVerify('reopen-after-hard-erase', operationId, sanitized) } catch (reopenError) {
      if (reopenError instanceof HardEraseLifecycleError) throw reopenError
      throw makeError(HARD_ERASE_LIFECYCLE_CODES.REOPEN_FAILED, 'reopen', { recoveryRequired: true, retryable: true, receipt: sanitized })
    }
    state = HARD_ERASE_LIFECYCLE_STATES.READY
    phase = 'done'
    reopenAllowed = false
    pendingReceipt = null
    lastReceipt = sanitized
    lastCompletedAt = safeStamp(nowFn)
    return clone(lastReceipt)
  }

  return Object.freeze({ version: HARD_ERASE_LIFECYCLE_VERSION, policy, preview, confirm, retryReopen, status })
}

export default createHardEraseLifecycleController
