// Public K7a UI shell foundation surface.
export { UiShell, UiShellError, UI_SWITCHES, UI_WORKBENCHES, registerUiDefinition } from './ui-shell.js';
export { uiShellPlugin, UI_SHELL_SERVICE } from './plugin.js';
export { drawStarMap, buildStarMapScene, themeColor, STAR_MAP_LAYOUTS, STAR_MAP_DEFAULTS, StarMapRenderError } from './star-map.js';
export { escapeHtml, renderRuleForm, renderKnowledgeTree, renderInbox, renderSkillManager, renderRuntimeTrace, renderControls, renderStarMapPanel, renderWorkbench, experienceObservationPresentation } from './panels.js';
export { normalizeLocalRequest, renderLocalPage } from './local-app.js';
