// plan: mount command-api over domain packs and the feature-switch hub.
import { CommandApi } from './command-api.js';

export const COMMAND_API_SERVICE = 'commandApi';
export const commandApiPlugin = {
  name: 'command-api',
  inject: ['memoryPack', 'experiencePack', 'skillPack', 'featureSwitches'],
  apply(ctx) { ctx.provide(COMMAND_API_SERVICE, new CommandApi({ memoryPack: ctx.memoryPack, experiencePack: ctx.experiencePack, skillPack: ctx.skillPack, switches: ctx.featureSwitches })); },
};
