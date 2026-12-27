// plan: K8c-1 adversarial tests for the dsh-engram default runtime composition shell.
// Read-only against src. Covers: invalid options/dataRoot never boot or write; real boot with
// 22 frozen services in kernel order, T0 zero injection, six contributions and adapter wiring;
// config pass-through without mutating frozen inputs (null is validated by the plugin);
// composition failure rolls back and leaves no SQLite handle; dispose is idempotent and every
// concurrent caller awaits real shutdown; repeated rejected dispose is sticky; concurrent
// boots on isolated roots stay isolated; EngramShellError prototype and name contracts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime, EngramShellError, ENGRAM_SERVICE_NAMES } from '../src/index.js';

const EXPECTED_SERVICES = [
  'sqliteStore', 'contentFs', 'schemaRegistry', 'gamGraph', 'writeGate', 'governance', 'featureSwitches',
  'memoryPack', 'experiencePack', 'skillPack', 'rulePack', 'embeddingLocal', 'indexEngine', 'disclosureGate', 'autoProduction', 'graphOrganize',
  'backgroundJobs', 'viewApi', 'uiShell', 'commandApi', 'serverAdapter', 'clientAdapter',
];
const EXPECTED_PLUGIN_ORDER = [
  'sqlite-store', 'content-fs', 'schema-registry', 'gam-graph', 'write-gate', 'governance', 'feature-switch-hub',
  'memory-pack', 'experience-pack', 'skill-pack', 'rule-pack', 'embedding-local', 'index-engine', 'disclosure-gate',
  'auto-production', 'graph-organize', 'background-jobs', 'view-api', 'ui-shell', 'command-api', 'server-adapter', 'client-adapter',
];
const EXPECTED_CONTRIBUTIONS = ['home', 'star-map', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls'];
const EMPTY_QUERY = 'k8c1-no-such-engram-content-zzz-9f3a';

function createFarm(t) {
  const roots = [];
  const runtimes = [];
  t.after(async () => {
    for (const runtime of runtimes.reverse()) {
      try { await runtime.dispose(); } catch { /* the shared promise may already be rejected and is sticky */ }
    }
    for (const root of roots) {
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort cleanup */ }
    }
  });
  return {
    root(prefix = 'engram-k8c1-adv-') {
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

const isInvalidConfig = (error) => error instanceof EngramShellError
  && error.name === 'EngramShellError'
  && error.code === 'SHELL_INVALID_CONFIG';

test('invalid options and invalid dataRoots reject asynchronously with SHELL_INVALID_CONFIG and never write to the given root', async (t) => {
  const farm = createFarm(t);
  const sentinel = farm.root('engram-k8c1-sentinel-');
  const sentinelFile = path.join(sentinel, 'caller-keep.txt');
  fs.writeFileSync(sentinelFile, 'keep');
  const ghost = path.join(os.tmpdir(), 'engram-k8c1-ghost-' + process.pid + '-' + Math.random().toString(36).slice(2));

  for (const options of [undefined, null, 0, 42, true, 'dataRoot', [], ['x'], () => {}, new String(sentinel), new Number(1)]) {
    const pending = createEngramRuntime(options);
    assert.equal(typeof pending.then, 'function', 'invalid options must reject a promise, not throw synchronously');
    await assert.rejects(pending, isInvalidConfig);
  }
  const invalidRoots = [null, 42, true, 1n, Symbol('root'), '', '   ', '\t\n', {}, [], ['x'], () => {}, new String(sentinel), { toString() { return sentinel; } }];
  for (const dataRoot of invalidRoots) {
    await assert.rejects(createEngramRuntime({ dataRoot }), isInvalidConfig);
  }

  // a dataRoot getter that is not a stable non-empty string is rejected before boot and writes nothing
  let reads = 0;
  await assert.rejects(createEngramRuntime({ get dataRoot() { reads += 1; return reads === 1 ? sentinel : ''; } }), isInvalidConfig);
  assert.ok(reads >= 1);

  const sample = await createEngramRuntime({ dataRoot: '   ' }).catch((error) => error);
  assert.equal(sample.message, 'createEngramRuntime needs a non-empty dataRoot');
  assert.equal(Object.hasOwn(sample, 'details'), false);

  assert.equal(fs.existsSync(ghost), false, 'no ghost dataRoot is created');
  assert.deepEqual(fs.readdirSync(sentinel), ['caller-keep.txt'], 'invalid calls write nothing into the existing root');
  assert.equal(fs.readFileSync(sentinelFile, 'utf8'), 'keep');
});

test('real boot: 22 frozen services in kernel order, six enabled contributions, T0 zero injection and adapters bound to the live services', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-k8c1-boot-');
  const rt = await createEngramRuntime({ dataRoot: root });
  farm.track(rt);

  assert.deepEqual(Object.keys(rt), ['kernel', 'services', 'dispose']);
  assert.equal(Object.getPrototypeOf(rt), Object.prototype);
  assert.equal(Object.hasOwn(rt, 'ctx'), false, 'the shell does not expose a host ctx');
  assert.equal(typeof rt.dispose, 'function');

  assert.equal(Array.isArray(ENGRAM_SERVICE_NAMES), true);
  assert.equal(Object.getPrototypeOf(ENGRAM_SERVICE_NAMES), Array.prototype);
  assert.equal(Object.isFrozen(ENGRAM_SERVICE_NAMES), true);
  assert.deepEqual([...ENGRAM_SERVICE_NAMES], EXPECTED_SERVICES);
  assert.equal(new Set(ENGRAM_SERVICE_NAMES).size, 22);
  assert.equal(ENGRAM_SERVICE_NAMES.includes('kernel'), false);
  assert.equal(ENGRAM_SERVICE_NAMES.includes('ctx'), false);
  assert.throws(() => { ENGRAM_SERVICE_NAMES.push('extra'); }, TypeError);

  const services = rt.services;
  assert.equal(Object.isFrozen(services), true);
  assert.equal(Object.getPrototypeOf(services), Object.prototype);
  assert.deepEqual(Object.keys(services), EXPECTED_SERVICES);
  assert.deepEqual(Object.getOwnPropertySymbols(services), []);
  assert.equal(Object.hasOwn(services, 'kernel'), false);
  assert.equal(Object.hasOwn(services, 'ctx'), false);
  assert.equal(Object.hasOwn(services, 'constructor'), false);
  assert.equal(Object.hasOwn(services, '__proto__'), false);
  for (const name of EXPECTED_SERVICES) {
    const descriptor = Object.getOwnPropertyDescriptor(services, name);
    assert.equal(descriptor.writable, false, name + ' is read-only');
    assert.equal(descriptor.configurable, false, name + ' is non-configurable');
    assert.equal(descriptor.enumerable, true, name + ' is enumerable');
    assert.equal(services[name], rt.kernel.ctx.get(name), name + ' is the live kernel service');
    assert.ok(services[name] !== null && services[name] !== undefined, name + ' is available');
  }
  assert.throws(() => { services.sqliteStore = null; }, TypeError);
  assert.throws(() => { delete services.sqliteStore; }, TypeError);
  assert.throws(() => { services.extra = 1; }, TypeError);

  const health = rt.kernel.healthSnapshot();
  assert.deepEqual(health.map((record) => record.name), EXPECTED_PLUGIN_ORDER, 'plugins mounted in dependency order');
  assert.deepEqual(health.map((record) => record.state), EXPECTED_PLUGIN_ORDER.map(() => 'active'));
  assert.equal(health.every((record) => record.error === null && record.quarantined === false), true);
  assert.equal(services.sqliteStore.isOpen, true);

  const empty = services.disclosureGate.propose(EMPTY_QUERY);
  assert.equal(empty.tier, 0);
  assert.equal(empty.injected, false);
  assert.equal(empty.status, 'empty');
  assert.deepEqual(empty.messages, []);
  assert.deepEqual(empty.refs, []);

  const contributions = services.uiShell.listContributions();
  assert.equal(contributions.length, 7);
  assert.deepEqual(contributions.map((entry) => entry.id), EXPECTED_CONTRIBUTIONS);
  assert.equal(contributions.every((entry) => entry.enabled === true), true);
  const viaAdapter = services.clientAdapter.listContributions();
  assert.equal(viaAdapter.length, 7);
  assert.deepEqual(viaAdapter, contributions);
  assert.notEqual(viaAdapter, contributions);

  assert.equal(typeof services.serverAdapter.propose, 'function');
  assert.equal(typeof services.serverAdapter.find, 'function');
  assert.equal(typeof services.serverAdapter.callTool, 'function');
  assert.equal(services.serverAdapter.listTools().length, 7);
  assert.equal(services.serverAdapter.listTools().some((tool) => tool.name === 'engram_sleep'), false);
  assert.deepEqual(services.serverAdapter.propose(EMPTY_QUERY), empty, 'serverAdapter proposes through the live disclosureGate');
  const page = services.clientAdapter.renderLocalPage({ active: 'star-map' });
  assert.ok(page.startsWith('<!doctype html>'));
  assert.ok(page.includes('data-workbench="star-map"'));

  assert.equal('sleepRuntime' in services, false, 'the default manifest no longer provides the legacy sleepRuntime');
  const sleep = services.serverAdapter.status().sleep;
  assert.equal(sleep.status, 'paused');
  assert.equal(sleep.enabled, false);
  assert.equal(sleep.code, 'SERVER_SLEEP_UNAVAILABLE');

  assert.equal(services.sqliteStore.location, path.join(root, 'engram.db'));
  assert.equal(services.contentFs.dataRoot, path.resolve(root));
  assert.deepEqual(fs.readdirSync(root).sort(), ['engram.db', 'engram.db-shm', 'engram.db-wal']);
});

test('embedding/disclosure/sleep configs reach their plugin rows with the same objects; frozen options and configs are not mutated', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-k8c1-config-');
  const provider = Object.freeze({
    id: 'k8c1-probe-embedder',
    dimension: 8,
    embed() { return [1, 0, 0, 0, 0, 0, 0, 0]; },
  });
  const calls = [];
  const source = {
    listCompleted(request) {
      calls.push({ kind: 'list', self: this, request });
      return [{ id: 'batch-1', cursor: 'c1', completed: true }];
    },
  };
  const extractor = {
    extract(request) {
      calls.push({ kind: 'extract', self: this, request });
      return { items: [] };
    },
  };
  const embeddingConfig = Object.freeze({ provider });
  const disclosureConfig = Object.freeze({ ttlMs: 4242, t1MaxRefs: 2, t1MaxChars: 111, t3MaxChars: 222 });
  const sleepConfig = Object.freeze({ source, extractor, defaultLimit: 3, leaseMs: 60000 });
  const options = Object.freeze({ dataRoot: root, embeddingConfig, disclosureConfig, sleepConfig });

  const rt = await createEngramRuntime(options);
  farm.track(rt);

  assert.deepEqual(Object.keys(options), ['dataRoot', 'embeddingConfig', 'disclosureConfig', 'sleepConfig']);
  assert.equal(options.dataRoot, root);
  assert.equal(options.embeddingConfig, embeddingConfig);
  assert.equal(options.disclosureConfig, disclosureConfig);
  assert.equal(options.sleepConfig, sleepConfig);
  assert.deepEqual(Object.keys(embeddingConfig), ['provider']);
  assert.equal(embeddingConfig.provider, provider);
  assert.deepEqual(Object.keys(disclosureConfig), ['ttlMs', 't1MaxRefs', 't1MaxChars', 't3MaxChars']);
  assert.equal(disclosureConfig.ttlMs, 4242);
  assert.equal(disclosureConfig.t1MaxRefs, 2);
  assert.equal(disclosureConfig.t1MaxChars, 111);
  assert.equal(disclosureConfig.t3MaxChars, 222);
  assert.deepEqual(Object.keys(sleepConfig), ['source', 'extractor', 'defaultLimit', 'leaseMs']);
  assert.equal(sleepConfig.source, source);
  assert.equal(sleepConfig.extractor, extractor);
  assert.equal(sleepConfig.defaultLimit, 3);
  assert.equal(sleepConfig.leaseMs, 60000);

  const embedding = rt.services.embeddingLocal.status();
  assert.equal(embedding.available, true);
  assert.equal(embedding.modelId, 'k8c1-probe-embedder');
  assert.equal(embedding.dimension, 8);
  const vector = rt.services.embeddingLocal.embed('probe text');
  assert.equal(vector.modelId, 'k8c1-probe-embedder');
  assert.equal(vector.dimension, 8);
  assert.equal(vector.vector.length, 8);

  const disclosure = rt.services.disclosureGate.status();
  assert.equal(disclosure.enabled, true);
  assert.equal(disclosure.ttlMs, 4242);
  assert.equal(disclosure.t1MaxRefs, 2);
  assert.equal(disclosure.t1MaxChars, 111);
  assert.equal(disclosure.t3MaxChars, 222);

  const sleep = rt.services.sleepRuntime.status();
  assert.equal(sleep.enabled, true);
  assert.equal(sleep.defaultLimit, 3);
  assert.equal(sleep.leaseMs, 60000);
  assert.equal(sleep.sourceConfigured, true);
  assert.equal(sleep.extractorConfigured, true);

  const run = await rt.services.sleepRuntime.run({ trigger: 'manual', limit: 1 });
  assert.equal(run.status, 'succeeded');
  assert.equal(run.batches.length, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].kind, 'list');
  assert.equal(calls[0].self, source, 'the exact source object is called as this');
  assert.equal(calls[1].kind, 'extract');
  assert.equal(calls[1].self, extractor, 'the exact extractor object is called as this');
  assert.equal(calls[0].request.limit, 1);
});

