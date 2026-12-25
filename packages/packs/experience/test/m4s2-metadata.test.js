// M4 S2: backward-compatible experience.lesson@1 metadata (scope/environment/validity window).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { EXPERIENCE_PACK_SERVICE, ExperiencePackError, experiencePackPlugin } from '../src/index.js';

const codeIs = (code) => (error) => Boolean(error) && error.code === code;
const expErr = (code) => (error) => error instanceof ExperiencePackError && error.code === code;
const TABLES = ['gam_nodes', 'gam_node_revisions', 'gam_edges', 'gam_outbox', 'governance_sources', 'governance_evidence', 'governance_reviews', 'governance_feedback', 'write_commands'];
const snapshot = (store) => Object.fromEntries(TABLES.map((table) => [table, store.get('SELECT count(*) AS n FROM ' + table).n]));

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m4s2-exp-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  for (const [plugin, options] of [
    [sqliteStorePlugin, { dataRoot: root }], [schemaRegistryPlugin], [gamGraphPlugin], [writeGatePlugin],
    [governancePlugin], [featureSwitchHubPlugin], [experiencePackPlugin],
  ]) { const handle = kernel.plugin(plugin, options); await handle.whenReady(); }
  return {
    pack: kernel.ctx.get(EXPERIENCE_PACK_SERVICE), graph: kernel.ctx.get('gamGraph'),
    store: kernel.ctx.get('sqliteStore'), writeGate: kernel.ctx.get('writeGate'),
  };
}

