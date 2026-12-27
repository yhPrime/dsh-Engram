// Public K5b disclosure-gate surface.
export { DisclosureGate, DisclosureGateError, DISCLOSURE_SWITCHES, DISCLOSURE_DEFAULTS, DISCLOSURE_SUPPORTED_TYPES } from './disclosure-gate.js';
export { disclosureGatePlugin, DISCLOSURE_GATE_SERVICE, registerDisclosureDefinition } from './plugin.js';
export {
  RULE_RECALL_POLICY_VERSION, RULE_RECALL_DEFAULTS, RULE_RECALL_REASONS,
  ruleRecallEligible, scanRuleWitnesses, selectReinjections,
} from './rule-recall-runtime.js';
export { RuleInjectionLedger, RULE_INJECTION_LEDGER_DEFAULTS } from './rule-injection-ledger.js';
export {
  EXPERIENCE_TRIAL_POLICY_VERSION, EXPERIENCE_TRIAL_DEFAULTS, EXPERIENCE_TRIAL_CAPS, EXPERIENCE_TRIAL_NOTICE,
  normalizeExperienceTrialOptions, experienceTrialEligibility,
} from './trial-policy.js';
