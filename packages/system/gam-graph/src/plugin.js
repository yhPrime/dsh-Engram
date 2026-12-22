// plan: expose the SQLite-backed GAM graph as a kernel plugin service.
import { GamGraph } from './graph.js';

export const GAM_GRAPH_SERVICE = 'gamGraph';

export const gamGraphPlugin = {
  name: 'gam-graph',
  inject: ['sqliteStore'],
  apply(ctx) {
    const graph = new GamGraph(ctx.sqliteStore);
    graph.ensureSchema();
    ctx.provide(GAM_GRAPH_SERVICE, graph);
  },
};
