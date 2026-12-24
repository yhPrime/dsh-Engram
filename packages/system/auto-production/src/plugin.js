// plan: mount auto-production, register auto.production and wire the injectable extractor.
// Only sqliteStore and featureSwitches are required; no governance, GAM, domain pack or
// background-job dependency is injected in M2a.
import {
  AutoProductionRuntime, AUTO_PRODUCTION_CONFIG_KEYS,
} from './capture-runtime.js';
import {
  AutoProductionError, AUTO_PRODUCTION_SWITCHES, AUTO_PRODUCTION_SWITCH_ID, AUTO_PRODUCTION_DEFAULTS, isPlainObject,
} from './event-journal.js';

export const AUTO_PRODUCTION_SERVICE = 'autoProduction';

export function registerAutoProductionDefinition(switches) {
  if (!switches || typeof switches.register !== 'function') throw new AutoProductionError('AUTO_INVALID', 'featureSwitches must expose register()');
  for (const entry of AUTO_PRODUCTION_SWITCHES) switches.register(entry);
}

const CONFIG_KEYS = new Set(AUTO_PRODUCTION_CONFIG_KEYS);

export const autoProductionPlugin = {
  name: 'auto-production',
  inject: ['sqliteStore', 'featureSwitches'],
  async apply(ctx, config = {}) {
    if (config === undefined) config = {};
    if (!isPlainObject(config)) throw new AutoProductionError('AUTO_INVALID', 'auto-production config must be an object');
    for (const key of Object.keys(config)) if (!CONFIG_KEYS.has(key)) throw new AutoProductionError('AUTO_INVALID', 'unknown auto-production config field: ' + key);
    const runtime = new AutoProductionRuntime({
      store: ctx.sqliteStore, switches: ctx.featureSwitches, ...config,
    });
    registerAutoProductionDefinition(ctx.featureSwitches);
    ctx.provide(AUTO_PRODUCTION_SERVICE, runtime);
    // Startup recovery: without waiting for a new observe/enqueue kick, recover expired leases
    // and drain hot then cold due work through the same public paths. Extractor failures are
    // isolated per batch by the runtime; disabled switches skip this entirely (zero store I/O).
    if (ctx.featureSwitches.isEnabled(AUTO_PRODUCTION_SWITCH_ID)) {
      const maxLimit = config.maxLimit ?? AUTO_PRODUCTION_DEFAULTS.maxLimit;
      await runtime.flushHot({ limit: maxLimit });
      await runtime.runCold({ trigger: 'startup', limit: maxLimit });
    }
  },
};
