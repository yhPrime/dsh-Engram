// plan: mount graph-organize beside write-gate/GAM/governance/schemaRegistry.
// autoProduction is optional and looked up live (it may arrive later or leave);
// thresholdProvider is supplied through plugin options, never a kernel service. backgroundJobs
// is an optional late-bound scheduler dependency: M5-5 registers expire-due, K10 registers
// organize-due (15s automatic candidate scheduler with its own feature switch) and K12 registers
// legacy-adopt (60s legacy graph candidate importer with its own feature switch).
import { GraphOrganizeError } from './errors.js';
import {
  GraphOrganizer, GRAPH_ORGANIZE_SERVICE, registerGraphOrganizeDefinition,
} from './graph-organize.js';
import { isPlainObject } from './policy.js';

export const graphOrganizePlugin = {
  name: 'graph-organize',
  inject: ['writeGate', 'gamGraph', 'governance', 'schemaRegistry', 'sqliteStore', 'featureSwitches'],
  optional: ['autoProduction', 'embeddingLocal', 'backgroundJobs'],
  apply(ctx, config = {}) {
    if (config === undefined) config = {};
    if (!isPlainObject(config)) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'graph-organize config must be an object');
    for (const key of Object.keys(config)) {
      if (!['thresholdProvider', 'policyVersion', 'defaultLimit', 'maxLimit', 'typeMapping'].includes(key)) {
        throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'unknown graph-organize config field: ' + key);
      }
    }
    const organizer = new GraphOrganizer({
      store: ctx.sqliteStore,
      gate: ctx.writeGate,
      graph: ctx.gamGraph,
      governance: ctx.governance,
      schemas: ctx.schemaRegistry,
      switches: ctx.featureSwitches,
      autoProduction: () => ctx.get('autoProduction'),
      embeddingLocal: () => ctx.get('embeddingLocal'),
      thresholdProvider: config.thresholdProvider,
      policyVersion: config.policyVersion,
      defaultLimit: config.defaultLimit,
      maxLimit: config.maxLimit,
      typeMapping: config.typeMapping,
    });
    registerGraphOrganizeDefinition(ctx.featureSwitches);
    if (typeof ctx.provide !== 'function') throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'graph-organize plugin requires ctx.provide');
    ctx.provide(GRAPH_ORGANIZE_SERVICE, organizer);
    registerOptionalJob(ctx, organizer, EXPIRE_DUE_JOB);
    registerOptionalJob(ctx, organizer, ORGANIZE_DUE_JOB);
    registerOptionalJob(ctx, organizer, LEGACY_ADOPT_JOB);
  },
};

const BACKGROUND_JOB_INTERVAL_MS = 60000;
const ORGANIZE_DUE_INTERVAL_MS = 15000;
const ORGANIZE_DUE_MAX_ATTEMPTS = 100;
// One round may run 20 candidates through an async thresholdProvider and governance writes;
// 120000ms leaves ~6s per candidate and stays 4x above the scheduler's 30s default lease.
const ORGANIZE_DUE_LEASE_MS = 120000;
const LEGACY_ADOPT_INTERVAL_MS = 60000;
const LEGACY_ADOPT_MAX_ATTEMPTS = 100;
const LEGACY_ADOPT_LEASE_MS = 120000;
const LEGACY_ADOPT_LIMIT = 200;
const EXPIRE_DUE_JOB = Object.freeze({
  id: 'graph-organize.expire-due', intervalMs: BACKGROUND_JOB_INTERVAL_MS,
  extra: Object.freeze({}), run: (organizer) => organizer.expireDue({}),
});
const ORGANIZE_DUE_JOB = Object.freeze({
  id: 'graph-organize.organize-due', intervalMs: ORGANIZE_DUE_INTERVAL_MS,
  extra: Object.freeze({ maxAttempts: ORGANIZE_DUE_MAX_ATTEMPTS, leaseMs: ORGANIZE_DUE_LEASE_MS }), run: (organizer) => organizer.organizeDue(),
});
const LEGACY_ADOPT_JOB = Object.freeze({
  id: 'graph-organize.legacy-adopt', intervalMs: LEGACY_ADOPT_INTERVAL_MS,
  extra: Object.freeze({ maxAttempts: LEGACY_ADOPT_MAX_ATTEMPTS, leaseMs: LEGACY_ADOPT_LEASE_MS }),
  run: (organizer) => organizer.legacyAdopt({ limit: LEGACY_ADOPT_LIMIT }),
});

function registerOptionalJob(ctx, organizer, job) {
  let attachment = null;
  const attach = () => {
    if (attachment !== null) return;
    let jobs;
    try { jobs = typeof ctx.get === 'function' ? ctx.get('backgroundJobs') : undefined; } catch { jobs = undefined; }
    if (!jobs || typeof jobs.schedule !== 'function') return;
    const token = { active: true, jobs };
    const handler = async () => {
      if (!token.active) return { stats: { status: 'detached' } };
      const stats = await job.run(organizer);
      return { stats };
    };
    try {
      jobs.schedule({
        id: job.id, intervalMs: job.intervalMs, ...job.extra,
        dueAt: Date.now() + job.intervalMs, enabled: true, handler,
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
        id: job.id, intervalMs: job.intervalMs, ...job.extra, enabled: false,
        handler: async () => ({ stats: { status: 'detached' } }),
      });
    } catch { /* provider or switch already gone; the inactive token is a no-op */ }
  };
  attach();
  const kernel = typeof ctx.get === 'function' ? ctx.get('kernel') : undefined;
  if (typeof ctx.effect === 'function') {
    if (kernel && typeof kernel.onOptionalChange === 'function') {
      const off = kernel.onOptionalChange((event) => {
        if (!event || event.name !== 'graph-organize') return;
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
