// plan: mount the host-facing Server Adapter operation core.
import { ServerAdapter } from './server-adapter.js';

export const SERVER_ADAPTER_SERVICE = 'serverAdapter';
export const serverAdapterPlugin = {
  name: 'server-adapter',
  inject: ['disclosureGate'],
  optional: ['sleepRuntime', 'autoProduction', 'graphOrganize', 'memoryPack'],
  apply(ctx) {
    const get = (name) => (typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]);
    ctx.provide(SERVER_ADAPTER_SERVICE, new ServerAdapter({
      disclosureGate: ctx.disclosureGate,
      sleepRuntime: get('sleepRuntime'),
      autoProduction: get('autoProduction'),
      graphOrganize: get('graphOrganize'),
      memoryPack: get('memoryPack'),
    }));
  },
};
