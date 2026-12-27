// plan: K8c-1 default composition shell + v3 §3-③ manifest assembly. It wires self-owned
// plugins from an explicit grouped manifest, owns no host APIs and never touches a real profile.
// Only storage gateways (sqlite-store, content-fs) are fail-closed; every other omitted or
// broken dependency degrades through the kernel's unavailable/missing-dependency state.
import { createKernel } from 'engram-kernel';
import { sqliteStorePlugin } from 'engram-sqlite-store';
import { contentFsPlugin } from 'engram-content-fs';
import { schemaRegistryPlugin } from 'engram-schema-registry';
import { gamGraphPlugin } from 'engram-gam-graph';
import { writeGatePlugin } from 'engram-write-gate';
import { governancePlugin } from 'engram-governance';
import { featureSwitchHubPlugin } from 'engram-feature-switch-hub';
import { memoryPackPlugin } from 'engram-memory-pack';
import { experiencePackPlugin } from 'engram-experience-pack';
import { skillPackPlugin } from 'engram-skill-pack';
import { rulePackPlugin } from 'engram-rule-pack';
import { embeddingLocalPlugin } from 'engram-embedding-local';
import { indexEnginePlugin } from 'engram-index-engine';
import { disclosureGatePlugin } from 'engram-disclosure-gate';
import { autoProductionPlugin } from 'engram-auto-production';
import { graphOrganizePlugin } from 'engram-graph-organize';
import { backgroundJobsPlugin } from 'engram-background-jobs';
import { sleepRuntimePlugin } from 'engram-sleep-runtime';
import { viewApiPlugin } from 'engram-view-api';
import { uiShellPlugin } from 'engram-ui-shell';
import { commandApiPlugin } from 'engram-command-api';
import { serverAdapterPlugin } from 'engram-server-adapter';
import { clientAdapterPlugin } from 'engram-client-adapter';

export class EngramShellError extends Error {
  constructor(code, message, details) { super(message ?? code); this.name = 'EngramShellError'; this.code = code; if (details !== undefined) this.details = details; }
}
export const ENGRAM_SERVICE_NAMES = Object.freeze([
  'sqliteStore', 'contentFs', 'schemaRegistry', 'gamGraph', 'writeGate', 'governance', 'featureSwitches',
  'memoryPack', 'experiencePack', 'skillPack', 'rulePack', 'embeddingLocal', 'indexEngine', 'disclosureGate', 'autoProduction', 'graphOrganize', 'backgroundJobs',
  'viewApi', 'uiShell', 'commandApi', 'serverAdapter', 'clientAdapter',
]);

const DEFAULT_DEPENDENCY_TIMEOUT_MS = 5000;
const ENGINE_BASE = 'engine-base';
const MECHANISM = 'mechanism';
const MEMORY_TYPE = 'memory-type';
const ORDINARY = 'ordinary';
const GROUP_ORDER = Object.freeze([ENGINE_BASE, MECHANISM, MEMORY_TYPE, ORDINARY]);
const CRITICAL_PLUGIN_IDS = Object.freeze(['sqlite-store', 'content-fs']);

