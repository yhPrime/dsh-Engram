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
