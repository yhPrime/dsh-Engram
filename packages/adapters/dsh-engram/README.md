# dsh-engram · K8c-1

Default runtime composition shell for Engram v5. `createEngramRuntime({dataRoot,...})` boots the existing self-owned kernel and all default system/domain/UI/adapter plugins in dependency order. It is a host-agnostic shell core: no DSH imports, no real profile access, no timer/session-source implementation, no remote/network.

- `dataRoot` is required to be a non-empty string; missing/empty/non-string throws `EngramShellError` `SHELL_INVALID_CONFIG` before creating a kernel. Tests must pass a fresh ignored/mkdtemp path; production must pass `$DSH_HOME/engram` explicitly.
- Optional `embeddingConfig`, `disclosureConfig`, `sleepConfig` are forwarded unchanged to their plugin rows; `sleepConfig.source/extractor` can be stub or host-provided objects. Inputs are not mutated by the shell.
- Boot order: sqliteStore → contentFs → schemaRegistry → gamGraph → writeGate → governance → featureSwitches → memoryPack → experiencePack → skillPack → embeddingLocal → indexEngine → disclosureGate → sleepRuntime → viewApi → uiShell → commandApi → serverAdapter → clientAdapter. Each handle is awaited via `whenReady()`.
- On any composition error the kernel is disposed best-effort and the original error is rethrown. The returned object is `{kernel, services, dispose}`; `services` is a frozen copy of 19 existing services by name. `dispose()` forwards to the kernel and is idempotent; it does not remove the caller's data directory.
- Not in this slice: DSH bundle manifest/cordis patch/client.js, ctx hooks/tool registration/routes, session source, official skill consumer replacement. Those are K8c-2. No claim that this package is an installed DSH plugin.

Tests: `node --test "test/*.test.js"`.
