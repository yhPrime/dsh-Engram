// plan: v3 §3-③ assembly manifest tests for the dsh-engram composition shell.
// The M7 default manifest is the 22-plugin grouped boot (8 base + 4 memory packs + 5
// mechanisms + 5 ordinary); omitting any
// non-critical plugin must degrade only its dependents (kernel unavailable/missing-dependency
// mapped to paused/<plugin>-unavailable), while omitting a storage gateway fails closed before
// a kernel or filesystem write exists. New assertions live here; K8c17 dirty tests are untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime, EngramShellError, ENGRAM_SERVICE_NAMES } from '../src/index.js';

const PLUGIN_IDS = [
  'sqlite-store', 'content-fs', 'schema-registry', 'gam-graph', 'write-gate', 'governance', 'feature-switch-hub',
  'memory-pack', 'experience-pack', 'skill-pack', 'rule-pack', 'embedding-local', 'index-engine', 'disclosure-gate',
  'auto-production', 'graph-organize', 'background-jobs', 'view-api', 'ui-shell', 'command-api', 'server-adapter', 'client-adapter',
];
const SERVICES = [
  'sqliteStore', 'contentFs', 'schemaRegistry', 'gamGraph', 'writeGate', 'governance', 'featureSwitches',
  'memoryPack', 'experiencePack', 'skillPack', 'rulePack', 'embeddingLocal', 'indexEngine', 'disclosureGate', 'autoProduction', 'graphOrganize',
  'backgroundJobs', 'viewApi', 'uiShell', 'commandApi', 'serverAdapter', 'clientAdapter',
];
const CRITICAL_IDS = ['sqlite-store', 'content-fs'];
const SERVICE_BY_ID = {
  'sqlite-store': 'sqliteStore', 'content-fs': 'contentFs', 'schema-registry': 'schemaRegistry',
  'gam-graph': 'gamGraph', 'write-gate': 'writeGate', governance: 'governance',
  'feature-switch-hub': 'featureSwitches', 'memory-pack': 'memoryPack', 'experience-pack': 'experiencePack',
  'skill-pack': 'skillPack', 'rule-pack': 'rulePack', 'embedding-local': 'embeddingLocal', 'index-engine': 'indexEngine',
  'disclosure-gate': 'disclosureGate', 'auto-production': 'autoProduction', 'graph-organize': 'graphOrganize', 'background-jobs': 'backgroundJobs', 'view-api': 'viewApi',
  'ui-shell': 'uiShell', 'command-api': 'commandApi', 'server-adapter': 'serverAdapter',
  'client-adapter': 'clientAdapter',
};
const GROUP_BY_ID = {
  'sqlite-store': 'engine-base', 'content-fs': 'engine-base', 'schema-registry': 'engine-base',
  'gam-graph': 'engine-base', 'write-gate': 'engine-base', governance: 'engine-base',
  'feature-switch-hub': 'engine-base', 'embedding-local': 'engine-base',
  'memory-pack': 'memory-type', 'experience-pack': 'memory-type', 'skill-pack': 'memory-type', 'rule-pack': 'memory-type',
  'index-engine': 'mechanism', 'disclosure-gate': 'mechanism', 'auto-production': 'mechanism', 'graph-organize': 'mechanism', 'background-jobs': 'mechanism',
  'view-api': 'ordinary', 'ui-shell': 'ordinary', 'command-api': 'ordinary',
  'server-adapter': 'ordinary', 'client-adapter': 'ordinary',
};
const EXPECTED_GROUPS = {
  'engine-base': ['sqlite-store', 'content-fs', 'schema-registry', 'gam-graph', 'write-gate', 'governance', 'feature-switch-hub', 'embedding-local'],
  mechanism: ['index-engine', 'disclosure-gate', 'auto-production', 'graph-organize', 'background-jobs'],
  'memory-type': ['memory-pack', 'experience-pack', 'skill-pack', 'rule-pack'],
  ordinary: ['view-api', 'ui-shell', 'command-api', 'server-adapter', 'client-adapter'],
};
// Required services declared by the current plugin definitions (working tree, read-only).
// 'kernel' is always provided by the kernel itself.
const REQUIRED_SERVICES = {
  'sqlite-store': [],
  'content-fs': [],
  'schema-registry': [],
  'gam-graph': ['sqliteStore'],
  'write-gate': ['sqliteStore', 'schemaRegistry', 'gamGraph'],
  governance: ['sqliteStore', 'gamGraph'],
  'feature-switch-hub': ['kernel', 'sqliteStore'],
  'memory-pack': ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore'],
  'experience-pack': ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore'],
  'skill-pack': ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore', 'contentFs'],
  'rule-pack': ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore'],
  'embedding-local': ['featureSwitches'],
  'index-engine': ['sqliteStore', 'gamGraph', 'embeddingLocal', 'featureSwitches', 'contentFs'],
  'disclosure-gate': ['featureSwitches', 'gamGraph', 'indexEngine', 'governance', 'contentFs'],
  'auto-production': ['sqliteStore', 'featureSwitches'],
  'graph-organize': ['writeGate', 'gamGraph', 'governance', 'schemaRegistry', 'sqliteStore', 'featureSwitches'],
  'background-jobs': ['sqliteStore', 'featureSwitches'],
  'view-api': ['gamGraph', 'governance', 'featureSwitches'],
  'ui-shell': ['viewApi', 'featureSwitches'],
  'command-api': ['memoryPack', 'experiencePack', 'skillPack', 'rulePack', 'featureSwitches'],
  'server-adapter': ['disclosureGate'],
  'client-adapter': ['uiShell', 'commandApi'],
};

