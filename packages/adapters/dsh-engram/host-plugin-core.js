// plan: DSH Host wiring core with injected DSH-only helpers; real runtime, fake ctx can exercise it.
import { ServerAdapter } from 'engram-server-adapter';
import { createEngramRuntime } from './src/index.js';
import { createPreStepHandler } from './host-hooks.js';
import { createEngramSkillProvider } from './host-skill-provider.js';

export function createHostPlugin({ defineTool, createUserMessage }) {
  if (typeof defineTool !== 'function' || typeof createUserMessage !== 'function') throw new TypeError('host plugin needs defineTool and createUserMessage');
  return {
    name: 'dsh-engram',
    inject: ['tools', 'skills'],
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
      // Default-off: the official skill catalog would otherwise expose Engram skills in full before T0 is replaced.
      let invalidateSkillCache = null;
      if (config.replaceOfficialSkills === true) {
        ctx.skills.registerProvider((control) => {
          invalidateSkillCache = control && typeof control.invalidate === 'function' ? () => control.invalidate() : null;
          return createEngramSkillProvider({ getRuntime: async () => readyRuntime });
        });
      }
      const preStep = createPreStepHandler({
        getAdapter: async () => { const rt = await readyRuntime; return rt ? rt.services.serverAdapter : null; },
        createUserMessage, logger: ctx.logger,
      });
      ctx.on('agent/pre-step', async (payload, next) => {
        try { invalidateSkillCache?.(); } catch { /* provider cache invalidation is best-effort */ }
        return preStep(payload, next);
      });
    },
  };
}
