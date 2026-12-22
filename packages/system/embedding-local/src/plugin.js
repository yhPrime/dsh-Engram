// plan: mount embedding-local and register its feature switch.
import { EmbeddingLocal, EmbeddingLocalError, EMBEDDING_SWITCHES } from './embedding-local.js';

export const EMBEDDING_LOCAL_SERVICE = 'embeddingLocal';

export function registerEmbeddingDefinition(switches) {
  for (const entry of EMBEDDING_SWITCHES) switches.register(entry);
}

export const embeddingLocalPlugin = {
  name: 'embedding-local',
  inject: ['featureSwitches'],
  apply(ctx, config = {}) {
    if (config === undefined) config = {};
    if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new EmbeddingLocalError('EMBEDDING_INVALID', 'embedding-local config must be an object');
    registerEmbeddingDefinition(ctx.featureSwitches);
    ctx.provide(EMBEDDING_LOCAL_SERVICE, new EmbeddingLocal({ switches: ctx.featureSwitches, provider: config.provider }));
  },
};
