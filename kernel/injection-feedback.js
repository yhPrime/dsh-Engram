/**
 * P2-2 / P2-3 纯函数：注入负反馈分账与去重生命周期。
 *
 * 这里不读写磁盘、不碰真实经验库，也不改 G / outcome / helped / hurt 账本：
 * 注入反馈只回答「用户明确说这条注入无关/过时」——与用后反馈（helped/hurt）分账。
 * 是否在召回/注入里执行降权或隔离，由读侧（lead 接线）按这里导出的规则决定。
 */

export const INJECTION_SIGNALS = Object.freeze(['irrelevant', 'outdated'])

/** 一次 irrelevant 的排序乘子（不改 G）；两次及以上隔离。 */
export const INJECTION_IRRELEVANT_ONCE_MULTIPLIER = 0.5

/** 行内注入反馈审计的保留条数。 */
export const INJECTION_FEEDBACK_LOG_LIMIT = 20

function feedbackStateOf(row) {
  const state = row && typeof row === 'object' ? row.injectionFeedback : null
  return state && typeof state === 'object' ? state : null
}

/** 读取一条经验的注入负反馈计数（缺省/脏数据归零）。 */
export function injectionCountsOf(row) {
  const state = feedbackStateOf(row)
  const irrelevant = Math.max(0, Math.trunc(Number(state?.irrelevant) || 0))
  const outdated = Math.max(0, Math.trunc(Number(state?.outdated) || 0))
  return { irrelevant, outdated }
}

/**
 * 读侧排序规则（纯函数）：注入反馈不影响 G，只给排序/注入一个确定性的惩罚或隔离理由。
 * - outdated >= 1 → 隔离，reason='injection-outdated'
 * - irrelevant >= 2 → 隔离，reason='injection-negative'
 * - irrelevant === 1 → 不隔离，乘子 0.5
 * - 其余 → 不隔离，乘子 1
 */
export function rankPenaltyOf(row) {
  const { irrelevant, outdated } = injectionCountsOf(row)
  if (outdated >= 1) return { excluded: true, reason: 'injection-outdated' }
  if (irrelevant >= 2) return { excluded: true, reason: 'injection-negative' }
  if (irrelevant === 1) return { excluded: false, multiplier: INJECTION_IRRELEVANT_ONCE_MULTIPLIER }
  return { excluded: false, multiplier: 1 }
}

/** 供治理/账本读取的隔离理由：null 表示注入反馈不要求隔离。 */
export function injectionGovernanceReasonOf(row) {
  const penalty = rankPenaltyOf(row)
  return penalty.excluded ? penalty.reason : null
}

/**
 * P2-3：清空一个会话的去重状态。
 * 原地 clear Set / 清空数组长度，保留对象引用（passive-recall 的 entry 仍指向同一个 Set）
 * 与容量上限（若调用方在对象/集合上挂了自定义上限属性，也不会被重建丢掉）。
 * @returns {boolean} 是否确实重置了一个 entry
 */
export function resetSessionState(entry) {
  if (entry === null || entry === undefined || typeof entry !== 'object') return false
  for (const key of ['fingerprints', 'seenExperienceIds', 'seenMemoryNodeIds']) {
    const value = entry[key]
    if (value instanceof Set || value instanceof Map) value.clear()
    else if (Array.isArray(value)) value.length = 0
  }
  entry.lastInjectTurn = null
  entry.lastAttemptTurn = null
  return true
}

function resolveSessionId(event, sessionId) {
  if (typeof sessionId === 'string' && sessionId !== '') return sessionId
  if (sessionId && typeof sessionId === 'object') {
    for (const key of ['id', 'sessionId', 'key']) {
      if (typeof sessionId[key] === 'string' && sessionId[key] !== '') return sessionId[key]
    }
  }
  if (event && typeof event === 'object') {
    for (const candidate of [event.sessionId, event.session?.id, event.session?.sessionId, event.payload?.sessionId]) {
      if (typeof candidate === 'string' && candidate !== '') return candidate
    }
  }
  return ''
}

/**
 * P2-3：host 会话生命周期事件入口（纯确定、无 I/O）。
 *   { type: 'compaction/end', error?, compactionId? } 且无 error → 重置该会话去重状态
 *   { type: 'session/disposed' } → 从 state 删除该会话
 *   其余（含带 error 的 compaction/end）→ 忽略
 * 支持 (state, event, sessionId)，sessionId 可为字符串或带 id/sessionId 的 session 对象；
 * 也支持 host 的 (state, { session, event }) 传参对象。
 * @param {Map<string, object>} state
 * @param {object} eventOrWrapper
 * @param {string|object} [sessionId]
 * @returns {boolean} 是否处理了该事件（真正重置/删除）
 */
export function onSessionLifecycle(state, eventOrWrapper, sessionId) {
  if (!state || typeof state.get !== 'function' || typeof state.delete !== 'function') return false
  let event = eventOrWrapper
  let sessionRef = sessionId
  if (event && typeof event === 'object' && typeof event.type !== 'string' && event.event && typeof event.event === 'object') {
    // host 包装形参：{ session, event }
    if (sessionRef === undefined || sessionRef === null || sessionRef === '') sessionRef = event.session
    event = event.event
  }
  if (!event || typeof event !== 'object') return false
  const type = typeof event.type === 'string' ? event.type : ''
  const sid = resolveSessionId(event, sessionRef)
  if (type === 'compaction/end') {
    // 失败的压缩不重置：上下文还在，去重集合继续有效。
    if (event.error !== undefined && event.error !== null && event.error !== false && event.error !== '') return false
    if (sid === '') return false
    const entry = state.get(sid)
    if (!entry || typeof entry !== 'object') return false
    resetSessionState(entry)
    entry.lastCompaction = { compactionId: event.compactionId ?? null, ...(typeof event.at === 'string' ? { at: event.at } : {}) }
    return true
  }
  if (type === 'session/disposed') {
    if (sid === '') return false
    const existed = typeof state.has === 'function' ? state.has(sid) : state.get(sid) !== undefined
    state.delete(sid)
    return existed
  }
  return false
}
