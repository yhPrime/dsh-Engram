// plan: K8c-2 DSH Host activation. DSH-only imports live here; the runtime is started inside a
// synchronously registered effect and disposed with the plugin scope. Registrations are synchronous;
// tool execute handlers and the T1 pre-step hook await the runtime lazily.
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { ServerAdapter } from 'engram-server-adapter';
import { createEngramRuntime } from './src/index.js';

export const name = 'dsh-engram';
const DISCLOSURE_SOURCE_KIND = 'engram-disclosure';

function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}
function lastUserMessage(messages) {
  if (!Array.isArray(messages)) return undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m && m.role === 'user' && m.source && m.source.kind === 'user' && textOfContent(m.content).trim() !== '') return m;
  }
  return undefined;
}

export function apply(ctx, config = {}) {
  let readyRuntime = null;
  ctx.effect(() => {
    let disposed = false;
    let runtime = null;
    const ready = createEngramRuntime({ dataRoot: config.dataRoot }).then((rt) => {
      if (disposed) return rt.dispose();
      runtime = rt;
      return undefined;
    }, (error) => {
      if (!disposed) ctx.logger?.error?.('dsh-engram runtime failed', error);
    });
    readyRuntime = ready.then(() => runtime);
    return async () => {
      disposed = true;
      if (runtime) await runtime.dispose();
      else await ready.catch(() => {});
    };
  });

  // Build definitions synchronously with a lazy adapter so DSH can register them in apply's scope.
  const lazyAdapter = Object.create(ServerAdapter.prototype);
  lazyAdapter.callTool = async (toolName, args) => {
    const rt = await readyRuntime;
    if (!rt) throw new Error('Engram runtime is not available');
    return rt.services.serverAdapter.callTool(toolName, args);
  };
  for (const definition of ServerAdapter.prototype.buildToolDefinitions.call(lazyAdapter, defineTool)) ctx.tools.register(definition);

  // Tier 1 automatic disclosure. T0 returns the decision untouched; T1 appends only the gate's
  // already-fixed source message and never puts metadata or bodies into the automatic path.
  const seen = new WeakMap();
  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    const decision = await next();
    if (decision.kind === 'reject') return decision;
    const last = lastUserMessage(messages);
    if (!last) return decision;
    if (agent && typeof agent === 'object') { if (seen.get(agent) === last) return decision; seen.set(agent, last); }
    const query = textOfContent(last.content).trim();
    try {
      const rt = await readyRuntime;
      if (!rt) return decision;
      const proposal = rt.services.serverAdapter.propose(query);
      if (!proposal || proposal.injected !== true || !Array.isArray(proposal.messages) || proposal.messages.length === 0) return decision;
      const injected = proposal.messages.map((m) => createUserMessage({
        content: [{ type: 'text', text: m.content }],
        source: { kind: DISCLOSURE_SOURCE_KIND, form: 'notice', summary: 'Engram disclosure references' },
      }));
      return { ...decision, messages: [...decision.messages, ...injected] };
    } catch (error) {
      ctx.logger?.warn?.('dsh-engram pre-step disclosure failed', error);
      return decision;
    }
  });
}
