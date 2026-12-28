// M7 S1 review P1-3: permanent package-boundary guard for engram-rule-pack. It freezes the
// local-only manifest, the relative/builtin import allowlist, forbidden dynamic/require/network
// mechanisms and the public export/contract surface. It reads files and imports the package only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, globSync, readFileSync, readdirSync, realpathSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(PKG_ROOT, '..', '..', '..');
const ITEM = { dir: 'packages/packs/rule', name: 'engram-rule-pack', version: '0.1.0-k4.0' };
const SOURCE_FILES = ['claim-extractor.js', 'index.js', 'plugin.js', 'rule-governance.js', 'rule-pack.js', 'rule-recall.js'];
const DEPENDENCIES = {
  'engram-contracts': '0.1.0-k11.0',
  'engram-feature-switch-hub': '0.1.0-k3.0',
  'engram-gam-graph': '0.1.0-k2.0',
  'engram-governance': '0.1.0-k11.0',
  'engram-schema-registry': '0.1.0-k2.0',
  'engram-sqlite-store': '0.1.0-k1.0',
  'engram-write-gate': '0.1.0-k2.0',
};
const EXPECTED_IMPORTS = {
  'claim-extractor.js': { builtins: ['node:crypto'], bare: [], relative: [] },
  'index.js': { builtins: [], bare: ['engram-contracts'], relative: ['./claim-extractor.js', './plugin.js', './rule-governance.js', './rule-pack.js', './rule-recall.js'] },
  'plugin.js': { builtins: ['node:util'], bare: [], relative: ['./rule-pack.js'] },
  'rule-governance.js': { builtins: ['node:crypto'], bare: ['engram-contracts'], relative: [] },
  'rule-pack.js': { builtins: ['node:crypto'], bare: ['engram-contracts'], relative: ['./claim-extractor.js', './rule-governance.js', './rule-recall.js'] },
  'rule-recall.js': { builtins: [], bare: ['engram-contracts'], relative: [] },
};
const L = String.fromCharCode(10);
const toPosix = (value) => value.split(path.sep).join('/');
const readPkg = (root = PKG_ROOT) => JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

