// K11 capture switches: per-category L0 capture flags registered in the feature switch hub.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteStore } from '../../sqlite-store/src/index.js';
import { FeatureSwitchManifest } from '../../../engram-kernel/src/index.js';
import { FeatureSwitchHub, FEATURE_SWITCH_MIGRATION } from '../../feature-switch-hub/src/index.js';
import {
  AUTO_PRODUCTION_SWITCHES, AUTO_PRODUCTION_CAPTURE_SWITCHES, CAPTURE_SWITCH_IDS,
  registerAutoProductionDefinition,
} from '../src/index.js';

const EXPECTED_DEFAULTS = {
  'capture.tool-call': false,
  'capture.command': false,
  'capture.tool-result': false,
  'capture.assistant': true,
  'capture.task-state': false,
};

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k11-switch-'));
  const store = new SqliteStore({ dataRoot: root });
  store.migrate([FEATURE_SWITCH_MIGRATION]);
  const manifest = new FeatureSwitchManifest();
  const hub = new FeatureSwitchHub({ store, manifest });
  t.after(() => { try { store.close(); } catch { /* already closed */ } fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { hub };
}

test('K11 capture switch ids and defaults are fixed and each category is independent', () => {
  assert.deepEqual(CAPTURE_SWITCH_IDS, {
    toolCall: 'capture.tool-call',
    command: 'capture.command',
    toolResult: 'capture.tool-result',
    assistant: 'capture.assistant',
    taskState: 'capture.task-state',
  });
  assert.equal(AUTO_PRODUCTION_CAPTURE_SWITCHES.length, 5);
  const defaults = Object.fromEntries(AUTO_PRODUCTION_CAPTURE_SWITCHES.map((entry) => [entry.id, entry.default]));
  assert.deepEqual(defaults, EXPECTED_DEFAULTS);
  assert.deepEqual(AUTO_PRODUCTION_SWITCHES.map((entry) => entry.id), ['auto.production'], 'historical switch list stays intact');
  for (const entry of AUTO_PRODUCTION_CAPTURE_SWITCHES) {
    assert.equal(Object.isFrozen(entry), true);
    assert.equal(entry.owner, 'auto-production');
    assert.equal(typeof entry.title, 'string');
    assert.ok(entry.title.trim().length > 0);
    assert.equal(Object.isFrozen(entry.effect), true);
    assert.ok(entry.effect.frontend.includes('capture'));
    assert.ok(entry.effect.backend.includes('capture'));
  }
});

test('registerAutoProductionDefinition registers the historical switch plus all five capture switches', () => {
  const registered = [];
  registerAutoProductionDefinition({ register(entry) { registered.push(entry); return entry; } });
  assert.deepEqual(registered.map((entry) => entry.id), ['auto.production', ...Object.keys(EXPECTED_DEFAULTS)]);
});

test('capture switches are default gated, console-visible through the hub snapshot, and toggle independently', (t) => {
  const { hub } = setup(t);
  registerAutoProductionDefinition(hub);
  const snapshot = hub.snapshot();
  for (const id of Object.keys(EXPECTED_DEFAULTS)) assert.ok(snapshot.some((entry) => entry.id === id), 'snapshot lists ' + id);
  for (const [id, expected] of Object.entries(EXPECTED_DEFAULTS)) assert.equal(hub.isEnabled(id), expected, id + ' default');
  hub.setEnabled('capture.tool-call', true);
  assert.equal(hub.isEnabled('capture.tool-call'), true);
  for (const id of ['capture.command', 'capture.tool-result', 'capture.task-state']) assert.equal(hub.isEnabled(id), false, id + ' stays off');
  assert.equal(hub.isEnabled('capture.assistant'), true, 'assistant default stays on');
  hub.setEnabled('capture.assistant', false);
  assert.equal(hub.isEnabled('capture.assistant'), false);
  assert.equal(hub.isEnabled('capture.tool-call'), true, 'turning assistant off does not affect tool-call capture');
});
