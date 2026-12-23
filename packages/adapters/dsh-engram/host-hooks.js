// plan: pure host pre-step disclosure decision helper (no DSH/Node/fs imports; testable offline).
export const DISCLOSURE_SOURCE_KIND = 'engram-disclosure';

export function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}
export function lastUserMessage(messages) {
  if (!Array.isArray(messages)) return undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m && m.role === 'user' && m.source && m.source.kind === 'user' && textOfContent(m.content).trim() !== '') return m;
  }
  return undefined;
}
export function createPreStepHandler({ getAdapter, createUserMessage, logger = null }) {
  if (typeof getAdapter !== 'function' || typeof createUserMessage !== 'function') throw new TypeError('pre-step handler needs getAdapter and createUserMessage');
  const seen = new WeakMap();
  return async ({ agent, messages } = {}, next) => {
    const decision = await next();
    if (!decision || decision.kind === 'reject') return decision;
    const last = lastUserMessage(messages);
    if (!last) return decision;
    if (agent && typeof agent === 'object' && seen.get(agent) === last) return decision;
    const query = textOfContent(last.content).trim();
    try {
      const adapter = await getAdapter();
      if (!adapter) return decision;
      const proposal = adapter.propose(query);
      if (!proposal || proposal.injected !== true || !Array.isArray(proposal.messages) || proposal.messages.length === 0) return decision;
      const injected = proposal.messages.map((m) => createUserMessage({
        content: [{ type: 'text', text: m.content }],
        source: { kind: DISCLOSURE_SOURCE_KIND, form: 'notice', summary: 'Engram disclosure references' },
      }));
      if (agent && typeof agent === 'object') seen.set(agent, last);
      return { ...decision, messages: [...(Array.isArray(decision.messages) ? decision.messages : []), ...injected] };
    } catch (error) {
      try { logger?.warn?.('dsh-engram pre-step disclosure failed', error); } catch { /* logging never changes the model decision */ }
      return decision;
    }
  };
}

/** In-memory DSH session completion source: only turn/end creates a completed batch. Not wired into SleepRuntime by default. */
export function createDshSessionCompletionSource({ maxBatches = 200 } = {}) {
  const batches = []; const cap = Number.isSafeInteger(maxBatches) && maxBatches > 0 ? maxBatches : 200;
  function observe(session, event) {
    if (!event || event.type !== 'turn/end') return false;
    const sessionId = session && typeof session.id === 'string' ? session.id : null;
    if (!sessionId || !Number.isSafeInteger(event.seq) || event.seq < 0) return false;
    const id = sessionId + ':' + String(event.seq);
    if (batches.some((b) => b.id === id)) return false;
    const events = Array.isArray(session.events) ? session.events.filter((e) => e && Number.isSafeInteger(e.seq) && e.seq <= event.seq).slice(-200) : [];
    batches.push(Object.freeze({ id, cursor: id, completed: true, sessionId, seq: event.seq, time: event.time ?? null, events: Object.freeze(events.map((e) => ({ seq: e.seq, type: e.type, time: e.time ?? null }))) }));
    if (batches.length > cap) batches.splice(0, batches.length - cap);
    return true;
  }
  function listCompleted({ after = null, limit = 100 } = {}) {
    let start = 0; if (after !== null && after !== undefined) { const i = batches.findIndex((b) => b.cursor === after); if (i >= 0) start = i + 1; }
    const n = Number.isSafeInteger(limit) && limit > 0 ? limit : 100;
    return batches.slice(start, start + n);
  }
  return Object.freeze({ observe, listCompleted });
}