// Remove only comments so forbidden-token checks inspect executable source, not prose. The
// current sources use line comments; block comments are stripped too for future additions.
function codeOf(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, '').split(/\r?\n/u)
    .filter((line) => !line.trim().startsWith('//')).join(L);
}
// Static ESM import/re-export specifiers, including the multi-line export blocks in index.js.
function importSpecifiers(code) {
  const specs = [];
  for (const match of code.matchAll(/\b(?:import|export)\s+(?:[^;]*?\s+from\s*)?(['"])([^'"]+)\1/gu)) specs.push(match[2]);
  return specs;
}

test('K4d engram-rule-pack manifest is MIT, allowlists only src/README/LICENSE and pins local workspace dependencies', () => {
  const pkg = readPkg();
  assert.equal(pkg.name, ITEM.name);
  assert.equal(pkg.version, ITEM.version);
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.deepEqual(pkg.exports, { '.': './src/index.js' });
  assert.equal(pkg.main, undefined, 'a main field would bypass the exports map');
  assert.deepEqual(pkg.engines, { node: '>=24' });
  assert.deepEqual(pkg.scripts, { test: 'node --test "test/*.test.js"' });
  assert.deepEqual(pkg.dependencies, DEPENDENCIES);
  for (const field of ['devDependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies',
    'bundleDependencies', 'overrides', 'workspaces']) {
    assert.equal(pkg[field], undefined, ITEM.name + ' must not declare ' + field);
  }
  const versions = new Map();
  for (const file of globSync('packages/**/package.json', { cwd: REPO_ROOT })) {
    if (file.includes('node_modules')) continue;
    const item = JSON.parse(readFileSync(path.join(REPO_ROOT, file), 'utf8'));
    versions.set(item.name, item.version);
  }
  for (const [dependency, version] of Object.entries(DEPENDENCIES)) {
    assert.match(version, /^0\.1\.0-k/u, dependency + ' must be an exact local pin');
    assert.equal(versions.get(dependency), version, dependency + ' pin must equal the workspace version');
  }
  assert.deepEqual([...pkg.files].sort(), ['LICENSE', 'README.md', 'src']);
  for (const entry of pkg.files) {
    assert.ok(!path.isAbsolute(entry) && !entry.includes('\\') && !entry.split('/').includes('..') && !entry.includes('*'), entry);
    assert.ok(existsSync(path.join(PKG_ROOT, ...entry.split('/'))), 'allowlisted file/dir missing: ' + entry);
  }
  const srcFiles = readdirSync(path.join(PKG_ROOT, 'src'), { withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
  assert.deepEqual(srcFiles, SOURCE_FILES, 'src snapshot: only the reviewed production modules may ship');
  assert.deepEqual(readdirSync(path.join(PKG_ROOT, 'src'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name), [], 'no hidden source subdirectories');

  const license = readFileSync(path.join(PKG_ROOT, 'LICENSE'), 'utf8');
  assert.ok(license.startsWith('MIT License'));
  assert.ok(license.includes('Permission is hereby granted, free of charge'));
  assert.ok(license.length > 900);
  assert.equal(license, readFileSync(path.join(REPO_ROOT, 'LICENSE'), 'utf8'));
  const readme = readFileSync(path.join(PKG_ROOT, 'README.md'), 'utf8');
  for (const phrase of ['engram-rule-pack', 'rule.directive@1', 'rule.directive@2', 'rule-gate-v1', 'rule-gate-v2', 'confirmationDigest', 'rule.pack', 'RULE_PACK_CONTRACT', 'rule-claim-extractor', 'deriveRuleRecallTier', 'RULE_LEGACY_TYPE_DEFINITION', 'rule-governance-v1', 'ruleProposalCooldown', 'RULE_SYSTEM_PROPOSAL_COOLDOWN_MS', 'ruleTopicKey']) {
    assert.ok(readme.includes(phrase), 'README must document ' + phrase);
  }
  assert.ok(readme.length > 2000, 'README must be a real package document');

  const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  const locked = lock.packages[ITEM.dir];
  assert.ok(locked, 'package-lock must list ' + ITEM.dir);
  if (locked.name !== undefined) assert.equal(locked.name, pkg.name);
  assert.equal(locked.version, pkg.version);
  assert.equal(locked.license, pkg.license);
  assert.deepEqual(locked.dependencies, pkg.dependencies);
  assert.deepEqual(lock.packages['node_modules/' + pkg.name], { resolved: ITEM.dir, link: true });
  assert.equal(realpathSync(path.join(REPO_ROOT, 'node_modules', pkg.name)), realpathSync(PKG_ROOT));
});

test('shipped rule-pack sources stay in src with the exact relative/builtin allowlist and no dynamic, require or network escape', () => {
  const srcRoot = path.join(PKG_ROOT, 'src');
  const forbidden = [
    // A regex literal such as the classifier's require(?:s|d)? is not a call: exclude "(?".
    ['dynamic import()', /\bimport\s*\((?!\?)/u],
    ['require()', /\brequire\s*\((?!\?)/u],
    ['createRequire', /\bcreateRequire\b/u],
    ['fetch()', /\bfetch\s*\(/u],
    ['WebSocket', /\bWebSocket\b/u],
    ['XMLHttpRequest', /\bXMLHttpRequest\b/u],
    ['network module', /\b(?:node:)?(?:http|https|http2|net|tls|dgram|dns|child_process)\b/u],
    ['network URL', /https?:\/\//iu],
    ['process.env', /\bprocess\.env\b/u],
    ['eval', /\beval\s*\(/u],
    ['new Function', /\bnew\s+Function\b/u],
  ];
  for (const rel of SOURCE_FILES) {
    const raw = readFileSync(path.join(srcRoot, rel), 'utf8');
    const code = codeOf(raw);
    for (const [label, pattern] of forbidden) {
      assert.equal(pattern.test(code), false, rel + ' must not use ' + label);
    }
    assert.equal(/\bfrom\s*['"](?:\.\.\/|\/)/u.test(code), false, rel + ' must not import by parent/absolute path');
    const builtins = new Set();
    const bare = new Set();
    const relative = new Set();
    for (const specifier of importSpecifiers(code)) {
      if (specifier.startsWith('node:')) { builtins.add(specifier); continue; }
      if (specifier.startsWith('./')) { relative.add(specifier); continue; }
      assert.equal(specifier.startsWith('.') || specifier.startsWith('/'), false, rel + ' -> ' + specifier + ' must not escape the package');
      bare.add(specifier);
    }
    assert.deepEqual([...builtins].sort(), EXPECTED_IMPORTS[rel].builtins, rel + ' builtin import set');
    assert.deepEqual([...bare].sort(), EXPECTED_IMPORTS[rel].bare, rel + ' bare import set');
    assert.deepEqual([...relative].sort(), EXPECTED_IMPORTS[rel].relative, rel + ' relative import set');
    for (const specifier of relative) {
      const resolved = path.resolve(srcRoot, specifier);
      const inside = path.relative(srcRoot, resolved);
      assert.ok(inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside), rel + ' -> ' + specifier + ' must stay in src');
      assert.ok(existsSync(resolved), rel + ' -> ' + specifier + ' must exist');
    }
  }
});

test('public K4d surface resolves only through the root export, keeps the exact 27-export/7-method contract and appends rule after the old K4 trio', async () => {
  const mod = await import('engram-rule-pack');
  const expectedKeys = [
    'RulePack', 'RulePackError', 'RuleClaimExtractor', 'RULE_PACK_SERVICE', 'RULE_TYPE_ID', 'RULE_SCHEMA_VERSION',
    'RULE_TYPE_DEFINITION', 'RULE_SWITCHES', 'RULE_GATE_POLICY_VERSION', 'RULE_CLAIM_EVIDENCE',
    'RULE_CLAIM_EXTRACTOR_ID', 'RULE_CLAIM_POLICY_VERSION', 'claimRuleCandidates', 'classifyRuleClaim',
    'rulePackPlugin', 'registerRuleDefinition',
    'RULE_LEGACY_SCHEMA_VERSION', 'RULE_SUPPORTED_SCHEMA_VERSIONS', 'RULE_LEGACY_TYPE_DEFINITION',
    'RULE_RECALL_TEXT_MAX', 'RULE_RECALL_SESSION_ID_MAX', 'validateRuleRecall', 'validateProposedRecall',
    'RULE_RECALL_POSITIONS', 'RULE_RECALL_TIERS', 'RULE_RECALL_TIER_LABELS', 'deriveRuleRecallTier',
    'RULE_GOVERNANCE_POLICY_VERSION', 'RULE_SYSTEM_PROPOSAL_COOLDOWN_MS', 'normalizeRuleTopicText',
    'ruleTopicKey', 'ruleOpenDraftConflict', 'ruleProposalCooldown', 'ruleProposalTierProtected',
  ];
  assert.deepEqual(Object.keys(mod).sort(), [...expectedKeys].sort());
  assert.equal('default' in mod, false);
  const byPath = await import(pathToFileURL(path.join(PKG_ROOT, 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(mod).sort(), Object.keys(byPath).sort());
  for (const key of expectedKeys) assert.equal(mod[key], byPath[key], 'export identity: ' + key);
  for (const deep of ['src/index.js', 'src/rule-pack.js', 'src/claim-extractor.js', 'src/plugin.js', 'src/rule-recall.js', 'src/rule-governance.js', 'package.json']) {
    await assert.rejects(() => import(ITEM.name + '/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', deep);
  }
  assert.equal(mod.RULE_PACK_SERVICE, 'rulePack');
  assert.equal(mod.RULE_TYPE_ID, 'rule.directive');
  assert.equal(mod.RULE_SCHEMA_VERSION, 2);
  assert.equal(mod.RULE_LEGACY_SCHEMA_VERSION, 1);
  assert.deepEqual([...mod.RULE_SUPPORTED_SCHEMA_VERSIONS], [1, 2]);
  assert.equal(mod.RULE_GATE_POLICY_VERSION, 'rule-gate-v2');
  assert.equal(mod.RULE_CLAIM_EVIDENCE, 'explicit-user-rule');
  assert.equal(mod.RULE_CLAIM_EXTRACTOR_ID, 'rule-claim-extractor');
  assert.equal(mod.RULE_CLAIM_POLICY_VERSION, 'rule-claim-v1');
  assert.equal(mod.rulePackPlugin.name, 'rule-pack');
  assert.deepEqual(mod.rulePackPlugin.inject, ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore']);
  assert.equal(typeof mod.rulePackPlugin.apply, 'function');
  assert.equal(typeof mod.registerRuleDefinition, 'function');
  assert.equal(mod.RULE_TYPE_DEFINITION.typeId, 'rule.directive');
  assert.equal(mod.RULE_TYPE_DEFINITION.schemaVersion, 2);
  assert.equal(mod.RULE_LEGACY_TYPE_DEFINITION.schemaVersion, 1);
  assert.deepEqual(Object.keys(mod.RULE_LEGACY_TYPE_DEFINITION.schema.properties).sort(), ['conditional', 'environment', 'scope', 'text', 'title', 'validFrom', 'validUntil'].sort());
  assert.deepEqual(Object.keys(mod.RULE_TYPE_DEFINITION.schema.properties).sort(), ['conditional', 'environment', 'proposedRecall', 'recall', 'scope', 'text', 'title', 'validFrom', 'validUntil'].sort());
  assert.equal(mod.RULE_TYPE_DEFINITION.owner, 'rule-pack');
  assert.equal(mod.RULE_TYPE_DEFINITION.initialState, 'draft');
  assert.deepEqual(mod.RULE_TYPE_DEFINITION.states, ['draft', 'active', 'superseded', 'retired']);
  assert.deepEqual(mod.RULE_TYPE_DEFINITION.transitions, {
    draft: ['active', 'retired'], active: ['superseded', 'retired'],
  });
  assert.ok(Object.isFrozen(mod.RULE_TYPE_DEFINITION));
  assert.ok(Object.isFrozen(mod.RULE_TYPE_DEFINITION.schema.properties));
  assert.ok(Object.isFrozen(mod.RULE_SWITCHES));
  assert.deepEqual(mod.RULE_SWITCHES.map((entry) => entry.id), ['rule.pack', 'rule.capture', 'rule.review', 'rule.lifecycle']);
  for (const error of [new mod.RulePackError('RULE_TEST'), new mod.RulePackError('RULE_TEST', 'message')]) {
    assert.equal(error.name, 'RulePackError');
    assert.equal(error.code, 'RULE_TEST');
    assert.equal(error instanceof Error, true);
  }

  const contracts = await import('engram-contracts');
  const expectedMethods = ['capture', 'get', 'list', 'activate', 'retire', 'assessGate', 'claim'];
  assert.deepEqual(contracts.RULE_PACK_CONTRACT, { id: 'engram.rule', version: '1.0.0' });
  assert.deepEqual([...contracts.RULE_PACK_METHODS], expectedMethods);
  assert.deepEqual(contracts.K4_CONTRACTS.map((item) => item.id), ['engram.memory', 'engram.experience', 'engram.skill', 'engram.rule']);
  assert.equal(contracts.K4_CONTRACTS[3], contracts.RULE_PACK_CONTRACT);
  for (const value of [contracts.RULE_PACK_CONTRACT, contracts.RULE_PACK_METHODS, contracts.K4_CONTRACTS]) assert.ok(Object.isFrozen(value));
  assert.throws(() => { contracts.RULE_PACK_METHODS.push('extra'); }, TypeError);
  assert.deepEqual(Object.getOwnPropertyNames(mod.RulePack.prototype).sort(), ['constructor', ...expectedMethods].sort());
  for (const method of expectedMethods) {
    assert.equal(typeof mod.RulePack.prototype[method], 'function');
  }
  assert.deepEqual(Object.getOwnPropertyNames(mod.RuleClaimExtractor.prototype).sort(), ['constructor', 'extract']);
  assert.equal(Object.getOwnPropertySymbols(mod.RulePack.prototype).length, 0);
  const requireFromRoot = createRequire(path.join(REPO_ROOT, 'package.json'));
  assert.equal(realpathSync(requireFromRoot.resolve(ITEM.name)), realpathSync(path.join(PKG_ROOT, 'src', 'index.js')));
});