function createFarm(t) {
  const roots = [];
  const runtimes = [];
  t.after(async () => {
    for (const runtime of runtimes.reverse()) {
      try { await runtime.dispose(); } catch { /* shared disposal promise may already be settled */ }
    }
    for (const root of roots) {
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
    }
  });
  return {
    root(prefix = 'w5-shell-assembly-') {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
      roots.push(root);
      return root;
    },
    track(runtime) {
      runtimes.push(runtime);
      return runtime;
    },
  };
}

// Transitive availability expected from the declared dependency graph, independent of the shell.
function expectedAvailability(omittedIds) {
  const unavailable = new Set(omittedIds);
  const unavailableServices = new Set([...unavailable].map((id) => SERVICE_BY_ID[id]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of PLUGIN_IDS) {
      if (unavailable.has(id)) continue;
      const missing = REQUIRED_SERVICES[id].filter((name) => name !== 'kernel' && unavailableServices.has(name));
      if (missing.length > 0) {
        unavailable.add(id);
        unavailableServices.add(SERVICE_BY_ID[id]);
        changed = true;
      }
    }
  }
  return { unavailable, unavailableServices };
}

function manifestWithout(omittedIds) {
  return PLUGIN_IDS.filter((id) => !omittedIds.includes(id));
}

test('default manifest keeps full 22-plugin equivalence and exposes the explicit grouped assembly shape', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('w5-shell-full-');
  const rt = farm.track(await createEngramRuntime({ dataRoot: root }));

  // Existing enumerable surface is unchanged; assembly is a direct, non-enumerable property.
  assert.deepEqual(Object.keys(rt), ['kernel', 'services', 'dispose']);
  assert.equal(Object.getPrototypeOf(rt), Object.prototype);
  assert.equal(Object.hasOwn(rt, 'assembly'), true);
  const descriptor = Object.getOwnPropertyDescriptor(rt, 'assembly');
  assert.equal(descriptor.enumerable, false);
  assert.equal(descriptor.writable, false);
  assert.equal(descriptor.configurable, false);

  // Default dependency wait is the short 5000ms bound, forwarded to the kernel.
  assert.equal(rt.kernel.dependencyTimeoutMs, 5000);
  assert.equal(rt.assembly.dependencyTimeoutMs, 5000);

  // Groups are explicit and add up to the 22 default packages.
  const groups = rt.assembly.groups;
  assert.equal(Array.isArray(groups['engine-base']), true);
  assert.deepEqual(groups['engine-base'], EXPECTED_GROUPS['engine-base']);
  assert.deepEqual(groups.mechanism, EXPECTED_GROUPS.mechanism);
  assert.deepEqual(groups['memory-type'], EXPECTED_GROUPS['memory-type']);
  assert.deepEqual(groups.ordinary, EXPECTED_GROUPS.ordinary);
  assert.equal(groups['engine-base'].length, 8);
  assert.equal(groups.mechanism.length, 5);
  assert.equal(groups['memory-type'].length, 4);
  assert.equal(groups.ordinary.length, 5);
  assert.equal(Object.isFrozen(groups), true);
  assert.equal(Object.isFrozen(groups['engine-base']), true);

  // Four target mechanism roles are declared in the manifest; all four are implemented.
  const roles = rt.assembly.mechanismRoles;
  assert.equal(Array.isArray(roles), true);
  assert.equal(roles.length, 4);
  assert.deepEqual(roles.map((role) => role.id), ['background-jobs', 'auto-production', 'graph-organize', 'recall-engine']);
  assert.deepEqual(roles.map((role) => role.title), ['后台任务执行', '自动生产', '图整理', '召回引擎']);
  assert.deepEqual(roles.map((role) => [role.planned, role.implemented]), [[false, true], [false, true], [false, true], [false, true]]);
  assert.deepEqual(roles.map((role) => [...role.plugins]), [['background-jobs'], ['auto-production'], ['graph-organize'], ['index-engine', 'disclosure-gate']]);
  assert.equal(Object.isFrozen(roles), true);
  assert.equal(roles.every((role) => Object.isFrozen(role) && Object.isFrozen(role.plugins)), true);

  // Manifest / omitted / entries / capabilities shape.
  assert.deepEqual(rt.assembly.manifest, PLUGIN_IDS);
  assert.equal(rt.assembly.manifest.length, 22);
  assert.deepEqual(rt.assembly.omitted, []);
  assert.equal(rt.assembly.entries.length, 22);
  for (let index = 0; index < PLUGIN_IDS.length; index += 1) {
    const id = PLUGIN_IDS[index];
    const service = SERVICE_BY_ID[id];
    const critical = CRITICAL_IDS.includes(id);
    assert.deepEqual(rt.assembly.entries[index], {
      id, plugin: id, group: GROUP_BY_ID[id], service, critical, included: true,
      state: 'active', reason: null, missingDependencies: [], errorCode: null,
    }, `entry ${id}`);
    assert.deepEqual(rt.assembly.capabilities[service], {
      state: 'active', code: 'active', reason: null, missingDependencies: [],
    }, `capability ${service}`);
  }
  assert.equal(Object.isFrozen(rt.assembly), true);
  assert.equal(Object.isFrozen(rt.assembly.manifest), true);
  assert.equal(Object.isFrozen(rt.assembly.omitted), true);
  assert.equal(Object.isFrozen(rt.assembly.entries), true);
  assert.equal(rt.assembly.entries.every((entry) => Object.isFrozen(entry) && Object.isFrozen(entry.missingDependencies)), true);
  assert.equal(Object.isFrozen(rt.assembly.capabilities), true);
  assert.equal(Object.values(rt.assembly.capabilities).every((entry) => Object.isFrozen(entry)), true);
  assert.throws(() => { rt.assembly.manifest.push('extra'); }, TypeError);
  assert.throws(() => { rt.assembly.omitted.push('extra'); }, TypeError);

  // Existing runtime contract keeps the same shape: frozen 22 services, order and health.
  assert.deepEqual(Object.keys(rt.services), SERVICES);
  assert.deepEqual([...ENGRAM_SERVICE_NAMES], SERVICES);
  assert.equal(Object.isFrozen(rt.services), true);
  for (const name of SERVICES) {
    assert.ok(rt.services[name] !== undefined && rt.services[name] !== null, name + ' should be available');
    assert.equal(rt.services[name], rt.kernel.ctx.get(name));
  }
  const health = rt.kernel.healthSnapshot();
  assert.deepEqual(health.map((record) => record.name), PLUGIN_IDS);
  assert.equal(health.length, 22);
  assert.equal(health.every((record) => record.state === 'active' && record.error === null && record.quarantined === false), true);
  assert.equal(rt.services.uiShell.listContributions().length, 6);
  const empty = rt.services.disclosureGate.propose('w5-no-such-engram-content-zzz');
  assert.equal(empty.tier, 0);
  assert.equal(empty.injected, false);

  await rt.dispose();
  assert.equal(rt.kernel.healthSnapshot().every((record) => record.state === 'stopped'), true);
  assert.equal(rt.kernel.healthSnapshot().length, 22);
});

