// plan: mount the Client Adapter core; actual DSH slot binding is a later thin layer.
import { ClientAdapter } from './client-adapter.js';

export const CLIENT_ADAPTER_SERVICE = 'clientAdapter';
export const clientAdapterPlugin = {
  name: 'client-adapter',
  inject: ['uiShell', 'commandApi'],
  apply(ctx) { ctx.provide(CLIENT_ADAPTER_SERVICE, new ClientAdapter({ uiShell: ctx.uiShell, commandApi: ctx.commandApi })); },
};