const WINDOW = { validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-02-01T00:00:00.000Z' };

test('experience.lesson@1 accepts optional environment/validFrom/validUntil without changing schemaVersion', async (t) => {
  const { pack, writeGate } = await boot(t);
  const input = {
    text: 'Warm the lock before deleting a temp root on Windows.',
    conditions: ['windows'], scope: 'tests', environment: 'e'.repeat(160),
    validFrom: '2026-01-01T08:00:00.123456789+08:00', validUntil: '2026-02-01T00:00:00Z',
  };
  const node = pack.capture(input);
  assert.equal(node.schemaVersion, 1);
  assert.deepEqual(node.data, input);
  const onlyFrom = pack.capture({ text: 'from only', validFrom: WINDOW.validFrom });
  const onlyUntil = pack.capture({ text: 'until only', validUntil: WINDOW.validUntil });
  const leapDay = pack.capture({ text: 'leap day', validFrom: '2024-02-29T00:00:00Z' });
  const leapCentury = pack.capture({ text: 'leap century with offset', validFrom: '2000-02-29T23:59:59.999+08:00' });
  const negativeOffset = pack.capture({ text: 'negative offset', validUntil: '2026-03-01T00:00:00-05:30' });
  assert.equal(onlyFrom.data.validFrom, WINDOW.validFrom);
  assert.equal(onlyUntil.data.validUntil, WINDOW.validUntil);
  assert.equal(leapDay.data.validFrom, '2024-02-29T00:00:00Z');
  assert.equal(leapCentury.data.validFrom, '2000-02-29T23:59:59.999+08:00');
  assert.equal(negativeOffset.data.validUntil, '2026-03-01T00:00:00-05:30');
  assert.equal(pack.list().length, 6);
  const direct = writeGate.submit({ kind: 'node.create', typeId: 'experience.lesson', schemaVersion: 1, data: { text: 'direct gate', ...WINDOW, environment: 'ci' } });
  assert.equal(direct.schemaVersion, 1);
  assert.equal(direct.data.environment, 'ci');
  assert.notEqual(pack.assessGate({ candidate: { kind: 'experience', data: { text: 'with metadata', ...WINDOW, environment: 'ci' }, operation: 'remember' } }).decision, 'reject');
});

test('experience.lesson@1 rejects malformed/out-of-order metadata without writing; old fields keep their codes', async (t) => {
  const { pack, store, writeGate } = await boot(t);
  const before = snapshot(store);
  for (const [label, input] of [
    ['environment empty', { text: 'x', environment: '' }],
    ['environment whitespace', { text: 'x', environment: '   ' }],
    ['environment 161', { text: 'x', environment: 'e'.repeat(161) }],
    ['environment null', { text: 'x', environment: null }],
    ['environment number', { text: 'x', environment: 7 }],
    ['environment object', { text: 'x', environment: {} }],
  ]) assert.throws(() => pack.capture(input), codeIs('WRITE_VALIDATION_FAILED'), label);
  for (const [label, input] of [
    ['validFrom empty', { text: 'x', validFrom: '' }],
    ['validFrom date only', { text: 'x', validFrom: '2026-01-01' }],
    ['validFrom no zone', { text: 'x', validFrom: '2026-01-01T00:00:00' }],
    ['validFrom month 13', { text: 'x', validFrom: '2026-13-01T00:00:00Z' }],
    ['validFrom Feb 30 rolls in Date.parse', { text: 'x', validFrom: '2026-02-30T00:00:00Z' }],
    ['validFrom non-leap Feb 29 2025', { text: 'x', validFrom: '2025-02-29T00:00:00Z' }],
    ['validFrom non-leap Feb 29 1900', { text: 'x', validFrom: '1900-02-29T00:00:00Z' }],
    ['validFrom Apr 31', { text: 'x', validFrom: '2026-04-31T00:00:00Z' }],
    ['validFrom hour 24', { text: 'x', validFrom: '2026-01-01T24:00:00Z' }],
    ['validFrom second 60', { text: 'x', validFrom: '2026-01-01T00:00:60Z' }],
    ['validFrom offset 24:00', { text: 'x', validFrom: '2026-01-01T00:00:00+24:00' }],
    ['validFrom offset minute 60', { text: 'x', validFrom: '2026-01-01T00:00:00+08:60' }],
    ['validFrom space separator without zone', { text: 'x', validFrom: '2026-01-01 00:00:00' }],
    ['validFrom lowercase t/z', { text: 'x', validFrom: '2026-01-01t00:00:00z' }],
    ['validFrom number', { text: 'x', validFrom: 1 }],
    ['validUntil null', { text: 'x', validUntil: null }],
    ['validUntil garbage', { text: 'x', validUntil: 'tomorrow' }],
    ['window equal', { text: 'x', validFrom: '2026-01-01T00:00:00Z', validUntil: '2026-01-01T00:00:00Z' }],
    ['window inverted', { text: 'x', validFrom: '2026-01-02T00:00:00Z', validUntil: '2026-01-01T00:00:00Z' }],
    ['window inverted across offsets', { text: 'x', validFrom: '2026-01-01T12:00:00+08:00', validUntil: '2026-01-01T03:59:59Z' }],
  ]) assert.throws(() => pack.capture(input), expErr('EXPERIENCE_INVALID'), label);
  assert.throws(() => pack.capture({ ...WINDOW, text: 'x', extra: 1 }), expErr('EXPERIENCE_INVALID'));
  assert.deepEqual(snapshot(store), before, 'all invalid captures are side-effect free');
  assert.throws(() => writeGate.submit({ kind: 'node.create', typeId: 'experience.lesson', schemaVersion: 1, data: { text: 'x', validFrom: 'bad' } }), codeIs('WRITE_VALIDATION_FAILED'));
  assert.throws(() => writeGate.submit({ kind: 'node.create', typeId: 'experience.lesson', schemaVersion: 1, data: { text: 'x', environment: '' } }), codeIs('WRITE_VALIDATION_FAILED'));
  assert.throws(() => writeGate.submit({ kind: 'node.create', typeId: 'experience.lesson', schemaVersion: 2, data: { text: 'x' } }), codeIs('SCHEMA_NOT_FOUND'));
  assert.equal(pack.assessGate({ data: { text: 'x', validFrom: 'bad' } }).decision, 'reject');
  assert.equal(pack.assessGate({ data: { text: 'x', validFrom: '2026-02-30T00:00:00Z' } }).decision, 'reject');
  assert.equal(pack.assessGate({ data: { text: 'x', ...WINDOW, validFrom: WINDOW.validUntil, validUntil: WINDOW.validFrom } }).decision, 'reject');
  assert.deepEqual(snapshot(store), before, 'gate refusals are side-effect free');
});
