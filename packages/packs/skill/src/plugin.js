// plan: mount the default Skill Pack and register switches/type definition idempotently.
import { isDeepStrictEqual } from 'node:util';
import { SkillPack, SkillPackError, SKILL_SWITCHES, SKILL_TYPE_DEFINITION, SKILL_TYPE_ID, SKILL_SCHEMA_VERSION } from './skill-pack.js';

export const SKILL_PACK_SERVICE = 'skillPack';

export function registerSkillDefinition(schemaRegistry, switches) {
  for (const entry of SKILL_SWITCHES) switches.register(entry);
  const existing = schemaRegistry.get(SKILL_TYPE_ID, SKILL_SCHEMA_VERSION);
  if (existing === undefined) { schemaRegistry.register(SKILL_TYPE_DEFINITION); return; }
  if (!isDeepStrictEqual(existing, SKILL_TYPE_DEFINITION)) throw new SkillPackError('SKILL_SCHEMA_CONFLICT', 'another definition already owns ' + SKILL_TYPE_ID + '@' + SKILL_SCHEMA_VERSION);
}

export const skillPackPlugin = {
  name: 'skill-pack',
  inject: ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore', 'contentFs'],
  // Optional and late-bound: without embeddingLocal, admitCandidate fails closed as semantic-unavailable.
  optional: ['embeddingLocal'],
  apply(ctx) {
    registerSkillDefinition(ctx.schemaRegistry, ctx.featureSwitches);
    ctx.provide(SKILL_PACK_SERVICE, new SkillPack({
      gate: ctx.writeGate, schemaRegistry: ctx.schemaRegistry, graph: ctx.gamGraph, governance: ctx.governance,
      switches: ctx.featureSwitches, store: ctx.sqliteStore, contentFs: ctx.contentFs,
      embeddingLocal: () => (typeof ctx.get === 'function' ? ctx.get('embeddingLocal') : ctx.embeddingLocal),
    }));
  },
};
