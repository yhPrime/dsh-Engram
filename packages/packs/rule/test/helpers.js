// Shared disposable real-kernel fixtures for Rule Pack tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { autoProductionPlugin } from '../../../system/auto-production/src/index.js';
import { graphOrganizePlugin, GRAPH_ORGANIZE_SERVICE } from '../../../system/graph-organize/src/index.js';
import { memoryPackPlugin, MEMORY_PACK_SERVICE } from '../../memory/src/index.js';
import { rulePackPlugin, RULE_PACK_SERVICE } from '../src/index.js';

export function createFarm(t) {
  const roots = [];
  const kernels = [];
  t.after(async () => {
    for (const kernel of kernels.reverse()) {
      try { await kernel.dispose(); } catch { /* already disposed */ }
    }
    for (const root of roots) {
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }); } catch { /* best effort */ }
    }
  });
  return {
    root() {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-rule-pack-'));
      roots.push(root);
      return root;
    },
    track(kernel) { kernels.push(kernel); return kernel; },
  };
}

export async function bootRule(t, options = {}) {
  const farm = options.farm ?? createFarm(t);
  const root = options.root ?? farm.root();
  const kernel = farm.track(createKernel());
  const mount = async (plugin, config) => {
    const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config);
    await handle.whenReady();
    return handle;
  };
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(writeGatePlugin);
  await mount(governancePlugin);
  await mount(featureSwitchHubPlugin);
  if (options.memory) await mount(memoryPackPlugin);
  if (options.rule !== false) await mount(rulePackPlugin);
  const pack = options.rule === false ? null : kernel.ctx.get(RULE_PACK_SERVICE);
  let organizer = null;
  let auto = null;
  if (options.pipeline) {
    await mount(autoProductionPlugin);
    auto = kernel.ctx.get('autoProduction');
    auto.status();
    await mount(graphOrganizePlugin, {
      policyVersion: 'm7-rule-pack-test-policy',
      thresholdProvider: (ctx) => ctx.kind === 'rule'
        ? pack.assessGate(ctx)
        : { decision: 'dormant', reason: 'no-other-provider' },
    });
    organizer = kernel.ctx.get(GRAPH_ORGANIZE_SERVICE);
  }
  return {
    farm,
    kernel,
    root,
    store: kernel.ctx.get('sqliteStore'),
    graph: kernel.ctx.get('gamGraph'),
    schemas: kernel.ctx.get('schemaRegistry'),
    gate: kernel.ctx.get('writeGate'),
    governance: kernel.ctx.get('governance'),
    switches: kernel.ctx.get('featureSwitches'),
    pack,
    memory: options.memory ? kernel.ctx.get(MEMORY_PACK_SERVICE) : null,
    organizer,
    auto,
  };
}
