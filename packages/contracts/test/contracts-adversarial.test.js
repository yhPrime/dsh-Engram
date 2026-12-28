// Adversarial tests for engram-contracts K1: frozen public surface, JSON-Schema /
// validator equivalence, data-root precedence, dependency-free imports and the root
// workspace wiring (manifest, lockfile, links, recursive test glob).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as contractsModule from '../src/index.js';
import {
  BLOB_REF_SCHEMA,
  BLOB_REF_REQUIRED_FIELDS,
  CONTENT_CONTRACT,
  CONTENT_PORT_METHODS,
  ENGRAM_DIR_NAME,
  EXPERIENCE_PACK_CONTRACT,
  EXPERIENCE_PACK_METHODS,
  SKILL_PACK_CONTRACT,
  SKILL_PACK_METHODS,
  EMBEDDING_LOCAL_CONTRACT,
  EMBEDDING_LOCAL_METHODS,
  INDEX_ENGINE_CONTRACT,
  INDEX_ENGINE_METHODS,
  DISCLOSURE_GATE_CONTRACT,
  DISCLOSURE_GATE_METHODS,
  SLEEP_RUNTIME_CONTRACT,
  SLEEP_RUNTIME_METHODS,
  K5_CONTRACTS,
  K6_CONTRACTS,
  VIEW_API_CONTRACT,
  VIEW_API_METHODS,
  UI_SHELL_CONTRACT,
  UI_SHELL_METHODS,
  COMMAND_API_CONTRACT,
  COMMAND_API_METHODS,
  SERVER_ADAPTER_CONTRACT,
  SERVER_ADAPTER_METHODS,
  K7_CONTRACTS,
  K8_CONTRACTS,
  FEATURE_SWITCH_HUB_CONTRACT,
  FEATURE_SWITCH_HUB_METHODS,
  GAM_GRAPH_CONTRACT,
  GAM_GRAPH_METHODS,
  GOVERNANCE_CONTRACT,
  GOVERNANCE_METHODS,
  K1_CONTRACTS,
  K2_CONTRACTS,
  K3_CONTRACTS,
  K4_CONTRACTS,
  MEMORY_PACK_CONTRACT,
  MEMORY_PACK_METHODS,
  RULE_PACK_CONTRACT,
  RULE_PACK_METHODS,
  SCHEMA_REGISTRY_CONTRACT,
  SCHEMA_REGISTRY_METHODS,
  STORAGE_CONTRACT,
  STORAGE_PORT_METHODS,
  WRITE_GATE_CONTRACT,
  WRITE_GATE_METHODS,
  resolveDataRoot,
  validateBlobRef,
} from '../src/index.js';
import { createKernel } from '../../engram-kernel/src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONTRACTS_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(CONTRACTS_ROOT, '..', '..');
const DIGEST = 'a'.repeat(64);
const VALID = { algorithm: 'sha256', digest: DIGEST, size: 0 };

function assertDeepFrozen(value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  assert.ok(Object.isFrozen(value), 'expected a frozen object/array: ' + String(value));
  for (const key of Reflect.ownKeys(value)) assertDeepFrozen(value[key], seen);
}