// The grouped assembly manifest. Default manifest = every entry below, in this order.
// M2c-1: sleep-runtime leaves the default manifest; its plugin is kept only as an explicit
// legacy opt-in (sleepConfig or a manifest that names sleep-runtime) until M2c-2 removes it.
const MANIFEST_ENTRIES = Object.freeze([
  Object.freeze({ id: 'sqlite-store', plugin: sqliteStorePlugin, service: 'sqliteStore', group: ENGINE_BASE, critical: true }),
  Object.freeze({ id: 'content-fs', plugin: contentFsPlugin, service: 'contentFs', group: ENGINE_BASE, critical: true }),
  Object.freeze({ id: 'schema-registry', plugin: schemaRegistryPlugin, service: 'schemaRegistry', group: ENGINE_BASE, critical: false }),
  Object.freeze({ id: 'gam-graph', plugin: gamGraphPlugin, service: 'gamGraph', group: ENGINE_BASE, critical: false }),
  Object.freeze({ id: 'write-gate', plugin: writeGatePlugin, service: 'writeGate', group: ENGINE_BASE, critical: false }),
  Object.freeze({ id: 'governance', plugin: governancePlugin, service: 'governance', group: ENGINE_BASE, critical: false }),
  Object.freeze({ id: 'feature-switch-hub', plugin: featureSwitchHubPlugin, service: 'featureSwitches', group: ENGINE_BASE, critical: false }),
  Object.freeze({ id: 'memory-pack', plugin: memoryPackPlugin, service: 'memoryPack', group: MEMORY_TYPE, critical: false }),
  Object.freeze({ id: 'experience-pack', plugin: experiencePackPlugin, service: 'experiencePack', group: MEMORY_TYPE, critical: false }),
  Object.freeze({ id: 'skill-pack', plugin: skillPackPlugin, service: 'skillPack', group: MEMORY_TYPE, critical: false }),
  Object.freeze({ id: 'rule-pack', plugin: rulePackPlugin, service: 'rulePack', group: MEMORY_TYPE, critical: false }),
  Object.freeze({ id: 'embedding-local', plugin: embeddingLocalPlugin, service: 'embeddingLocal', group: ENGINE_BASE, critical: false }),
  Object.freeze({ id: 'index-engine', plugin: indexEnginePlugin, service: 'indexEngine', group: MECHANISM, critical: false }),
  Object.freeze({ id: 'disclosure-gate', plugin: disclosureGatePlugin, service: 'disclosureGate', group: MECHANISM, critical: false }),
  Object.freeze({ id: 'auto-production', plugin: autoProductionPlugin, service: 'autoProduction', group: MECHANISM, critical: false }),
  Object.freeze({ id: 'graph-organize', plugin: graphOrganizePlugin, service: 'graphOrganize', group: MECHANISM, critical: false }),
  Object.freeze({ id: 'background-jobs', plugin: backgroundJobsPlugin, service: 'backgroundJobs', group: MECHANISM, critical: false }),
  Object.freeze({ id: 'view-api', plugin: viewApiPlugin, service: 'viewApi', group: ORDINARY, critical: false }),
  Object.freeze({ id: 'ui-shell', plugin: uiShellPlugin, service: 'uiShell', group: ORDINARY, critical: false }),
  Object.freeze({ id: 'command-api', plugin: commandApiPlugin, service: 'commandApi', group: ORDINARY, critical: false }),
  Object.freeze({ id: 'server-adapter', plugin: serverAdapterPlugin, service: 'serverAdapter', group: ORDINARY, critical: false }),
  Object.freeze({ id: 'client-adapter', plugin: clientAdapterPlugin, service: 'clientAdapter', group: ORDINARY, critical: false }),
]);
const DEFAULT_MANIFEST = Object.freeze(MANIFEST_ENTRIES.map((entry) => entry.id));
const LEGACY_SLEEP_ENTRY = Object.freeze({ id: 'sleep-runtime', plugin: sleepRuntimePlugin, service: 'sleepRuntime', group: MECHANISM, critical: false, legacy: true });
// The boot order is the manifest order with the legacy sleep entry placed where it used to run.
const CANONICAL_ENTRIES = Object.freeze(MANIFEST_ENTRIES.flatMap((entry) => (
  entry.id === 'disclosure-gate' ? [entry, LEGACY_SLEEP_ENTRY] : [entry]
)));
const ENTRY_BY_ID = new Map(CANONICAL_ENTRIES.map((entry) => [entry.id, entry]));
const ENTRY_BY_PLUGIN = new Map(CANONICAL_ENTRIES.map((entry) => [entry.plugin, entry]));

// The four target mechanism roles (plan v3 §2.1). M5-4b wires the extracted background-jobs
// package alongside auto-production and graph-organize. Legacy sleep-runtime is deliberately not a role.
const MECHANISM_ROLES = Object.freeze([
  Object.freeze({ id: 'background-jobs', title: '后台任务执行', planned: false, implemented: true, plugins: Object.freeze(['background-jobs']) }),
  Object.freeze({ id: 'auto-production', title: '自动生产', planned: false, implemented: true, plugins: Object.freeze(['auto-production']) }),
  Object.freeze({ id: 'graph-organize', title: '图整理', planned: false, implemented: true, plugins: Object.freeze(['graph-organize']) }),
  Object.freeze({ id: 'recall-engine', title: '召回引擎', planned: false, implemented: true, plugins: Object.freeze(['index-engine', 'disclosure-gate']) }),
]);

