// plan: wire the unique supported write gate service in a kernel; it only works when its dependencies exist.
import { WriteGate, WRITE_GATE_MIGRATION } from './gate.js';

export const WRITE_GATE_SERVICE = 'writeGate';

export const writeGatePlugin = {
  name: 'write-gate',
  inject: ['sqliteStore', 'schemaRegistry', 'gamGraph'],
  apply(ctx) {
    ctx.sqliteStore.migrate([WRITE_GATE_MIGRATION]);
    ctx.provide(WRITE_GATE_SERVICE, new WriteGate({
      store: ctx.sqliteStore,
      schemas: ctx.schemaRegistry,
      graph: ctx.gamGraph,
    }));
  },
};