test('manifest selects membership only: a reversed manifest still mounts in canonical dependency order', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('w5-shell-order-');
  const rt = farm.track(await createEngramRuntime({ dataRoot: root, manifest: [...PLUGIN_IDS].reverse(), dependencyTimeoutMs: 80 }));
  assert.deepEqual(rt.assembly.manifest, PLUGIN_IDS);
  assert.deepEqual(rt.assembly.omitted, []);
  assert.deepEqual(rt.kernel.healthSnapshot().map((record) => record.name), PLUGIN_IDS);
  assert.equal(rt.kernel.healthSnapshot().every((record) => record.state === 'active'), true);
  assert.deepEqual(rt.assembly.groups, EXPECTED_GROUPS);
  assert.equal(rt.kernel.dependencyTimeoutMs, 80);
  assert.equal(rt.assembly.dependencyTimeoutMs, 80);
});

test('omitting each non-critical plugin boots the rest, maps missing dependencies to paused/*-unavailable, and never fakes success', async (t) => {
  const farm = createFarm(t);
  const nonCritical = PLUGIN_IDS.filter((id) => !CRITICAL_IDS.includes(id));
  assert.equal(nonCritical.length, 20);
  let leafChecked = false;
  for (const omittedId of nonCritical) {
    const root = farm.root('w5-shell-omit-');
    const manifest = manifestWithout([omittedId]);
    const rt = farm.track(await createEngramRuntime({ dataRoot: root, manifest, dependencyTimeoutMs: 40 }));
    const expected = expectedAvailability([omittedId]);
    const entriesById = Object.fromEntries(rt.assembly.entries.map((entry) => [entry.id, entry]));

    // Omitted entry and capability.
    assert.deepEqual(rt.assembly.manifest, manifest);
    assert.deepEqual(rt.assembly.omitted, [omittedId]);
    const omittedEntry = entriesById[omittedId];
    assert.equal(omittedEntry.included, false, omittedId);
    assert.equal(omittedEntry.state, 'omitted', omittedId);
    assert.equal(omittedEntry.reason, 'omitted', omittedId);
    assert.equal(omittedEntry.errorCode, null, omittedId);
    assert.equal(omittedEntry.critical, false, omittedId);
    assert.deepEqual([...omittedEntry.missingDependencies], []);
    assert.equal(rt.services[SERVICE_BY_ID[omittedId]], undefined, omittedId + ' service must be undefined');
    assert.deepEqual(rt.assembly.capabilities[SERVICE_BY_ID[omittedId]], {
      state: 'paused', code: `paused/${omittedId}-unavailable`, reason: 'omitted', missingDependencies: [],
    }, omittedId + ' capability');

    for (const id of PLUGIN_IDS) {
      const service = SERVICE_BY_ID[id];
      const entry = entriesById[id];
      const critical = CRITICAL_IDS.includes(id);
      assert.equal(entry.plugin, id);
      assert.equal(entry.service, service);
      assert.equal(entry.group, GROUP_BY_ID[id]);
      assert.equal(entry.critical, critical);
      if (id === omittedId) continue;
      assert.equal(entry.included, true, id + ' included');
      if (expected.unavailable.has(id)) {
        assert.equal(entry.state, 'unavailable', id + ' must be explicitly unavailable');
        assert.equal(entry.reason, 'missing-dependency', id);
        assert.equal(entry.errorCode, 'DEPENDENCY_TIMEOUT', id);
        const missing = REQUIRED_SERVICES[id].filter((name) => name !== 'kernel' && expected.unavailableServices.has(name));
        assert.ok(missing.length > 0, id + ' must report why it is missing');
        assert.deepEqual([...entry.missingDependencies].sort(), missing.sort(), id + ' missingDependencies');
        assert.equal(rt.services[service], undefined, id + ' service must not fake success');
        assert.deepEqual(rt.assembly.capabilities[service], {
          state: 'paused', code: `paused/${id}-unavailable`, reason: 'missing-dependency', missingDependencies: entry.missingDependencies,
        }, id + ' capability');
      } else {
        assert.equal(entry.state, 'active', id + ' should remain active');
        assert.equal(entry.reason, null, id);
        assert.equal(entry.errorCode, null, id);
        assert.deepEqual([...entry.missingDependencies], [], id);
        assert.ok(rt.services[service] !== undefined && rt.services[service] !== null, id + ' service should be available');
        assert.deepEqual(rt.assembly.capabilities[service], {
          state: 'active', code: 'active', reason: null, missingDependencies: [],
        }, id + ' capability');
      }
    }

    // No plugin is left silently pending/starting and nothing is quarantined.
    const health = rt.kernel.healthSnapshot();
    assert.deepEqual(health.map((record) => record.name), manifest);
    assert.equal(health.length, 21);
    for (const record of health) {
      if (expected.unavailable.has(record.name)) {
        assert.equal(record.state, 'unavailable', record.name);
        assert.equal(record.reason, 'missing-dependency', record.name);
        assert.equal(record.error.code, 'DEPENDENCY_TIMEOUT', record.name);
        assert.equal(record.quarantined, false, record.name);
      } else {
        assert.equal(record.state, 'active', record.name);
        assert.equal(record.reason, null, record.name);
        assert.equal(record.error, null, record.name);
        assert.equal(record.quarantined, false, record.name);
      }
    }

    // The frozen 22-name services shape stays stable; both storage gateways remain live.
    assert.deepEqual(Object.keys(rt.services), SERVICES);
    assert.equal(Object.isFrozen(rt.services), true);
    for (const criticalId of CRITICAL_IDS) {
      assert.equal(entriesById[criticalId].state, 'active');
      assert.ok(rt.services[SERVICE_BY_ID[criticalId]] !== undefined);
      assert.equal(rt.services.sqliteStore.isOpen, true);
    }

    // A leaf omission degrades nothing else; this is the "rest boots normally" limit case.
    if (omittedId === 'client-adapter') {
      leafChecked = true;
      assert.deepEqual([...expected.unavailable], ['client-adapter']);
      for (const id of PLUGIN_IDS) {
        if (id === 'client-adapter') continue;
        assert.equal(entriesById[id].state, 'active', id + ' should stay active when only the leaf client-adapter is omitted');
      }
    }

    await rt.dispose();
    assert.equal(rt.kernel.healthSnapshot().every((record) => record.state === 'stopped'), true);
  }
  assert.equal(leafChecked, true);
});

