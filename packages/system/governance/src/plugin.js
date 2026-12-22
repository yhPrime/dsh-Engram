// plan: expose SQLite-backed governance records; gamGraph is injected so node tables exist.
import { GovernanceStore, GOVERNANCE_MIGRATION } from './governance.js';

export const GOVERNANCE_SERVICE = 'governance';

export const governancePlugin = {
  name: 'governance',
  inject: ['sqliteStore', 'gamGraph'],
  apply(ctx) {
    ctx.sqliteStore.migrate([GOVERNANCE_MIGRATION]);
    ctx.provide(GOVERNANCE_SERVICE, new GovernanceStore(ctx.sqliteStore));
  },
};