test('explicit null optional configs are forwarded to the plugin (not silently defaulted) and roll back cleanly', async (t) => {
  const farm = createFarm(t);
  const cases = [
    ['embeddingConfig', 'EMBEDDING_INVALID', 'EmbeddingLocalError'],
    ['disclosureConfig', 'DISCLOSURE_INVALID', 'DisclosureGateError'],
    ['sleepConfig', 'SLEEP_INVALID', 'SleepRuntimeError'],
  ];
  for (const [option, code, name] of cases) {
    const root = farm.root('engram-k8c1-null-');
    let thrown;
    try { await createEngramRuntime({ dataRoot: root, [option]: null }); } catch (error) { thrown = error; }
    assert.ok(thrown, option + ' = null must be rejected by the plugin');
    assert.equal(thrown.name, name, option);
    assert.equal(thrown.code, code, option);
    assert.equal(thrown instanceof EngramShellError, false, 'the original plugin error is rethrown for ' + option);
    assert.ok(thrown instanceof Error);
    assert.deepEqual(fs.readdirSync(root), ['engram.db'], option + ' failure leaves only the closed database file');
    assert.doesNotThrow(() => fs.rmSync(root, { recursive: true, force: true }));
    assert.equal(fs.existsSync(root), false);
  }
});

test('composition failures rethrow the original plugin error and close the SQLite store so the root is immediately removable', async (t) => {
  const farm = createFarm(t);
  const cases = [
    { option: 'disclosureConfig', value: { ttlMs: -1 }, code: 'DISCLOSURE_INVALID', name: 'DisclosureGateError' },
    { option: 'sleepConfig', value: { defaultLimit: 0 }, code: 'SLEEP_INVALID', name: 'SleepRuntimeError' },
    { option: 'sleepConfig', value: 42, code: 'SLEEP_INVALID', name: 'SleepRuntimeError' },
  ];
  for (const entry of cases) {
    const root = farm.root('engram-k8c1-fail-');
    let error;
    try { await createEngramRuntime({ dataRoot: root, [entry.option]: entry.value }); } catch (thrown) { error = thrown; }
    assert.ok(error, entry.option + ' failure must reject');
    assert.equal(error.code, entry.code, entry.option);
    assert.equal(error instanceof EngramShellError, false, 'plugin errors are not wrapped');
    if (entry.name) assert.equal(error.name, entry.name);
    assert.deepEqual(fs.readdirSync(root), ['engram.db'], entry.code + ' leaves no -wal/-shm behind');
    assert.doesNotThrow(() => fs.rmSync(root, { recursive: true, force: true }), entry.code + ' root is immediately removable');
    assert.equal(fs.existsSync(root), false);
  }

  // A dataRoot that is an existing file fails at the first plugin with the original fs error.
  const fileRoot = path.join(os.tmpdir(), 'engram-k8c1-file-' + process.pid + '-' + Math.random().toString(36).slice(2));
  fs.writeFileSync(fileRoot, 'not a directory');
  let fileError;
  try { await createEngramRuntime({ dataRoot: fileRoot }); } catch (thrown) { fileError = thrown; }
  assert.ok(fileError instanceof Error);
  assert.equal(fileError instanceof EngramShellError, false);
  assert.equal(fileError.code, 'EEXIST');
  assert.equal(fs.readFileSync(fileRoot, 'utf8'), 'not a directory');
  fs.rmSync(fileRoot, { force: true });
});

