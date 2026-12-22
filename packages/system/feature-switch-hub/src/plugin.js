// plan: mount the feature switch hub after its manifest and sqlite migration are available.
import { FeatureSwitchHub, FEATURE_SWITCH_MIGRATION } from './hub.js';

export const FEATURE_SWITCH_HUB_SERVICE = 'featureSwitches';

export const featureSwitchHubPlugin = {
  name: 'feature-switch-hub',
  inject: ['kernel', 'sqliteStore'],
  apply(ctx) {
    ctx.sqliteStore.migrate([FEATURE_SWITCH_MIGRATION]);
    ctx.provide(FEATURE_SWITCH_HUB_SERVICE, new FeatureSwitchHub({
      store: ctx.sqliteStore,
      manifest: ctx.kernel.switches,
    }));
  },
};
