/**
 * GAM P2/P3 运行期接线（计划书 §5，opt-in）：
 *  - agent/turn-stopping 后从会话文件取真人原话，按 2048 tokens 灌入摄入缓冲；
 *  - 有封口页时异步巩固一个 job（LLM 可用走 LLM，不可用回规则）；
 *  - 关闭（consolidation !== 'on'）完全不读会话、不建目录，回到 0.55 行为。
 *
 * 只做「摄入 + 巩固」，不碰经验库；图检索仍由 engram_recall 的既有图路径读取。
 */
import { closeGamStore, getGamStore } from '../event/record-bridge.js'
import { findSessionFile } from '../chat-save.js'
import { readSessionEvents } from '../session.js'
import { toUtterances } from '../source/session-source.js'
import { ingestUtterances, openIngest } from './ingest.js'
import { openConsolidator } from './consolidator.js'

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
  const agent = payload.agent && typeof payload.agent === 'object' ? payload.agent : null
  if (agent && typeof agent.id === 'string' && agent.id !== '') return agent.id
  if (typeof payload.sessionId === 'string' && payload.sessionId !== '') return payload.sessionId
  const session = payload.session && typeof payload.session === 'object' ? payload.session : null
  if (session && typeof session.id === 'string' && session.id !== '') return session.id
  return ''
}

/**
 * 运行期流水线。options:
 *  - config: createConfigView 的配置
 *  - dataDirOf(): 当前数据根
 *  - audit(line)
 *  - ctx: 宿主插件上下文（用于取 llm；没有则只走规则巩固）
 *  - llm: 测试注入；undefined=尝试宿主，null=禁用 LLM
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
      close: () => {},
    }
  }

  let closed = false
  let busy = false
  let last = Promise.resolve(null)
  let hostChatPromise = null
  let hostLlm = null
  let hostRoute = null

  async function loadUtterances(sessionId) {
    const file = findSessionFile(sessionId, { sessionsRoot: config.sessionsRoot })
    if (file === '') return []
    return toUtterances(readSessionEvents(file))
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
      return { text: String((result && result.text) || '') }
    }
  }

  async function ingestSession(sessionId, input = {}) {
    if (closed) return { skipped: true, reason: 'closed' }
    const root = String(dataDirOf() || '')
    if (root === '') return { skipped: true, reason: 'no-data-dir' }
    const store = getGamStore(root)
    const ingest = openIngest({
      root: store.root,
      sessionId,
      maxTokens: Number(config.consolidationMaxTokens) || 2048,
      threshold: Number(config.consolidationThreshold) || 0.5,
    })
    const loader = typeof options.loadUtterances === 'function' ? options.loadUtterances : loadUtterances
    const utterances = Array.isArray(input.utterances)
      ? input.utterances
      : await loader(sessionId)
    const lastSeq = Number((ingest.snapshot() || {}).lastSourceSeq || 0)
    const fresh = utterances.filter((utterance) => {
      const seq = Number(utterance && utterance.seq)
      return !Number.isFinite(seq) || seq <= 0 || seq > lastSeq
    })
    if (fresh.length === 0) {
      const empty = { sessionId, fresh: 0, pushed: 0, pending: ingest.pending().length, consolidated: null }
      auditLine(audit, `gam pipeline: session=${sessionId} fresh=0 pending=${empty.pending} processed=0`)
      return empty
    }
    await ingestUtterances(ingest, fresh)
    const pending = ingest.pending()
    let consolidated = null
    if (pending.length > 0) {
      const llm = await resolveLlm()
      const consolidator = openConsolidator({ root: store.root, ingest, graph: store.graph, llm })
      consolidated = await consolidator.consolidatePending({ limit: jobsPerTurnOf(config) })
    }
    const result = {
      sessionId,
      fresh: fresh.length,
      pushed: fresh.length,
      pending: pending.length,
      consolidated,
    }
    const processed = consolidated && Number.isFinite(Number(consolidated.processed)) ? Number(consolidated.processed) : 0
    auditLine(audit, `gam pipeline: session=${sessionId} fresh=${result.fresh} pending=${result.pending} processed=${processed}`)
    return result
  }

  function onTurnStopping(payload) {
    if (closed) return Promise.resolve(null)
    const sessionId = sessionOf(payload)
    if (sessionId === '') return Promise.resolve(null)
    if (busy) {
      auditLine(audit, 'gam pipeline: previous turn still running, skip')
      return last
    }
    busy = true
    last = Promise.resolve()
      .then(() => ingestSession(sessionId, { turn: payload && payload.turn }))
      .then((result) => result)
      .catch((error) => {
        auditLine(audit, `gam pipeline: session=${sessionId} failed: ${error && error.message ? error.message : String(error)}`)
        return null
      })
      .finally(() => {
        busy = false
      })
    return last
  }

  function close() {
    if (closed) return
    closed = true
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
    whenIdle: () => last,
    close,
  }
}

export default createGamPipeline