test('omitting memory-pack degrades exactly command-api and client-adapter; the other mechanisms stay active and a full manifest reboots on the same root', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('w5-shell-memory-');
  const rt = farm.track(await createEngramRuntime({ dataRoot: root, manifest: manifestWithout(['memory-pack']), dependencyTimeoutMs: 40 }));
  const entriesById = Object.fromEntries(rt.assembly.entries.map((entry) => [entry.id, entry]));
  assert.equal(entriesById['memory-pack'].state, 'omitted');
  for (const id of ['sqlite-store', 'content-fs', 'schema-registry', 'gam-graph', 'write-gate', 'governance', 'feature-switch-hub', 'experience-pack', 'skill-pack', 'rule-pack', 'embedding-local', 'index-engine', 'disclosure-gate', 'auto-production', 'graph-organize', 'background-jobs', 'view-api', 'ui-shell', 'server-adapter']) {
    assert.equal(entriesById[id].state, 'active', id + ' should stay active without memory-pack');
  }
  for (const id of ['command-api', 'client-adapter']) {
    assert.equal(entriesById[id].state, 'unavailable', id + ' should be explicitly unavailable');
    assert.equal(rt.assembly.capabilities[SERVICE_BY_ID[id]].code, `paused/${id}-unavailable`);
  }
  assert.deepEqual([...entriesById['command-api'].missingDependencies], ['memoryPack']);
  assert.deepEqual([...entriesById['client-adapter'].missingDependencies], ['commandApi']);
  assert.deepEqual([...entriesById['server-adapter'].missingDependencies], [], 'server-adapter no longer requires sleepRuntime');
  assert.equal('sleepRuntime' in rt.services, false, 'the default 22-name shape has no legacy sleepRuntime slot');
  assert.equal(rt.services.commandApi, undefined);
  assert.ok(rt.services.serverAdapter !== undefined, 'server-adapter stays available for recall without memory-pack');
  assert.equal(rt.services.serverAdapter.status().sleep.code, 'SERVER_SLEEP_UNAVAILABLE');
  assert.deepEqual(rt.services.serverAdapter.listTools().map((tool) => tool.name), ['engram_find', 'engram_open', 'engram_read', 'engram_feedback']);
  assert.equal(rt.services.clientAdapter, undefined);
  // Unaffected capabilities keep working: UI contributions and T0 disclosure still respond.
  assert.equal(rt.services.uiShell.listContributions().length, 6);
  assert.equal(rt.services.disclosureGate.propose('w5-degraded-empty-query-zzz').tier, 0);
  await rt.dispose();

  const rebooted = farm.track(await createEngramRuntime({ dataRoot: root }));
  assert.equal(rebooted.assembly.omitted.length, 0);
  assert.equal(rebooted.kernel.healthSnapshot().every((record) => record.state === 'active'), true);
  assert.ok(rebooted.services.memoryPack !== undefined);
  assert.equal('sleepRuntime' in rebooted.services, false);
  assert.ok(rebooted.services.autoProduction !== undefined && rebooted.services.graphOrganize !== undefined);
  assert.equal(rebooted.assembly.groups.mechanism.includes('sleep-runtime'), false);
  assert.equal(rebooted.services.uiShell.listContributions().length, 6);
});

