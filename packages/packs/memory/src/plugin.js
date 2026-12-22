// plan: mount the default Memory Pack and its feature switches/type definition idempotently.
import { MemoryPack, MEMORY_SWITCHES, MEMORY_TYPE_DEFINITION, MEMORY_TYPE_ID, MEMORY_SCHEMA_VERSION } from './memory-pack.js';

export const MEMORY_PACK_SERVICE = 'memoryPack';

export function registerMemoryDefinition(schemaRegistry, switches) {
  for (const entry of MEMORY_SWITCHES) switches.register(entry);
  if (!schemaRegistry.has(MEMORY_TYPE_ID, MEMORY_SCHEMA_VERSION)) schemaRegistry.register(MEMORY_TYPE_DEFINITION);
}

export const memoryPackPlugin = {
  name: 'memory-pack',
  inject: ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore'],
  apply(ctx) {
    registerMemoryDefinition(ctx.schemaRegistry, ctx.featureSwitches);
    ctx.provide(MEMORY_PACK_SERVICE, new MemoryPack({
      gate: ctx.writeGate,
      schemaRegistry: ctx.schemaRegistry,
      graph: ctx.gamGraph,
      governance: ctx.governance,
      switches: ctx.featureSwitches,
      store: ctx.sqliteStore,
    }));
  },
};
