// plan: expose SQLite-backed governance records; gamGraph is injected so node tables exist.
import { GovernanceStore, GOVERNANCE_MIGRATION } from './governance.js';

export const GOVERNANCE_SERVICE = 'governance';
export const GOVERNANCE_SWITCHES = Object.freeze([
  Object.freeze({
    id: 'governance.auto-activate-explicit', title: '显式偏好自动晋级', owner: 'governance',
    group: '知识处理/治理', default: false,
    effect: Object.freeze({ frontend: 'controls.governance.auto-activate-explicit', backend: 'governance.auto-activate-explicit' }),
  }),
]);
function registerGovernanceSwitches(switches) {
  if (!switches || typeof switches.register !== 'function') return;
  for (const entry of GOVERNANCE_SWITCHES) switches.register(entry);
}

export const governancePlugin = {
  name: 'governance',
  inject: ['sqliteStore', 'gamGraph'],
  optional: ['featureSwitches'],
  apply(ctx) {
    ctx.sqliteStore.migrate([GOVERNANCE_MIGRATION]);
    ctx.provide(GOVERNANCE_SERVICE, new GovernanceStore(ctx.sqliteStore));
    // The switch hub is loaded after governance in the default manifest; register as soon as the
    // optional dependency is available, and stay idle when a host mounts governance alone.
    const getSwitches = () => { try { return typeof ctx.get === 'function' ? ctx.get('featureSwitches') : undefined; } catch { return undefined; } };
    registerGovernanceSwitches(getSwitches());
    const kernel = typeof ctx.get === 'function' ? ctx.get('kernel') : undefined;
    if (kernel && typeof kernel.onOptionalChange === 'function') {
      const off = kernel.onOptionalChange((event) => {
        if (!event || event.name !== 'governance') return;
        if (event.optionalDependencies && event.optionalDependencies.featureSwitches === 'available') registerGovernanceSwitches(getSwitches());
      });
      if (typeof ctx.effect === 'function') ctx.effect(() => off);
    }
  },
};