const MEMORY_GATE_KINDS = new Set(['memory', 'memory.fact', 'memory.fact@1']);
const EXPERIENCE_GATE_KINDS = new Set(['experience', 'experience.lesson', 'experience.lesson@1']);
const RULE_GATE_KINDS = new Set(['rule', 'rule.directive', 'rule.directive@1', 'rule.directive@2']);
const NO_THRESHOLD_PROVIDER = Object.freeze({
  decision: 'dormant', rules: Object.freeze(['no-threshold-provider']), reason: 'no gate provider for candidate kind',
});
const FAILED_THRESHOLD_PROVIDER = Object.freeze({
  decision: 'dormant', rules: Object.freeze(['threshold-provider-error']), reason: 'gate provider failed for candidate kind',
});

// M2c-1 threshold routing: the gate lives in the live domain pack, never in a captured reference,
// so an omitted/unavailable pack degrades to a conservative dormant verdict instead of failing
// open or producing a raw null. Unsupported kinds (for example skill) are always dormant.
function routeThreshold(kernel, context) {
  const kind = typeof context?.kind === 'string' ? context.kind : (typeof context?.candidate?.kind === 'string' ? context.candidate.kind : null);
  const serviceName = MEMORY_GATE_KINDS.has(kind) ? 'memoryPack'
    : (EXPERIENCE_GATE_KINDS.has(kind) ? 'experiencePack' : (RULE_GATE_KINDS.has(kind) ? 'rulePack' : null));
  if (serviceName === null) return NO_THRESHOLD_PROVIDER;
  let pack;
  try { pack = kernel.ctx.get(serviceName); } catch { pack = undefined; }
  if (!pack || typeof pack.assessGate !== 'function') return NO_THRESHOLD_PROVIDER;
  try {
    const verdict = pack.assessGate(context);
    if (verdict !== null && typeof verdict === 'object') return verdict;
  } catch { /* fall through to the conservative dormant verdict */ }
  return FAILED_THRESHOLD_PROVIDER;
}

// Select an ordered subset of the manifest. Order comes from the manifest; callers only choose
// membership. Missing storage gateways fail closed before any kernel or filesystem write exists.
function selectManifest(rawManifest) {
  if (rawManifest === undefined) return DEFAULT_MANIFEST;
  if (!Array.isArray(rawManifest)) {
    throw new EngramShellError('SHELL_INVALID_CONFIG', 'manifest must be an array of plugin ids');
  }
  const selected = new Set();
  for (let index = 0; index < rawManifest.length; index += 1) {
    if (!(index in rawManifest)) throw new EngramShellError('SHELL_INVALID_CONFIG', 'manifest must not contain holes');
    const id = rawManifest[index];
    if (typeof id !== 'string' || !ENTRY_BY_ID.has(id)) {
      throw new EngramShellError('SHELL_INVALID_CONFIG', `unknown plugin id in manifest: ${String(id)}`);
    }
    if (selected.has(id)) throw new EngramShellError('SHELL_INVALID_CONFIG', `duplicate plugin id in manifest: ${id}`);
    selected.add(id);
  }
  const ordered = Object.freeze(CANONICAL_ENTRIES.filter((entry) => selected.has(entry.id)).map((entry) => entry.id));
  const missingCritical = CRITICAL_PLUGIN_IDS.filter((id) => !selected.has(id));
  if (missingCritical.length > 0) {
    throw new EngramShellError(
      'SHELL_CRITICAL_PLUGIN_MISSING',
      `createEngramRuntime requires critical storage plugins: ${missingCritical.join(', ')}`,
      { missingCritical: Object.freeze(missingCritical), manifest: ordered },
    );
  }
  return ordered;
}

