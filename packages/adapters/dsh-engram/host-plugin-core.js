// plan: DSH Host wiring core with injected DSH-only helpers; real runtime, fake ctx can exercise it.
import { ServerAdapter } from 'engram-server-adapter';
import { createEngramRuntime } from './src/index.js';
import { createPreStepHandler } from './host-hooks.js';

export function createHostPlugin({ defineTool, createUserMessage }) {
  if (typeof defineTool !== 'function' || typeof createUserMessage !== 'function') throw new TypeError('host plugin needs defineTool and createUserMessage');
  return {
    name: 'dsh-engram',
    inject: ['tools'],
    apply(ctx, config = {}) {
      let readyRuntime = null;
      ctx.effect(() => {
        let disposed = false; let runtime = null;
        const ready = createEngramRuntime({ dataRoot: config.dataRoot }).then((rt) => {
          if (disposed) return rt.dispose();
          runtime = rt; return undefined;
        }, (error) => { if (!disposed) ctx.logger?.error?.('dsh-engram runtime failed', error); });
        readyRuntime = ready.then(() => runtime);
        return async () => { disposed = true; if (runtime) await runtime.dispose(); else await ready.catch(() => {}); };
      });
      const lazyAdapter = Object.create(ServerAdapter.prototype);
      lazyAdapter.callTool = async (toolName, args) => {
        const rt = await readyRuntime;
        if (!rt) throw new Error('Engram runtime is not available');
        return rt.services.serverAdapter.callTool(toolName, args);
      };
      for (const definition of ServerAdapter.prototype.buildToolDefinitions.call(lazyAdapter, defineTool)) ctx.tools.register(definition);
      ctx.on('agent/pre-step', createPreStepHandler({
        getAdapter: async () => { const rt = await readyRuntime; return rt ? rt.services.serverAdapter : null; },
        createUserMessage, logger: ctx.logger,
      }));
    },
  };
}
