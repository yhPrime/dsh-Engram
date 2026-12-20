/** Deterministic, synthetic M4 fixture seeded ONLY through real SQLite + createMemoryService.
 * Refuses anything outside D:\DSH-data\tmp; never reads or writes the user's real .exp/profile. */
import fs from 'node:fs';
import path from 'node:path';
import { PRIMARY_DB_FILENAME, primaryDbPath, writeStoreStateAtomic } from '../../kernel/persistence/paths.js';
import { openWriterConnection } from '../../kernel/persistence/driver.js';
import { migrateDatabase } from '../../kernel/persistence/migrations.js';
import { openEngramRuntime } from '../../kernel/persistence/engram-runtime.js';
import { createMemoryService } from '../../kernel/m4/memory-service.js';
const args = process.argv.slice(2);
const dataDir = path.resolve(args[0] || '');
const outFile = args[1] ? path.resolve(args[1]) : null;
const allowed = 'D:\\DSH-data\\tmp\\';
if (!dataDir.toLowerCase().startsWith(allowed.toLowerCase()) || path.basename(dataDir) !== 'engram') throw new Error('fixture dataDir must be an isolated ...\\engram directory under D:\\DSH-data\\tmp');
if (fs.existsSync(primaryDbPath(dataDir))) throw new Error('refusing to seed a non-empty existing fixture: ' + primaryDbPath(dataDir));
fs.mkdirSync(dataDir, { recursive: true });
const T0 = Date.parse('2026-12-20T04:00:00.000Z');
const db = openWriterConnection(primaryDbPath(dataDir));
try { migrateDatabase(db, { appliedBy: 'm4-synthetic-fixture', now: () => T0 }); } finally { db.close(); }
writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'm4-gui-synthetic-fixture', schemaVersion: 1, previousBackend: 'legacy', activatedAt: new Date(T0).toISOString() });
const actor = await openEngramRuntime({ dataDir, actor: 'dsh-engram', actorId: 'm4-synthetic-fixture' });
const principal = { userId: 'local-desktop-user' };
const service = createMemoryService({ trustedUserAdapter: true, principal, getM4: () => actor.m4, context: { workspaceKey: 'fixture-workspace', projectKey: 'fixture-project' } });
const log = [];
try {
  const mk = async (label, type, scope, text) => { const v = await service.create({ type, scope, text, userId: principal.userId }); log.push({ label, action: 'create', view: v }); return v; };
  const p1 = await mk('P1-pinned-preference', 'preference', { kind: 'user', key: 'user' }, '【脱敏夹具 P1】偏好：回答先给结论，再给必要步骤。');
  const p2 = await mk('P2-release-pin', 'fact', { kind: 'project', key: 'fixture-project' }, '【脱敏夹具 P2】事实：本项目的发布窗口是每周四。');
  const p3 = await mk('P3-workspace', 'commitment', { kind: 'workspace', key: 'fixture-workspace' }, '【脱敏夹具 P3】承诺：周五前整理完迁移清单。');
  const edited = await mk('E1-edit-to-v2', 'fact', { kind: 'user', key: 'user' }, '【脱敏夹具 E1】事实：这条记录用于演示编辑生成新版本（原稿）。');
  const v2 = await service.update({ id: edited.id, baseVersion: edited.version, patch: { text: '【脱敏夹具 E1】事实：这条记录用于演示编辑生成新版本（用户修订稿）。' }, userId: principal.userId });
  log.push({ label: 'E1-edit-to-v2', action: 'update', fromVersion: edited.version, view: v2 });
  const released = await mk('R1-release-pin', 'experience', { kind: 'user', key: 'user' }, '【脱敏夹具 R1】经验：旧版本缓存可以减少界面闪烁；本记录用于验证解除保护。');
  const r = await service.releasePin({ id: released.id, baseVersion: released.version, userId: principal.userId, confirm: true });
  log.push({ label: 'R1-release-pin', action: 'releasePin', view: r });
  const erase = await mk('D1-hard-erase-candidate', 'event', { kind: 'user', key: 'user' }, '【脱敏夹具 D1】事件：仅供彻底删除确认演示的合成记录，不存在真实用户信息。');
  const list = await service.list({ userId: principal.userId, limit: 100 });
  const result = { ok: true, fixtureVersion: 1, seededAt: new Date().toISOString(), principal: principal.userId, dbFile: PRIMARY_DB_FILENAME, liveListCount: list.items.length, nextCursor: list.nextCursor, labels: log.map(x => ({ label: x.label, action: x.action, id: x.view.id, type: x.view.type, version: x.view.version, pinned: x.view.pinned, scope: x.view.scope, source: x.view.source, text: x.view.text, derived: x.view.derived })) };
  if (outFile) { if (!outFile.toLowerCase().startsWith(allowed.toLowerCase())) throw new Error('evidence path outside D:\\DSH-data\\tmp'); fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n', 'utf8'); }
  console.log(JSON.stringify(result));
} finally { await actor.close(); }
