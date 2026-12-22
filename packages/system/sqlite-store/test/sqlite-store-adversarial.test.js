// Adversarial tests for engram-sqlite-store (K1).
// Green tests pin the documented contract (docs/plans/2026-12-22-k1-storage.md section 3
// and packages/system/sqlite-store/README.md). The [REGRESSION] tests pin defects
// confirmed during the K1 adversarial round; they are fixed in src and must stay green.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteStore, StorageError, sqliteStorePlugin } from '../src/index.js';

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

function withCode(expected) {
  return (error) => {
    assert.ok(error instanceof StorageError, 'expected StorageError, got ' + (error && error.name) + ': ' + (error && error.message));
    assert.equal(error.code, expected);
    return true;
  };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-sqlite-adv-'));
  const stores = [];
  const add = (options = {}) => {
    const store = new SqliteStore({ dataRoot: root, ...options });
    stores.push(store);
    return store;
  };
  t.after(() => {
    for (const store of stores.reverse()) {
      try { store.close(); } catch { /* closed in the test, or the test failed mid-close */ }
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, add };
}

function tableCount(store, name) {
  return store.get("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?", name).n;
}

function walkFiles(directory) {
  const out = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else out.push(full);
    }
  };
  visit(directory);
  return out;
}

test('transaction returns the callback value unchanged and rejects non-function callbacks before touching the database', (t) => {
  const { add } = fixture(t);
  const store = add();
  store.exec('CREATE TABLE log(v TEXT)');
  const marker = { marker: true };
  assert.equal(store.transaction(() => marker), marker);
  assert.equal(store.transaction(() => undefined), undefined);
  assert.equal(store.transaction(() => null), null);
  assert.equal(store.transaction(() => 0), 0);
  const sentinel = new Error('sentinel');
  assert.throws(() => store.transaction(() => {
    store.run('INSERT INTO log(v) VALUES (?)', 'must-roll-back');
    throw sentinel;
  }), (error) => error === sentinel);
  assert.equal(store.get('SELECT count(*) AS n FROM log').n, 0);
  for (const bad of [undefined, null, 0, 'x', {}, []]) {
    assert.throws(() => store.transaction(bad), withCode('TRANSACTION_INVALID'));
  }
  assert.equal(store.get('SELECT count(*) AS n FROM log').n, 0);
});

test('savepoint state machine unwinds only failed levels and keeps outer work committable', (t) => {
  const { add } = fixture(t);
  const store = add();
  store.exec('CREATE TABLE log(seq INTEGER PRIMARY KEY, v TEXT NOT NULL)');
  const returned = store.transaction(() => {
    store.run('INSERT INTO log(v) VALUES (?)', 'outer-1');
    for (let i = 0; i < 3; i += 1) {
      assert.throws(() => store.transaction(() => {
        store.run('INSERT INTO log(v) VALUES (?)', 'bad-' + i);
        store.transaction(() => {
          store.run('INSERT INTO log(v) VALUES (?)', 'bad-nested-' + i);
          throw new Error('inner-boom-' + i);
        });
      }), new RegExp('inner-boom-' + i));
    }
    store.transaction(() => {
      store.run('INSERT INTO log(v) VALUES (?)', 'ok-1');
      store.transaction(() => store.run('INSERT INTO log(v) VALUES (?)', 'ok-2'));
    });
    store.run('INSERT INTO log(v) VALUES (?)', 'outer-2');
    return 'committed';
  });
  assert.equal(returned, 'committed');
  assert.deepEqual(store.all('SELECT v FROM log ORDER BY seq').map((row) => row.v),
    ['outer-1', 'ok-1', 'ok-2', 'outer-2']);
  assert.throws(() => store.transaction(() => {
    store.run('INSERT INTO log(v) VALUES (?)', 'outer-fail');
    store.transaction(() => store.run('INSERT INTO log(v) VALUES (?)', 'nested-ok'));
    throw new Error('outer-boom');
  }), /outer-boom/);
  assert.deepEqual(store.all('SELECT v FROM log ORDER BY seq').map((row) => row.v),
    ['outer-1', 'ok-1', 'ok-2', 'outer-2']);
  assert.equal(store.transaction(() => 'fresh-depth'), 'fresh-depth');
});