test('omitting a critical storage gateway fails closed with an explicit error before creating a kernel or writing any file', async (t) => {
  const farm = createFarm(t);
  for (const critical of CRITICAL_IDS) {
    const root = farm.root('w5-shell-critical-');
    const manifest = manifestWithout([critical]);
    const pending = createEngramRuntime({ dataRoot: root, manifest });
    assert.equal(typeof pending.then, 'function', 'reject asynchronously');
    const error = await pending.then(() => null, (thrown) => thrown);
    assert.ok(error instanceof EngramShellError, critical + ' omission must reject with EngramShellError');
    assert.equal(error.name, 'EngramShellError');
    assert.equal(error.code, 'SHELL_CRITICAL_PLUGIN_MISSING');
    assert.match(error.message, new RegExp(critical));
    assert.deepEqual([...error.details.missingCritical], [critical]);
    assert.deepEqual([...error.details.manifest], manifest);
    assert.deepEqual(fs.readdirSync(root), [], critical + ' omission must write nothing');
    assert.equal(fs.existsSync(path.join(root, 'engram.db')), false);
  }

  // manifest: [] is the same judgement and names both storage gateways.
  const emptyRoot = farm.root('w5-shell-empty-');
  const emptyError = await createEngramRuntime({ dataRoot: emptyRoot, manifest: [] }).then(() => null, (thrown) => thrown);
  assert.ok(emptyError instanceof EngramShellError);
  assert.equal(emptyError.code, 'SHELL_CRITICAL_PLUGIN_MISSING');
  assert.deepEqual([...emptyError.details.missingCritical], ['sqlite-store', 'content-fs']);
  assert.match(emptyError.message, /sqlite-store, content-fs/);
  assert.deepEqual(fs.readdirSync(emptyRoot), []);

  // A missing nested root is not even created when the critical gateway is omitted.
  const nestedRoot = path.join(farm.root('w5-shell-nested-'), 'never-created');
  const nestedError = await createEngramRuntime({ dataRoot: nestedRoot, manifest: manifestWithout(['sqlite-store']) }).then(() => null, (thrown) => thrown);
  assert.equal(nestedError.code, 'SHELL_CRITICAL_PLUGIN_MISSING');
  assert.equal(fs.existsSync(nestedRoot), false);
});

