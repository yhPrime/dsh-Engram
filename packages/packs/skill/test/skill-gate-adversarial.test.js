import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { contentFsPlugin } from '../../../system/content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { SkillContentStore, SKILL_PACK_SERVICE, SKILL_TYPE_ID, SKILL_SCHEMA_VERSION, skillPackPlugin, buildManifest, revHashOf, SKILL_TEXT_MAX_BYTES } from '../src/index.js';
import { assessSkillGate } from '../src/skill-gate.js';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-s4-gate-adv-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(skillPackPlugin).whenReady();
  return { root, kernel, pack: kernel.ctx.get(SKILL_PACK_SERVICE), graph: kernel.ctx.get('gamGraph'), gate: kernel.ctx.get('writeGate'), content: new SkillContentStore({ dataRoot: root }) };
}
const ACTIVE_VERDICT = { decision: 'active', reasons: [], policyVersion: 'skill-gate-v1', checks: { structure: 'pass', resources: 'pass', security: 'pass', execution: 'not-run' } };
function rawMarkdownNode(b, md) {
  const id = randomUUID();
  const entries = [{ path: 'SKILL.md', bytes: Buffer.from(md, 'utf8') }];
  const manifest = buildManifest(entries);
  const revHash = revHashOf(manifest);
  b.content.writeVersion({ skillId: id, revHash, files: entries });
  b.gate.submit({ kind: 'node.create', id, typeId: SKILL_TYPE_ID, schemaVersion: SKILL_SCHEMA_VERSION, data: { name: 'Raw adversarial', description: 'Raw adversarial fixture', revHash, files: manifest }, actor: 's4-gate-adv', reason: null });
  return id;
}

