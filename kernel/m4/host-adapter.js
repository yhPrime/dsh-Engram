/**
 * Trusted host adapter for M4 nomination. It only reads the invoking tool's
 * Agent/Session and never consults model arguments for identity or evidence.
 *
 * Default sourceRefs locators (all within the invoking host session):
 *   latest-user | user:last | user:latest  -> newest human user/message
 *   12 | event:12 | session:12 | user:12   -> host event seq 12
 *   assistant:12                           -> host assistant/message seq 12
 *   tool:<callId>                          -> recorded host tool/call id
 * A trusted integration may inject options.resolveEvidence(refs, context)
 * (sync or async) to resolve additional ledger event ids; the returned
 * records are still checked by validateNomination against host identity.
 */
import { normalizeWorkspaceKey } from '../continuity/bind.js'

function nonempty(value, max = 512) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed !== '' && trimmed.length <= max && !/[\u0000-\u001F\u007F]/u.test(trimmed) ? trimmed : ''
}

function sessionOf(exec) {
  try {
    const agent = exec && typeof exec === 'object' ? exec.agent : null
    if (!agent || typeof agent !== 'object') return null
    return agent.session && typeof agent.session === 'object' ? agent.session : null
  } catch { return null }
}

/** Derive trusted identity of a DSH tool invocation (exec is supplied by the host). */
export function nominationHostContextOf(exec) {
  let agent = null, session = null
  try { agent = exec && exec.agent && typeof exec.agent === 'object' ? exec.agent : null } catch {}
  try { session = agent && agent.session && typeof agent.session === 'object' ? agent.session : null } catch {}
  const sessionId = nonempty(agent && agent.id, 256) || nonempty(session && session.id, 256)
  let cwd = ''
  try { cwd = session && session.header && typeof session.header.cwd === 'string' ? session.header.cwd : '' } catch {}
  const workspaceKey = normalizeWorkspaceKey(cwd)
  let invokingToolId = ''
  try { invokingToolId = nonempty(exec && exec.callId, 256) || nonempty(exec && exec.toolCallId, 256) } catch {}
  let turnId = null
  try { const turn = exec && exec.turnId; if (typeof turn === 'string' || Number.isSafeInteger(turn)) turnId = String(turn).trim() || null } catch {}
  return { sessionId, workspaceKey, threadId: undefined, userGesture: false, invokingToolId, ...(turnId ? { turnId } : {}) }
}

function sessionEvents(session, latestOnlyType) {
  if (!session || typeof session !== 'object') return []
  const out = []
  let total = 0
  try { if (typeof session.seq === 'number' && Number.isSafeInteger(session.seq)) total = session.seq } catch {}
  if (total > 0 && typeof session.eventAt === 'function') {
    const floor = Math.max(0, total - 4000)
    for (let seq = total - 1; seq >= floor; seq -= 1) {
      let ev = null
      try { ev = session.eventAt(seq) } catch { ev = null }
      if (ev === null || typeof ev !== 'object') continue
      out.push(ev)
      if (latestOnlyType && out.length >= 200) break
    }
  }
  if (out.length > 0) return out
  // Some adapters expose only an append-only event array. Read newest first.
  let events = null
  try { events = session.data && Array.isArray(session.data.events) ? session.data.events : null } catch {}
  if (!events) return []
  const floor = Math.max(0, events.length - 4000)
  for (let i = events.length - 1; i >= floor; i -= 1) out.push(events[i])
  return out
}

function humanUserEvent(event) {
  if (!event || event.type !== 'user/message' || !event.data || typeof event.data !== 'object') return false
  const source = event.data.source
  if (!source || typeof source !== 'object') return true
  const kind = source.kind
  return kind === undefined || kind === null || kind === '' || kind === 'user'
}

function seqOf(event) { return event && Number.isSafeInteger(event.seq) && event.seq >= 0 ? event.seq : null }

function recordForEvent(event, hostContext) {
  if (!event || typeof event !== 'object') return null
  const type = typeof event.type === 'string' ? event.type : ''
  const seq = seqOf(event)
  let kind = ''
  if (humanUserEvent(event)) kind = 'user_message'
  else if (type === 'assistant/message') kind = 'assistant_message'
  else if (type === 'tool/call') kind = 'tool_call'
  else if (type === 'tool/result' || type === 'tool/output' || type === 'tool_result') kind = 'tool_result'
  else if (type === 'user/message') kind = 'tool_result' // host-injected/tool content is never user authority
  if (kind === '') return null
  const data = event.data && typeof event.data === 'object' ? event.data : {}
  const callId = nonempty(data.callId, 256) || nonempty(data.toolCallId, 256)
  const out = { kind, sessionId: hostContext.sessionId, workspaceKey: hostContext.workspaceKey }
  if (seq !== null) out.seq = seq
  const eventId = nonempty(event.id, 256) || nonempty(event.eventId, 256) || nonempty(data.id, 256)
  if (eventId) out.eventId = eventId
  if (callId) out.toolCallId = callId
  return out
}

function readEventsForNominations(exec) {
  const session = sessionOf(exec)
  return { session, events: sessionEvents(session) }
}

export function createHostEvidenceLookup(exec, hostContext) {
  const { session, events } = readEventsForNominations(exec)
  const allEvents = () => events
  return function lookup(ref) {
    if (typeof ref !== 'string') return null
    const key = ref.trim()
    if (key === 'latest-user' || key === 'user:last' || key === 'user:latest') {
      for (const ev of allEvents()) if (humanUserEvent(ev)) return recordForEvent(ev, hostContext)
      return null
    }
    let m = /^(?:user|event|session|assistant|tool):(\d{1,9})$/u.exec(key)
    if (m) {
      const seq = Number(m[1])
      let ev = null
      if (session && typeof session.eventAt === 'function') { try { ev = session.eventAt(seq) } catch {} }
      if (!ev) ev = allEvents().find((e) => seqOf(e) === seq) || null
      const record = recordForEvent(ev, hostContext)
      if (!record) return null
      if (key.startsWith('user:') && record.kind !== 'user_message') return null
      if (key.startsWith('assistant:') && record.kind !== 'assistant_message') return null
      if (key.startsWith('tool:') && record.kind !== 'tool_call' && record.kind !== 'tool_result') return null
      return record
    }
    if (/^\d{1,9}$/u.test(key)) {
      const seq = Number(key)
      let ev = null
      if (session && typeof session.eventAt === 'function') { try { ev = session.eventAt(seq) } catch {} }
      if (!ev) ev = allEvents().find((e) => seqOf(e) === seq) || null
      return recordForEvent(ev, hostContext)
    }
    m = /^tool:(.+)$/u.exec(key)
    if (m) {
      const callId = nonempty(m[1], 256)
      if (!callId) return null
      for (const ev of allEvents()) {
        if (!ev || ev.type !== 'tool/call') continue
        const data = ev.data && typeof ev.data === 'object' ? ev.data : {}
        const recorded = nonempty(data.callId, 256) || nonempty(data.toolCallId, 256)
        if (recorded === callId) return recordForEvent(ev, hostContext)
      }
      return null
    }
    return null
  }
}
