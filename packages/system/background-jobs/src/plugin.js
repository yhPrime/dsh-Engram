// plan M5-3a/M5-4b: standalone background-jobs plugin, wired into the root lockfile (M5-4a)
// and the default dsh-engram adapter manifest (M5-4b).
import {
  BackgroundJobs, BackgroundJobsError, BACKGROUND_JOBS_MIGRATION,
  BACKGROUND_JOBS_SWITCHES, BACKGROUND_JOBS_SWITCH_ID, BACKGROUND_JOBS_DEFAULTS,
} from './background-jobs.js';

export const BACKGROUND_JOBS_SERVICE = 'backgroundJobs';

export function registerBackgroundJobsDefinition(switches) {
  if (!switches || typeof switches.register !== 'function') {
    throw new BackgroundJobsError('BACKGROUND_INVALID', 'featureSwitches must expose register()');
  }
  for (const entry of BACKGROUND_JOBS_SWITCHES) switches.register(entry);
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export const backgroundJobsPlugin = {
  name: 'background-jobs',
  inject: ['sqliteStore', 'featureSwitches'],
  optional: ['governance'],
  apply(ctx, config = {}) {
    if (config === undefined) config = {};
    if (!isPlainObject(config)) throw new BackgroundJobsError('BACKGROUND_INVALID', 'background-jobs config must be an object');
    for (const key of Object.keys(config)) {
      if (!['autoStart', 'tickMs', 'owner'].includes(key)) {
        throw new BackgroundJobsError('BACKGROUND_INVALID', 'unknown background-jobs config field: ' + key);
      }
    }
    if (config.autoStart !== undefined && typeof config.autoStart !== 'boolean') {
      throw new BackgroundJobsError('BACKGROUND_INVALID', 'autoStart must be boolean');
    }
    const tickMs = config.tickMs === undefined ? BACKGROUND_JOBS_DEFAULTS.tickMs : config.tickMs;
    ctx.sqliteStore.migrate([BACKGROUND_JOBS_MIGRATION]);
    registerBackgroundJobsDefinition(ctx.featureSwitches);
    const runner = new BackgroundJobs({
      store: ctx.sqliteStore,
      switches: ctx.featureSwitches,
      governance: () => (typeof ctx.get === 'function' ? ctx.get('governance') : undefined),
      tickMs,
      owner: config.owner,
    });
    ctx.provide(BACKGROUND_JOBS_SERVICE, runner);
    const autoStart = config.autoStart !== false;
    const sync = () => {
      if (!autoStart) {
        runner.stop();
        return;
      }
      if (ctx.featureSwitches.isEnabled(BACKGROUND_JOBS_SWITCH_ID)) runner.start();
      else runner.stop();
    };
    sync();
    let unsubscribe = null;
    if (typeof ctx.featureSwitches.onChange === 'function') {
      unsubscribe = ctx.featureSwitches.onChange((change) => {
        if (change && change.id === BACKGROUND_JOBS_SWITCH_ID) sync();
      });
    }
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => {
        if (typeof unsubscribe === 'function') unsubscribe();
        runner.stop();
      });
    }
  },
};