test('a critical storage gateway that fails during boot rejects promptly with its original error and writes nothing into a caller file', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('w5-shell-critical-fail-');
  const fileRoot = path.join(root, 'not-a-directory');
  fs.writeFileSync(fileRoot, 'not a directory');
  const start = Date.now();
  const error = await createEngramRuntime({ dataRoot: fileRoot }).then(() => null, (thrown) => thrown);
  const elapsed = Date.now() - start;
  assert.ok(error instanceof Error);
  assert.equal(error instanceof EngramShellError, false, 'original storage error is preserved');
  assert.equal(error.code, 'EEXIST');
  assert.equal(fs.readFileSync(fileRoot, 'utf8'), 'not a directory');
  assert.deepEqual(fs.readdirSync(root), ['not-a-directory']);
  assert.ok(elapsed < 3000, `a failed critical gateway must not wait out dependent deadlines, took ${elapsed}ms`);
});

test('malformed manifests are rejected as SHELL_INVALID_CONFIG before any kernel or write', async (t) => {
  const farm = createFarm(t);
  const sparse = ['sqlite-store', 'content-fs'];
  delete sparse[1];
  const badManifests = [
    'sqlite-store',
    42,
    true,
    {},
    null,
    [null],
    [42],
    ['sqlite-store', 'unknown-plugin'],
    ['sqlite-store', 'content-fs', 'sqlite-store'],
    sparse,
    [Symbol('plugin-id')],
  ];
  for (const manifest of badManifests) {
    const root = farm.root('w5-shell-invalid-');
    const label = Array.isArray(manifest) ? `[${manifest.map((item) => String(item)).join(', ')}]` : String(manifest);
    const pending = createEngramRuntime({ dataRoot: root, manifest });
    assert.equal(typeof pending.then, 'function');
    const error = await pending.then(() => null, (thrown) => thrown);
    assert.ok(error instanceof EngramShellError, `manifest ${label} must reject with EngramShellError`);
    assert.equal(error.code, 'SHELL_INVALID_CONFIG');
    assert.deepEqual(fs.readdirSync(root), [], `manifest ${label} must not write`);
  }
});