test('only committed writes become visible to another connection (BEGIN IMMEDIATE really isolates and rolls back)', (t) => {
  const { add } = fixture(t);
  const store = add();
  store.exec('CREATE TABLE log(v TEXT)');
  store.get('PRAGMA wal_autocheckpoint = 0');
  const other = new DatabaseSync(store.location);
  try {
    assert.equal(other.prepare('SELECT count(*) AS n FROM log').get().n, 0);
    store.transaction(() => {
      store.run('INSERT INTO log(v) VALUES (?)', 'pending');
      assert.equal(other.prepare('SELECT count(*) AS n FROM log').get().n, 0, 'uncommitted write leaked to a second connection');
    });
    assert.equal(other.prepare('SELECT count(*) AS n FROM log').get().n, 1);
    assert.throws(() => store.transaction(() => {
      store.run('INSERT INTO log(v) VALUES (?)', 'rolled-back');
      assert.equal(other.prepare('SELECT count(*) AS n FROM log').get().n, 1);
      throw new Error('abort');
    }), /abort/);
    assert.equal(other.prepare('SELECT count(*) AS n FROM log').get().n, 1);
    assert.equal(store.get('SELECT count(*) AS n FROM log').n, 1);
  } finally {
    other.close();
  }
});

test('async and thenable callbacks at nested depth roll back their level, stay catchable and reject unhandled', async (t) => {
  const { add } = fixture(t);
  const store = add();
  store.exec('CREATE TABLE log(v TEXT)');
  const unhandled = [];
  const onUnhandled = (reason) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const caught = [];
    const result = store.transaction(() => {
      store.run('INSERT INTO log(v) VALUES (?)', 'outer-a');
      try {
        store.transaction(async () => {
          store.run('INSERT INTO log(v) VALUES (?)', 'inner-sync');
          await Promise.resolve();
          throw new Error('late async rejection');
        });
      } catch (error) { caught.push(error); }
      try {
        store.transaction(() => ({ then(resolve) { resolve('late thenable'); } }));
      } catch (error) { caught.push(error); }
      store.transaction(() => store.run('INSERT INTO log(v) VALUES (?)', 'after-catches'));
      return 'outer-commits';
    });
    assert.equal(result, 'outer-commits');
    assert.deepEqual(caught.map((error) => error.code), ['TRANSACTION_ASYNC_CALLBACK', 'TRANSACTION_ASYNC_CALLBACK']);
    assert.ok(caught.every((error) => error instanceof StorageError));
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(unhandled, []);
    assert.deepEqual(store.all('SELECT v FROM log ORDER BY rowid').map((row) => row.v),
      ['outer-a', 'after-catches']);
    store.transaction(() => store.run('INSERT INTO log(v) VALUES (?)', 'fresh'));
    assert.deepEqual(store.all('SELECT v FROM log ORDER BY rowid').map((row) => row.v),
      ['outer-a', 'after-catches', 'fresh']);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('migration validation and failures roll back every DDL/ledger change, including a mismatch later in the same call', (t) => {
  const { add } = fixture(t);
  const store = add();
  assert.throws(() => store.migrate([
    { version: 1, name: 'good', sql: 'CREATE TABLE adv_m1(x INTEGER)' },
    { version: 2, name: 'bad', sql: 'THIS IS NOT SQL' },
  ]));
  assert.equal(tableCount(store, 'adv_m1'), 0);
  assert.equal(store.get('SELECT count(*) AS n FROM schema_migrations').n, 0);
  assert.throws(() => store.migrate([
    { version: 1, name: 'good', sql: 'CREATE TABLE adv_m1(x INTEGER)' },
    { version: 0, name: 'zero', sql: 'CREATE TABLE adv_m0(x INTEGER)' },
  ]), withCode('MIGRATION_INVALID'));
  assert.equal(tableCount(store, 'adv_m1'), 0);
  assert.equal(tableCount(store, 'adv_m0'), 0);
  store.migrate([{ version: 2, name: 'two', sql: 'CREATE TABLE adv_m2(x INTEGER)' }]);
  assert.throws(() => store.migrate([
    { version: 3, name: 'three', sql: 'CREATE TABLE adv_m3(x INTEGER)' },
    { version: 2, name: 'two-renamed', sql: 'CREATE TABLE adv_m2(x INTEGER)' },
  ]), withCode('MIGRATION_CHECKSUM_MISMATCH'));
  assert.equal(tableCount(store, 'adv_m3'), 0);
  assert.deepEqual(store.all('SELECT version FROM schema_migrations ORDER BY version').map((row) => row.version), [2]);
  assert.deepEqual(store.migrate([{ version: 4, name: 'four', sql: 'CREATE TABLE adv_m4(x INTEGER)' }]),
    { applied: [4], skipped: [] });
  assert.equal(tableCount(store, 'adv_m4'), 1);
});

test('[REGRESSION] migrate rolls back the whole call when a later SQL fails even if its text contains COMMIT', (t) => {
  const { add } = fixture(t);
  const store = add();
  assert.throws(() => store.migrate([
    { version: 1, name: 'first', sql: 'CREATE TABLE adv_commit_1(x INTEGER)' },
    { version: 2, name: 'second', sql: 'COMMIT; CREATE TABLE adv_commit_2(x INTEGER); THIS IS NOT SQL' },
  ]));
  assert.equal(tableCount(store, 'adv_commit_1'), 0, 'migration 1 leaked past the failed call');
  assert.equal(tableCount(store, 'adv_commit_2'), 0, 'statements before the failing one leaked past the rollback');
  assert.deepEqual(store.all('SELECT version FROM schema_migrations ORDER BY version').map((row) => row.version), []);
});

test('[REGRESSION] a sparse migrations array is rejected as MIGRATION_INVALID, not an internal TypeError', (t) => {
  const { add } = fixture(t);
  const store = add();
  assert.throws(() => store.migrate([, { version: 1, name: 'sparse', sql: 'CREATE TABLE adv_sparse(x INTEGER)' }]),
    withCode('MIGRATION_INVALID'));
  assert.equal(tableCount(store, 'adv_sparse'), 0);
});

test('[REGRESSION] raw BEGIN/COMMIT/ROLLBACK/SAVEPOINT are denied and leave the active transaction intact', (t) => {
  const { add } = fixture(t);
  const store = add();
  store.exec('CREATE TABLE log(seq INTEGER PRIMARY KEY, v TEXT)');
  const deniedByAuthorizer = (error) => error && error.code === 'ERR_SQLITE_ERROR' && /not authorized/.test(error.message);
  for (const sql of ['BEGIN', 'BEGIN IMMEDIATE', 'COMMIT', 'ROLLBACK', 'SAVEPOINT raw_sp', 'RELEASE SAVEPOINT raw_sp', 'END']) {
    assert.throws(() => store.exec(sql), deniedByAuthorizer, 'exec(' + sql + ')');
  }
  assert.throws(() => store.prepare('BEGIN'), deniedByAuthorizer, 'prepare(BEGIN)');
  assert.throws(() => store.run('SAVEPOINT raw_run'), deniedByAuthorizer, 'run(SAVEPOINT)');
  // A denied compound statement must not have executed its trailing statement.
  assert.throws(() => store.exec('BEGIN; CREATE TABLE adv_smuggle(x INTEGER)'), deniedByAuthorizer);
  assert.equal(tableCount(store, 'adv_smuggle'), 0);
  // No dangling transaction was opened by the denied statements: writes commit immediately.
  store.run('INSERT INTO log(v) VALUES (?)', 'after-denied-begin');
  assert.equal(store.get('SELECT count(*) AS n FROM log').n, 1);
  // Raw transaction control inside a helper transaction is denied; the callback can keep working and commit.
  const result = store.transaction(() => {
    store.run('INSERT INTO log(v) VALUES (?)', 'tx-before');
    for (const sql of ['COMMIT', 'ROLLBACK', 'SAVEPOINT nested', 'RELEASE SAVEPOINT nested', 'BEGIN']) {
      assert.throws(() => store.exec(sql), deniedByAuthorizer, 'in-tx exec(' + sql + ')');
    }
    store.run('INSERT INTO log(v) VALUES (?)', 'tx-after');
    return 'committed';
  });
  assert.equal(result, 'committed');
  // The helper still owns BEGIN/savepoint/RELEASE after the denied attempts.
  store.transaction(() => {
    store.run('INSERT INTO log(v) VALUES (?)', 'outer');
    store.transaction(() => store.run('INSERT INTO log(v) VALUES (?)', 'inner'));
  });
  assert.deepEqual(store.all('SELECT v FROM log ORDER BY seq').map((row) => row.v),
    ['after-denied-begin', 'tx-before', 'tx-after', 'outer', 'inner']);
  const other = new DatabaseSync(store.location);
  try {
    assert.equal(other.prepare('SELECT count(*) AS n FROM log').get().n, 5);
  } finally {
    other.close();
  }
});

test('migration ledger stores the exact UTF-8 SHA-256 and unchanged entries are skipped without rewriting applied_at', (t) => {
  const { add } = fixture(t);
  const store = add();
  const firstSql = "CREATE TABLE adv_item(id INTEGER PRIMARY KEY, label TEXT DEFAULT '你好')";
  const secondSql = "INSERT INTO adv_item(id, label) VALUES (1, 'é')";
  assert.deepEqual(store.migrate([
    { version: 42, name: 'seed', sql: secondSql },
    { version: 7, name: 'create', sql: firstSql },
  ]), { applied: [7, 42], skipped: [] });
  const rows = store.all('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version');
  assert.deepEqual(rows.map((row) => row.version), [7, 42]);
  assert.deepEqual(rows.map((row) => row.name), ['create', 'seed']);
  assert.deepEqual(rows.map((row) => row.checksum), [sha256(firstSql), sha256(secondSql)]);
  for (const row of rows) {
    assert.equal(typeof row.applied_at, 'string');
    assert.equal(Number.isNaN(Date.parse(row.applied_at)), false);
  }
  assert.equal(store.get('SELECT label FROM adv_item WHERE id = 1').label, 'é');
  const appliedAt = rows.map((row) => row.applied_at);
  assert.deepEqual(store.migrate([
    { version: 7, name: 'create', sql: firstSql },
    { version: 42, name: 'seed', sql: secondSql },
  ]), { applied: [], skipped: [7, 42] });
  assert.deepEqual(store.all('SELECT applied_at FROM schema_migrations ORDER BY version').map((row) => row.applied_at), appliedAt);
  assert.throws(() => store.migrate([{ version: 7, name: 'create-renamed', sql: firstSql }]), withCode('MIGRATION_CHECKSUM_MISMATCH'));
  assert.throws(() => store.migrate([{ version: 7, name: 'create', sql: firstSql + ' ' }]), withCode('MIGRATION_CHECKSUM_MISMATCH'));
  assert.throws(() => store.migrate([{ version: 7, name: 'create', sql: firstSql.toUpperCase() }]), withCode('MIGRATION_CHECKSUM_MISMATCH'));
});

test('migrate participates in an outer transaction and its own failure unwinds only its savepoint', (t) => {
  const { add } = fixture(t);
  const store = add();
  assert.throws(() => store.transaction(() => {
    store.migrate([{ version: 1, name: 'tx', sql: 'CREATE TABLE adv_tx(x INTEGER)' }]);
    assert.equal(store.get('SELECT count(*) AS n FROM schema_migrations').n, 1);
    store.run('INSERT INTO adv_tx(x) VALUES (?)', 10);
    throw new Error('outer rolls back migration');
  }), /outer rolls back migration/);
  assert.equal(tableCount(store, 'adv_tx'), 0);
  assert.equal(store.get('SELECT count(*) AS n FROM schema_migrations').n, 0);
  store.transaction(() => {
    assert.throws(() => store.migrate([{ version: 1, name: 'broken', sql: 'THIS IS NOT SQL' }]));
    assert.equal(store.get('SELECT count(*) AS n FROM schema_migrations').n, 0);
    store.migrate([{ version: 1, name: 'works', sql: 'CREATE TABLE adv_tx(x INTEGER)' }]);
    store.run('INSERT INTO adv_tx(x) VALUES (?)', 20);
  });
  assert.equal(store.get('SELECT x FROM adv_tx').x, 20);
  assert.deepEqual(store.all('SELECT version, name FROM schema_migrations'), [{ version: 1, name: 'works' }]);
});

test('transaction depth recovers from commit-time failures and non-Error throws', (t) => {
  const { add } = fixture(t);
  const store = add();
  store.exec('CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(id INTEGER PRIMARY KEY, pid INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);');
  assert.throws(() => store.transaction(() => {
    store.run('INSERT INTO child(pid) VALUES (?)', 99);
  }), /FOREIGN KEY constraint failed/);
  assert.equal(store.get('SELECT count(*) AS n FROM child').n, 0);
  let caught = Symbol('not-thrown');
  try {
    store.transaction(() => {
      store.run('INSERT INTO child(pid) VALUES (?)', 98);
      throw 'primitive-boom';
    });
  } catch (error) { caught = error; }
  assert.equal(caught, 'primitive-boom');
  assert.equal(store.get('SELECT count(*) AS n FROM child').n, 0);
  store.run('INSERT INTO parent(id) VALUES (?)', 1);
  store.transaction(() => {
    store.run('INSERT INTO child(pid) VALUES (?)', 1);
  });
  assert.equal(store.get('SELECT count(*) AS n FROM child').n, 1);

  // [REGRESSION] a rollback diagnostic must not mask a frozen original error after SQLite auto-rolled back the level.
  store.exec('CREATE TABLE u(id INTEGER PRIMARY KEY); INSERT INTO u VALUES (1);');
  const frozen = Object.freeze(new Error('frozen original'));
  assert.throws(() => store.transaction(() => {
    try { store.run('INSERT OR ROLLBACK INTO u VALUES (1)'); } catch { /* the statement auto-rolled back the whole level */ }
    throw frozen;
  }), (error) => error === frozen, 'the original frozen error object must be rethrown');
  assert.equal(store.get('SELECT count(*) AS n FROM u').n, 1);
  assert.equal(store.transaction(() => 'still-usable'), 'still-usable');
});

test('backupTo copies uncheckpointed WAL content into an independent, integrity-checked snapshot and leaves no temp files', async (t) => {
  const { add, root } = fixture(t);
  const store = add();
  store.exec('CREATE TABLE adv_item(id INTEGER PRIMARY KEY, v TEXT)');
  store.migrate([{ version: 1, name: 'ledger', sql: 'CREATE TABLE adv_mig(x INTEGER)' }]);
  store.get('PRAGMA wal_autocheckpoint = 0');
  for (let i = 1; i <= 150; i += 1) store.run('INSERT INTO adv_item(id, v) VALUES (?, ?)', i, 'row-' + i);
  assert.ok(fs.statSync(store.location + '-wal').size > 0, 'expected the writes to still live in the WAL');
  const destination = path.join(root, 'snapshots', 'deep', 'snap.db');
  assert.equal(await store.backupTo(destination), destination);
  assert.equal(store.isOpen, true);
  assert.deepEqual(fs.readdirSync(path.dirname(destination)), ['snap.db']);
  assert.equal(walkFiles(root).some((file) => file.includes('.engram-backup-')), false);
  const snapshot = new DatabaseSync(destination);
  try {
    assert.equal(snapshot.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(snapshot.prepare('SELECT count(*) AS n FROM adv_item').get().n, 150);
    assert.equal(snapshot.prepare('SELECT v FROM adv_item WHERE id = 150').get().v, 'row-150');
    assert.deepEqual(snapshot.prepare('SELECT version, name FROM schema_migrations').all().map((row) => ({ ...row })),
      [{ version: 1, name: 'ledger' }]);
  } finally {
    snapshot.close();
  }
  store.run('INSERT INTO adv_item(id, v) VALUES (?, ?)', 151, 'after-backup');
  assert.equal(store.get('SELECT count(*) AS n FROM adv_item').n, 151);
  const again = new DatabaseSync(destination);
  try {
    assert.equal(again.prepare('SELECT count(*) AS n FROM adv_item').get().n, 150);
  } finally {
    again.close();
  }
  assert.deepEqual(fs.readdirSync(path.dirname(destination)), ['snap.db']);
  assert.equal(store.get('PRAGMA integrity_check').integrity_check, 'ok');
});

test('backupTo guards targets and in-flight/transaction concurrency with STORE_BUSY, and the guards reset', async (t) => {
  const { add, root } = fixture(t);
  const store = add();
  store.exec('CREATE TABLE adv_item(v TEXT)');
  store.run('INSERT INTO adv_item(v) VALUES (?)', 'x');
  const existing = path.join(root, 'keep.db');
  fs.writeFileSync(existing, 'not a sqlite database');
  await assert.rejects(store.backupTo(existing), withCode('BACKUP_TARGET_EXISTS'));
  assert.equal(fs.readFileSync(existing, 'utf8'), 'not a sqlite database');
  for (const bad of ['', '   ', null, undefined, 42, {}]) {
    await assert.rejects(store.backupTo(bad), withCode('BACKUP_INVALID_DESTINATION'));
  }
  await assert.rejects(store.backupTo(store.location), withCode('BACKUP_INVALID_DESTINATION'));
  await assert.rejects(store.backupTo(path.join(root, '.', 'engram.db')), withCode('BACKUP_INVALID_DESTINATION'));
  await assert.rejects(store.backupTo(root), withCode('BACKUP_TARGET_EXISTS'));
  if (process.platform === 'win32') {
    await assert.rejects(store.backupTo(path.join(root, 'ENGRAM.DB')), (error) => error instanceof StorageError
      && (error.code === 'BACKUP_TARGET_EXISTS' || error.code === 'BACKUP_INVALID_DESTINATION'));
  }
  let inTx;
  assert.throws(() => store.transaction(() => {
    inTx = store.backupTo(path.join(root, 'tx.db'));
    throw new Error('rollback');
  }), /rollback/);
  await assert.rejects(inTx, withCode('STORE_BUSY'));
  let nested;
  store.transaction(() => {
    store.transaction(() => {
      nested = store.backupTo(path.join(root, 'nested.db'));
    });
  });
  await assert.rejects(nested, withCode('STORE_BUSY'));
  assert.equal(fs.existsSync(path.join(root, 'tx.db')), false);
  assert.equal(fs.existsSync(path.join(root, 'nested.db')), false);
  const first = store.backupTo(path.join(root, 'first.db'));
  await assert.rejects(store.backupTo(path.join(root, 'second.db')), withCode('STORE_BUSY'));
  assert.throws(() => store.close(), withCode('STORE_BUSY'));
  assert.equal(store.isOpen, true);
  assert.equal(await first, path.join(root, 'first.db'));
  assert.equal(fs.existsSync(path.join(root, 'second.db')), false);
  assert.equal(store.close(), true);
  assert.equal(store.isOpen, false);
  await assert.rejects(store.backupTo(path.join(root, 'after-close.db')), withCode('STORE_CLOSED'));
  assert.equal(fs.existsSync(path.join(root, 'after-close.db')), false);
});

test('backup failure removes temp siblings and resets the guard so a retry succeeds', async (t) => {
  const { add, root } = fixture(t);
  const store = add();
  store.exec('CREATE TABLE adv_item(v TEXT)');
  store.run('INSERT INTO adv_item(v) VALUES (?)', 'x');
  const blocker = path.join(root, 'blocker');
  fs.writeFileSync(blocker, 'file, not directory');
  await assert.rejects(store.backupTo(path.join(blocker, 'x.db')));
  assert.equal(walkFiles(root).some((file) => file.includes('.engram-backup-')), false);
  const ok = path.join(root, 'ok.db');
  assert.equal(await store.backupTo(ok), ok);
  const failed = path.join(root, 'rename-fails.db');
  const originalRename = fs.renameSync;
  let injected = 0;
  fs.renameSync = function patchedRename(from, to, ...rest) {
    if (String(to).endsWith('rename-fails.db')) {
      injected += 1;
      throw new Error('injected rename failure');
    }
    return originalRename.call(this, from, to, ...rest);
  };
  try {
    await assert.rejects(store.backupTo(failed), /injected rename failure/);
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(injected, 1);
  assert.equal(fs.existsSync(failed), false);
  assert.equal(walkFiles(root).some((file) => file.includes('.engram-backup-')), false);
  assert.equal(await store.backupTo(failed), failed);
  assert.equal(fs.existsSync(failed), true);
});

test('close is refused inside an active transaction without stranding it; clean close drops WAL/SHM and getters are read-only', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-sqlite-adv-'));
  const opened = [];
  t.after(() => {
    for (const store of opened.reverse()) {
      try { store.close(); } catch { /* already closed or test failed mid-close */ }
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  let store = new SqliteStore({ dataRoot: root });
  opened.push(store);
  store.exec('CREATE TABLE adv(v TEXT)');
  store.run('INSERT INTO adv(v) VALUES (?)', 'one');
  assert.throws(() => store.transaction(() => store.close()), withCode('STORE_BUSY'));
  assert.equal(store.isOpen, true);
  store.run('INSERT INTO adv(v) VALUES (?)', 'two');
  const other = new DatabaseSync(store.location);
  try {
    assert.equal(other.prepare('SELECT count(*) AS n FROM adv').get().n, 2);
  } finally {
    other.close();
  }
  const locationDescriptor = Object.getOwnPropertyDescriptor(SqliteStore.prototype, 'location');
  const openDescriptor = Object.getOwnPropertyDescriptor(SqliteStore.prototype, 'isOpen');
  assert.equal(typeof locationDescriptor.get, 'function');
  assert.equal(locationDescriptor.set, undefined);
  assert.equal(typeof openDescriptor.get, 'function');
  assert.equal(openDescriptor.set, undefined);
  assert.equal(Object.hasOwn(store, 'location'), false);
  assert.throws(() => { store.location = 'mutated'; }, TypeError);
  assert.equal(store.location, path.join(root, 'engram.db'));
  assert.equal(store.close(), true);
  assert.equal(store.isOpen, false);
  assert.equal(store.close(), false);
  assert.deepEqual(fs.readdirSync(root), ['engram.db']);
  for (const call of [
    () => store.exec('SELECT 1'),
    () => store.prepare('SELECT 1'),
    () => store.run('SELECT 1'),
    () => store.get('SELECT 1'),
    () => store.all('SELECT 1'),
    () => store.transaction(() => 1),
    () => store.migrate([]),
  ]) {
    assert.throws(call, withCode('STORE_CLOSED'));
  }
  assert.equal(store.close(), false);
  assert.equal(store.location, path.join(root, 'engram.db'));
  store = new SqliteStore({ dataRoot: root });
  opened.push(store);
  assert.equal(store.get('SELECT count(*) AS n FROM adv').n, 2);
  assert.equal(store.get('PRAGMA journal_mode').journal_mode, 'wal');
  assert.equal(store.get('PRAGMA foreign_keys').foreign_keys, 1);
  assert.equal(store.get('PRAGMA synchronous').synchronous, 2);
  assert.equal(store.close(), true);
});

test('foreign keys are enforced at runtime (orphan rejected, cascade applied) and rows are plain copies', (t) => {
  const { add } = fixture(t);
  const store = add();
  store.exec('CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id INTEGER PRIMARY KEY, pid INTEGER NOT NULL REFERENCES p(id) ON DELETE CASCADE);');
  assert.throws(() => store.run('INSERT INTO c(pid) VALUES (?)', 9), /FOREIGN KEY constraint failed/);
  store.run('INSERT INTO p(id) VALUES (?)', 1);
  store.run('INSERT INTO c(id, pid) VALUES (?, ?)', 1, 1);
  const rows = store.all('SELECT * FROM c');
  assert.equal(Object.getPrototypeOf(rows[0]), Object.prototype);
  rows[0].pid = 777;
  assert.equal(store.get('SELECT pid FROM c WHERE id = 1').pid, 1);
  store.run('DELETE FROM p WHERE id = ?', 1);
  assert.equal(store.get('SELECT count(*) AS n FROM c').n, 0);
});

test('sqliteStorePlugin normalizeConfig resolves explicit roots without creating them and closes on apply failure', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-sqlite-adv-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, 'not-created-yet', 'data');
  const normalized = sqliteStorePlugin.normalizeConfig({ dataRoot: target });
  assert.deepEqual(normalized, { dataRoot: path.resolve(target), filename: 'engram.db' });
  assert.equal(fs.existsSync(target), false, 'normalizeConfig must not create directories');
  assert.deepEqual(sqliteStorePlugin.normalizeConfig({ dataRoot: target, filename: 'other.db' }),
    { dataRoot: path.resolve(target), filename: 'other.db' });
  for (const bad of [null, [], 'x', 42]) {
    assert.throws(() => sqliteStorePlugin.normalizeConfig(bad), withCode('STORAGE_INVALID_OPTIONS'));
  }
  let provided;
  const failingCtx = {
    provide(name, value) { provided = value; },
    effect() { throw new Error('effect registration failed'); },
  };
  assert.throws(() => sqliteStorePlugin.apply(failingCtx, { dataRoot: target }), /effect registration failed/);
  assert.ok(provided instanceof SqliteStore);
  assert.equal(provided.isOpen, false, 'a failed apply must close the store it created');
  const ctx = {
    provided: null,
    cleanup: null,
    provide(name, value) { this.provided = value; },
    effect(fn) { this.cleanup = fn(); },
  };
  sqliteStorePlugin.apply(ctx, { dataRoot: target });
  assert.ok(ctx.provided instanceof SqliteStore);
  assert.equal(ctx.provided.isOpen, true);
  assert.equal(typeof ctx.cleanup, 'function');
  ctx.cleanup();
  assert.equal(ctx.provided.isOpen, false);
});
