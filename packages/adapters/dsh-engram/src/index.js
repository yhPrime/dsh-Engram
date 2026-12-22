// plan: K8c-1 default composition shell. It wires existing self-owned plugins in dependency order,
// owns no host APIs and never touches a real profile; DSH manifest/client wiring is a later slice.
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
import { embeddingLocalPlugin } from 'engram-embedding-local';
import { indexEnginePlugin } from 'engram-index-engine';
import { disclosureGatePlugin } from 'engram-disclosure-gate';
import { sleepRuntimePlugin } from 'engram-sleep-runtime';
import { viewApiPlugin } from 'engram-view-api';
import { commandApiPlugin } from 'engram-command-api';
import { uiShellPlugin } from 'engram-ui-shell';
import { serverAdapterPlugin } from 'engram-server-adapter';
import { clientAdapterPlugin } from 'engram-client-adapter';

export class EngramShellError extends Error {
  constructor(code, message, details) { super(message ?? code); this.name = 'EngramShellError'; this.code = code; if (details !== undefined) this.details = details; }
}
export const ENGRAM_SERVICE_NAMES = Object.freeze([
  'sqliteStore', 'contentFs', 'schemaRegistry', 'gamGraph', 'writeGate', 'governance', 'featureSwitches',
  'memoryPack', 'experiencePack', 'skillPack', 'embeddingLocal', 'indexEngine', 'disclosureGate', 'sleepRuntime',
  'viewApi', 'uiShell', 'commandApi', 'serverAdapter', 'clientAdapter',
]);

export async function createEngramRuntime(options) {
  if (!options || typeof options !== 'object' || typeof options.dataRoot !== 'string' || options.dataRoot.trim() === '') {
    throw new EngramShellError('SHELL_INVALID_CONFIG', 'createEngramRuntime needs a non-empty dataRoot');
  }
  const dataRoot = options.dataRoot;
  if (typeof dataRoot !== 'string' || dataRoot.trim() === '') {
    throw new EngramShellError('SHELL_INVALID_CONFIG', 'createEngramRuntime needs a non-empty dataRoot');
  }
  const embeddingConfig = options.embeddingConfig === undefined ? {} : options.embeddingConfig;
  const disclosureConfig = options.disclosureConfig === undefined ? {} : options.disclosureConfig;
  const sleepConfig = options.sleepConfig === undefined ? {} : options.sleepConfig;
  const kernel = createKernel();
  let disposePromise = null;
  const dispose = () => {
    if (disposePromise === null) disposePromise = Promise.resolve().then(() => kernel.dispose());
    return disposePromise;
  };
  const use = async (plugin, config) => { const h = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config); await h.whenReady(); };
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
    await use(embeddingLocalPlugin, embeddingConfig);
    await use(indexEnginePlugin);
    await use(disclosureGatePlugin, disclosureConfig);
    await use(sleepRuntimePlugin, sleepConfig);
    await use(viewApiPlugin);
    await use(uiShellPlugin);
    await use(commandApiPlugin);
    await use(serverAdapterPlugin);
    await use(clientAdapterPlugin);
  } catch (error) {
    try { await kernel.dispose(); } catch { /* preserve the original composition failure */ }
    throw error;
  }
  const services = Object.freeze(Object.fromEntries(ENGRAM_SERVICE_NAMES.map((name) => [name, kernel.ctx.get(name)])));
  return { kernel, services, async dispose() { await dispose(); } };
}