test('engram-contracts exposes exactly the frozen K1+K2+K3+K4 surface and no default export', async () => {
  assert.deepEqual(Object.keys(contractsModule).sort(), [
    'BLOB_REF_REQUIRED_FIELDS', 'BLOB_REF_SCHEMA', 'CONTENT_CONTRACT', 'CONTENT_PORT_METHODS', 'ENGRAM_DIR_NAME',
    'EXPERIENCE_PACK_CONTRACT', 'EXPERIENCE_PACK_METHODS', 'SKILL_PACK_CONTRACT', 'SKILL_PACK_METHODS', 'EMBEDDING_LOCAL_CONTRACT', 'EMBEDDING_LOCAL_METHODS', 'INDEX_ENGINE_CONTRACT', 'INDEX_ENGINE_METHODS', 'DISCLOSURE_GATE_CONTRACT', 'DISCLOSURE_GATE_METHODS', 'SLEEP_RUNTIME_CONTRACT', 'SLEEP_RUNTIME_METHODS', 'K5_CONTRACTS', 'K6_CONTRACTS', 'VIEW_API_CONTRACT', 'VIEW_API_METHODS', 'UI_SHELL_CONTRACT', 'UI_SHELL_METHODS', 'COMMAND_API_CONTRACT', 'COMMAND_API_METHODS', 'SERVER_ADAPTER_CONTRACT', 'SERVER_ADAPTER_METHODS', 'CLIENT_ADAPTER_CONTRACT', 'CLIENT_ADAPTER_METHODS', 'K7_CONTRACTS', 'K8_CONTRACTS', 'FEATURE_SWITCH_HUB_CONTRACT', 'FEATURE_SWITCH_HUB_METHODS', 'GAM_GRAPH_CONTRACT', 'GAM_GRAPH_METHODS',
    'GOVERNANCE_CONTRACT', 'GOVERNANCE_METHODS', 'K1_CONTRACTS', 'K2_CONTRACTS', 'K3_CONTRACTS', 'K4_CONTRACTS',
    'MEMORY_PACK_CONTRACT', 'MEMORY_PACK_METHODS', 'RULE_PACK_CONTRACT', 'RULE_PACK_METHODS', 'SCHEMA_REGISTRY_CONTRACT', 'SCHEMA_REGISTRY_METHODS', 'STORAGE_CONTRACT', 'STORAGE_PORT_METHODS',
    'WRITE_GATE_CONTRACT', 'WRITE_GATE_METHODS', 'resolveDataRoot', 'validateBlobRef', 'RULE_RECALL_POLICY_VERSION', 'RULE_RECALL_MESSAGE_VERSION', 'RULE_RECALL_WITNESS_KIND', 'RULE_RECALL_SOURCE_KIND', 'renderRuleRecallBlock', 'readRuleRecallWitness', 'isRuleRecallWitnessFor',
    'RULE_CONFIRMATION_KIND', 'RULE_CONFIRMATION_VERSION', 'RULE_CONFIRMATION_ACTION',
    'ruleConfirmationDigest', 'ruleActivationFingerprint', 'readRuleActivationConfirmation',
    'RULE_RECALL_POSITIONS', 'RULE_RECALL_TIERS', 'RULE_RECALL_TIER_LABELS', 'deriveRuleRecallTier',
    'EXPERIENCE_TELEMETRY_SCHEMA_VERSION', 'EXPERIENCE_TELEMETRY_POLICY_VERSION', 'EXPERIENCE_TELEMETRY_EVENTS',
    'EXPERIENCE_TELEMETRY_DERIVED_EVENTS', 'EXPERIENCE_TELEMETRY_STAGES', 'EXPERIENCE_TELEMETRY_FIELDS',
    'EXPERIENCE_TELEMETRY_META_FIELDS', 'experienceTelemetryDedupeKey', 'validateExperienceTelemetryEvent',
    'TYPE_VISUAL_VERSION', 'TYPE_VISUAL_DATA', 'GEOMETRIES', 'TYPE_VISUAL', 'TYPE_LEVELS', 'ICONS', 'FLAT_TYPE_VISUAL',
    'resolveTypeVisual', 'createTypeVisualRegistry', 'registerLevel', 'registerType',
  ].sort());
  assert.equal('default' in contractsModule, false);
  for (const name of ['BLOB_REF_SCHEMA', 'BLOB_REF_REQUIRED_FIELDS', 'CONTENT_CONTRACT', 'CONTENT_PORT_METHODS',
    'EXPERIENCE_PACK_CONTRACT', 'EXPERIENCE_PACK_METHODS', 'SKILL_PACK_CONTRACT', 'SKILL_PACK_METHODS', 'EMBEDDING_LOCAL_CONTRACT', 'EMBEDDING_LOCAL_METHODS', 'INDEX_ENGINE_CONTRACT', 'INDEX_ENGINE_METHODS', 'DISCLOSURE_GATE_CONTRACT', 'DISCLOSURE_GATE_METHODS', 'SLEEP_RUNTIME_CONTRACT', 'SLEEP_RUNTIME_METHODS', 'K5_CONTRACTS', 'K6_CONTRACTS', 'VIEW_API_CONTRACT', 'VIEW_API_METHODS', 'UI_SHELL_CONTRACT', 'UI_SHELL_METHODS', 'COMMAND_API_CONTRACT', 'COMMAND_API_METHODS', 'SERVER_ADAPTER_CONTRACT', 'SERVER_ADAPTER_METHODS', 'CLIENT_ADAPTER_CONTRACT', 'CLIENT_ADAPTER_METHODS', 'K7_CONTRACTS', 'K8_CONTRACTS', 'FEATURE_SWITCH_HUB_CONTRACT', 'FEATURE_SWITCH_HUB_METHODS', 'GAM_GRAPH_CONTRACT', 'GAM_GRAPH_METHODS',
    'GOVERNANCE_CONTRACT', 'GOVERNANCE_METHODS', 'K1_CONTRACTS', 'K2_CONTRACTS', 'K3_CONTRACTS', 'K4_CONTRACTS',
    'MEMORY_PACK_CONTRACT', 'MEMORY_PACK_METHODS', 'RULE_PACK_CONTRACT', 'RULE_PACK_METHODS', 'SCHEMA_REGISTRY_CONTRACT', 'SCHEMA_REGISTRY_METHODS', 'STORAGE_CONTRACT', 'STORAGE_PORT_METHODS',
    'WRITE_GATE_CONTRACT', 'WRITE_GATE_METHODS']) {
    assert.equal(typeof contractsModule[name], 'object', name);
  }
  assert.equal(typeof contractsModule.resolveDataRoot, 'function');
  assert.equal(typeof contractsModule.validateBlobRef, 'function');
  for (const name of ['ruleConfirmationDigest', 'ruleActivationFingerprint', 'readRuleActivationConfirmation']) {
    assert.equal(typeof contractsModule[name], 'function', name);
  }
  const viaName = await import('engram-contracts');
  assert.equal(viaName.BLOB_REF_SCHEMA, BLOB_REF_SCHEMA);
  assert.equal(viaName.K1_CONTRACTS, K1_CONTRACTS);
});

