// plan: mount disclosure-gate, register retrieval.disclosure, construct with optional budgets/clock.
import { DisclosureGate, DisclosureGateError, DISCLOSURE_SWITCHES } from './disclosure-gate.js';
import { LessonUsageLedger } from './lesson-usage-ledger.js';

export const DISCLOSURE_GATE_SERVICE = 'disclosureGate';
export const EXPERIENCE_TELEMETRY_SERVICE = 'experienceTelemetry';

export function registerDisclosureDefinition(switches) {
  for (const entry of DISCLOSURE_SWITCHES) switches.register(entry);
}

export const disclosureGatePlugin = {
  name: 'disclosure-gate',
  inject: ['featureSwitches', 'gamGraph', 'indexEngine', 'governance', 'contentFs', 'sqliteStore'],
  apply(ctx, config = {}) {
    if (config === undefined) config = {};
    if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'disclosure-gate config must be an object');
    registerDisclosureDefinition(ctx.featureSwitches);
    let store;
    try { store = ctx.sqliteStore ?? (typeof ctx.get === 'function' ? ctx.get('sqliteStore') : undefined); } catch { store = undefined; }
    let ledgerPath;
    if (!store && ctx.contentFs && typeof ctx.contentFs.dataRoot === 'string') ledgerPath = ctx.contentFs.dataRoot + '/experience-usage-events.jsonl';
    const usageLedger = config.telemetry ?? new LessonUsageLedger({ store, switches: ctx.featureSwitches, now: config.now, path: ledgerPath });
    ctx.provide(EXPERIENCE_TELEMETRY_SERVICE, usageLedger);
    ctx.provide(DISCLOSURE_GATE_SERVICE, new DisclosureGate({
      switches: ctx.featureSwitches, graph: ctx.gamGraph, index: ctx.indexEngine,
      governance: ctx.governance, contentFs: ctx.contentFs,
      now: config.now, secret: config.secret, ttlMs: config.ttlMs,
      t1MaxRefs: config.t1MaxRefs, t1MaxChars: config.t1MaxChars, t3MaxChars: config.t3MaxChars,
      externalSkills: config.externalSkills,
      countTokens: config.countTokens, tokenizerId: config.tokenizerId, tokenizerProfile: config.tokenizerProfile, recallBudget: config.recallBudget,
      queryPlannerProfile: config.queryPlannerProfile,
      ruleRecall: config.ruleRecall,
      telemetry: usageLedger,
      trial: config.trial,
      experiencePack: config.experiencePack ?? (() => { try { return typeof ctx.get === 'function' ? ctx.get('experiencePack') : undefined; } catch { return undefined; } }),
    }));
  },
};
