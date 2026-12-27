// Mount the Rule Pack, its switches and rule.directive definition idempotently.
import { isDeepStrictEqual } from 'node:util';
import { RulePack, RulePackError, RULE_SWITCHES, RULE_TYPE_DEFINITION, RULE_LEGACY_TYPE_DEFINITION, RULE_TYPE_ID } from './rule-pack.js';

export const RULE_PACK_SERVICE = 'rulePack';

export function registerRuleDefinition(schemaRegistry, switches) {
  for (const entry of RULE_SWITCHES) switches.register(entry);
  const definitions = [RULE_LEGACY_TYPE_DEFINITION, RULE_TYPE_DEFINITION];
  // Validate both versions before registering either so a conflict cannot leave a partial new load.
  for (const definition of definitions) {
    const existing = schemaRegistry.get(RULE_TYPE_ID, definition.schemaVersion);
    if (existing !== undefined && !isDeepStrictEqual(existing, definition)) {
      throw new RulePackError('RULE_SCHEMA_CONFLICT', `another definition already owns ${RULE_TYPE_ID}@${definition.schemaVersion}`, { typeId: RULE_TYPE_ID, schemaVersion: definition.schemaVersion });
    }
  }
  for (const definition of definitions) {
    if (schemaRegistry.get(RULE_TYPE_ID, definition.schemaVersion) === undefined) schemaRegistry.register(definition);
  }
}

export const rulePackPlugin = {
  name: 'rule-pack',
  inject: ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore'],
  apply(ctx) {
    registerRuleDefinition(ctx.schemaRegistry, ctx.featureSwitches);
    ctx.provide(RULE_PACK_SERVICE, new RulePack({
      gate: ctx.writeGate,
      schemaRegistry: ctx.schemaRegistry,
      graph: ctx.gamGraph,
      governance: ctx.governance,
      switches: ctx.featureSwitches,
      store: ctx.sqliteStore,
    }));
  },
};