test('BLOB_REF_SCHEMA is a deep-frozen JSON Schema 2020-12 mirror of the canonical blob ref', () => {
  assert.deepEqual(Object.keys(BLOB_REF_SCHEMA).sort(), ['$schema', 'additionalProperties', 'properties', 'required', 'title', 'type'].sort());
  assert.equal(BLOB_REF_SCHEMA.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(BLOB_REF_SCHEMA.type, 'object');
  assert.equal(typeof BLOB_REF_SCHEMA.title, 'string');
  assert.ok(BLOB_REF_SCHEMA.title.length > 0);
  assert.equal(BLOB_REF_SCHEMA.additionalProperties, false);
  assert.deepEqual([...BLOB_REF_SCHEMA.required], ['algorithm', 'digest', 'size']);
  assert.deepEqual([...BLOB_REF_REQUIRED_FIELDS], ['algorithm', 'digest', 'size']);
  assert.deepEqual(Object.keys(BLOB_REF_SCHEMA.properties).sort(), ['algorithm', 'digest', 'size']);
  assert.deepEqual(BLOB_REF_SCHEMA.properties.algorithm, { const: 'sha256' });
  assert.deepEqual(BLOB_REF_SCHEMA.properties.digest, { type: 'string', pattern: '^[0-9a-f]{64}$' });
  assert.deepEqual(BLOB_REF_SCHEMA.properties.size, { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
  assertDeepFrozen(BLOB_REF_SCHEMA);
  assertDeepFrozen(BLOB_REF_REQUIRED_FIELDS);
  assert.throws(() => { BLOB_REF_SCHEMA.additionalProperties = true; }, TypeError);
  assert.throws(() => { BLOB_REF_SCHEMA.properties.digest.pattern = '.*'; }, TypeError);
  assert.throws(() => { BLOB_REF_SCHEMA.required.push('extra'); }, TypeError);
  assert.throws(() => { BLOB_REF_REQUIRED_FIELDS[0] = 'size'; }, TypeError);
  assert.equal(BLOB_REF_SCHEMA.additionalProperties, false);
  assert.equal(BLOB_REF_SCHEMA.properties.digest.pattern, '^[0-9a-f]{64}$');
  assert.deepEqual([...BLOB_REF_REQUIRED_FIELDS], ['algorithm', 'digest', 'size']);
});

test('validateBlobRef agrees with the BLOB_REF_SCHEMA predicate across a boundary matrix', () => {
  const pattern = new RegExp(BLOB_REF_SCHEMA.properties.digest.pattern);
  const schemaAccepts = (value) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    if (!Object.keys(value).every((key) => BLOB_REF_REQUIRED_FIELDS.includes(key))) return false;
    if (value.algorithm !== BLOB_REF_SCHEMA.properties.algorithm.const) return false;
    if (typeof value.digest !== 'string' || !pattern.test(value.digest)) return false;
    const size = value.size;
    if (typeof size !== 'number' || !Number.isInteger(size)) return false;
    if (size < BLOB_REF_SCHEMA.properties.size.minimum || size > BLOB_REF_SCHEMA.properties.size.maximum) return false;
    return true;
  };
  const noProto = Object.assign(Object.create(null), VALID);
  const protoExtra = JSON.parse('{"algorithm":"sha256","digest":"' + DIGEST + '","size":0,"__proto__":1}');
  const matrix = [
    VALID,
    { ...VALID, digest: '0'.repeat(64), size: 1 },
    { ...VALID, digest: 'f'.repeat(64), size: Number.MAX_SAFE_INTEGER },
    { ...VALID, digest: '0123456789abcdef'.repeat(4) },
    { ...VALID, size: -0 },
    Object.freeze({ ...VALID }),
    noProto,
    null, undefined, true, false, 0, 1, NaN, '', 'sha256', [], [VALID],
    () => {},
    {}, { algorithm: 'sha256' }, { algorithm: 'sha256', digest: DIGEST },
    { ...VALID, algorithm: 'sha1' }, { ...VALID, algorithm: 'SHA256' }, { ...VALID, algorithm: undefined },
    { ...VALID, digest: 'a'.repeat(63) }, { ...VALID, digest: 'a'.repeat(65) }, { ...VALID, digest: DIGEST.toUpperCase() },
    { ...VALID, digest: 'g'.repeat(64) }, { ...VALID, digest: 42 }, { ...VALID, digest: null },
    { ...VALID, digest: DIGEST + String.fromCharCode(10) },
    { ...VALID, size: -1 }, { ...VALID, size: 1.5 }, { ...VALID, size: Number.MAX_SAFE_INTEGER + 1 }, { ...VALID, size: NaN },
    { ...VALID, size: Infinity }, { ...VALID, size: -Infinity }, { ...VALID, size: '0' }, { ...VALID, size: null }, { ...VALID, size: 0n },
    { ...VALID, extra: true }, { ...VALID, extra: undefined }, protoExtra,
  ];
  for (const [index, value] of matrix.entries()) {
    const issues = validateBlobRef(value);
    assert.ok(Array.isArray(issues), 'issues must be an array for matrix[' + index + ']');
    assert.equal(issues.length === 0, schemaAccepts(value),
      'schema/validator disagree at matrix[' + index + ']');
    assert.ok(issues.every((issue) => typeof issue === 'string' && issue.length > 0));
  }
});

test('validateBlobRef is total and pure for malformed inputs and never returns a shared array', () => {
  for (const value of [null, undefined, 0, true, '', Symbol('x'), () => {}, [], new Date(), Object.create(null)]) {
    const issues = validateBlobRef(value);
    assert.ok(Array.isArray(issues));
    assert.ok(issues.length > 0);
  }
  const input = Object.freeze({ ...VALID });
  assert.deepEqual(validateBlobRef(input), []);
  assert.deepEqual(validateBlobRef(input), []);
  const first = validateBlobRef({ ...VALID, extra: 1 });
  const second = validateBlobRef({ ...VALID, extra: 1 });
  assert.notEqual(first, second);
  first.push('caller mutation');
  assert.deepEqual(validateBlobRef({ ...VALID }), []);
  assert.equal(validateBlobRef({}).length, 3);
});

test('storage/content contract descriptors and port method lists are frozen exact snapshots', () => {
  assert.deepEqual(STORAGE_CONTRACT, { id: 'engram.storage.sqlite', version: '1.0.0' });
  assert.deepEqual(CONTENT_CONTRACT, { id: 'engram.storage.content', version: '1.0.0' });
  assert.deepEqual(Object.keys(STORAGE_CONTRACT), ['id', 'version']);
  assert.deepEqual(Object.keys(CONTENT_CONTRACT), ['id', 'version']);
  assert.notEqual(STORAGE_CONTRACT.id, CONTENT_CONTRACT.id);
  assertDeepFrozen(STORAGE_CONTRACT);
  assertDeepFrozen(CONTENT_CONTRACT);
  assertDeepFrozen(K1_CONTRACTS);
  assert.equal(K1_CONTRACTS.length, 2);
  assert.equal(K1_CONTRACTS[0], STORAGE_CONTRACT);
  assert.equal(K1_CONTRACTS[1], CONTENT_CONTRACT);
  assert.equal(new Set(K1_CONTRACTS.map((contract) => contract.id)).size, 2);
  assert.throws(() => { STORAGE_CONTRACT.id = 'mutated'; }, TypeError);
  assert.throws(() => { K1_CONTRACTS.push({ id: 'x', version: '1.0.0' }); }, TypeError);
  assert.throws(() => { K1_CONTRACTS[0].version = '2.0.0'; }, TypeError);
  assert.deepEqual([...STORAGE_PORT_METHODS], ['transaction', 'migrate', 'backupTo', 'exec', 'prepare', 'run', 'get', 'all', 'close']);
  assert.deepEqual([...CONTENT_PORT_METHODS], ['putBlob', 'readBlob', 'statBlob', 'blobPath']);
  for (const methods of [STORAGE_PORT_METHODS, CONTENT_PORT_METHODS]) {
    assertDeepFrozen(methods);
    assert.equal(new Set(methods).size, methods.length);
    assert.ok(methods.every((method) => typeof method === 'string' && method.length > 0));
  }
  assert.throws(() => { STORAGE_PORT_METHODS.push('dropAll'); }, TypeError);
  assert.throws(() => { CONTENT_PORT_METHODS[0] = 'remove'; }, TypeError);
  assert.deepEqual(STORAGE_CONTRACT, { id: 'engram.storage.sqlite', version: '1.0.0' });
  assert.deepEqual(CONTENT_CONTRACT, { id: 'engram.storage.content', version: '1.0.0' });
});

test('K1 descriptors register in independent kernels; the registry returns a frozen same-shaped contract and rejects duplicates', async () => {
  for (let round = 0; round < 2; round += 1) {
    const kernel = createKernel();
    try {
      const definedStorage = kernel.contracts.define(STORAGE_CONTRACT);
      const definedContent = kernel.contracts.define(CONTENT_CONTRACT);
      assert.deepEqual(definedStorage, STORAGE_CONTRACT);
      assert.deepEqual(definedContent, CONTENT_CONTRACT);
      assert.ok(Object.isFrozen(definedStorage));
      assert.ok(Object.isFrozen(definedContent));
      assert.equal(kernel.contracts.get(STORAGE_CONTRACT.id), definedStorage);
      assert.equal(kernel.contracts.get(CONTENT_CONTRACT.id), definedContent);
      assert.equal(kernel.contracts.size, 2);
      assert.throws(() => kernel.contracts.define(STORAGE_CONTRACT), (error) => error && error.code === 'CONTRACT_DUPLICATE');
      assert.deepEqual(kernel.contracts.list().map((contract) => contract.id).sort(),
        ['engram.storage.content', 'engram.storage.sqlite']);
    } finally {
      await kernel.dispose();
    }
  }
});

test('both K1 storage providers implement the frozen ports and expose only the documented K1 export surface', async (t) => {
  const sqliteModule = await import('engram-sqlite-store');
  const contentModule = await import('engram-content-fs');
  assert.deepEqual(Object.keys(sqliteModule).sort(),
    ['SQLITE_STORE_SERVICE', 'SqliteStore', 'StorageError', 'resolveDataRoot', 'sqliteStorePlugin'].sort());
  assert.deepEqual(Object.keys(contentModule).sort(),
    ['CONTENT_FS_SERVICE', 'ContentFs', 'ContentFsError', 'contentFsPlugin', 'resolveDataRoot'].sort());
  for (const mod of [sqliteModule, contentModule]) {
    assert.equal('default' in mod, false);
    assert.equal(mod.resolveDataRoot, resolveDataRoot, 'resolveDataRoot must be the same re-exported function');
  }
  assert.equal(sqliteModule.SQLITE_STORE_SERVICE, 'sqliteStore');
  assert.equal(contentModule.CONTENT_FS_SERVICE, 'contentFs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-contracts-adv-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new sqliteModule.SqliteStore({ dataRoot: root });
  try {
    for (const method of STORAGE_PORT_METHODS) assert.equal(typeof store[method], 'function', 'SqliteStore.' + method);
  } finally {
    store.close();
  }
  const content = new contentModule.ContentFs({ dataRoot: root });
  for (const method of CONTENT_PORT_METHODS) assert.equal(typeof content[method], 'function', 'ContentFs.' + method);
});

test('resolveDataRoot honors explicit > DSH_HOME > home with absolute results and performs no filesystem writes', (t) => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-contracts-adv-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const explicit = path.join(sandbox, 'explicit-root');
  const dshHome = path.join(sandbox, 'dsh-home');
  const home = path.join(sandbox, 'home');
  assert.equal(ENGRAM_DIR_NAME, 'engram');
  assert.equal(resolveDataRoot({ dataRoot: explicit, env: { DSH_HOME: dshHome }, homeDir: home }), explicit);
  assert.equal(resolveDataRoot({ dataRoot: path.join(explicit, 'nested', '..'), env: { DSH_HOME: dshHome }, homeDir: home }), explicit);
  assert.equal(resolveDataRoot({ env: { DSH_HOME: dshHome }, homeDir: home }), path.join(dshHome, ENGRAM_DIR_NAME));
  assert.equal(resolveDataRoot({ env: { DSH_HOME: dshHome + path.sep }, homeDir: home }), path.join(dshHome, ENGRAM_DIR_NAME));
  assert.equal(resolveDataRoot({ env: {}, homeDir: home }), path.join(home, '.dsh', ENGRAM_DIR_NAME));
  assert.equal(resolveDataRoot({ env: { DSH_HOME: '   ' }, homeDir: home }), path.join(home, '.dsh', ENGRAM_DIR_NAME));
  assert.equal(resolveDataRoot({ env: { DSH_HOME: '' }, homeDir: home }), path.join(home, '.dsh', ENGRAM_DIR_NAME));
  assert.equal(resolveDataRoot({ env: { DSH_HOME: null }, homeDir: home }), path.join(home, '.dsh', ENGRAM_DIR_NAME));
  assert.equal(resolveDataRoot({ env: null, homeDir: home }), path.join(home, '.dsh', ENGRAM_DIR_NAME));
  assert.equal(resolveDataRoot({ dataRoot: 'engram-adv-relative-explicit' }), path.resolve('engram-adv-relative-explicit'));
  assert.equal(resolveDataRoot({ env: { DSH_HOME: 'engram-adv-relative-dsh' }, homeDir: home }),
    path.join(path.resolve('engram-adv-relative-dsh'), ENGRAM_DIR_NAME));
  // [REGRESSION] a relative custom homeDir resolves to an absolute root as well.
  assert.equal(resolveDataRoot({ env: {}, homeDir: 'engram-adv-relative-home' }),
    path.resolve('engram-adv-relative-home', '.dsh', ENGRAM_DIR_NAME));
  for (const options of [
    { dataRoot: '' }, { dataRoot: '   ' }, { dataRoot: 42 }, { dataRoot: null },
    { env: {}, homeDir: '' }, { env: {}, homeDir: '   ' }, { env: {}, homeDir: 42 }, { env: { DSH_HOME: '  ' }, homeDir: '' },
  ]) {
    assert.throws(() => resolveDataRoot(options), TypeError, JSON.stringify(options));
  }
  assert.deepEqual(fs.readdirSync(sandbox), [], 'resolveDataRoot must not create files or directories');
});

test('engram-contracts is a dependency-free MIT package whose src imports only node:path/node:os/node:crypto and local files', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(CONTRACTS_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'engram-contracts');
  assert.equal(pkg.version, '0.1.0-k11.0');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.type, 'module');
  assert.deepEqual(pkg.exports, { '.': './src/index.js' });
  assert.equal(pkg.main, undefined);
  assert.deepEqual(pkg.engines, { node: '>=24' });
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies',
    'bundledDependencies', 'bundleDependencies', 'overrides']) {
    assert.equal(pkg[field], undefined, field + ' must stay absent from engram-contracts');
  }
  assert.ok(Array.isArray(pkg.files));
  for (const entry of ['src', 'README.md', 'LICENSE']) {
    assert.ok(pkg.files.includes(entry), entry + ' must be allowlisted');
    assert.ok(fs.existsSync(path.join(CONTRACTS_ROOT, entry)), entry + ' must exist');
  }
  const license = fs.readFileSync(path.join(CONTRACTS_ROOT, 'LICENSE'), 'utf8');
  assert.match(license, /^MIT License/);
  assert.match(license, /Permission is hereby granted, free of charge/);
  const srcRoot = path.join(CONTRACTS_ROOT, 'src');
  const files = fs.readdirSync(srcRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => path.join(srcRoot, entry.name));
  assert.ok(files.length >= 4);
  const specifiers = [];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8').split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('//')).join('\n');
    for (const match of source.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) {
      specifiers.push({ file: path.basename(file), specifier: match[1] });
    }
  }
  assert.deepEqual([...new Set(specifiers.map((item) => item.specifier))].sort(),
    ['./blob-ref.js', './experience-telemetry.js', './paths.js', './ports.js', './rule-confirmation.js', './rule-recall.js', './rule-injection.js', './type-visual.js', 'node:crypto', 'node:os', 'node:path'].sort());
  for (const { file, specifier } of specifiers) {
    if (specifier.startsWith('node:')) {
      assert.ok(['node:path', 'node:os', 'node:crypto'].includes(specifier), file + ' -> ' + specifier);
      continue;
    }
    assert.ok(specifier.startsWith('./'), file + ' -> ' + specifier + ' must stay package-local');
    const resolved = path.resolve(srcRoot, specifier);
    assert.equal(path.dirname(resolved), srcRoot, file + ' -> ' + specifier + ' must stay in src');
    assert.ok(fs.existsSync(resolved), file + ' -> ' + specifier + ' must exist');
  }
});

