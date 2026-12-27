// plan: mount the default Experience Pack and register switches/type definition idempotently.
import { isDeepStrictEqual } from 'node:util';
import { ExperiencePack, ExperiencePackError, EXPERIENCE_SWITCHES, EXPERIENCE_TYPE_DEFINITION, EXPERIENCE_TYPE_ID, EXPERIENCE_SCHEMA_VERSION } from './experience-pack.js';

export const EXPERIENCE_PACK_SERVICE = 'experiencePack';

export function registerExperienceDefinition(schemaRegistry, switches) {
  for (const entry of EXPERIENCE_SWITCHES) switches.register(entry);
  const existing = schemaRegistry.get(EXPERIENCE_TYPE_ID, EXPERIENCE_SCHEMA_VERSION);
  if (existing === undefined) { schemaRegistry.register(EXPERIENCE_TYPE_DEFINITION); return; }
  if (!isDeepStrictEqual(existing, EXPERIENCE_TYPE_DEFINITION)) throw new ExperiencePackError('EXPERIENCE_SCHEMA_CONFLICT', 'another definition already owns ' + EXPERIENCE_TYPE_ID + '@' + EXPERIENCE_SCHEMA_VERSION);
}

export const experiencePackPlugin = {
  name: 'experience-pack',
  inject: ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore'],
  apply(ctx) {
    registerExperienceDefinition(ctx.schemaRegistry, ctx.featureSwitches);
    ctx.provide(EXPERIENCE_PACK_SERVICE, new ExperiencePack({
      gate: ctx.writeGate, schemaRegistry: ctx.schemaRegistry, graph: ctx.gamGraph, governance: ctx.governance,
      switches: ctx.featureSwitches, store: ctx.sqliteStore,
      telemetry: () => { try { return typeof ctx.get === 'function' ? ctx.get('experienceTelemetry') : undefined; } catch { return undefined; } },
    }));
  },
};
