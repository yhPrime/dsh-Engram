import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openWriterConnection } from '../../kernel/persistence/driver.js';
import { migrateDatabase } from '../../kernel/persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../../kernel/persistence/paths.js';
import * as kernelPlugin from '../../kernel/plugin.js';
import { mountConsole } from '../../plugin.js';
import * as shell from '../shell.js';
import { API_PREFIX } from '../constants.js';
import { handleM4 } from '../api-m4.js';

const T0 = '2026-12-19T02:00:00.000Z';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m4-root-wiring-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const db = openWriterConnection(primaryDbPath(dir));
  migrateDatabase(db, { appliedBy: 'm4-root-wiring-test', now: () => Date.parse(T0) }); db.close();
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'root-wiring', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 });
  return dir;
}
function host(t) {
  const handlers = new Map(); const tools = []; let cleanup = null; const model = { provider: 'deepseek-official', model: 'deepseek-flash' };
  const ctx = {
    tools: { register(tool) { tools.push(tool); } }, systemPrompt: { section() {} },
    on(name, fn) { const list = handlers.get(name) || []; list.push(fn); handlers.set(name, list); return () => { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); }; },
    effect(fn) { cleanup = fn(); },
    get(name) { if (name === 'agents') return { get(sessionId) { return { model: { current: () => (sessionId === 'trusted-session' ? model : null) } }; } }; if (name === 'agentDefaultModel') return { currentSelection: () => model }; return undefined; },
    sessionQuery: { readSession: async () => ({ events: [] }) }, sessions: { get() { return undefined; } },
  };
  async function cleanupHost() { const fn = cleanup; cleanup = null; if (typeof fn === 'function') await fn(); }
  t.after(async () => { try { await cleanupHost(); } catch {} });
  return { ctx, tools, handlers, cleanupHost };
}
class FakeRes {
  constructor() { this.statusCode = 0; this.headers = {}; this.body = ''; }
  setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
  end(body) { this.body += String(body || ''); }
  get json() { return JSON.parse(this.body); }
}
async function get(handler, subpath) {
  const res = new FakeRes();
  await handler({ url: API_PREFIX + subpath, method: 'GET' }, res);
  return { status: res.statusCode, json: res.body ? res.json : null };
}

test('M3-M4-ROOT: official console gets only high-level M4 deps; state is live, opt-in tool appears only with continuityAssembly=on', async (t) => {
  const dir = fixture(t); const h = host(t);
  const config = { dataDir: dir, continuityAssembly: 'on', passiveRecall: 'on', autoRecord: false, skillCatalog: false, consolidation: 'off', hint: false };
  const handle = await kernelPlugin.apply(h.ctx, config);
  try {
    assert.equal(h.tools.length, 10); assert.equal(h.tools.filter((x) => x.name === 'engram_memory_nominate').length, 1);
    assert.equal((h.handlers.get('agent/pre-step') || []).length, 1);
    const route = []; let webCleanup = null;
    const webCtx = { get() { return undefined; }, inject() {}, effect(fn) { webCleanup = fn(); }, webServer: { register(value) { route.push(value); return () => {}; } } };
    mountConsole(webCtx, config, shell, handle);
    try {
      assert.equal(route.length, 1); assert.equal(route[0].path, API_PREFIX);
      const state = await get(route[0].handler, '/m4/state');
      assert.equal(state.status, 200); assert.deepEqual(state.json.data, { enabled: true, migrated: true, capabilities: { polish: true, ruleReview: true } });
      const disabled = await get(shell.createApi(config, { getM4Dependencies: () => null }), '/m4/state');
      assert.equal(disabled.status, 503); assert.equal(disabled.json.error.code, 'M4_DISABLED');
      // The session route resolver is trusted host state and is only used for an explicit polish request later; state does not call any model.
      const deps = handle.getM4Dependencies(); assert.equal(typeof deps.polishService.optimize, 'function');
      const governor = handle.getLifecycleGovernor(); assert.equal(typeof governor.runOnce, 'function');
      const shadow = await governor.runOnce({ runId: 'm4-root-wiring-shadow' }); assert.equal(shadow.ok, true); assert.equal(shadow.mode, 'shadow'); assert.equal(shadow.counts.applied, 0);
    } finally { if (typeof webCleanup === 'function') webCleanup(); }
  } finally { await h.cleanupHost(); }
  assert.equal(handle.getM4Dependencies(), null);
});

test('M3-M4-ROOT: continuityAssembly default/off keeps the original nine tools and does not mount M4 deps', async (t) => {
  const dir = fixture(t); const h = host(t);
  const handle = await kernelPlugin.apply(h.ctx, { dataDir: dir, continuityAssembly: 'off', passiveRecall: 'off', autoRecord: false, skillCatalog: false, consolidation: 'off', hint: false });
  try { assert.equal(h.tools.length, 9); assert.equal(h.tools.some((x) => x.name === 'engram_memory_nominate'), false); assert.equal(handle.getM4Dependencies(), null); }
  finally { await h.cleanupHost(); }
});
