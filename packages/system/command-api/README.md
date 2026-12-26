# engram-command-api

Separate UI write-command API for Engram v5. View API stays read-only; this package exposes explicit, narrow commands that delegate to the existing domain packs and the feature-switch hub. It never touches SQLite or GAM directly and does not reimplement review, evidence, lifecycle or switch rules.

## Service

Plugin: `commandApiPlugin` → service `commandApi`; injects `memoryPack, experiencePack, skillPack, rulePack, featureSwitches`. Contract `engram.command.api`, 2 methods: `listActions, execute`. Constructor/services missing → `CommandApiError COMMAND_INVALID`. `CommandApiError` codes: `COMMAND_UNKNOWN`, `COMMAND_INVALID`, `COMMAND_FEATURE_DISABLED`. Domain/hub errors pass through unchanged (their own codes, e.g. review/evidence/state or SWITCH_UNKNOWN), except the controls wrapper's own type/unknown-field validation below.

## Actions (20)

`listActions()` returns fresh frozen descriptors `{action,title,group,uiSwitch,required[]}`.

- inbox / `ui.inbox`: `memory.promote` (nodeId, expectedRevision, reviewer), `memory.reject` (nodeId, expectedRevision, reviewer), `memory.retire` (nodeId, expectedRevision), `experience.verify` (nodeId, expectedRevision), `experience.activate`, `experience.retire`, `experience.addSource` (kind plus remaining source fields delegated to governance), `experience.attachEvidence` (nodeId, sourceId plus optional stance/independenceKey/excerpt/actor), `experience.recordOutcome` (nodeId, outcome plus optional note/actor), `rule.activate` (nodeId, expectedRevision, reviewer), `rule.retire` (nodeId, expectedRevision).
- skill-manager / `ui.skill-manager`: `skill.draft` (name, description, body), `skill.import` (filename, contentBase64), `skill.activate` (nodeId, expectedRevision, reviewer), `skill.deprecate`, `skill.retire`, `skill.restore`, `skill.revise` (nodeId, expectedRevision plus content fields).
- controls / `ui.controls`: `controls.setEnabled` (id, enabled boolean), `controls.clearOverride` (id).

`execute(action,input={},context?)` snapshots plain input once. For `skill.*` commands, browser-supplied `actor`/`reason` are discarded; a trusted adapter may pass optional context `{actor,reason?}` (the HTTP host supplies `actor: 'ui:skill-manager'`, default reason `ui:<action>`). `skill.import` is delegated to `skillPack.importDraft(input, context)` with fixed domain attribution. `action` must be an exact known name (Map lookup, prototype names rejected; non-string/missing → COMMAND_UNKNOWN). Required keys must be own fields and non-undefined. For the 18 domain actions, other fields are handed to the domain pack validator (an unknown field is still rejected by that domain), except `skill.import`, which is strict and accepts only filename and contentBase64. Controls actions are strict: `controls.setEnabled` accepts only id (non-empty string) + enabled (boolean), `controls.clearOverride` accepts only id; type errors and extra fields are COMMAND_INVALID, while unknown switch ids still surface hub `SWITCH_UNKNOWN`. Returns the domain pack result unchanged; controls return the refreshed switch descriptor. It does not wrap/translate other domain errors.

## UI feature gate order

After resolving a known action and before validating the input body: if `ui.shell` is registered and off → `COMMAND_FEATURE_DISABLED`; if the action's `uiSwitch` is registered and off → `COMMAND_FEATURE_DISABLED` (details include action and switchId); no domain call is made. If those UI switches are not registered (pure domain/test usage), the command passes through. In the default full stack ui-shell registers them. Because master `ui.shell` gates all UI commands, turning it off cannot be undone via this UI command surface; re-enable through the host/feature hub directly. Likewise turning off `ui.controls` hides its own command gate. This is the deliberate backend enforcement of front-end switches.

## Boundaries

- Only the UI-facing commands above; other domain APIs remain available to agents/governance directly. No command audit row is written beyond the reviews/transitions/feedback already recorded by the domain packs. No SQLite migration. No UI or DSH dependency. No timers/network.
