// plan: mount index-engine, register retrieval.index and construct the derived tables.
import { IndexEngine, IndexEngineError, INDEX_SWITCHES } from './index-engine.js';

export const INDEX_ENGINE_SERVICE = 'indexEngine';

export function registerIndexDefinition(switches) {
  for (const entry of INDEX_SWITCHES) switches.register(entry);
}

export const indexEnginePlugin = {
  name: 'index-engine',
  inject: ['sqliteStore', 'gamGraph', 'embeddingLocal', 'featureSwitches', 'contentFs'],
  apply(ctx) {
    registerIndexDefinition(ctx.featureSwitches);
    ctx.provide(INDEX_ENGINE_SERVICE, new IndexEngine({
      store: ctx.sqliteStore, graph: ctx.gamGraph, embedding: ctx.embeddingLocal,
      switches: ctx.featureSwitches, contentFs: ctx.contentFs,
    }));
  },
};
