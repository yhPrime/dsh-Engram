// plan: mount graph-organize beside write-gate/GAM/governance/schemaRegistry.
// autoProduction is optional and looked up live (it may arrive later or leave);
// thresholdProvider is supplied through plugin options, never a kernel service.
import { GraphOrganizeError } from './errors.js';
import {
  GraphOrganizer, GRAPH_ORGANIZE_SERVICE, registerGraphOrganizeDefinition,
} from './graph-organize.js';
import { isPlainObject } from './policy.js';

export const graphOrganizePlugin = {
  name: 'graph-organize',
  inject: ['writeGate', 'gamGraph', 'governance', 'schemaRegistry', 'sqliteStore', 'featureSwitches'],
  optional: ['autoProduction', 'embeddingLocal'],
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
  },
};
