// plan: mount sleep-runtime, register sleep.runtime and wire injectable source/extractor.
import { SleepRuntime, SleepRuntimeError, SLEEP_SWITCHES } from './sleep-runtime.js';

export const SLEEP_RUNTIME_SERVICE = 'sleepRuntime';

export function registerSleepDefinition(switches) {
  for (const entry of SLEEP_SWITCHES) switches.register(entry);
}

export const sleepRuntimePlugin = {
  name: 'sleep-runtime',
  inject: ['sqliteStore', 'governance', 'featureSwitches', 'memoryPack', 'experiencePack', 'skillPack', 'indexEngine'],
  apply(ctx, config = {}) {
    if (config === undefined) config = {};
    if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new SleepRuntimeError('SLEEP_INVALID', 'sleep-runtime config must be an object');
    registerSleepDefinition(ctx.featureSwitches);
    ctx.provide(SLEEP_RUNTIME_SERVICE, new SleepRuntime({
      store: ctx.sqliteStore, governance: ctx.governance, switches: ctx.featureSwitches,
      memoryPack: ctx.memoryPack, experiencePack: ctx.experiencePack, skillPack: ctx.skillPack, indexEngine: ctx.indexEngine,
      source: config.source, extractor: config.extractor, now: config.now,
      leaseMs: config.leaseMs, defaultLimit: config.defaultLimit,
    }));
  },
};
