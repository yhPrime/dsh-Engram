// plan: DSH Host wiring core with injected DSH-only helpers; real runtime, fake ctx can exercise it.
import { ServerAdapter } from 'engram-server-adapter';
import { createEngramRuntime } from './src/index.js';
import { createPreStepHandler } from './host-hooks.js';
import { createEngramSkillProvider } from './host-skill-provider.js';
import { scanExternalSkills, classifyExternalSkills } from 'engram-skill-pack';

export const ENGRAM_VIEW_PATH = '/engram-api/view';
const WORKBENCH_VIEWS = new Set(['star-map', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls']);
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
function json(status, payload) { return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS }); }

/** Authenticated read-only View JSON route; no command/state mutation here. */
export function createViewResource({ getRuntime, external = {} }) {
  return async (request) => {
    let name;
    try { name = new URL(request.url).searchParams.get('name'); } catch { return json(400, { ok: false, error: 'ENGRAM_VIEW_INVALID_URL' }); }
    if (!name || !WORKBENCH_VIEWS.has(name)) return json(400, { ok: false, error: 'ENGRAM_VIEW_UNKNOWN' });
    try {
      const rt = await getRuntime();
      if (!rt) return json(503, { ok: false, error: 'ENGRAM_RUNTIME_NOT_READY' });
      const view = rt.services.clientAdapter.getView(name, {}) ?? null;
      let viewOut = view;
      if (name === 'skill-manager' && Array.isArray(external.roots) && external.roots.length > 0) {
        const state = classifyExternalSkills(scanExternalSkills({ roots: external.roots, maxDepth: external.maxDepth }), { disabledSkills: Array.isArray(external.disabledSkills) ? external.disabledSkills : [] });
        viewOut = view && typeof view === 'object' ? { ...view, external: state } : view;
      }
      return json(200, { ok: true, view: viewOut });
    } catch (error) {
      return json(500, { ok: false, error: 'ENGRAM_VIEW_FAILED' });
    }
  };
}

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
      // Optional: SDK/headless profiles have no webServer and must not be forced to mount one.
      if (typeof ctx.inject === 'function') {
        ctx.inject(['webServer'], (webCtx) => {
          webCtx.effect(() => webCtx.webServer.register({
            kind: 'exact', path: ENGRAM_VIEW_PATH, auth: 'required',
            resource: createViewResource({ getRuntime: async () => readyRuntime, external: { roots: config.externalSkillRoots, disabledSkills: config.disabledExternalSkills, maxDepth: config.externalSkillMaxDepth } }),
          }));
        });
      }
    },
  };
}