// plan: mount read-only view-api.
import { ViewApi } from './view-api.js';

export const VIEW_API_SERVICE = 'viewApi';
export const viewApiPlugin = {
  name: 'view-api',
  inject: ['gamGraph', 'governance', 'featureSwitches'],
  apply(ctx) { ctx.provide(VIEW_API_SERVICE, new ViewApi({ graph: ctx.gamGraph, governance: ctx.governance, switches: ctx.featureSwitches })); },
};
