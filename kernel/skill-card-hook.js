/**
 * 技能线独立：agent/pre-step 自动技能卡通道（不依赖记忆线）。
 * 只做词面匹配全机技能目录 → 每会话最多注入一张 ≤240 字技能卡；不注入正文、不读 GAM 记忆候选。
 */
import { randomUUID } from 'node:crypto'
import { findSkillCard } from './skill-disclosure.js'

const KIND = 'engram-skill-card'
const SEEN = new Map()
const SEEN_LIMIT = 128

export function resetSkillCardStateForTests() { SEEN.clear() }

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((part) => part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n').trim()
}

function latestUserText(messages) {
  if (!Array.isArray(messages)) return ''
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (!m || typeof m !== 'object' || m.role !== 'user') continue
    const kind = m.source && typeof m.source === 'object' ? String(m.source.kind || '') : ''
    if (kind.startsWith('engram')) continue
    const text = textOf(m.content)
    if (text !== '') return text.slice(0, 2000)
  }
  return ''
}

export function createSkillCardHook(options = {}) {
  const config = options && typeof options.config === 'object' && options.config !== null ? options.config : {}
  const audit = typeof options.audit === 'function' ? options.audit : () => {}
  if (config.skillCardAuto === false) return { disabled: true, register: () => () => {} }
  const listener = async (...args) => {
    const next = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null
    if (next === null) return undefined
    const payload = args[0] !== null && typeof args[0] === 'object' ? args[0] : {}
    const decision = await next()
    try {
      if (decision === null || typeof decision !== 'object' || decision.kind === 'reject' || !Array.isArray(decision.messages)) return decision
      const agent = payload.agent && typeof payload.agent === 'object' ? payload.agent : null
      const session = agent && agent.session && typeof agent.session === 'object' ? agent.session : null
      const sessionId = agent && typeof agent.id === 'string' && agent.id !== '' ? agent.id : (session && typeof session.id === 'string' ? session.id : 'default')
      const intent = latestUserText(payload.messages || decision.messages)
      if (intent === '') return decision
      const card = await findSkillCard(intent, { maxChars: Number(config.skillCardChars) || 240 })
      if (card === null) return decision
      let seen = SEEN.get(sessionId)
      if (!seen) { seen = new Set(); SEEN.set(sessionId, seen); if (SEEN.size > SEEN_LIMIT) SEEN.delete(SEEN.keys().next().value) }
      if (seen.has(card.slug)) return decision
      seen.add(card.slug)
      const message = { id: randomUUID(), role: 'user', content: [{ type: 'text', text: '【Engram 技能卡】' + card.text }], source: { kind: KIND, form: 'inject', slug: card.slug, chars: card.chars, fingerprint: card.slug } }
      const existing = decision.messages.findIndex((item) => item && typeof item === 'object' && item.source && item.source.kind === KIND)
      if (existing >= 0) decision.messages[existing] = message; else decision.messages.push(message)
      return decision
    } catch (error) {
      try { audit('skill-card-hook: ' + (error && error.message ? error.message : String(error))) } catch {}
      return decision
    }
  }
  return {
    disabled: false,
    listener,
    register(target) {
      if (!target || typeof target.on !== 'function') return () => {}
      const off = target.on('agent/pre-step', listener)
      return typeof off === 'function' ? off : () => {}
    },
  }
}
