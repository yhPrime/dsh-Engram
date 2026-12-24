// plan: mount index-engine, register retrieval.index and construct the derived tables.
import { IndexEngine, IndexEngineError, INDEX_SWITCHES } from './index-engine.js';

export const INDEX_ENGINE_SERVICE = 'indexEngine';

export function registerIndexDefinition(switches) {
  for (const entry of INDEX_SWITCHES) switches.register(entry);
}

export const indexEnginePlugin = {
  name: 'index-engine',
  inject: ['sqliteStore', 'gamGraph', 'embeddingLocal', 'featureSwitches', 'contentFs'],
  // Optional by design: the projector can run without write-gate (direct syncPending/syncNode or
  // startup catch-up), and a missing hook never blocks domain writes. The kernel optional
  // mechanism drives attach/detach when writeGate arrives late or leaves.
  optional: ['writeGate'],
  apply(ctx) {
    registerIndexDefinition(ctx.featureSwitches);
    const engine = new IndexEngine({
      store: ctx.sqliteStore, graph: ctx.gamGraph, embedding: ctx.embeddingLocal,
      switches: ctx.featureSwitches, contentFs: ctx.contentFs,
    });
    // Startup catch-up is best-effort: consume outbox rows that accumulated while the index was
    // absent, or while a previous process had not caught up. A malformed historical GAM node
    // must not fail plugin activation or hide the engine service; record the failure so
    // status() reports degraded (errorCode/reason) and retrieval pauses. The write-gate hook
    // below stays strict: no catch there, so a projection failure aborts the domain write.
    try {
      engine.syncPending();
    } catch (error) {
      engine.reportStartupFailure(error);
    }
    ctx.provide(INDEX_ENGINE_SERVICE, engine);
    const hookState = { detach: null };
    const detachHook = () => {
      if (typeof hookState.detach === 'function') {
        const off = hookState.detach;
        hookState.detach = null;
        off();
      }
    };
    const attachHook = () => {
      if (hookState.detach !== null) return;
      const gate = ctx.get('writeGate');
      if (!gate || typeof gate.registerMutationHook !== 'function') return;
      hookState.detach = gate.registerMutationHook(() => { engine.syncPending(); });
    };
    attachHook();
    const kernel = ctx.get('kernel');
    if (kernel && typeof kernel.onOptionalChange === 'function') {
      const off = kernel.onOptionalChange((event) => {
        if (!event || event.name !== 'index-engine') return;
        const deps = event.optionalDependencies || {};
        if (deps.writeGate === 'available') attachHook();
        else detachHook();
      });
      ctx.effect(() => off);
    }
    ctx.effect(() => () => { detachHook(); });
  },
};
