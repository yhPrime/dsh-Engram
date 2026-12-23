# dsh-engram · K8c-1 + K8c-2 Host activation

Default runtime composition shell for Engram v5. The core module (`src/index.js`) is host-agnostic: no DSH imports, no real profile access, no timer/session-source implementation, no remote/network. The separate Host entry `plugin.js` is the only DSH-facing adapter file.

- `createEngramRuntime({dataRoot,...})` boots the self-owned kernel and all default system/domain/UI/adapter plugins in dependency order. `dataRoot` is required to be a non-empty string; missing/empty/non-string throws `EngramShellError` `SHELL_INVALID_CONFIG` before creating a kernel. Tests must pass a fresh ignored/mkdtemp path; production must pass `$DSH_HOME/engram` explicitly.
- Optional `embeddingConfig`, `disclosureConfig`, `sleepConfig` are forwarded unchanged to their plugin rows; `sleepConfig.source/extractor` can be stub or host-provided objects. Inputs are not mutated by the shell.
- Boot order: sqliteStore → contentFs → schemaRegistry → gamGraph → writeGate → governance → featureSwitches → memoryPack → experiencePack → skillPack → embeddingLocal → indexEngine → disclosureGate → sleepRuntime → viewApi → uiShell → commandApi → serverAdapter → clientAdapter. Each handle is awaited via `whenReady()`.
- On any composition error the kernel is disposed best-effort and the original error is rethrown. The returned object is `{kernel, services, dispose}`; `services` is a frozen copy of 19 existing services by name. `dispose()` forwards to the kernel and is idempotent; it does not remove the caller's data directory.

## DSH Host entry (K8c-2, isolated launch only)

- Package manifest declares `dsh.bundle.patch`; the package root `.` is the Host entry (`apply`), while the host-agnostic core is exported as `./core` (previously the root). The bundle patch row uses the package-root name `dsh-engram`, which is required for DSH client-modules to read `dsh.client`; a subpath plugin row would not expose a Client module. `cordis.patch.yml` inserts a row with id `dsh-engram-v5`, name `dsh-engram/plugin` and dataRoot from `dshHomePath('engram')`.
- `plugin.js` exports `name` and a synchronous `apply(ctx, config)`. It starts the runtime only inside a synchronously registered `ctx.effect`; cleanup disposes the runtime. It does not pass host ctx into inner packages.
- `plugin.js` resolves DSH's `defineTool` and `createUserMessage` from sibling packages under `DSH_INSTALL_DIR` at activation time (the installed bundle does not share DSH's node_modules), exports `inject = ['tools', 'skills']`, uses `ServerAdapter`'s five tool definitions via a lazy `callTool` that awaits runtime readiness, and registers them with ctx.tools.register synchronously during apply.
- `host-plugin-core.js` holds the same apply wiring with `defineTool`/`createUserMessage` injected, so a test with a fake ctx and the real kernel verifies registration of 5 tools, T0, T1 from a real active memory, and T2/T3 read after T1.
- It calls `ctx.skills.registerProvider((control) => ...)` only when `config.replaceOfficialSkills === true` (default false), and calls the captured `control.invalidate()` at the start of each agent/pre-step so DSH's per-lookup skill cache picks up Engram activations/retirements/revises. This safety gate prevents Engram skills from entering the official tool-skill catalog and full-body load path before that consumer is disabled. The provider `engram` lists only `skillPack.list({state:'active'})` skills (none when `skill.pack` is off), maps names to valid stable DSH kebab aliases (`<ascii-slug>-<nodeIdKey>`, or `engram-<nodeIdKey>` for non-ASCII names), so active-set changes never reassign an existing alias, and `get()` rechecks active list membership and revHash before returning frontmatter-stripped content.
- It registers an `agent/pre-step` waterfall listener built by the DSH-free `host-hooks.js` helper: T0 returns the next decision untouched; T1 calls `serverAdapter.propose(query)` on the last user-sourced message, converts each gate source message via `createUserMessage` with source kind `engram-disclosure`, and appends it. A per-agent WeakMap dedupes the same last user message only after a successful T1 injection, so runtime-not-ready, propose errors and T0 can retry. Propose failures are logged and leave the decision unchanged. `host-hooks.js` is unit-tested offline (T0/T1/dedupe/reject/errors).
- Verified only by launching DSH CLI against an isolated temp DSH_HOME sdk profile with this package linked in that isolated profile and a `--patch` overlay: the plugin loaded, registered tools and exited 0. Not installed to the real desktop profile; no live UI, routes, session-complete source, official skill consumer replacement or /name entry is implemented here. Client Adapter remains a host-agnostic core.

## Client shell (K8c-2 minimal)

- `client.js` registers a root-scoped `sidebar.panellist` entry (id `engram`, order 90, label `Engram`) and the matching `main` keyed slot (key `engram`) via `window.__ModuleLoader__.load`; manifest has `dsh.client` and `./client` export.
- The main component renders six workbench tabs using host React and inline styles inheriting theme colors. **It is only a shell: View API data/command binding and localized text are not connected yet.** Accepted/validated by a VM registration test, not by a running DSH Web client.