test('dispose is idempotent and concurrency-safe: every concurrent caller awaits real shutdown, the data dir is kept and the same root reboots', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-k8c1-dispose-');
  const rt = await createEngramRuntime({ dataRoot: root });
  farm.track(rt);
  const sentinel = path.join(root, 'caller-notes.txt');
  fs.writeFileSync(sentinel, 'caller-owned-sentinel');

  const first = rt.dispose();
  const second = rt.dispose();
  const third = rt.dispose();
  for (const pending of [first, second, third]) assert.equal(typeof pending.then, 'function');
  await second;
  assert.deepEqual([...new Set(rt.kernel.healthSnapshot().map((record) => record.state))], ['stopped'], 'awaiting any concurrent dispose call must mean shutdown completed');
  await Promise.all([first, second, third]);
  await rt.dispose();
  await rt.dispose();
  assert.equal(rt.kernel.healthSnapshot().every((record) => record.state === 'stopped'), true);
  assert.equal(rt.kernel.healthSnapshot().length, 22);

  assert.equal(fs.existsSync(root), true, 'dispose must not delete the caller data directory');
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'caller-owned-sentinel');
  assert.equal(fs.existsSync(path.join(root, 'engram.db')), true);
  assert.deepEqual(fs.readdirSync(root).sort(), ['caller-notes.txt', 'engram.db']);
  assert.throws(() => rt.kernel.plugin({ name: 'late', apply() {} }), (error) => error && error.code === 'KERNEL_DISPOSED');

  const rebooted = await createEngramRuntime({ dataRoot: root });
  farm.track(rebooted);
  assert.equal(rebooted.kernel.healthSnapshot().every((record) => record.state === 'active'), true);
  assert.equal(rebooted.services.uiShell.listContributions().length, 7);
  await rebooted.dispose();
  assert.equal(rebooted.kernel.healthSnapshot().every((record) => record.state === 'stopped'), true);
});