test('isolation: canary scripts are never executed or imported; only bounded text reads happen and process/VM/worker traps stay untouched', async (t) => {
  const b = await boot(t);
  const sentinel = path.join(b.root, 'gate-sentinel-must-not-exist.txt');
  const priorSentinel = process.env.SKILL_GATE_SENTINEL_FILE;
  const boundedCalls = [];
  const otherStoreCalls = [];
  const traps = [];
  const installed = [];
  const restores = [];
  const originalBounded = SkillContentStore.prototype.readFileBounded;
  const originalStoreMethods = {};
  process.env.SKILL_GATE_SENTINEL_FILE = sentinel;
  try {
    const canaryModule = "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.SKILL_GATE_SENTINEL_FILE, 'EXECUTED_MJS');\nthrow new Error('SKILL_GATE_CANARY_MJS_EXECUTED');\n";
    const canaryShell = "#!/bin/sh\nprintf EXECUTED_SH > \"$SKILL_GATE_SENTINEL_FILE\"\nexit 97\n";
    const node = b.pack.draft({
      name: 'Canary isolation', description: 'Canary scripts are data, never executed', body: 'This skill only contains inert canary text.\n',
      scripts: [{ path: 'scripts/canary.mjs', content: canaryModule }, { path: 'scripts/canary.sh', content: canaryShell }],
    });
    assert.equal(fs.existsSync(sentinel), false, 'drafting and hashing the canary scripts must not run them');
    assert.equal(b.pack.get(node.id).state, 'draft');

    SkillContentStore.prototype.readFileBounded = function countedBoundedRead(skillId, revHash, relativePath, maxBytes) {
      boundedCalls.push([relativePath, maxBytes]);
      return originalBounded.call(this, skillId, revHash, relativePath, maxBytes);
    };
    for (const method of ['readFile', 'writeVersion', 'removeVersion']) {
      originalStoreMethods[method] = SkillContentStore.prototype[method];
      SkillContentStore.prototype[method] = function forbiddenStoreCall() { otherStoreCalls.push(method); throw new Error('gate used a non-text store method: ' + method); };
    }
    const req = createRequire(import.meta.url);
    const cp = req('node:child_process');
    const vm = req('node:vm');
    const workerThreads = req('node:worker_threads');
    const trapTargets = [
      [cp, 'exec'], [cp, 'execSync'], [cp, 'execFile'], [cp, 'execFileSync'], [cp, 'spawn'], [cp, 'spawnSync'], [cp, 'fork'],
      [vm, 'runInThisContext'], [vm, 'runInNewContext'], [vm, 'runInContext'], [vm, 'compileFunction'], [vm, 'Script'], [workerThreads, 'Worker'],
    ];
    for (const [target, key] of trapTargets) {
      const descriptor = Object.getOwnPropertyDescriptor(target, key);
      assert.ok(descriptor && typeof descriptor.value === 'function' && descriptor.configurable, 'trap target exists: ' + key);
      Object.defineProperty(target, key, { ...descriptor, value: function trappedForbiddenCall() { traps.push(key); throw new Error('gate attempted forbidden call: ' + key); } });
      installed.push(key);
      restores.push(() => Object.defineProperty(target, key, descriptor));
    }
    assert.equal(installed.length, trapTargets.length);
    const gateSourcePath = new URL('../src/skill-gate.js', import.meta.url);
    const gateCode = fs.readFileSync(gateSourcePath, 'utf8').split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    assert.equal(gateCode.includes('child_process'), false, 'gate source never references child_process');
    assert.equal(gateCode.includes('worker_threads'), false, 'gate source never references worker_threads');
    assert.equal(gateCode.includes('node:vm'), false, 'gate source never references node:vm');
    assert.equal(gateCode.includes('require('), false, 'gate source has no require()');
    assert.equal(gateCode.includes('import('), false, 'gate source has no dynamic import()');

    const verdict = b.pack.assessGate({ nodeId: node.id });
    assert.deepEqual(verdict, ACTIVE_VERDICT, 'canary text is benign static content, so the gate only reads it');
    assert.equal(fs.existsSync(sentinel), false, 'no canary wrote the sentinel file');
    assert.deepEqual(traps, [], 'child_process/vm/worker_threads were never called');
    assert.deepEqual(boundedCalls, node.data.files.map((entry) => [entry.path, SKILL_TEXT_MAX_BYTES]), 'exactly one bounded text read per manifest file');
    assert.deepEqual(otherStoreCalls, [], 'no unbounded read or content mutation method was used');
    assert.match(canaryModule, /SKILL_GATE_SENTINEL_FILE/);
    assert.match(canaryModule, /throw new Error\('SKILL_GATE_CANARY_MJS_EXECUTED'\)/);
    assert.match(canaryShell, /exit 97/);
    assert.equal(fs.existsSync(sentinel), false);
  } finally {
    for (const restore of restores.reverse()) restore();
    SkillContentStore.prototype.readFileBounded = originalBounded;
    for (const [method, original] of Object.entries(originalStoreMethods)) SkillContentStore.prototype[method] = original;
    if (priorSentinel === undefined) delete process.env.SKILL_GATE_SENTINEL_FILE;
    else process.env.SKILL_GATE_SENTINEL_FILE = priorSentinel;
  }
  assert.equal(fs.existsSync(sentinel), false, 'the sentinel is still absent after trap restoration');
  assert.deepEqual(traps, []);
});

test('security rejects hidden bidi overrides, zero-width formatting, BOM, soft hyphen and Unicode tag characters with a stable hidden-unicode reason', async (t) => {
  const b = await boot(t);
  const formats = [
    ['right-to-left override', '\u202E'], ['zero-width space', '\u200B'], ['left-to-right isolate', '\u2066'],
    ['byte order mark', '\uFEFF'], ['soft hyphen', '\u00AD'], ['tag character', '\u{E0002}'],
    ['zero-width joiner', '\u200D'], ['zero-width non-joiner', '\u200C'],
  ];
  for (const [label, invisible] of formats) {
    const node = b.pack.draft({
      name: 'Hidden ' + label, description: 'Hidden formatting fixture', body: 'Inert document body.\n',
      scripts: [{ path: 'scripts/hidden.txt', content: 'const harmless = true;\n// ' + invisible + ' invisible formatting\n' }],
    });
    const verdict = b.pack.assessGate({ nodeId: node.id });
    assert.equal(verdict.decision, 'dormant', label + ': ' + JSON.stringify(verdict));
    assert.deepEqual(verdict.checks, { structure: 'pass', resources: 'pass', security: 'fail', execution: 'not-run' }, label);
    assert.ok(verdict.reasons.includes('security.hidden-unicode'), label + ' reasons: ' + JSON.stringify(verdict.reasons));
    assert.equal(JSON.stringify(verdict).includes('\u202E'), false);
  }
});

