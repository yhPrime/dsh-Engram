import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime, EngramShellError, ENGRAM_SERVICE_NAMES } from '../src/index.js';

const tempRoot = (t, prefix = 'engram-k8c-shell-') => { const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} }); return root; };
const isInvalid = (e) => e instanceof EngramShellError && e.code === 'SHELL_INVALID_CONFIG';

test('invalid dataRoot rejects before boot with SHELL_INVALID_CONFIG', async () => {
  for (const value of [undefined, null, 42, '', '   ', [], {}]) { await assert.rejects(() => createEngramRuntime(value === undefined ? {} : { dataRoot: value }), isInvalid); }
});

test('full default runtime boots on explicit temp dataRoot with 22 services, no legacy sleepRuntime and clean T0/contributions', async (t) => {
  const root = tempRoot(t);
  const rt = await createEngramRuntime({ dataRoot: root });
  t.after(async () => { try { await rt.dispose(); } catch {} });
  assert.equal(ENGRAM_SERVICE_NAMES.length, 22);
  assert.deepEqual(Object.keys(rt.services), [...ENGRAM_SERVICE_NAMES]);
  assert.equal(Object.isFrozen(rt.services), true);
  assert.equal('sleepRuntime' in rt.services, false, 'the default manifest has no legacy sleepRuntime service');
  assert.ok(rt.services.autoProduction !== undefined && rt.services.graphOrganize !== undefined);
  for (const name of ENGRAM_SERVICE_NAMES) assert.ok(rt.services[name] !== undefined && rt.services[name] !== null, name + ' should be available');
  assert.equal(rt.services.uiShell.listContributions().length, 6);
  const empty = rt.services.disclosureGate.propose('an empty query with no matching engram content zzz');
  assert.equal(empty.tier, 0); assert.equal(empty.injected, false); assert.deepEqual(empty.messages, []); assert.deepEqual(empty.refs, []);
  assert.equal(typeof rt.services.serverAdapter.propose, 'function');
  assert.equal(typeof rt.services.clientAdapter.renderLocalPage, 'function');
  assert.equal(rt.services.clientAdapter.listContributions().length, 6);
  await rt.dispose(); await rt.dispose();
});

test('sleepConfig source/extractor pass through to boot and unrelated options are not mutated', async (t) => {
  const root = tempRoot(t);
  const calls = []; const source = { async listCompleted(request) { calls.push(['list', request]); return []; } }; const extractor = { async extract(request) { calls.push(['extract', request]); return { items: [] }; } };
  const sleepConfig = Object.freeze({ source, extractor, defaultLimit: 3 });
  const rt = await createEngramRuntime({ dataRoot: root, sleepConfig });
  t.after(async () => { try { await rt.dispose(); } catch {} finally { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} } });
  assert.deepEqual(Object.keys(sleepConfig), ['source', 'extractor', 'defaultLimit']); assert.equal(sleepConfig.source, source); assert.equal(sleepConfig.extractor, extractor); assert.equal(sleepConfig.defaultLimit, 3);
  assert.ok(rt.services.sleepRuntime !== undefined, 'explicit sleepConfig keeps the legacy service mounted');
  assert.equal(rt.assembly.manifest.includes('sleep-runtime'), true);
  assert.equal(rt.assembly.entries.find((entry) => entry.id === 'sleep-runtime').state, 'active');
  const st = rt.services.sleepRuntime.status(); assert.equal(st.sourceConfigured, true); assert.equal(st.extractorConfigured, true);
  const result = await rt.services.sleepRuntime.run({ trigger: 'manual', limit: 1 }); assert.equal(result.status, 'succeeded'); assert.ok(calls.length >= 1); assert.equal(calls[0][0], 'list');
});

test('composition failure disposes the kernel and rethrows the plugin error without leaking the temp root', async (t) => {
  const root = tempRoot(t, 'engram-k8c-shell-fail-');
  let error; try { await createEngramRuntime({ dataRoot: root, disclosureConfig: { ttlMs: -1 }, sleepConfig: { source: { listCompleted: async () => [] }, extractor: { extract: async () => ({ items: [] }) } } }); } catch (e) { error = e; }
  assert.ok(error); assert.equal(error.code, 'DISCLOSURE_INVALID'); assert.equal(error instanceof EngramShellError, false);
  assert.doesNotThrow(() => fs.rmSync(root, { recursive: true, force: true }));
});