test('a rejected kernel disposal is sticky: every dispose call rejects with the same error and the kernel is not disposed twice', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-k8c1-dispose-fail-');
  const rt = await createEngramRuntime({ dataRoot: root });
  const boom = new Error('k8c1-dispose-boom');
  const realDispose = rt.kernel.dispose.bind(rt.kernel);
  let calls = 0;
  rt.kernel.dispose = () => { calls += 1; return Promise.reject(boom); };

  await assert.rejects(rt.dispose(), (error) => error === boom);
  await assert.rejects(rt.dispose(), (error) => error === boom);
  assert.equal(calls, 1, 'the shared disposal promise is not retried');

  rt.kernel.dispose = realDispose;
  await realDispose();
  assert.equal(rt.kernel.healthSnapshot().every((record) => record.state === 'stopped'), true);
  await assert.rejects(rt.dispose(), (error) => error === boom, 'the first rejection stays sticky');
  assert.equal(calls, 1);
});

test('concurrent boots on isolated roots use independent kernels and databases; disposing one leaves the other active', async (t) => {
  const farm = createFarm(t);
  const rootA = farm.root('engram-k8c1-a-');
  const rootB = farm.root('engram-k8c1-b-');
  const [a, b] = await Promise.all([
    createEngramRuntime({ dataRoot: rootA }),
    createEngramRuntime({ dataRoot: rootB }),
  ]);
  farm.track(a);
  farm.track(b);

  assert.notEqual(a, b);
  assert.notEqual(a.kernel, b.kernel);
  for (const name of EXPECTED_SERVICES) assert.notEqual(a.services[name], b.services[name], name + ' must not be shared across roots');
  assert.equal(a.services.sqliteStore.location, path.join(rootA, 'engram.db'));
  assert.equal(b.services.sqliteStore.location, path.join(rootB, 'engram.db'));
  assert.equal(a.services.contentFs.dataRoot, path.resolve(rootA));
  assert.equal(b.services.contentFs.dataRoot, path.resolve(rootB));
  assert.equal(a.services.sqliteStore.isOpen, true);
  assert.equal(b.services.sqliteStore.isOpen, true);
  assert.equal(a.kernel.healthSnapshot().every((record) => record.state === 'active'), true);
  assert.equal(b.kernel.healthSnapshot().every((record) => record.state === 'active'), true);

  a.services.sqliteStore.exec('CREATE TABLE k8c1_probe_marker (x INTEGER)');
  const findMarker = "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'k8c1_probe_marker'";
  assert.ok(a.services.sqliteStore.get(findMarker));
  assert.equal(b.services.sqliteStore.get(findMarker), undefined, 'rows written into A are invisible to B');

  await a.dispose();
  assert.equal(a.kernel.healthSnapshot().every((record) => record.state === 'stopped'), true);
  assert.equal(b.kernel.healthSnapshot().every((record) => record.state === 'active'), true, 'disposing A must not stop B');
  assert.equal(b.services.sqliteStore.isOpen, true);
  assert.equal(b.services.uiShell.listContributions().length, 7);
  assert.equal(b.services.disclosureGate.propose(EMPTY_QUERY).tier, 0);
  await b.dispose();
  assert.equal(b.kernel.healthSnapshot().every((record) => record.state === 'stopped'), true);
});

