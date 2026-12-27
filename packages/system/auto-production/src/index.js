// Public M2a surface of engram-auto-production.
export {
  AutoProductionError, EventJournal, AUTO_PRODUCTION_SWITCH_ID, AUTO_PRODUCTION_SWITCHES,
  CAPTURE_SWITCH_IDS, AUTO_PRODUCTION_CAPTURE_SWITCHES,
  AUTO_PRODUCTION_TRIGGERS, AUTO_PRODUCTION_DEFAULTS, EVENT_STATES, CANONICAL_EVENT_REQUIRED_FIELDS, CANONICAL_EVENT_CONTEXT_FIELDS, CANONICAL_EVENT_FIELDS,
  CANDIDATE_ITEM_FIELDS, DEFAULT_POLICY_VERSION,
} from './event-journal.js';
export {
  AutoProductionRuntime, CaptureRuntime, AUTO_PRODUCTION_CONFIG_KEYS, normalizeCanonicalEvent,
  MODEL_TOOL_EXTRACTOR_ID, MODEL_TOOL_POLICY_VERSION,
} from './capture-runtime.js';
export {
  autoProductionPlugin, AUTO_PRODUCTION_SERVICE, registerAutoProductionDefinition,
} from './plugin.js';
export {
  builtinHotRulesExtractor, extractBuiltinHotRules,
  BUILTIN_HOT_RULES_EXTRACTOR_ID, BUILTIN_HOT_RULES_POLICY_VERSION,
} from './hot-rules.js';
export {
  ExperienceOutcomeObserver, createExperienceOutcomeObserver,
  EXPERIENCE_OBSERVER_POLICY_VERSION, EXPERIENCE_OBSERVER_ACTOR, EXPERIENCE_OBSERVER_DECISIONS,
} from './experience-outcome-observer.js';
