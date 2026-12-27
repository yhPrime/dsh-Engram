// plan: mount auto-production, register auto.production and wire the injectable extractor.
// Only sqliteStore and featureSwitches are required; backgroundJobs is an optional late-bound
// dependency used only to register the cold-drain job handler (M5-5). No GAM or domain pack.
import {
  AutoProductionRuntime, AUTO_PRODUCTION_CONFIG_KEYS,
} from './capture-runtime.js';
import {
  AutoProductionError, AUTO_PRODUCTION_SWITCHES, AUTO_PRODUCTION_CAPTURE_SWITCHES, AUTO_PRODUCTION_SWITCH_ID, AUTO_PRODUCTION_DEFAULTS, isPlainObject,
} from './event-journal.js';
import { ExperienceOutcomeObserver } from './experience-outcome-observer.js';

export const AUTO_PRODUCTION_SERVICE = 'autoProduction';
export const EXPERIENCE_OUTCOME_OBSERVER_SERVICE = 'experienceOutcomeObserver';

export function registerAutoProductionDefinition(switches) {
  if (!switches || typeof switches.register !== 'function') throw new AutoProductionError('AUTO_INVALID', 'featureSwitches must expose register()');
  for (const entry of AUTO_PRODUCTION_SWITCHES) switches.register(entry);
  for (const entry of AUTO_PRODUCTION_CAPTURE_SWITCHES) switches.register(entry);
}

const CONFIG_KEYS = new Set(AUTO_PRODUCTION_CONFIG_KEYS);
const BACKGROUND_JOB_INTERVAL_MS = 60000;

function registerColdDrainJob(ctx, runtime) {
  let attachment = null;
  const attach = () => {
    if (attachment !== null) return;
    let jobs;
    try { jobs = typeof ctx.get === 'function' ? ctx.get('backgroundJobs') : undefined; } catch { jobs = undefined; }
    if (!jobs || typeof jobs.schedule !== 'function') return;
    const token = { active: true, jobs };
    const handler = async () => {
      if (!token.active) return { stats: { status: 'detached' } };
      return { stats: await runtime.runCold({ trigger: 'scheduled' }) };
    };
    try {
      jobs.schedule({
        id: 'auto-production.cold-drain', intervalMs: BACKGROUND_JOB_INTERVAL_MS,
        dueAt: Date.now() + BACKGROUND_JOB_INTERVAL_MS, enabled: true, handler,
      });
      attachment = token;
    } catch (error) {
      if (!error || error.code !== 'BACKGROUND_FEATURE_DISABLED') throw error;
    }
  };
  const detach = () => {
    if (attachment === null) return;
    const token = attachment;
    attachment = null;
    token.active = false;
    try {
      token.jobs.schedule({
        id: 'auto-production.cold-drain', intervalMs: BACKGROUND_JOB_INTERVAL_MS, enabled: false,
        handler: async () => ({ stats: { status: 'detached' } }),
      });
    } catch { /* provider or switch already gone; the inactive token is a no-op */ }
  };
  attach();
  const kernel = typeof ctx.get === 'function' ? ctx.get('kernel') : undefined;
  if (typeof ctx.effect === 'function') {
    if (kernel && typeof kernel.onOptionalChange === 'function') {
      const off = kernel.onOptionalChange((event) => {
        if (!event || event.name !== 'auto-production') return;
        if (event.optionalDependencies && event.optionalDependencies.backgroundJobs === 'available') attach();
        else detach();
      });
      ctx.effect(() => off);
    }
    if (ctx.featureSwitches && typeof ctx.featureSwitches.onChange === 'function') {
      const offSwitch = ctx.featureSwitches.onChange((change) => {
        if (change && change.id === 'background.jobs') attach();
      });
      ctx.effect(() => offSwitch);
    }
    ctx.effect(() => () => { detach(); });
  }
}

export const autoProductionPlugin = {
  name: 'auto-production',
  inject: ['sqliteStore', 'featureSwitches'],
  optional: ['backgroundJobs'],
  async apply(ctx, config = {}) {
    if (config === undefined) config = {};
    if (!isPlainObject(config)) throw new AutoProductionError('AUTO_INVALID', 'auto-production config must be an object');
    for (const key of Object.keys(config)) if (!CONFIG_KEYS.has(key)) throw new AutoProductionError('AUTO_INVALID', 'unknown auto-production config field: ' + key);
    const runtime = new AutoProductionRuntime({
      store: ctx.sqliteStore, switches: ctx.featureSwitches, ...config,
    });
    registerAutoProductionDefinition(ctx.featureSwitches);
    ctx.provide(AUTO_PRODUCTION_SERVICE, runtime);
    let getService = (name) => { try { return typeof ctx.get === 'function' ? ctx.get(name) : undefined; } catch { return undefined; } };
    const observer = new ExperienceOutcomeObserver({
      switches: ctx.featureSwitches, now: config.now,
      telemetry: () => getService('experienceTelemetry'),
      experiencePack: () => getService('experiencePack'),
    });
    try { ctx.provide(EXPERIENCE_OUTCOME_OBSERVER_SERVICE, observer); } catch { /* duplicate observer provider stays optional */ }
    try { Object.defineProperty(runtime, 'experienceOutcomeObserver', { value: observer, enumerable: false, writable: false, configurable: false }); } catch { /* runtime shape stays authoritative */ }
    registerColdDrainJob(ctx, runtime);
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