test('root workspace manifest lists the five K1 workspace globs and the recursive test script', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPkg.private, true);
  assert.equal(rootPkg.type, 'module');
  assert.deepEqual(rootPkg.workspaces, [
    'packages/*', 'packages/system/*', 'packages/adapters/*', 'packages/packs/*', 'packages/ui/*',
  ]);
  assert.equal(rootPkg.scripts && rootPkg.scripts.test, 'node --test "packages/**/*.test.js"');
  assert.deepEqual(rootPkg.engines, { node: '>=24' });
  const matched = fs.globSync('packages/**/*.test.js', { cwd: REPO_ROOT })
    .map((file) => file.split(path.sep).join('/'));
  for (const expected of [
    'packages/contracts/test/contracts.test.js',
    'packages/contracts/test/contracts-adversarial.test.js',
    'packages/system/sqlite-store/test/sqlite-store.test.js',
    'packages/system/sqlite-store/test/sqlite-store-adversarial.test.js',
    'packages/system/content-fs/test/content-fs.test.js',
    'packages/system/content-fs/test/content-fs-adversarial.test.js',
    'packages/engram-kernel/test/package-boundary.test.js',
  ]) {
    assert.ok(matched.includes(expected), 'root test glob missed ' + expected);
  }
  const onDisk = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.test.js')) onDisk.push(path.relative(REPO_ROOT, full).split(path.sep).join('/'));
    }
  };
  walk(path.join(REPO_ROOT, 'packages'));
  assert.deepEqual([...matched].sort(), onDisk.sort(), 'root test glob must run every test file under packages/');
});

