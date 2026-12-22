import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteStore, StorageError, sqliteStorePlugin, SQLITE_STORE_SERVICE } from '../src/index.js';
import { CONTENT_CONTRACT, STORAGE_CONTRACT, STORAGE_PORT_METHODS } from 'engram-contracts';
import { createKernel } from '../../../engram-kernel/src/index.js';

function tempRoot(prefix = 'engram-sqlite-test-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return root;
}

function openStore(t, options = {}) {
  const root = tempRoot();
  const store = new SqliteStore({ dataRoot: root, ...options });
  t.after(() => {
    try { store.close(); } catch { /* already closed in the test */ }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, store };
}

function errorCode(code) { return (error) => error instanceof StorageError && error.code === code; }

test('opens WAL SQLite with foreign keys, full sync and busy timeout', (t) => {
  const { root, store } = openStore(t);
  assert.ok(store.isOpen);
  assert.equal(store.location, path.join(root, 'engram.db'));
  assert.ok(fs.existsSync(store.location));
  assert.equal(store.get('PRAGMA journal_mode').journal_mode, 'wal');
  assert.equal(store.get('PRAGMA foreign_keys').foreign_keys, 1);
  assert.equal(store.get('PRAGMA synchronous').synchronous, 2);
  assert.equal(store.get('PRAGMA busy_timeout').timeout, 5000);
  assert.ok(store.get("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'").name === 'schema_migrations');
  for (const method of STORAGE_PORT_METHODS) assert.equal(typeof store[method], 'function', method);
});

test('CRUD params, plain row copies and persistence across close/reopen', (t) => {
  const root = tempRoot();
  const opened = [];
  t.after(() => {
    for (const item of opened.reverse()) { try { item.close(); } catch { /* closed in the test */ } }
    fs.rmSync(root, { recursive: true, force: true });
  });
  let store = new SqliteStore({ dataRoot: root });
  opened.push(store);
  try {
    store.exec('CREATE TABLE item(id INTEGER PRIMARY KEY, name TEXT, payload BLOB)');
    const inserted = store.run('INSERT INTO item(name, payload) VALUES (?, ?)', 'alpha', Buffer.from([1, 2, 3]));
    assert.equal(inserted.changes, 1);
    assert.equal(store.get('SELECT name FROM item WHERE id = ?', 1).name, 'alpha');
    assert.deepEqual(store.all('SELECT name FROM item ORDER BY id').map((row) => row.name), ['alpha']);
    const row = store.get('SELECT name FROM item WHERE id = ?', 1);
    assert.equal(Object.getPrototypeOf(row), Object.prototype);
    row.name = 'changed';
    assert.equal(store.get('SELECT name FROM item WHERE id = ?', 1).name, 'alpha');
    assert.throws(() => store.get('SELECT * FROM missing_table'), /no such table/);
    assert.equal(store.close(), true);
    assert.equal(store.isOpen, false);
    store = new SqliteStore({ dataRoot: root });
    opened.push(store);
    assert.equal(store.get('SELECT name FROM item WHERE id = ?', 1).name, 'alpha');
    assert.equal(store.get('PRAGMA journal_mode').journal_mode, 'wal');
    assert.equal(store.close(), true);
    assert.equal(store.close(), false);
  } finally { try { store.close(); } catch { /* already closed */ } }
});

test('transactions commit, roll back on throw, and return callback values', (t) => {
  const { store } = openStore(t);
  store.exec('CREATE TABLE log(value TEXT)');
  assert.equal(store.transaction(() => { store.run('INSERT INTO log VALUES (?)', 'a'); return 42; }), 42);
  assert.throws(() => store.transaction(() => { store.run('INSERT INTO log VALUES (?)', 'b'); throw new Error('rollback me'); }), /rollback me/);
  assert.deepEqual(store.all('SELECT value FROM log').map((row) => row.value), ['a']);
  assert.throws(() => store.transaction((s) => { assert.equal(s, store); store.run('INSERT INTO log VALUES (?)', 'c'); throw new Error('x'); }), /x/);
  assert.equal(store.get('SELECT count(*) AS n FROM log').n, 1);
});

test('nested transactions use savepoints: inner rollback leaves outer work committed', (t) => {
  const { store } = openStore(t);
  store.exec('CREATE TABLE log(value TEXT)');
  const result = store.transaction(() => {
    store.run('INSERT INTO log VALUES (?)', 'outer-1');
    assert.throws(() => store.transaction(() => {
      store.run('INSERT INTO log VALUES (?)', 'inner-bad');
      throw new Error('inner');
    }), /inner/);
    store.transaction(() => store.run('INSERT INTO log VALUES (?)', 'inner-good'));
    store.run('INSERT INTO log VALUES (?)', 'outer-2');
    return 'ok';
  });
  assert.equal(result, 'ok');
  assert.deepEqual(store.all('SELECT value FROM log ORDER BY rowid').map((r) => r.value), ['outer-1', 'inner-good', 'outer-2']);
});

test('async transaction callbacks are rejected and their synchronous writes rolled back', async (t) => {
  const { store } = openStore(t);
  store.exec('CREATE TABLE log(value TEXT)');
  assert.throws(() => store.transaction(async () => {
    store.run('INSERT INTO log VALUES (?)', 'must-rollback');
    throw new Error('async boom');
  }), errorCode('TRANSACTION_ASYNC_CALLBACK'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.get('SELECT count(*) AS n FROM log').n, 0);
  assert.equal(store.transaction(() => 'still works'), 'still works');
});

test('migrations apply ordered, are idempotent, and keep the applied checksum stable', (t) => {
  const { store } = openStore(t);
  const first = { version: 1, name: 'create items', sql: 'CREATE TABLE item(id INTEGER PRIMARY KEY, name TEXT)' };
  const second = { version: 2, name: 'seed', sql: "INSERT INTO item(name) VALUES ('seed')" };
  assert.deepEqual(store.migrate([second, first]), { applied: [1, 2], skipped: [] });
  assert.deepEqual(store.migrate([first, second]), { applied: [], skipped: [1, 2] });
  assert.equal(store.get('SELECT name FROM item').name, 'seed');
  assert.equal(store.get('SELECT count(*) AS n FROM schema_migrations').n, 2);
  assert.throws(() => store.migrate([{ ...first, sql: 'CREATE TABLE item(id INTEGER PRIMARY KEY)' }]),
    errorCode('MIGRATION_CHECKSUM_MISMATCH'));
  assert.deepEqual(store.migrate([first, second, { version: 3, name: 'add value', sql: 'ALTER TABLE item ADD COLUMN value TEXT' }]),
    { applied: [3], skipped: [1, 2] });
});

test('a failing migration rolls back every migration in the call', (t) => {
  const { store } = openStore(t);
  assert.throws(() => store.migrate([
    { version: 1, name: 'ok', sql: 'CREATE TABLE rolled_back(x TEXT)' },
    { version: 2, name: 'bad', sql: 'THIS IS NOT SQL' },
  ]));
  assert.equal(store.get("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='rolled_back'").n, 0);
  assert.equal(store.get('SELECT count(*) AS n FROM schema_migrations').n, 0);
  assert.equal(store.get("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").n, 1);
});

test('invalid migration definitions are rejected before anything is applied', (t) => {
  const { store } = openStore(t);
  const invalid = [
    null, 'x', {}, [{ version: 0, name: 'x', sql: 'x' }], [{ version: 1.5, name: 'x', sql: 'x' }],
    [{ version: 1, name: '', sql: 'x' }], [{ version: 1, name: 'x', sql: '   ' }],
    [{ version: 1, name: 'x', sql: 'CREATE TABLE a(x)' }, { version: 1, name: 'y', sql: 'CREATE TABLE b(x)' }],
  ];
  for (const value of invalid) assert.throws(() => store.migrate(value), errorCode('MIGRATION_INVALID'));
  assert.equal(store.get('SELECT count(*) AS n FROM schema_migrations').n, 0);
});

test('backupTo writes a readable consistent snapshot and refuses unsafe targets', async (t) => {
  const { root, store } = openStore(t);
  store.exec('CREATE TABLE item(value TEXT)');
  store.run('INSERT INTO item VALUES (?)', 'before');
  const destination = path.join(root, 'backups', 'snapshot.db');
  const returned = await store.backupTo(destination);
  assert.equal(returned, destination);
  assert.ok(fs.existsSync(destination));
  const backupDb = new DatabaseSync(destination);
  try { assert.equal(backupDb.prepare('SELECT value FROM item').get().value, 'before'); } finally { backupDb.close(); }
  assert.equal(fs.readdirSync(path.dirname(destination)).some((name) => name.startsWith('.engram-backup-')), false);
  store.run('INSERT INTO item VALUES (?)', 'after');
  assert.equal(store.get('SELECT count(*) AS n FROM item').n, 2);
  await assert.rejects(store.backupTo(destination), errorCode('BACKUP_TARGET_EXISTS'));
  await assert.rejects(store.backupTo(store.location), errorCode('BACKUP_INVALID_DESTINATION'));
  await assert.rejects(store.backupTo('   '), errorCode('BACKUP_INVALID_DESTINATION'));
});

test('close is idempotent and guarded; closed stores reject data access', async (t) => {
  const { root, store } = openStore(t);
  store.exec('CREATE TABLE t(x TEXT)');
  assert.throws(() => store.transaction(() => store.close()), errorCode('STORE_BUSY'));
  assert.equal(store.isOpen, true);
  store.run('INSERT INTO t VALUES (?)', 'alive');
  assert.equal(store.close(), true);
  assert.equal(store.close(), false);
  for (const call of [() => store.exec('SELECT 1'), () => store.prepare('SELECT 1'), () => store.run('SELECT 1'),
    () => store.get('SELECT 1'), () => store.all('SELECT 1'), () => store.migrate([]), () => store.transaction(() => 1)]) {
    assert.throws(call, errorCode('STORE_CLOSED'));
  }
  await assert.rejects(store.backupTo(path.join(root, 'unused.db')), errorCode('STORE_CLOSED'));
});

test('constructor validates dataRoot and filename', (t) => {
  for (const options of [null, undefined, [], {}, { dataRoot: '' }, { dataRoot: 42 }]) {
    assert.throws(() => new SqliteStore(options), (e) => e instanceof StorageError);
  }
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const filename of ['', 'x.txt', '..\\x.db', 'sub/x.db', 'x.md']) {
    assert.throws(() => new SqliteStore({ dataRoot: root, filename }), errorCode('STORAGE_INVALID_OPTIONS'));
  }
});

test('sqliteStorePlugin provides sqliteStore and closes it when the kernel handle is disposed', async (t) => {
  const root = tempRoot();
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const handle = kernel.plugin(sqliteStorePlugin, { dataRoot: root });
  await handle.whenReady();
  const store = kernel.ctx.get(SQLITE_STORE_SERVICE);
  assert.ok(store instanceof SqliteStore);
  assert.equal(store.get('SELECT 1 AS x').x, 1);
  assert.equal(store.location, path.join(root, 'engram.db'));
  let injected;
  const consumer = kernel.plugin({ name: 'consumer', inject: [SQLITE_STORE_SERVICE], apply(ctx) { injected = ctx[SQLITE_STORE_SERVICE]; } });
  await consumer.whenReady();
  assert.equal(injected, store);
  assert.equal(handle.state, 'active');
  await handle.dispose();
  assert.equal(store.isOpen, false);
  assert.equal(handle.state, 'stopped');
  assert.equal(kernel.ctx.get(SQLITE_STORE_SERVICE), undefined);
});
