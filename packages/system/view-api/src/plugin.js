// plan: mount read-only view-api.
import { ViewApi } from './view-api.js';

export const VIEW_API_SERVICE = 'viewApi';
export const viewApiPlugin = {
  name: 'view-api',
  inject: ['gamGraph', 'governance', 'featureSwitches'],
  apply(ctx) {
    const optional = (name) => () => { try { return typeof ctx.get === 'function' ? ctx.get(name) : undefined; } catch { return undefined; } };
    ctx.provide(VIEW_API_SERVICE, new ViewApi({ graph: ctx.gamGraph, governance: ctx.governance, switches: ctx.featureSwitches, experiencePack: optional('experiencePack'), experienceTelemetry: optional('experienceTelemetry'), backgroundJobs: optional('backgroundJobs') }));
  },
};