test('workspace members, lockfile entries and node_modules links agree for every package', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''].workspaces, rootPkg.workspaces);
  const manifestFiles = [...new Set([
    ...fs.globSync('packages/*/package.json', { cwd: REPO_ROOT }),
    ...fs.globSync('packages/system/*/package.json', { cwd: REPO_ROOT }),
    ...fs.globSync('packages/adapters/*/package.json', { cwd: REPO_ROOT }),
    ...fs.globSync('packages/packs/*/package.json', { cwd: REPO_ROOT }),
    ...fs.globSync('packages/ui/*/package.json', { cwd: REPO_ROOT }),
  ].map((file) => file.split(path.sep).join('/')))];
  const manifests = manifestFiles.map((file) => file.split('/').slice(0, -1).join('/')).sort();
  assert.deepEqual(manifests, [
    'packages/adapters/client-adapter', 'packages/adapters/dsh-engram', 'packages/adapters/server-adapter', 'packages/contracts', 'packages/engram-kernel', 'packages/packs/experience', 'packages/packs/memory', 'packages/packs/rule', 'packages/packs/skill', 'packages/system/auto-production', 'packages/system/background-jobs', 'packages/system/command-api', 'packages/system/content-fs', 'packages/system/disclosure-gate', 'packages/system/embedding-local', 'packages/system/feature-switch-hub',
    'packages/system/gam-graph', 'packages/system/governance', 'packages/system/graph-organize', 'packages/system/index-engine', 'packages/system/schema-registry',
    'packages/system/sleep-runtime', 'packages/system/sqlite-store', 'packages/system/view-api', 'packages/system/write-gate',
    'packages/ui/ui-shell',
  ]);
  const seen = new Set();
  const requireFromRoot = createRequire(path.join(REPO_ROOT, 'package.json'));
  for (const dir of manifests) {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, dir, 'package.json'), 'utf8'));
    assert.equal(seen.has(pkg.name), false, 'duplicate workspace name ' + pkg.name);
    seen.add(pkg.name);
    const locked = lock.packages[dir];
    assert.ok(locked, 'package-lock.json is missing ' + dir);
    if (locked.name !== undefined) assert.equal(locked.name, pkg.name);
    assert.equal(locked.version, pkg.version);
    assert.equal(locked.license, pkg.license);
    assert.deepEqual(locked.dependencies ?? {}, pkg.dependencies ?? {}, 'lockfile dependencies drift for ' + dir);
    assert.deepEqual(lock.packages['node_modules/' + pkg.name], { resolved: dir, link: true });
    const resolved = requireFromRoot.resolve(pkg.name);
    const main = path.join(REPO_ROOT, dir, pkg.exports['.']);
    assert.equal(fs.realpathSync(resolved), fs.realpathSync(main), pkg.name + ' does not resolve to ' + main);
  }
});

