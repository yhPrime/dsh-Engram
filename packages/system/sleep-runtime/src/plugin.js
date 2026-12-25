// plan: mount sleep-runtime, register sleep.runtime and wire injectable source/extractor.
// Optional backgroundJobs is late-bound: when the legacy plugin is explicitly mounted, the
// scheduler may invoke the existing run({trigger:'scheduled'}) path as a periodic job (M5-5).
import { SleepRuntime, SleepRuntimeError, SLEEP_SWITCHES } from './sleep-runtime.js';

export const SLEEP_RUNTIME_SERVICE = 'sleepRuntime';

export function registerSleepDefinition(switches) {
  for (const entry of SLEEP_SWITCHES) switches.register(entry);
}

export const sleepRuntimePlugin = {
  name: 'sleep-runtime',
  inject: ['sqliteStore', 'governance', 'featureSwitches', 'memoryPack', 'experiencePack', 'skillPack', 'indexEngine'],
  optional: ['backgroundJobs'],
  apply(ctx, config = {}) {
    if (config === undefined) config = {};
    if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new SleepRuntimeError('SLEEP_INVALID', 'sleep-runtime config must be an object');
    registerSleepDefinition(ctx.featureSwitches);
    const runtime = new SleepRuntime({
      store: ctx.sqliteStore, governance: ctx.governance, switches: ctx.featureSwitches,
      memoryPack: ctx.memoryPack, experiencePack: ctx.experiencePack, skillPack: ctx.skillPack, indexEngine: ctx.indexEngine,
      source: config.source, extractor: config.extractor, now: config.now,
      leaseMs: config.leaseMs, defaultLimit: config.defaultLimit,
    });
    ctx.provide(SLEEP_RUNTIME_SERVICE, runtime);
    registerSleepRunJob(ctx, runtime);
  },
};

const BACKGROUND_JOB_INTERVAL_MS = 60000;

function registerSleepRunJob(ctx, runtime) {
  let attachment = null;
  const attach = () => {
    if (attachment !== null) return;
    let jobs;
    try { jobs = typeof ctx.get === 'function' ? ctx.get('backgroundJobs') : undefined; } catch { jobs = undefined; }
    if (!jobs || typeof jobs.schedule !== 'function') return;
    const token = { active: true, jobs };
    const handler = async () => {
      if (!token.active) return { stats: { status: 'detached' } };
      const report = await runtime.run({ trigger: 'scheduled' });
      return { cursor: report.cursorAfter, stats: report };
    };
    try {
      jobs.schedule({
        id: 'sleep-runtime.run', intervalMs: BACKGROUND_JOB_INTERVAL_MS,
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
        id: 'sleep-runtime.run', intervalMs: BACKGROUND_JOB_INTERVAL_MS, enabled: false,
        handler: async () => ({ stats: { status: 'detached' } }),
      });
    } catch { /* provider or switch already gone; the inactive token is a no-op */ }
  };
  attach();
  const kernel = typeof ctx.get === 'function' ? ctx.get('kernel') : undefined;
  if (typeof ctx.effect === 'function') {
    if (kernel && typeof kernel.onOptionalChange === 'function') {
      const off = kernel.onOptionalChange((event) => {
        if (!event || event.name !== 'sleep-runtime') return;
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
