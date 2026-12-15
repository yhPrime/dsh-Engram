/**
 * GAM P2/P3 运行期接线（计划书 §5，opt-in）：
 *  - agent/turn-stopping 后从会话文件取真人原话，按 2048 tokens 灌入摄入缓冲；
 *  - 有封口页时异步巩固一个 job（LLM 可用走 LLM，不可用回规则）；
 *  - 关闭（consolidation !== 'on'）完全不读会话、不建目录，回到 0.55 行为。
 *
 * 只做「摄入 + 巩固」，不碰经验库；图检索仍由 engram_recall 的既有图路径读取。
 *
 * A4 最后助手答复补采：宿主在 agent/turn-stopping 时 assistant/message 已进入内存
 * Session，但 JSONL 持久化对 live 事件按 200ms 批处理刷盘（见
 * @deepseek-ai/dsh-session-persistence-jsonl storage.ts），因此钩子先同步读一次，
 * 再在后台按有界延迟档位幂等重读，直到本回合 assistant 可读；始终没读到就写
 * unpersisted 审计，并可用 catchUpSession/recoverSession 手动重试。
 */
import { closeGamStore, getGamStore } from '../event/record-bridge.js'
import { findSessionFile } from '../chat-save.js'
import { readSessionEvents } from '../session.js'
import { toUtterances } from '../source/session-source.js'
import { ingestUtterances, openIngest } from './ingest.js'
import { openConsolidator } from './consolidator.js'
import {
  assistantLanded,
  captureDelaysOf,
  captureTurnTag,
  errorCodeOf,
  formatPipelineAudit,
  idleSummary,
  summarizeConsolidation,
} from './capture.js'

export const GAM_PIPELINE_VERSION = 1

function isOn(value) {
  return value === true || String(value === undefined || value === null ? '' : value).trim().toLowerCase() === 'on'
}

/** 每回合最多巩固几页：默认 2，夹在 1–4，非法值回落默认。 */
function jobsPerTurnOf(config) {
  const number = Number(config && config.consolidationJobsPerTurn)
  if (!Number.isFinite(number)) return 2
  return Math.max(1, Math.min(4, Math.trunc(number)))
}

function auditLine(audit, line) {
  try {
    if (typeof audit === 'function') audit(line)
  } catch {
    // 审计失败不影响主流程。
  }
}

function sessionOf(payload) {
  if (payload === null || payload === undefined) return ''
  if (typeof payload === 'string') return payload
  const agent = payload.agent && typeof payload.agent === 'object' ? payload.agent : null
  if (agent && typeof agent.id === 'string' && agent.id !== '') return agent.id
  if (typeof payload.sessionId === 'string' && payload.sessionId !== '') return payload.sessionId
  const session = payload.session && typeof payload.session === 'object' ? payload.session : null
  if (session && typeof session.id === 'string' && session.id !== '') return session.id
  return ''
}

/** 从会话事件里取 cwd：兼容真实 DSH v4 首事件顶层 cwd、旧夹具 data.cwd、session/header、session/created 等形状；取不到返回 null。 */
export function sessionCwdOfEvents(events) {
  const list = Array.isArray(events) ? events : []
  const readOf = (event) => {
    if (!event || typeof event !== 'object') return ''
    const holders = [event, event.data, event.metadata, event.header, event.payload]
    for (const holder of holders) {
      if (!holder || typeof holder !== 'object') continue
      if (typeof holder.cwd === 'string' && holder.cwd.trim() !== '') return holder.cwd.trim()
    }
    // 少数形状把会话头包在 data.session / data.payload 下。
    const nested = event.data && typeof event.data === 'object' ? [event.data.session, event.data.payload, event.data.header] : []
    for (const holder of nested) {
      if (holder && typeof holder === 'object' && typeof holder.cwd === 'string' && holder.cwd.trim() !== '') return holder.cwd.trim()
    }
    return ''
  }
  const isHeaderType = (type) => typeof type === 'string' && (type === 'session' || type === 'session/header' || type === 'session/created' || type === 'session/started')
  for (const event of list) {
    if (!event || typeof event !== 'object' || !isHeaderType(event.type)) continue
    const cwd = readOf(event)
    if (cwd !== '') return cwd
  }
  for (const event of list) {
    const cwd = readOf(event)
    if (cwd !== '') return cwd
  }
  return null
}