function buildAssembly(kernel, handles, selectedIds) {
  const selected = new Set(selectedIds);
  const legacySleepMounted = selected.has(LEGACY_SLEEP_ENTRY.id);
  const assemblyEntries = legacySleepMounted ? CANONICAL_ENTRIES : MANIFEST_ENTRIES;
  const omitted = MANIFEST_ENTRIES.filter((entry) => !selected.has(entry.id)).map((entry) => entry.id);
  const entries = assemblyEntries.map((entry) => {
    const handle = handles.get(entry.id);
    if (!handle) {
      return Object.freeze({
        id: entry.id, plugin: entry.plugin.name, group: entry.group, service: entry.service,
        critical: entry.critical === true, included: false, state: 'omitted', reason: 'omitted',
        missingDependencies: Object.freeze([]), errorCode: null,
      });
    }
    const error = handle.error;
    return Object.freeze({
      id: entry.id, plugin: entry.plugin.name, group: entry.group, service: entry.service,
      critical: entry.critical === true, included: true, state: handle.state,
      reason: handle.reason, missingDependencies: Object.freeze([...handle.missingDependencies]),
      errorCode: error === null || error.code === undefined ? null : error.code,
    });
  });
  const capabilities = {};
  for (const entry of entries) {
    const active = entry.state === 'active';
    capabilities[entry.service] = Object.freeze(active
      ? { state: 'active', code: 'active', reason: null, missingDependencies: Object.freeze([]) }
      : {
        state: 'paused',
        code: `paused/${entry.id}-unavailable`,
        reason: entry.state === 'omitted' ? 'omitted' : (entry.reason === null ? entry.state : entry.reason),
        missingDependencies: entry.missingDependencies,
      });
  }
  const groups = {};
  for (const group of GROUP_ORDER) {
    groups[group] = Object.freeze(assemblyEntries.filter((entry) => entry.group === group).map((entry) => entry.id));
  }
  return Object.freeze({
    dependencyTimeoutMs: kernel.dependencyTimeoutMs,
    groups: Object.freeze(groups),
    mechanismRoles: MECHANISM_ROLES,
    manifest: Object.freeze([...selectedIds]),
    omitted: Object.freeze(omitted),
    entries: Object.freeze(entries),
    capabilities: Object.freeze(capabilities),
  });
}

