// plan: mount disclosure-gate, register retrieval.disclosure, construct with optional budgets/clock.
import { DisclosureGate, DisclosureGateError, DISCLOSURE_SWITCHES } from './disclosure-gate.js';

export const DISCLOSURE_GATE_SERVICE = 'disclosureGate';

export function registerDisclosureDefinition(switches) {
  for (const entry of DISCLOSURE_SWITCHES) switches.register(entry);
}

export const disclosureGatePlugin = {
  name: 'disclosure-gate',
  inject: ['featureSwitches', 'gamGraph', 'indexEngine', 'governance', 'contentFs'],
  apply(ctx, config = {}) {
    if (config === undefined) config = {};
    if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'disclosure-gate config must be an object');
    registerDisclosureDefinition(ctx.featureSwitches);
    ctx.provide(DISCLOSURE_GATE_SERVICE, new DisclosureGate({
      switches: ctx.featureSwitches, graph: ctx.gamGraph, index: ctx.indexEngine,
      governance: ctx.governance, contentFs: ctx.contentFs,
      now: config.now, secret: config.secret, ttlMs: config.ttlMs,
      t1MaxRefs: config.t1MaxRefs, t1MaxChars: config.t1MaxChars, t3MaxChars: config.t3MaxChars,
      externalSkills: config.externalSkills,
      countTokens: config.countTokens, tokenizerId: config.tokenizerId, tokenizerProfile: config.tokenizerProfile, recallBudget: config.recallBudget,
      queryPlannerProfile: config.queryPlannerProfile,
      ruleRecall: config.ruleRecall,
    }));
  },
};