test('the three new K1 packages are MIT workspace members: own LICENSE, allowlisted files and only the local contracts dependency', () => {
  const k1 = [
    { dir: 'packages/contracts', name: 'engram-contracts', version: '0.1.0-k11.0', deps: undefined },
    { dir: 'packages/system/sqlite-store', name: 'engram-sqlite-store', version: '0.1.0-k1.0', deps: { 'engram-contracts': '0.1.0-k11.0' } },
    { dir: 'packages/system/content-fs', name: 'engram-content-fs', version: '0.1.0-k1.0', deps: { 'engram-contracts': '0.1.0-k11.0' } },
  ];
  for (const item of k1) {
    const root = path.join(REPO_ROOT, item.dir);
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.equal(pkg.name, item.name);
    assert.equal(pkg.version, item.version);
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.type, 'module');
    assert.deepEqual(pkg.exports, { '.': './src/index.js' });
    assert.deepEqual(pkg.engines, { node: '>=24' });
    assert.deepEqual(pkg.dependencies, item.deps);
    for (const field of ['devDependencies', 'peerDependencies', 'optionalDependencies',
      'bundledDependencies', 'bundleDependencies', 'overrides', 'workspaces']) {
      assert.equal(pkg[field], undefined, item.name + ' must not declare ' + field);
    }
    assert.ok(Array.isArray(pkg.files));
    for (const required of ['src', 'README.md', 'LICENSE']) {
      assert.ok(pkg.files.includes(required), item.name + ' files must include ' + required);
    }
    for (const entry of pkg.files) {
      assert.ok(!path.isAbsolute(entry) && !entry.includes('\\') && !entry.split('/').includes('..'), entry);
      assert.ok(fs.existsSync(path.join(root, ...entry.split('/'))), item.name + ' files entry missing: ' + entry);
    }
    assert.ok(fs.existsSync(path.join(root, 'LICENSE')), item.name + ' must ship its own LICENSE');
    const license = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8');
    assert.match(license, /^MIT License/);
    assert.match(license, /Permission is hereby granted, free of charge/);
    assert.ok(fs.statSync(path.join(root, 'README.md')).size > 100, item.name + ' README must be real');
  }
});