test('malformed Unicode/control escapes in SKILL.md frontmatter are dormant structural failures', async (t) => {
  const b = await boot(t);
  for (const [label, md] of [
    ['lone surrogate escape', '---\nname: "Bad \\uD800 escape"\ndescription: "Raw adversarial fixture"\n---\n\nRaw body.\n'],
    ['escaped C0 control', '---\nname: "Bad \\u0007 bell"\ndescription: "Raw adversarial fixture"\n---\n\nRaw body.\n'],
  ]) {
    const id = rawMarkdownNode(b, md);
    const verdict = b.pack.assessGate({ nodeId: id });
    assert.equal(verdict.decision, 'dormant', label);
    assert.deepEqual(verdict.checks, { structure: 'fail', resources: 'pass', security: 'not-run', execution: 'not-run' }, label);
    assert.ok(verdict.reasons.includes('structure.frontmatter-field-invalid'), label + ' reasons: ' + JSON.stringify(verdict.reasons));
    assert.equal(JSON.stringify(verdict).includes('Bad'), false, 'raw frontmatter values never enter the verdict');
  }
});

test('pure gate fails closed for unavailable dependencies, wrong node kind/version, throwing schema validation and malformed data', () => {
  const baseNode = { typeId: 'skill.entry', schemaVersion: 1, state: 'draft', data: { name: 'x' } };
  const makeEnv = (overrides = {}) => {
    const node = { ...baseNode, ...(overrides.node === undefined ? {} : overrides.node) };
    return {
      typeId: 'skill.entry', schemaVersion: 1, graph: { getNode: overrides.getNode ?? (() => node) },
      schemas: { validate: overrides.validate ?? (() => []) },
      content: { readFileBounded() { throw new Error('content must not be read for early structure failures'); } },
    };
  };
  for (const env of [undefined, null, {}, { graph: {}, schemas: {}, content: {} }]) {
    const verdict = assessSkillGate({ nodeId: 'x' }, env);
    assert.equal(verdict.decision, 'dormant');
    assert.deepEqual(verdict.reasons, ['structure.gate-unavailable']);
    assert.deepEqual(verdict.checks, { structure: 'fail', resources: 'not-run', security: 'not-run', execution: 'not-run' });
  }
  let verdict = assessSkillGate({ nodeId: 'x' }, makeEnv({ getNode() { throw new Error('graph unavailable'); } }));
  assert.deepEqual(verdict.reasons, ['structure.node-read-failed']);
  verdict = assessSkillGate({ nodeId: 'x' }, makeEnv({ getNode: () => undefined }));
  assert.deepEqual(verdict.reasons, ['structure.node-not-found']);
  verdict = assessSkillGate({ nodeId: 'x' }, makeEnv({ getNode: () => 'not-a-node' }));
  assert.deepEqual(verdict.reasons, ['structure.node-read-failed']);
  verdict = assessSkillGate({ nodeId: 'x' }, makeEnv({ node: { typeId: 'memory.fact' } }));
  assert.deepEqual(verdict.reasons, ['structure.wrong-type']);
  verdict = assessSkillGate({ nodeId: 'x' }, makeEnv({ node: { schemaVersion: 2 } }));
  assert.deepEqual(verdict.reasons, ['structure.wrong-schema-version']);
  verdict = assessSkillGate({ nodeId: 'x' }, makeEnv({ validate() { throw new Error('schema registry unavailable'); } }));
  assert.deepEqual(verdict.reasons, ['structure.schema-check-failed']);
  verdict = assessSkillGate({ nodeId: 'x' }, makeEnv({ validate: () => null }));
  assert.deepEqual(verdict.reasons, ['structure.schema-check-failed']);
  verdict = assessSkillGate({ nodeId: 'x' }, makeEnv({ validate: () => [{ message: 'bad field' }] }));
  assert.deepEqual(verdict.reasons, ['structure.schema-invalid']);
  verdict = assessSkillGate({ nodeId: 'x' }, makeEnv({ node: { data: [] } }));
  assert.deepEqual(verdict.reasons, ['structure.schema-invalid']);
  assert.equal(verdict.policyVersion, 'skill-gate-v1');
  assert.equal(verdict.checks.execution, 'not-run');
  assert.equal(Object.isFrozen(verdict), true);
});
