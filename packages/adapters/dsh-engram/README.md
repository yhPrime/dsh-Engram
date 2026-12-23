# dsh-engram · K8c-1 + K8c-2 Host activation

Default runtime composition shell for Engram v5. The core module (`src/index.js`) is host-agnostic: no DSH imports, no real profile access, no timer/session-source implementation, no remote/network. The separate Host entry `plugin.js` is the only DSH-facing adapter file.

- `createEngramRuntime({dataRoot,...})` boots the self-owned kernel and all default system/domain/UI/adapter plugins in dependency order. `dataRoot` is required to be a non-empty string; missing/empty/non-string throws `EngramShellError` `SHELL_INVALID_CONFIG` before creating a kernel. Tests must pass a fresh ignored/mkdtemp path; production must pass `$DSH_HOME/engram` explicitly.
- Optional `embeddingConfig`, `disclosureConfig`, `sleepConfig` are forwarded unchanged to their plugin rows; `sleepConfig.source/extractor` can be stub or host-provided objects. Inputs are not mutated by the shell.
- Boot order: sqliteStore → contentFs → schemaRegistry → gamGraph → writeGate → governance → featureSwitches → memoryPack → experiencePack → skillPack → embeddingLocal → indexEngine → disclosureGate → sleepRuntime → viewApi → uiShell → commandApi → serverAdapter → clientAdapter. Each handle is awaited via `whenReady()`.
- On any composition error the kernel is disposed best-effort and the original error is rethrown. The returned object is `{kernel, services, dispose}`; `services` is a frozen copy of 19 existing services by name. `dispose()` forwards to the kernel and is idempotent; it does not remove the caller's data directory.

## DSH Host entry (K8c-2, isolated launch only)

- Package manifest declares `dsh.bundle.patch` and the `./plugin` export. `cordis.patch.yml` inserts a row with id `dsh-engram-v5`, name `dsh-engram/plugin` and dataRoot from `dshHomePath('engram')`.
- `plugin.js` exports `name` and a synchronous `apply(ctx, config)`. It starts the runtime only inside a synchronously registered `ctx.effect`; cleanup disposes the runtime. It does not pass host ctx into inner packages.
- `plugin.js` resolves DSH's `defineTool` and `createUserMessage` from sibling packages under `DSH_INSTALL_DIR` at activation time (the installed bundle does not share DSH's node_modules), exports `inject = ['tools', 'skills']`, uses `ServerAdapter`'s five tool definitions via a lazy `callTool` that awaits runtime readiness, and registers them with ctx.tools.register synchronously during apply.
- `host-plugin-core.js` holds the same apply wiring with `defineTool`/`createUserMessage` injected, so a test with a fake ctx and the real kernel verifies registration of 5 tools, T0, T1 from a real active memory, and T2/T3 read after T1.
- It calls `ctx.skills.registerProvider(() => createEngramSkillProvider(...))` only when `config.replaceOfficialSkills === true` (default false). This safety gate prevents Engram skills from entering the official tool-skill catalog and full-body load path before that consumer is disabled. The provider `engram` lists only `skillPack.list({state:'active'})` skills (none when `skill.pack` is off), maps names to valid DSH kebab aliases (non-kebab/unicode names derive `engram-<nodeId>`), and `get()` rechecks active list membership and revHash before returning frontmatter-stripped content.
- It registers an `agent/pre-step` waterfall listener built by the DSH-free `host-hooks.js` helper: T0 returns the next decision untouched; T1 calls `serverAdapter.propose(query)` on the last user-sourced message, converts each gate source message via `createUserMessage` with source kind `engram-disclosure`, and appends it. A per-agent WeakMap dedupes the same last user message only after a successful T1 injection, so runtime-not-ready, propose errors and T0 can retry. Propose failures are logged and leave the decision unchanged. `host-hooks.js` is unit-tested offline (T0/T1/dedupe/reject/errors).
- Verified only by launching DSH CLI against an isolated temp DSH_HOME sdk profile with this package linked in that isolated profile and a `--patch` overlay: the plugin loaded, registered tools and exited 0. Not installed to the real desktop profile; no live UI, routes, session-complete source, official skill consumer replacement or /name entry is implemented here. Client Adapter remains a host-agnostic core.

## Client shell (K8c-2 minimal)

- `client.js` registers a root-scoped `sidebar.panellist` entry (id `engram`, order 90, label `Engram`) and the matching `main` keyed slot (key `engram`) via `window.__ModuleLoader__.load`; manifest has `dsh.client` and `./client` export.
- The main component renders six workbench tabs using host React and inline styles inheriting theme colors. **It is only a shell: View API data/command binding and localized text are not connected yet.** Accepted/validated by a VM registration test, not by a running DSH Web client.

Tests: `node --test "test/*.test.js"`.