test('short dependencyTimeoutMs governs degraded boot time, while the default really waits 5000ms and not 30000ms', async (t) => {
  const farm = createFarm(t);
  const manifest = manifestWithout(['memory-pack']);

  const shortRoot = farm.root('w5-shell-short-');
  const shortStart = Date.now();
  const shortRt = farm.track(await createEngramRuntime({ dataRoot: shortRoot, manifest, dependencyTimeoutMs: 150 }));
  const shortElapsed = Date.now() - shortStart;
  assert.equal(shortRt.kernel.dependencyTimeoutMs, 150);
  assert.equal(shortRt.assembly.dependencyTimeoutMs, 150);
  // command-api -> client-adapter is the pending chain; server-adapter no longer waits on sleep.
  // Promise.allSettled waits for every handle in parallel, so the total stays near one deadline;
  // serial awaits would pay two deadlines (>=300ms) plus boot overhead.
  assert.ok(shortElapsed < 550, `short timeout should settle in parallel near one 150ms deadline, took ${shortElapsed}ms`);
  assert.equal(shortRt.assembly.capabilities.commandApi.code, 'paused/command-api-unavailable');
  assert.equal(shortRt.assembly.capabilities.commandApi.reason, 'missing-dependency');
  assert.equal(shortRt.assembly.entries.find((entry) => entry.id === 'command-api').state, 'unavailable');
  assert.deepEqual(
    shortRt.assembly.entries.filter((entry) => entry.state === 'unavailable').map((entry) => entry.id),
    ['command-api', 'client-adapter'],
  );
  assert.equal(shortRt.services.serverAdapter.status().sleep.code, 'SERVER_SLEEP_UNAVAILABLE');
  await shortRt.dispose();

  const defaultRoot = farm.root('w5-shell-default-');
  const defaultStart = Date.now();
  const defaultRt = farm.track(await createEngramRuntime({ dataRoot: defaultRoot, manifest }));
  const defaultElapsed = Date.now() - defaultStart;
  assert.equal(defaultRt.kernel.dependencyTimeoutMs, 5000);
  assert.equal(defaultRt.assembly.dependencyTimeoutMs, 5000);
  assert.ok(defaultElapsed >= 4000, `default wait should be about 5000ms, took only ${defaultElapsed}ms`);
  assert.ok(defaultElapsed < 15000, `default wait must be far below the 30000ms kernel default, took ${defaultElapsed}ms`);
  assert.equal(defaultRt.assembly.capabilities.commandApi.code, 'paused/command-api-unavailable');
  assert.equal(defaultRt.kernel.healthSnapshot().find((record) => record.name === 'command-api').state, 'unavailable');
});

test('an invalid dependencyTimeoutMs is rejected by the kernel before any plugin mounts or writes', async (t) => {
  const farm = createFarm(t);
  for (const dependencyTimeoutMs of [-1, '10', NaN, Infinity, 2 ** 31]) {
    const root = farm.root('w5-shell-bad-timeout-');
    const error = await createEngramRuntime({ dataRoot: root, dependencyTimeoutMs }).then(() => null, (thrown) => thrown);
    assert.ok(error instanceof Error);
    assert.equal(error.name, 'KernelError');
    assert.equal(error.code, 'INVALID_KERNEL_OPTIONS');
    assert.deepEqual(fs.readdirSync(root), [], `dependencyTimeoutMs=${String(dependencyTimeoutMs)} must not write`);
  }
});