Tests: `node --test "test/*.test.js"`.

### Read-only View JSON route

- When the optional `webServer` service exists (Web profiles only), the Host registers `GET /engram-api/view?name=<workbench>` with `auth: 'required'` and returns `{ ok, view }` from `clientAdapter.getView(name, {})`. Names: star-map, knowledge-tree, inbox, skill-manager, runtime-trace, controls; unknown names return 400 and an unavailable runtime returns 503. The route is read-only and sets `Cache-Control: no-store`.
- The Client page calls the relative route `engram-api/view?name=<active>` with same-origin credentials on each tab change and shows the View JSON, plus loading and error states. SDK/headless profiles without `webServer` are unaffected.

External skill status in the View: when optional config `externalSkillRoots` (array of absolute root paths) is set, GET `/engram-api/view?name=skill-manager` appends an `external` field from the read-only `scanExternalSkills` + `classifyExternalSkills` (honoring `disabledExternalSkills` name/id/alias overlay, `externalSkillMaxDepth`, previous digest not persisted yet). Host config is passed as-is from the bundle patch; no extra route is registered.

### Authenticated command route

- `POST /engram-api/command` is registered only with optional `webServer`, with `auth: 'required'`. Body is JSON `{ action, input? }` (64KB limit, application/json only). It delegates to `rt.services.commandApi.execute(action, input ?? {})`, so action allowlist, feature-switch gates, required fields and review rules remain in commandApi.
- Responses: 200 `{ok:true,result}`, 400 body/unknown/invalid, 405 wrong method, 409 command feature disabled, 413 body too large, 415 wrong content type, 503 runtime not ready. The Client Controls tab renders switches from the real View and exposes setEnabled / clearOverride buttons; after a command succeeds it refetches the active View and shows command status/errors.

Inbox / Skills action UI: those tabs read the real View `data.items[].actions`, add a Reviewer text input (with HTML rendered disabled when required and blank), and render action buttons (`memory.*`, `experience.*`, `skill.*`) passing nodeId, expectedRevision and reviewer when required through the same authenticated command route. Skill and experience actions are mapped; memory.promote has VM coverage and a real-browser CDP promotion with reviewer gating/refresh. Arbitrary action content editing (revise) is not fully surfaced.

Host import resolution: DSH_INSTALL_DIR remains supported, but the host entry also resolves the installed @deepseek-ai scope from process.resourcesPath/app.asar/dsh/node_modules and from the executable's resources folder. This is required in Desktop, which does not export DSH_INSTALL_DIR. Real desktop profile activation was verified via plugin_manager: include:dsh-engram-v5 active, engram tools callable.

### Default auto-sleep extraction

- By default (`config.autoSleep !== false`) the host wires a DSH session completion source and a host-model extractor into sleepConfig. On ctx sessions `session/event` with `turn/end`, it calls sleepRuntime.run({trigger:'session-end', sourceId:'dsh-session'}). Source batches include only recent user/assistant message data; injected `<relevant-memories>`, disclosure and skill catalog messages are excluded from the prompt.
- The default extractor calls the host `ctx.llm.stream` with `ctx.agentDefaultModel.currentSelection()`, asks for strict JSON candidate items, and returns parsed candidates (never active). It passes model and any normalized usage to the sleep audit. `autoSleep:false` disables; custom `sleepConfig.source/extractor` override the defaults.

Auto-sleep finish handling: only `finish.reason.kind === 'stop'` is accepted; `error`/`aborted`/missing terminal throws with the failure code so the sleep run records a diagnosable error (no message body). Real desktop audit on 06:12 showed `host model extraction failed: error` before this fix; failure detail is now preserved to attribute the cause.

### Explicit /engram command

When the optional `commands` service exists, the Host registers `/engram` (recordInput:false): bare `/engram` lists active self-managed skills; `/engram search <intent>` returns T2 metadata titles/states via disclosureGate.find (never bodies). This is Engram's own explicit entry and does not depend on the official tool-skill consumer or `<available_skills>` catalog injection. Verification: host-wiring fake ctx registers it and checks list/search/usage-error; real desktop profile command registration is confirmed after plugin reload (see docs/operations/k8c2-engram-command.md).

External digest persistence: when `externalSkillRoots` is set, the host stores the first-seen digest baseline in `<dataRoot>/external-skill-state.json` (v1). Later scans compare against it; changed/missing persist across requests/restarts until `externalAcceptChanges:true` resets the baseline (next scan active). Still no conflict/shadow resolution, trash/fork, or T2/T3 read integration for external entries.

External skill provider integration: when replaceOfficialSkills is true and externalSkillRoots are configured, createEngramSkillProvider also lists only active external entries (status active; disabled/changed/shadowed/invalid excluded) via getExternalState. get(candidate) validates externalId+digest+alias and reads the source body through readExternalBody before returning content. Source is engram-external, provider engram. Reuses the same digest baseline state file as the skill-manager View.

Auto-sleep source note: real DSH sessions expose the event array as `session.log` (there is no `session.events`); the completion source reads `session.events` if present, otherwise `session.log`. Auto-sleep tasks are tracked and awaited by the plugin disposer before runtime shutdown.
