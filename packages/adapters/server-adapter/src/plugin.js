// plan: mount the host-facing Server Adapter operation core.
import { ServerAdapter } from './server-adapter.js';

export const SERVER_ADAPTER_SERVICE = 'serverAdapter';
export const serverAdapterPlugin = {
  name: 'server-adapter',
  inject: ['disclosureGate'],
  optional: ['sleepRuntime'],
  apply(ctx) {
    const sleepRuntime = typeof ctx.get === 'function' ? ctx.get('sleepRuntime') : ctx.sleepRuntime;
    ctx.provide(SERVER_ADAPTER_SERVICE, new ServerAdapter({ disclosureGate: ctx.disclosureGate, sleepRuntime }));
  },
};