test('omitting a plugin with dependencyTimeoutMs 0 or null is rejected as SHELL_INVALID_CONFIG before any kernel or write', async (t) => {
  const farm = createFarm(t);
  for (const dependencyTimeoutMs of [0, null]) {
    for (const omitted of [['memory-pack'], ['memory-pack', 'client-adapter']]) {
      const root = farm.root('w5-shell-disabled-wait-');
      const manifest = manifestWithout(omitted);
      const pending = createEngramRuntime({ dataRoot: root, manifest, dependencyTimeoutMs });
      assert.equal(typeof pending.then, 'function', 'reject asynchronously');
      const error = await pending.then(() => null, (thrown) => thrown);
      assert.ok(error instanceof EngramShellError, `omitted=${omitted.join(',')} dependencyTimeoutMs=${String(dependencyTimeoutMs)}`);
      assert.equal(error.name, 'EngramShellError');
      assert.equal(error.code, 'SHELL_INVALID_CONFIG');
      assert.match(error.message, /dependencyTimeoutMs/);
      assert.match(error.message, new RegExp(omitted[0]));
      assert.deepEqual([...error.details.omitted], omitted);
      assert.equal(error.details.dependencyTimeoutMs, dependencyTimeoutMs);
      assert.deepEqual(fs.readdirSync(root), [], 'no kernel and no database file may be written');
      assert.equal(fs.existsSync(path.join(root, 'engram.db')), false);
    }
  }
});

test('full manifest with dependencyTimeoutMs 0 or null still boots all 22 plugins active', async (t) => {
  const farm = createFarm(t);
  for (const dependencyTimeoutMs of [0, null]) {
    const root = farm.root('w5-shell-full-disabled-');
    const rt = farm.track(await createEngramRuntime({ dataRoot: root, dependencyTimeoutMs }));
    assert.equal(rt.kernel.dependencyTimeoutMs, 0);
    assert.equal(rt.assembly.dependencyTimeoutMs, 0);
    assert.deepEqual(rt.assembly.manifest, PLUGIN_IDS);
    assert.deepEqual(rt.assembly.omitted, []);
    assert.equal(rt.assembly.entries.length, 22);
    assert.equal(rt.assembly.entries.every((entry) => entry.state === 'active'), true);
    assert.equal(rt.kernel.healthSnapshot().length, 22);
    assert.equal(rt.kernel.healthSnapshot().every((record) => record.state === 'active' && record.error === null && record.quarantined === false), true);
    for (const name of SERVICES) {
      assert.ok(rt.services[name] !== undefined && rt.services[name] !== null, name + ' should be available');
    }
    assert.equal(rt.assembly.capabilities.sqliteStore.code, 'active');
    await rt.dispose();
    assert.equal(rt.kernel.healthSnapshot().every((record) => record.state === 'stopped'), true);
  }
});

test('non-critical fatal config errors rethrow the original plugin error promptly and leave only the closed database file', async (t) => {
  const farm = createFarm(t);
  const cases = [
    { option: 'embeddingConfig', value: null, name: 'EmbeddingLocalError', code: 'EMBEDDING_INVALID' },
    { option: 'disclosureConfig', value: 'bad', name: 'DisclosureGateError', code: 'DISCLOSURE_INVALID' },
    { option: 'sleepConfig', value: [], name: 'SleepRuntimeError', code: 'SLEEP_INVALID' },
  ];
  for (const entry of cases) {
    const root = farm.root('w5-shell-fatal-');
    const start = Date.now();
    const error = await createEngramRuntime({ dataRoot: root, [entry.option]: entry.value }).then(() => null, (thrown) => thrown);
    const elapsed = Date.now() - start;
    assert.ok(error instanceof Error, entry.option);
    assert.equal(error instanceof EngramShellError, false, entry.option + ' keeps the original plugin error');
    assert.equal(error.name, entry.name, entry.option);
    assert.equal(error.code, entry.code, entry.option);
    assert.ok(elapsed < 3000, `${entry.option} fatal rejection must not wait out dependent deadlines, took ${elapsed}ms`);
    assert.deepEqual(fs.readdirSync(root), ['engram.db'], `${entry.option} leaves only the closed database file`);
    assert.doesNotThrow(() => fs.rmSync(root, { recursive: true, force: true }), entry.option + ' root is immediately removable');
    assert.equal(fs.existsSync(root), false);
  }
});
