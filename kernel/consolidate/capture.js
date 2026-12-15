/**
 * GAM 管线审计与回合末补采的纯辅助（无 IO、无状态）。
 *
 * 审计只输出错误码，绝不输出 error.message / 原话正文；补采判定只关心
 * 「这一回合的 assistant/message 是否已经落到可读位置」，不接触 LLM。
 */

/** 默认延迟重读档位：宿主 JSONL 会话文件对 live 事件最多批处理 200ms 才刷盘。
 * 首读在 turn-stopping 当下，之后按这些延迟补读；总等待约 3.7s，有界。 */
export const DEFAULT_CAPTURE_DELAYS_MS = Object.freeze([200, 500, 1000, 2000])

const CODE_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/

function cleanCode(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return CODE_RE.test(trimmed) ? trimmed : ''
}

/** 只从错误对象取稳定错误码（绝不回显 message）。 */
export function errorCodeOf(error) {
  if (!error || typeof error !== 'object') return 'UNKNOWN'
  const code = cleanCode(error.code)
  if (code) return code
  const causeCode = error.cause && typeof error.cause === 'object' ? cleanCode(error.cause.code) : ''
  if (causeCode) return causeCode
  const name = cleanCode(error.name)
  if (name && name !== 'Error') return name
  return 'UNKNOWN'
}

/** 从 consolidatePending 的单条 result 取错误码（不取 message）。 */
export function resultErrorCode(result) {
  if (!result || typeof result !== 'object') return ''
  const err = result.error
  if (typeof err === 'string') return cleanCode(err)
  if (err && typeof err === 'object') {
    const code = cleanCode(err.code) || cleanCode(err.name)
    if (code) return code
  }
  return cleanCode(result.errorCode) || cleanCode(result.code)
}

function isFailureResult(result) {
  if (!result || typeof result !== 'object') return false
  // ok:true（包括 LLM 失败后规则回退成功）不是失败；error 字段只作说明。
  if (result.ok === true) return false
  if (result.ok === false) return true
  return result.status === 'failed' || result.status === 'retry' || result.status === 'quarantined' || result.quarantined === true
}

function countOf(value, fallback) {
  if (value === undefined || value === null) return fallback
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.trunc(number)) : fallback
}

/** 统一 consolidatePending 回执为本轮审计计数；旧回执没有的字段按 0 处理。 */
export function summarizeConsolidation(consolidated, options = {}) {
  const results = consolidated && Array.isArray(consolidated.results) ? consolidated.results : []
  const failures = results.filter(isFailureResult)
  const fallbackResults = results.filter((item) => item && item.ok === true && (item.source === 'fallback' || item.degraded === true))
  const previousPending = countOf(
    consolidated && consolidated.previousPending,
    countOf(options.previousPending, 0),
  )
  const pendingAfterFallback = countOf(options.pendingAfterFallback, previousPending)
  const processed = countOf(consolidated && (consolidated.processed ?? consolidated.attempted), results.length)
  const completed = countOf(consolidated && consolidated.completed, 0)
  const failed = countOf(consolidated && consolidated.failed, failures.length)
  const retried = countOf(
    consolidated && consolidated.retried,
    failures.filter((item) => item.status === 'retry').length,
  )
  const quarantined = countOf(
    consolidated && consolidated.quarantined,
    failures.filter((item) => item.status === 'quarantined' || item.quarantined === true).length,
  )
  const pendingAfter = countOf(consolidated && consolidated.pendingAfter, pendingAfterFallback)
  const errorCodes = []
  for (const failure of failures) {
    const code = resultErrorCode(failure) || 'UNKNOWN'
    if (!errorCodes.includes(code)) errorCodes.push(code)
  }
  const fallbackErrorCodes = []
  for (const fallback of fallbackResults) {
    const code = resultErrorCode(fallback) || 'UNKNOWN'
    if (!fallbackErrorCodes.includes(code)) fallbackErrorCodes.push(code)
  }
  return {
    processed, completed, failed, retried, quarantined, pendingAfter, previousPending, errorCodes,
    fallbacks: fallbackResults.length,
    fallbackErrorCodes,
  }
}

/** fresh=0 或没有巩固批时的同形零值计数。 */
export function idleSummary(pending = 0) {
  const backlog = countOf(pending, 0)
  return {
    processed: 0,
    completed: 0,
    failed: 0,
    retried: 0,
    quarantined: 0,
    pendingAfter: backlog,
    previousPending: backlog,
    errorCodes: [],
    fallbacks: 0,
    fallbackErrorCodes: [],
  }
}