test('EngramShellError prototype, name, code and details follow the Error subclass contract', () => {
  assert.equal(typeof EngramShellError, 'function');
  assert.equal(EngramShellError.name, 'EngramShellError');
  assert.equal(Object.getPrototypeOf(EngramShellError), Error);
  assert.equal(Object.getPrototypeOf(EngramShellError.prototype), Error.prototype);
  assert.equal(EngramShellError.prototype.constructor, EngramShellError);

  const bare = new EngramShellError('SHELL_INVALID_CONFIG');
  assert.ok(bare instanceof EngramShellError);
  assert.ok(bare instanceof Error);
  assert.equal(bare.name, 'EngramShellError');
  assert.equal(bare.code, 'SHELL_INVALID_CONFIG');
  assert.equal(bare.message, 'SHELL_INVALID_CONFIG');
  assert.equal(Object.hasOwn(bare, 'details'), false);
  assert.equal(typeof bare.stack, 'string');
  assert.ok(bare.stack.includes('EngramShellError'));

  const details = { field: 'dataRoot' };
  const full = new EngramShellError('CODE_X', 'readable message', details);
  assert.equal(full.message, 'readable message');
  assert.equal(full.code, 'CODE_X');
  assert.equal(full.details, details);
  assert.equal(Object.hasOwn(full, 'details'), true);

  assert.throws(() => EngramShellError('CODE'), TypeError, 'class constructor requires new');
});