function turnOf(value) {
  if (value === undefined || value === null || value === '') return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

/**
 * 运行期流水线。options:
 *  - config: createConfigView 的配置
 *  - dataDirOf(): 当前数据根
 *  - audit(line)
 *  - ctx: 宿主插件上下文（用于取 llm；没有则只走规则巩固）
 *  - llm: 测试注入；undefined=尝试宿主，null=禁用 LLM
 *  - loadUtterances(sessionId): 测试注入的会话读取；默认读会话文件
 *  - captureDelaysMs: 延迟补读档位（测试可注入短延迟，默认 [200,500,1000,2000]）
 *  - setTimeout / clearTimeout: 可注入计时器，便于离线测试与关停
 */
export function createGamPipeline(options = {}) {
  const config = options.config || {}
  const audit = options.audit
  const dataDirOf = typeof options.dataDirOf === 'function' ? options.dataDirOf : () => ''
  const ctx = options.ctx || null
  if (!isOn(config.consolidation)) {
    return {
      disabled: true,
      reason: 'consolidation=off',
      onTurnStopping: () => Promise.resolve(null),
      ingestSession: () => Promise.resolve(null),
      catchUpSession: () => Promise.resolve(null),
      recoverSession: () => Promise.resolve(null),
      whenIdle: () => Promise.resolve(null),
      close: () => {},
    }
  }

  const setTimeoutFn = typeof options.setTimeout === 'function'
    ? options.setTimeout
    : (fn, ms) => setTimeout(fn, ms)
  const clearTimeoutFn = typeof options.clearTimeout === 'function'
    ? options.clearTimeout
    : (handle) => clearTimeout(handle)
  const captureDelays = captureDelaysOf(options.captureDelaysMs ?? options.captureRetryDelaysMs)

  let closed = false
  let hostChatPromise = null
  let hostLlm = null
  let hostRoute = null

  // 单写者串行队列：并发/重入的回合与延迟补采都排队，不再 busy skip 丢弃。
  const queue = []
  let processing = false
  const timers = new Set()
  let idleWaiters = []

  function isIdle() {
    return !processing && queue.length === 0 && timers.size === 0
  }

  function settleIdle() {
    if (!isIdle()) return
    const waiters = idleWaiters
    idleWaiters = []
    for (const resolve of waiters) resolve()
  }

  function whenIdle() {
    if (isIdle()) return Promise.resolve()
    return new Promise((resolve) => { idleWaiters.push(resolve) })
  }

  function enqueue(task) {
    return new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject })
      pump()
    })
  }

  function pump() {
    if (processing) return
    const next = queue.shift()
    if (!next) {
      settleIdle()
      return
    }
    processing = true
    Promise.resolve()
      .then(() => (closed ? { skipped: true, reason: 'closed' } : next.task()))
      .then(
        (value) => { next.resolve(value) },
        (error) => { next.reject(error) },
      )
      .finally(() => {
        processing = false
        pump()
      })
  }

  async function loadSnapshot(sessionId) {
    if (typeof options.loadUtterances === 'function') {
      const utterances = await options.loadUtterances(sessionId)
      return { utterances: Array.isArray(utterances) ? utterances : [], events: null, cwd: null }
    }
    const file = findSessionFile(sessionId, { sessionsRoot: config.sessionsRoot })
    if (file === '') return { utterances: [], events: null, file: '', cwd: null }
    const events = readSessionEvents(file)
    return { utterances: toUtterances(events), events, file, cwd: sessionCwdOfEvents(events) }
  }

  async function resolveLlm() {
    if (options.llm !== undefined) return options.llm
    if (ctx === null || typeof ctx.get !== 'function') return null
    if (!hostLlm) {
      try {
        hostLlm = ctx.get('llm')
      } catch {
        hostLlm = null
      }
    }
    if (!hostLlm || typeof hostLlm.stream !== 'function') return null
    if (hostChatPromise === null) {
      hostChatPromise = import('../../channel/host.mjs').catch(() => null)
    }
    const host = await hostChatPromise
    if (!host || typeof host.hostChat !== 'function') return null
    if (!hostRoute) {
      try {
        hostRoute = host.resolveHostRoute(ctx, {})
      } catch {
        hostRoute = null
      }
    }
    return async (prompt) => {
      const result = await host.hostChat(ctx, {
        llm: hostLlm,
        ...(hostRoute ? { provider: hostRoute.provider, model: hostRoute.model } : {}),
        user: String(prompt),
        maxTokens: 16000,
        timeoutMs: 120000,
        temperature: 0,
      })
      return {
        text: String((result && result.text) || ''),
        provider: (result && result.provider) || (hostRoute ? hostRoute.provider : null),
        model: (result && result.model) || (hostRoute ? hostRoute.model : null),
        usage: result && result.usage ? result.usage : null,
        finish: result && result.finish ? result.finish : null,
      }
    }
  }

  /** 一次摄入尝试：读快照→按 source seq 取新原话→摄入→有积压就巩固本回合配额。 */
  async function runIngest(sessionId, input = {}) {
    if (closed) return { result: { skipped: true, reason: 'closed' }, landed: false, snapshot: null }
    const root = String(dataDirOf() || '')
    if (root === '') return { result: { skipped: true, reason: 'no-data-dir' }, landed: false, snapshot: null }
    const store = getGamStore(root)
    const snapshot = Array.isArray(input.utterances)
      ? { utterances: input.utterances, events: null, cwd: typeof input.cwd === 'string' && input.cwd.trim() !== '' ? input.cwd.trim() : null }
      : await loadSnapshot(sessionId)
    const inputCwd = typeof input.cwd === 'string' && input.cwd.trim() !== '' ? input.cwd.trim() : null
    const batchCwd = inputCwd || (typeof snapshot.cwd === 'string' && snapshot.cwd.trim() !== '' ? snapshot.cwd.trim() : null)
    const ingest = openIngest({
      root: store.root,
      sessionId,
      ...(batchCwd ? { cwd: batchCwd } : {}),
      maxTokens: Number(config.consolidationMaxTokens) || 2048,
      threshold: Number(config.consolidationThreshold) || 0.5,
    })
    const landed = assistantLanded(snapshot, input.turn)
    const utterances = Array.isArray(snapshot.utterances) ? snapshot.utterances : []
    const lastSeq = Number((ingest.snapshot() || {}).lastSourceSeq || 0)
    const fresh = utterances.filter((utterance) => {
      const seq = Number(utterance && utterance.seq)
      return !Number.isFinite(seq) || seq <= 0 || seq > lastSeq
    })
    if (fresh.length === 0) {
      const pendingBefore = ingest.pending().length
      const empty = {
        sessionId,
        fresh: 0,
        pushed: 0,
        pending: pendingBefore,
        previousPending: pendingBefore,
        pendingAfter: pendingBefore,
        consolidated: null,
      }
      // fresh=0 不触发巩固（重放/补读都必须幂等，不改图），但同样输出完整审计计数。
      auditLine(audit, formatPipelineAudit({ sessionId, fresh: 0, summary: idleSummary(pendingBefore) }))
      return { result: empty, landed, snapshot }
    }
    await ingestUtterances(ingest, fresh, batchCwd ? { cwd: batchCwd } : {})
    const pending = ingest.pending()
    const previousPending = pending.length
    let consolidated = null
    if (pending.length > 0) {
      const llm = await resolveLlm()
      const consolidator = openConsolidator({ root: store.root, ingest, graph: store.graph, llm, dataDir: root })
      consolidated = await consolidator.consolidatePending({ limit: jobsPerTurnOf(config) })
    }
    const pendingAfterFallback = ingest.pending().length
    const summary = summarizeConsolidation(consolidated, { previousPending, pendingAfterFallback })
    const result = {
      sessionId,
      fresh: fresh.length,
      pushed: fresh.length,
      pending: previousPending,
      previousPending,
      pendingAfter: summary.pendingAfter,
      consolidated,
    }
    auditLine(audit, formatPipelineAudit({ sessionId, fresh: result.fresh, summary }))
    return { result, landed, snapshot }
  }

  async function ingestSessionNow(sessionId, input = {}) {
    if (closed) return { skipped: true, reason: 'closed' }
    if (String(dataDirOf() || '') === '') return { skipped: true, reason: 'no-data-dir' }
    try {
      const outcome = await runIngest(sessionId, input)
      return outcome.result
    } catch (error) {
      auditLine(audit, `gam pipeline: session=${sessionId} failed: code=${errorCodeOf(error)}`)
      throw error
    }
  }

  /** 公开的同步摄入入口也走同一串行队列，避免与后台补采抢写。 */
  function ingestSession(sessionId, input = {}) {
    if (closed) return Promise.resolve({ skipped: true, reason: 'closed' })
    const id = typeof sessionId === 'string' ? sessionId : ''
    if (id === '') return Promise.resolve(null)
    return enqueue(() => ingestSessionNow(id, input))
  }

  /**
   * 安排一档延迟补读（不阻塞 onTurnStopping 返回）。attempt 是 captureDelays 下标。
   * 计时器到点后进入同一串行队列做完整摄入+巩固；本回合 assistant 可读即止，
   * 否则排下一档；全部档位耗尽仍不可读则写 unpersisted 审计（不含正文）。
   */
  function scheduleCapture(sessionId, { turn, attempt }) {
    if (closed || attempt >= captureDelays.length) return
    const entry = { sessionId, turn, attempt, timer: null, fired: false }
    timers.add(entry)
    entry.timer = setTimeoutFn(() => {
      if (entry.fired) return
      entry.fired = true
      timers.delete(entry)
      if (closed) {
        settleIdle()
        return
      }
      enqueue(async () => {
        if (closed) return null
        let landed = false
        try {
          const outcome = await runIngest(sessionId, { turn, capture: true })
          landed = Boolean(outcome.landed)
        } catch (error) {
          auditLine(audit, `gam pipeline: session=${sessionId} catch-up failed: code=${errorCodeOf(error)}`)
        }
        if (closed) return null
        if (landed) return null
        const next = attempt + 1
        if (next < captureDelays.length) {
          scheduleCapture(sessionId, { turn, attempt: next })
        } else {
          auditLine(audit, `gam pipeline: session=${sessionId} capture unpersisted turn=${captureTurnTag(turn)} attempts=${captureDelays.length + 1}`)
        }
        return null
      }).catch(() => {
        // 任务内已写错误码审计；这里只吞掉未处理拒绝。
      })
    }, captureDelays[attempt])
  }

  function onTurnStopping(payload) {
    if (closed) return Promise.resolve(null)
    const sessionId = sessionOf(payload)
    if (sessionId === '') return Promise.resolve(null)
    const turn = turnOf(payload && payload.turn)
    return enqueue(async () => {
      let result = null
      try {
        const outcome = await runIngest(sessionId, { turn })
        result = outcome.result
      } catch (error) {
        auditLine(audit, `gam pipeline: session=${sessionId} failed: code=${errorCodeOf(error)}`)
        result = null
      } finally {
        // 无论首读是否看起来已落盘，都延后一拍复核：最终 assistant 可能刚好晚于首读才刷盘。
        if (!closed) scheduleCapture(sessionId, { turn, attempt: 0 })
      }
      return result
    })
  }

  /** 手动补采入口：立刻（入队后）幂等重读该会话，不走延迟档位、不排新计时器。 */
  function catchUpSession(sessionId, input = {}) {
    if (closed) return Promise.resolve({ skipped: true, reason: 'closed' })
    const id = typeof sessionId === 'string' ? sessionId : sessionOf(sessionId)
    if (id === '') return Promise.resolve(null)
    const safeInput = input && typeof input === 'object' ? input : {}
    const turn = turnOf(safeInput.turn)
    return enqueue(async () => {
      try {
        const outcome = await runIngest(id, { ...safeInput, turn })
        return {
          ...outcome.result,
          capture: { turn: turn === undefined ? null : turn, landed: Boolean(outcome.landed) },
        }
      } catch (error) {
        auditLine(audit, `gam pipeline: session=${id} failed: code=${errorCodeOf(error)}`)
        return null
      }
    })
  }

  function close() {
    if (closed) return
    closed = true
    for (const entry of timers) {
      try {
        if (entry.timer !== null && entry.timer !== undefined) clearTimeoutFn(entry.timer)
      } catch {
        // 清计时器失败不阻塞卸载。
      }
      auditLine(audit, `gam pipeline: session=${entry.sessionId} capture cancelled (closed) turn=${captureTurnTag(entry.turn)} attempt=${entry.attempt + 1}`)
    }
    timers.clear()
    if (!processing) {
      if (queue.length > 0) pump()
      else settleIdle()
    }
    try {
      const root = String(dataDirOf() || '')
      if (root !== '') closeGamStore(root)
    } catch {
      // 关闭失败不阻塞卸载。
    }
  }

  return {
    disabled: false,
    version: GAM_PIPELINE_VERSION,
    onTurnStopping,
    ingestSession,
    catchUpSession,
    recoverSession: catchUpSession,
    whenIdle,
    close,
  }
}

export default createGamPipeline