/** 管线审计行：保留 fresh/processed，新增 counts；有失败才追加 errors=<code>（去重），
 * 有 LLM 降级/规则回退成功时追加 fallbacks=<n> fallbackErrors=<codes>（只输出清洗后的码）。 */
export function formatPipelineAudit({ sessionId, fresh, summary }) {
  const s = summary || idleSummary(0)
  const freshCount = countOf(fresh, 0)
  let line = `gam pipeline: session=${sessionId} fresh=${freshCount} previousPending=${s.previousPending} attempted=${s.processed} completed=${s.completed} failed=${s.failed} retried=${s.retried} quarantined=${s.quarantined} pendingAfter=${s.pendingAfter} processed=${s.processed}`
  if (Array.isArray(s.errorCodes) && s.errorCodes.length > 0) line += ` errors=${s.errorCodes.join(',')}`
  const fallbacks = countOf(s.fallbacks, 0)
  if (fallbacks > 0) {
    const codes = []
    if (Array.isArray(s.fallbackErrorCodes)) {
      for (const item of s.fallbackErrorCodes) {
        const code = cleanCode(item)
        if (code && !codes.includes(code)) codes.push(code)
      }
    }
    line += ` fallbacks=${fallbacks} fallbackErrors=${codes.length > 0 ? codes.join(',') : 'UNKNOWN'}`
  }
  // 旧消费方仍看 pending（批前活跃积压），放最后避免干扰新字段顺序。
  line += ` pending=${s.previousPending}`
  return line
}

export function captureTurnTag(turn) {
  const number = Number(turn)
  return Number.isFinite(number) && number > 0 ? String(Math.trunc(number)) : 'unknown'
}

/**
 * 判定本回合的最后助手答复是否已经可读（即本回合是否已完整落盘）。
 * snapshot: { utterances, events? }；events 是宿主原始会话事件（默认读盘路径提供）；
 * 注入 loadUtterances 时没有 events，退化为按 utterances 判定。
 * - 真实事件路径有 payload turn：必须看到本回合的 turn/end 才算已落盘。
 *   宿主每个 step 都会 append assistant/message（带同一 turn、不同 step；工具调用中间的
 *   答复也带文本），所以仅看到 assistant/message 可能是中间 step，不能证明最终答复已刷盘。
 *   宿主在 turn-stopping 全部监听器返回后才 append turn/end（agent.ts turn() finally），
 *   持久化按事件顺序追加：turn/end 可读 => 它之前的最终 assistant/message 一定可读。
 *   这对「中间 assistant 已落盘、最终答复仍在 200ms 写缓冲」的情况不会误判。
 * - 注入 utterances 路径：assistant 带 turn 元数据时要求存在 assistant.turn === turn；
 *   assistant 全都没有 turn 元数据时退化为「最后一条是 assistant」。
 * - 无 payload turn：最后一条是 assistant 即视为已落。
 */
export function assistantLanded(snapshot, turn) {
  const safe = snapshot && typeof snapshot === 'object' ? snapshot : { utterances: [] }
  const utterances = Array.isArray(safe.utterances) ? safe.utterances : []
  const events = Array.isArray(safe.events) ? safe.events : null
  const target = Number(turn)
  const hasTurn = Number.isFinite(target) && target > 0
  if (events && hasTurn) {
    for (const event of events) {
      if (!event || typeof event !== 'object') continue
      if (event.type === 'turn/end' && event.data && Number(event.data.turn) === target) return true
    }
    return false
  }
  if (utterances.length === 0) return false
  const last = utterances[utterances.length - 1]
  if (!hasTurn) return Boolean(last && last.role === 'assistant')
  const assistants = utterances.filter((item) => item && item.role === 'assistant')
  if (assistants.length === 0) return false
  const hasTurnMeta = assistants.some((item) => {
    const value = Number(item.turn)
    return item.turn !== null && item.turn !== undefined && Number.isFinite(value) && value > 0
  })
  if (!hasTurnMeta) return Boolean(last && last.role === 'assistant')
  return assistants.some((item) => Number(item.turn) === target)
}

/** 规范化补采延迟档位；非法/空值回落默认，保证有界。 */
export function captureDelaysOf(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 16) return [...DEFAULT_CAPTURE_DELAYS_MS]
  const delays = []
  for (const item of value) {
    const number = Number(item)
    if (!Number.isFinite(number) || number < 0) return [...DEFAULT_CAPTURE_DELAYS_MS]
    delays.push(Math.min(Math.trunc(number), 60000))
  }
  return delays
}
