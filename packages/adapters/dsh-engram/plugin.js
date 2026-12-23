// plan: K8c-2 DSH Host activation. DSH-only imports live here; the runtime is started inside a
// synchronously registered effect and disposed with the plugin scope. Registrations are synchronous;
// tool execute handlers and the T1 pre-step hook await the runtime lazily.
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { ServerAdapter } from 'engram-server-adapter';
import { createEngramRuntime } from './src/index.js';
import { createPreStepHandler } from './host-hooks.js';

export const name = 'dsh-engram';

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

  const lazyAdapter = Object.create(ServerAdapter.prototype);
  lazyAdapter.callTool = async (toolName, args) => {
    const rt = await readyRuntime;
    if (!rt) throw new Error('Engram runtime is not available');
    return rt.services.serverAdapter.callTool(toolName, args);
  };
  for (const definition of ServerAdapter.prototype.buildToolDefinitions.call(lazyAdapter, defineTool)) ctx.tools.register(definition);

  const preStep = createPreStepHandler({
    getAdapter: async () => { const rt = await readyRuntime; return rt ? rt.services.serverAdapter : null; },
    createUserMessage,
    logger: ctx.logger,
  });
  ctx.on('agent/pre-step', preStep);
}