export async function createEngramRuntime(options) {
  if (!options || typeof options !== 'object' || typeof options.dataRoot !== 'string' || options.dataRoot.trim() === '') {
    throw new EngramShellError('SHELL_INVALID_CONFIG', 'createEngramRuntime needs a non-empty dataRoot');
  }
  const dataRoot = options.dataRoot;
  if (typeof dataRoot !== 'string' || dataRoot.trim() === '') {
    throw new EngramShellError('SHELL_INVALID_CONFIG', 'createEngramRuntime needs a non-empty dataRoot');
  }
  const selectedIds = selectManifest(options.manifest);
  // Legacy compatibility: an explicit sleepConfig or an explicit manifest entry keeps the old
  // sleep-runtime plugin mounted (with its service) through M2c-2. Neither => strictly 22 plugins.
  const legacySleepMounted = options.sleepConfig !== undefined || selectedIds.includes(LEGACY_SLEEP_ENTRY.id);
  const effectiveSelectedIds = legacySleepMounted && !selectedIds.includes(LEGACY_SLEEP_ENTRY.id)
    ? Object.freeze(CANONICAL_ENTRIES.filter((entry) => selectedIds.includes(entry.id) || entry.id === LEGACY_SLEEP_ENTRY.id).map((entry) => entry.id))
    : selectedIds;
  const selected = new Set(effectiveSelectedIds);
  const embeddingConfig = options.embeddingConfig === undefined ? {} : options.embeddingConfig;
  const disclosureConfig = options.disclosureConfig === undefined ? {} : options.disclosureConfig;
  const ruleRecallConfig = options.ruleRecall === undefined ? undefined : options.ruleRecall;
  const effectiveDisclosureConfig = ruleRecallConfig === undefined
    ? disclosureConfig
    : (disclosureConfig && typeof disclosureConfig === 'object' ? { ...disclosureConfig, ruleRecall: ruleRecallConfig } : disclosureConfig);
  const sleepConfig = options.sleepConfig === undefined ? {} : options.sleepConfig;
  const autoProductionConfig = options.autoProductionConfig;
  const dependencyTimeoutMs = options.dependencyTimeoutMs === undefined ? DEFAULT_DEPENDENCY_TIMEOUT_MS : options.dependencyTimeoutMs;
  // An omitted plugin's dependents settle only through the bounded wait. With the bound disabled
  // (0/null) they would hang in whenReady forever, so reject that combination before any kernel
  // exists; the full manifest has nothing to wait for and may still disable the bound.
  const omittedIds = MANIFEST_ENTRIES.filter((entry) => !selected.has(entry.id)).map((entry) => entry.id);
  if (omittedIds.length > 0 && (dependencyTimeoutMs === 0 || dependencyTimeoutMs === null)) {
    throw new EngramShellError(
      'SHELL_INVALID_CONFIG',
      `dependencyTimeoutMs ${String(dependencyTimeoutMs)} disables the bounded dependency wait and cannot settle omitted plugins: ${omittedIds.join(', ')}`,
      { omitted: Object.freeze(omittedIds), dependencyTimeoutMs },
    );
  }
  const kernel = createKernel({ dependencyTimeoutMs });
  const thresholdProvider = Object.freeze({ id: 'engram-threshold-router', decide: (context) => routeThreshold(kernel, context) });
  let disposePromise = null;
  const dispose = () => {
    if (disposePromise === null) disposePromise = Promise.resolve().then(() => kernel.dispose());
    return disposePromise;
  };
  const handles = new Map();
  // Mount selected plugins only. The return value is a plain id string, never the thenable
  // handle: otherwise `await use(...)` would wait for readiness and serialize the boot.
  const use = async (plugin, config) => {
    const entry = ENTRY_BY_PLUGIN.get(plugin);
    if (!entry || !selected.has(entry.id)) return undefined;
    const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config);
    handles.set(entry.id, handle);
    return entry.id;
  };
  try {
    await use(sqliteStorePlugin, { dataRoot });
    await use(contentFsPlugin, { dataRoot });
    await use(schemaRegistryPlugin);
    await use(gamGraphPlugin);
    await use(writeGatePlugin);
    await use(governancePlugin);
    await use(featureSwitchHubPlugin);
    await use(memoryPackPlugin);
    await use(experiencePackPlugin);
    await use(skillPackPlugin);
    await use(rulePackPlugin);
    await use(embeddingLocalPlugin, embeddingConfig);
    await use(indexEnginePlugin);
    await use(disclosureGatePlugin, effectiveDisclosureConfig);
    if (selected.has(LEGACY_SLEEP_ENTRY.id)) await use(sleepRuntimePlugin, sleepConfig);
    await use(autoProductionPlugin, autoProductionConfig);
    await use(graphOrganizePlugin, { thresholdProvider });
    await use(backgroundJobsPlugin);
    await use(viewApiPlugin);
    await use(uiShellPlugin);
    await use(commandApiPlugin);
    await use(serverAdapterPlugin);
    await use(clientAdapterPlugin);

    let fatalFailure = null;
    const settleOne = async (id) => {
      const handle = handles.get(id);
      try {
        await handle.whenReady();
        return { id, ok: true };
      } catch (error) {
        return { id, ok: false, error, state: handle.state, reason: handle.reason, missingDependencies: [...handle.missingDependencies] };
      }
    };
    // Watchers classify every settled handle in parallel. A fatal failure stops the remaining
    // pending handles promptly (dispose), so dependents do not wait out their deadline before
    // the original error is rethrown. Non-critical missing dependencies are tolerated later.
    const watch = (result) => {
      if (result.ok) return result;
      const entry = ENTRY_BY_ID.get(result.id);
      const tolerated = entry.critical !== true && result.state === 'unavailable' && result.reason === 'missing-dependency';
      if (!tolerated && fatalFailure === null) {
        fatalFailure = result;
        kernel.dispose().catch(() => {});
      }
      return result;
    };
    const waits = effectiveSelectedIds.map((id) => settleOne(id).then(watch));
    const settled = await Promise.allSettled(waits);
    if (fatalFailure === null) {
      for (const outcome of settled) {
        if (outcome.status === 'rejected') throw outcome.reason;
      }
    } else {
      const entry = ENTRY_BY_ID.get(fatalFailure.id);
      if (fatalFailure.state === 'unavailable' && fatalFailure.reason === 'missing-dependency') {
        throw new EngramShellError(
          'SHELL_CRITICAL_PLUGIN_UNAVAILABLE',
          `critical storage plugin ${entry.id} is unavailable: missing ${fatalFailure.missingDependencies.join(', ')}`,
          { plugin: entry.id, missingDependencies: Object.freeze(fatalFailure.missingDependencies) },
        );
      }
      throw fatalFailure.error;
    }
  } catch (error) {
    try { await kernel.dispose(); } catch { /* preserve the original composition failure */ }
    throw error;
  }
  const serviceNames = [...ENGRAM_SERVICE_NAMES];
  if (legacySleepMounted) serviceNames.splice(serviceNames.indexOf('disclosureGate') + 1, 0, 'sleepRuntime');
  const services = Object.freeze(Object.fromEntries(serviceNames.map((name) => [name, kernel.ctx.get(name)])));
  const result = { kernel, services, async dispose() { await dispose(); } };
  Object.defineProperty(result, 'assembly', { value: buildAssembly(kernel, handles, effectiveSelectedIds), enumerable: false, writable: false, configurable: false });
  return result;
}
