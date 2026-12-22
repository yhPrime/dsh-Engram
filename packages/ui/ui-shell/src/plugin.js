// plan: mount ui-shell, register all UI switches and expose the contribution registry.
import { UiShell, UI_SWITCHES, registerUiDefinition } from './ui-shell.js';

export const UI_SHELL_SERVICE = 'uiShell';
export const uiShellPlugin = {
  name: 'ui-shell',
  inject: ['viewApi', 'featureSwitches'],
  apply(ctx) {
    registerUiDefinition(ctx.featureSwitches);
    ctx.provide(UI_SHELL_SERVICE, new UiShell({ viewApi: ctx.viewApi, switches: ctx.featureSwitches }));
  },
};
