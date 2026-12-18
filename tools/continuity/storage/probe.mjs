#!/usr/bin/env node
/**
 * dsh-engram M0 storage feasibility probe (isolated, disposable SQLite files only).
 *
 * Usage:
 *   node tools/continuity/storage/probe.mjs [--skip-benchmark] [--keep-temp]
 *        [--out <evidence.json>] [--tag <runtime-label>]
 *
 * Nothing here reads or writes the real ~/.exp store. All databases live under
 * fs.mkdtemp(os.tmpdir()) and are removed before exit unless --keep-temp is passed.
 * Exits non-zero on the first failed invariant; prints a JSON report on stdout.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { DatabaseSync, backup } from 'node:sqlite'
import { WriteQueue, WriteQueueClosedError } from './write-queue.mjs'
import { runBenchmark } from './benchmark.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const READ_WORKER = path.join(HERE, 'read-worker.mjs')
const CRASH_WORKER = path.join(HERE, 'crash-worker.mjs')

function parseArgs(argv) {
  const parsed = { skipBenchmark: false, keepTemp: false, out: null, tag: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--skip-benchmark') parsed.skipBenchmark = true
    else if (arg === '--keep-temp') parsed.keepTemp = true
    else if (arg === '--out') { parsed.out = argv[++i]; if (!parsed.out) throw new Error('--out needs a path') }
    else if (arg === '--tag') { parsed.tag = argv[++i]; if (!parsed.tag) throw new Error('--tag needs a value') }
    else throw new Error('unknown argument: ' + arg)
  }
  return parsed
}

function assert(condition, message) { if (!condition) throw new Error('ASSERT FAILED: ' + message) }
function round(value, digits = 4) { const m = 10 ** digits; return Math.round(value * m) / m }
function fileBytes(file) { try { return fs.statSync(file).size } catch { return 0 } }
function errorInfo(error) {
  return {
    name: error?.name ?? null, message: error?.message ?? String(error), code: error?.code ?? null,
    errcode: error?.errcode ?? null, errstr: error?.errstr ?? null,
  }
}
function firstPragma(db, sql) { const row = db.prepare(sql).get(); return row ? Object.values(row)[0] : undefined }
function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)) }

// -----------------------------------------------------------------------------
// 1. DatabaseSync / WAL / busy_timeout / transactions / rollback / reopen / FTS5
// -----------------------------------------------------------------------------
function probeCore(workDir) {
  const dbPath = path.join(workDir, 'core.db')
  let db = new DatabaseSync(dbPath)
  try {
    const sqliteVersion = firstPragma(db, 'SELECT sqlite_version() AS v')
    const journalMode = firstPragma(db, 'PRAGMA journal_mode = WAL')
    assert(String(journalMode).toLowerCase() === 'wal', 'journal_mode should be wal, got ' + journalMode)
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec('PRAGMA foreign_keys = ON')
    const busyTimeoutMs = firstPragma(db, 'PRAGMA busy_timeout')
    const synchronous = firstPragma(db, 'PRAGMA synchronous')
    const foreignKeys = firstPragma(db, 'PRAGMA foreign_keys')
    const pageSize = firstPragma(db, 'PRAGMA page_size')
    const walAutoCheckpoint = firstPragma(db, 'PRAGMA wal_autocheckpoint')
    assert(Number(busyTimeoutMs) === 5000, 'busy_timeout should read back 5000')
    const compileOptions = db.prepare('PRAGMA compile_options').all().map((row) => row.compile_options)
    const fts5Compiled = compileOptions.includes('ENABLE_FTS5')
    assert(fts5Compiled, 'ENABLE_FTS5 missing from PRAGMA compile_options')

    // ---- Transactions and rollback ----
    db.exec('CREATE TABLE tx_items(id INTEGER PRIMARY KEY, value TEXT NOT NULL)')
    const insertItem = db.prepare('INSERT INTO tx_items(id, value) VALUES (?, ?)')
    const updateItem = db.prepare('UPDATE tx_items SET value = ? WHERE id = ?')
    insertItem.run(1, 'base')
    db.exec('BEGIN IMMEDIATE')
    insertItem.run(2, 'rolled-back')
    updateItem.run('changed-in-tx', 1)
    const insideTx = db.prepare('SELECT id, value FROM tx_items ORDER BY id').all().map((r) => ({ ...r }))
    db.exec('ROLLBACK')
    const afterRollback = db.prepare('SELECT id, value FROM tx_items ORDER BY id').all().map((r) => ({ ...r }))
    assert(insideTx.length === 2 && insideTx[0].value === 'changed-in-tx', 'uncommitted changes should be visible inside the transaction')
    assert(afterRollback.length === 1 && afterRollback[0].value === 'base', 'ROLLBACK should restore both insert and update')

    db.exec('BEGIN IMMEDIATE')
    insertItem.run(2, 'pending-error')
    let constraintError = null
    try { insertItem.run(1, 'duplicate-key') } catch (error) { constraintError = errorInfo(error) }
    let rolledBackTransactionAfterError = false
    try { db.exec('ROLLBACK'); rolledBackTransactionAfterError = true } catch {}
    const afterErrorRollback = db.prepare('SELECT count(*) AS c FROM tx_items').get().c
    assert(constraintError && /constraint|unique/i.test(String(constraintError.message)), 'duplicate key should raise a constraint error')
    assert(rolledBackTransactionAfterError && Number(afterErrorRollback) === 1, 'explicit ROLLBACK after error should remove pending insert')

    insertItem.run(3, 'persisted')
    const walBytesAfterCommit = fileBytes(dbPath + '-wal')
    assert(walBytesAfterCommit > 0, 'WAL file should contain committed pages before checkpoint')
    const checkpointBeforeClose = { ...db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() }
    // Reopen after clean close: committed row persists, unlike rolled-back rows.
    db.close()
    db = null
    db = new DatabaseSync(dbPath)
    db.exec('PRAGMA busy_timeout = 5000')
    const afterReopen = db.prepare('SELECT id, value FROM tx_items ORDER BY id').all().map((r) => ({ ...r }))
    const integrityCheck = db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check)
    assert(integrityCheck.length === 1 && integrityCheck[0] === 'ok', 'integrity_check after reopen should be ok')
    assert(afterReopen.length === 2 && afterReopen[0].id === 1 && afterReopen[1].id === 3, 'only committed rows should survive reopen')

    // ---- FTS5: real virtual table, MATCH, bm25, snippet, tokenizer comparison ----
    db.exec('CREATE TABLE docs(id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL)')
    db.exec("CREATE VIRTUAL TABLE docs_fts USING fts5(title, body, tokenize='unicode61 remove_diacritics 2')")
    const insertDoc = db.prepare('INSERT INTO docs(id, title, body) VALUES (?, ?, ?)')
    const insertFts = db.prepare('INSERT INTO docs_fts(rowid, title, body) VALUES (?, ?, ?)')
    const sampleDocs = [
      [1, 'SQLite WAL concurrency', 'single writer multiple readers with WAL mode and checkpointing'],
      [2, '长期记忆 自主 检索', '忆痕 迁移 SQLite FTS5 中文 分词 测试'],
      [3, 'Café normalizer', 'unicode61 removes diacritics café cafe'],
    ]
    db.exec('BEGIN IMMEDIATE')
    for (const [id, title, body] of sampleDocs) { insertDoc.run(id, title, body); insertFts.run(id, title, body) }
    db.exec('COMMIT')
    const walMatch = db.prepare("SELECT rowid, title, bm25(docs_fts) AS rank FROM docs_fts WHERE docs_fts MATCH ? ORDER BY rank").all('wal AND readers')
    const chineseSpaced = db.prepare('SELECT rowid FROM docs_fts WHERE docs_fts MATCH ?').all('长期记忆')
    const diacritic = db.prepare('SELECT rowid FROM docs_fts WHERE docs_fts MATCH ?').all('cafe')
    const snippet = db.prepare("SELECT snippet(docs_fts, 1, '[', ']', '...', 8) AS s FROM docs_fts WHERE docs_fts MATCH ?").get('checkpointing')
    assert(walMatch.length === 1 && walMatch[0].rowid === 1, 'FTS5 MATCH wal AND readers should find doc 1')
    assert(chineseSpaced.length === 1 && chineseSpaced[0].rowid === 2, 'unicode61 should match space-separated Chinese tokens')
    assert(diacritic.length >= 1, 'remove_diacritics should match cafe against Café')
    assert(snippet && snippet.s.includes('[checkpointing]'), 'FTS5 snippet should mark the matched token')

    // Real Chinese prose is usually not space-segmented: show the tokenizer caveat.
    const prose = '忆痕记忆自主迁移需要中文分词'
    db.exec('CREATE VIRTUAL TABLE fts_unsegmented USING fts5(body, tokenize=\'unicode61\')')
    db.exec('CREATE VIRTUAL TABLE fts_trigram USING fts5(body, tokenize=\'trigram\')')
    db.prepare('INSERT INTO fts_unsegmented(body) VALUES (?)').run(prose)
    db.prepare('INSERT INTO fts_trigram(body) VALUES (?)').run(prose)
    const unsegmentedQuery = '自主迁移'
    const unsegmentedUnicode61 = db.prepare('SELECT count(*) AS c FROM fts_unsegmented WHERE fts_unsegmented MATCH ?').get(unsegmentedQuery).c
    const unsegmentedTrigram = db.prepare('SELECT count(*) AS c FROM fts_trigram WHERE fts_trigram MATCH ?').get(unsegmentedQuery).c
    assert(Number(unsegmentedUnicode61) === 0 && Number(unsegmentedTrigram) === 1, 'tokenizer comparison should show unicode61=0, trigram=1 for unsegmented Chinese substring')
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()

    return {
      runtime: { node: process.version, sqlite: sqliteVersion, v8: process.versions.v8, modules: process.versions.modules },
      databaseSync: { importWithoutFlag: true, locationSupported: typeof db.location === 'function' },
      pragmas: { journalMode, busyTimeoutMs: Number(busyTimeoutMs), synchronous: Number(synchronous), foreignKeys: Number(foreignKeys), pageSize: Number(pageSize), walAutoCheckpointDefault: Number(walAutoCheckpoint) },
      wal: { bytesAfterCommit: walBytesAfterCommit, checkpointBeforeClose },
      compileOptions: { count: compileOptions.length, fts5: fts5Compiled, selected: compileOptions.filter((o) => /FTS5|FTS3|THREADSAFE|WAL|DEFAULT_SYNCHRONOUS|DBSTAT|RTREE|SESSION|MATH_FUNCTIONS|TRIGRAM/.test(o)) },
      transaction: { insideTx, afterRollback, constraintError, rolledBackTransactionAfterError, afterErrorRollback: Number(afterErrorRollback) },
      reopen: { rows: afterReopen, integrityCheck },
      fts5: {
        enabled: fts5Compiled, matchWalRows: walMatch.length, bm25FirstRowId: walMatch[0].rowid, bm25Rank: walMatch[0].rank,
        spacedChineseRows: chineseSpaced.length, diacriticRows: diacritic.length, snippet: snippet.s,
        tokenizerProbe: { prose, query: unsegmentedQuery, unicode61Matches: Number(unsegmentedUnicode61), trigramMatches: Number(unsegmentedTrigram) },
      },
    }
  } finally {
    if (db) { try { db.close() } catch {} }
  }
}

// -----------------------------------------------------------------------------
// 2. Snapshot backups: VACUUM INTO + backup() API, then actual file restore
// -----------------------------------------------------------------------------
async function probeBackupRestore(workDir) {
  const dbPath = path.join(workDir, 'backup.db')
  const vacuumPath = path.join(workDir, 'backup-vacuum.db')
  const apiPath = path.join(workDir, 'backup-api.db')
  let db = new DatabaseSync(dbPath)
  try {
    db.prepare('PRAGMA journal_mode = WAL').get()
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec('CREATE TABLE items(id INTEGER PRIMARY KEY, payload TEXT NOT NULL, tag TEXT)')
    const insert = db.prepare('INSERT INTO items(id, payload, tag) VALUES (?, ?, ?)')
    db.exec('BEGIN IMMEDIATE')
    for (let i = 1; i <= 200; i++) insert.run(i, 'payload-' + i + '-' + 'x'.repeat(60), i % 2 ? 'odd' : 'even')
    db.exec('COMMIT')
    const walBytesBeforeBackup = fileBytes(dbPath + '-wal')
    assert(walBytesBeforeBackup > 0, 'expected uncheckpointed WAL pages before taking backups')

    db.prepare('VACUUM INTO ?').run(vacuumPath)
    assert(fs.existsSync(vacuumPath), 'VACUUM INTO target should exist')
    const vacuumDb = new DatabaseSync(vacuumPath, { readOnly: true })
    let vacuumInfo
    try {
      vacuumInfo = {
        integrity: vacuumDb.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check),
        rows: vacuumDb.prepare('SELECT count(*) AS c FROM items').get().c,
        journalMode: firstPragma(vacuumDb, 'PRAGMA journal_mode'),
        sample: { ...vacuumDb.prepare('SELECT id, tag FROM items WHERE id = ?').get(200) },
      }
    } finally { vacuumDb.close() }
    assert(vacuumInfo.rows === 200 && vacuumInfo.integrity[0] === 'ok', 'VACUUM INTO copy should contain all 200 rows and pass integrity_check')

    const backupPages = await backup(db, apiPath)
    const apiDb = new DatabaseSync(apiPath, { readOnly: true })
    let apiInfo
    try {
      apiInfo = {
        integrity: apiDb.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check),
        rows: apiDb.prepare('SELECT count(*) AS c FROM items').get().c,
        sample: { ...apiDb.prepare('SELECT id, tag FROM items WHERE id = ?').get(200) },
      }
    } finally { apiDb.close() }
    assert(apiInfo.rows === 200 && apiInfo.integrity[0] === 'ok', 'backup() copy should contain all 200 rows and pass integrity_check')

    db.close(); db = null
    // Restore the VACUUM INTO snapshot over the primary path, clearing stale WAL/SHM.
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(dbPath + suffix, { force: true })
    fs.copyFileSync(vacuumPath, dbPath)
    for (const suffix of ['-wal', '-shm']) fs.rmSync(dbPath + suffix, { force: true })
    db = new DatabaseSync(dbPath)
    const restored = {
      rows: db.prepare('SELECT count(*) AS c FROM items').get().c,
      integrity: db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check),
      journalMode: firstPragma(db, 'PRAGMA journal_mode'),
      sumId: db.prepare('SELECT sum(id) AS s FROM items').get().s,
    }
    assert(restored.rows === 200 && restored.integrity[0] === 'ok', 'restored database should contain 200 rows and pass integrity_check')
    return {
      sourceRows: 200, walBytesBeforeBackup,
      vacuumInto: { bytes: fileBytes(vacuumPath), ...vacuumInfo },
      backupApi: { copiedPages: backupPages, bytes: fileBytes(apiPath), ...apiInfo },
      restoreFromVacuumSnapshot: { fileBytesAfterRestore: fileBytes(dbPath), ...restored },
    }
  } finally {
    if (db) { try { db.close() } catch {} }
  }
}

// -----------------------------------------------------------------------------
// 3. Simulated crash: child commits, writes uncommitted rows, SIGKILL without close
// -----------------------------------------------------------------------------
function probeCrash(workDir) {
  const dbPath = path.join(workDir, 'crash.db')
  const committedExpected = 40; const uncommittedAttempted = 25
  let db = new DatabaseSync(dbPath)
  try {
    db.prepare('PRAGMA journal_mode = WAL').get()
    db.exec('PRAGMA synchronous = FULL')
    db.exec('CREATE TABLE _crash_rows(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, note TEXT NOT NULL)')
  } finally { db.close() }
  const child = spawnSync(process.execPath, [CRASH_WORKER, dbPath, String(committedExpected), String(uncommittedAttempted)], { encoding: 'utf8', timeout: 30000 })
  assert(!child.error, 'crash worker spawn error: ' + (child.error && child.error.message))
  assert(child.stdout.includes('COMMITTED ' + committedExpected), 'child should report committed tx: ' + child.stdout + ' ' + child.stderr)
  assert(child.stdout.includes('UNCOMMITTED_WRITTEN ' + uncommittedAttempted), 'child should report uncommitted writes before kill')
  assert(child.status !== 0 || child.signal !== null, 'child should be killed, not exit cleanly; status=' + child.status + ' signal=' + child.signal)
  const walBytesAfterCrash = fileBytes(dbPath + '-wal')
  assert(walBytesAfterCrash > 0, 'killed process should leave a non-empty WAL/frame file behind')
  db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const integrityCheck = db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check)
    const quickCheck = db.prepare('PRAGMA quick_check').all().map((r) => r.quick_check)
    const foreignKeyCheck = db.prepare('PRAGMA foreign_key_check').all()
    const grouped = Object.fromEntries(db.prepare('SELECT kind, count(*) AS c FROM _crash_rows GROUP BY kind').all().map((r) => [r.kind, Number(r.c)]))
    const total = Number(db.prepare('SELECT count(*) AS c FROM _crash_rows').get().c)
    assert(integrityCheck.length === 1 && integrityCheck[0] === 'ok', 'integrity_check after crash should be ok')
    assert(quickCheck.length === 1 && quickCheck[0] === 'ok', 'quick_check after crash should be ok')
    assert(foreignKeyCheck.length === 0, 'foreign_key_check after crash should be empty')
    assert(Number(grouped.committed) === committedExpected, 'all committed rows should survive; got ' + JSON.stringify(grouped))
    assert(Number(grouped.uncommitted || 0) === 0 && total === committedExpected, 'uncommitted rows must be absent after recovery; got ' + JSON.stringify(grouped))
    const walBytesAfterReopen = fileBytes(dbPath + '-wal')
    const checkpointAfterRecovery = { ...db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() }
    return {
      child: { status: child.status, signal: child.signal, stdout: child.stdout.trim().split(/\r?\n/), stderr: child.stderr.trim(), killedBySelf: true },
      crashMode: 'process.kill(self, SIGKILL) with open uncommitted transaction; no close, no rollback, no checkpoint (not a power-loss/fsync fault injection)',
      committedExpected, uncommittedAttempted,
      walBytesAfterCrash, walBytesAfterReopen,
      reopened: { integrityCheck, quickCheck, foreignKeyCheckRows: foreignKeyCheck.length, rowsByKind: grouped, totalRows: Number(total), checkpointAfterRecovery },
    }
  } finally {
    if (db) { try { db.close() } catch {} }
  }
}

// -----------------------------------------------------------------------------
// 4. Two writers, busy_timeout: second writer actually blocks then throws BUSY
// -----------------------------------------------------------------------------
function probeBusyTimeout(workDir) {
  const dbPath = path.join(workDir, 'lock.db')
  let a; let b
  try {
    a = new DatabaseSync(dbPath)
    a.prepare('PRAGMA journal_mode = WAL').get()
    a.exec('PRAGMA busy_timeout = 250')
    a.exec('CREATE TABLE _lock_rows(id INTEGER PRIMARY KEY, note TEXT)')
    b = new DatabaseSync(dbPath)
    b.exec('PRAGMA busy_timeout = 250')
    a.exec('BEGIN IMMEDIATE')
    a.prepare('INSERT INTO _lock_rows(id, note) VALUES (?, ?)').run(1, 'a')
    let busyError = null; let attempts = 0; let elapsedMs = 0
    const started = performance.now()
    try { b.exec('BEGIN IMMEDIATE'); attempts++ } catch (error) { busyError = errorInfo(error) }
    elapsedMs = performance.now() - started
    assert(busyError && /locked|busy/i.test(busyError.message), 'second writer should get a BUSY/locked error: ' + JSON.stringify(busyError))
    assert(elapsedMs >= 100, 'busy_timeout=250 should wait before failing, elapsed=' + elapsedMs)
    a.exec('ROLLBACK')
    b.exec('BEGIN IMMEDIATE')
    b.prepare('INSERT INTO _lock_rows(id, note) VALUES (?, ?)').run(2, 'b-after-release')
    b.exec('COMMIT')
    const rows = b.prepare('SELECT id, note FROM _lock_rows ORDER BY id').all().map((r) => ({ ...r }))
    assert(rows.length === 1 && rows[0].id === 2, 'writer B should succeed after writer A releases its lock')
    return { configuredBusyTimeoutMs: 250, blockedError: busyError, blockedElapsedMs: round(elapsedMs), retryAfterRelease: { succeeded: true, rows } }
  } finally {
    for (const db of [a, b]) { if (db) { try { db.close() } catch {} } }
  }
}

// -----------------------------------------------------------------------------
// 5. Async WriteQueue prototype: FIFO under varied delays, rejection isolation, close
// -----------------------------------------------------------------------------
async function probeWriteQueue(workDir) {
  const dbPath = path.join(workDir, 'queue.db')
  const db = new DatabaseSync(dbPath)
  try {
    db.prepare('PRAGMA journal_mode = WAL').get()
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec('CREATE TABLE queue_items(seq INTEGER PRIMARY KEY, value TEXT NOT NULL)')
    const insert = db.prepare('INSERT INTO queue_items(seq, value) VALUES (?, ?)')
    const queue = new WriteQueue()
    const order = []
    const tasks = [
      { seq: 1, delayMs: 25, fail: false }, { seq: 2, delayMs: 1, fail: false },
      { seq: 3, delayMs: 5, fail: false }, { seq: 4, delayMs: 0, fail: true },
      { seq: 5, delayMs: 15, fail: false }, { seq: 6, delayMs: 0, fail: false },
      { seq: 7, delayMs: 2, fail: false }, { seq: 8, delayMs: 10, fail: false },
    ]
    const settled = tasks.map((task) => {
      const promise = queue.enqueue(async () => {
        await delay(task.delayMs)
        order.push(task.seq)
        db.exec('BEGIN IMMEDIATE')
        try {
          insert.run(task.seq, 'value-' + task.seq)
          if (task.fail) throw new Error('planned queue task failure')
          db.exec('COMMIT')
        } catch (error) {
          try { db.exec('ROLLBACK') } catch {}
          throw error
        }
      })
      // Attach handlers immediately so the intentional rejection is never unhandled.
      return promise.then(
        (value) => ({ status: 'fulfilled', value }),
        (error) => ({ status: 'rejected', error: errorInfo(error) }),
      )
    })
    const pendingAfterBurst = queue.pending
    const maxPending = queue.maxPending
    const closing = queue.close()
    let lateEnqueueError = null
    try { await queue.enqueue(async () => 'should-not-run') } catch (error) { lateEnqueueError = { name: error.name, isClosedError: error instanceof WriteQueueClosedError, message: error.message } }
    await closing
    const results = await Promise.all(settled)
    await queue.drain()
    const rows = db.prepare('SELECT seq, value FROM queue_items ORDER BY seq').all().map((r) => ({ ...r }))
    assert(order.join(',') === '1,2,3,4,5,6,7,8', 'tasks should start in FIFO order despite varied delays; got ' + order.join(','))
    assert(results.filter((r) => r.status === 'rejected').length === 1 && results[3].status === 'rejected', 'only the planned task 4 should reject')
    assert(rows.map((r) => r.seq).join(',') === '1,2,3,5,6,7,8', 'rolled-back task 4 must not persist; later tasks must persist')
    assert(pendingAfterBurst === tasks.length && maxPending === tasks.length, 'pending should track the burst before tasks start')
    assert(queue.pending === 0, 'pending should return to zero after close/drain')
    assert(lateEnqueueError && lateEnqueueError.isClosedError, 'enqueue after close should reject with WriteQueueClosedError')
    return {
      enqueued: tasks.length, pendingAfterBurst, maxPending, pendingAfterDrain: queue.pending,
      startOrder: order, settled: results.map((r) => r.status === 'fulfilled' ? { status: r.status } : { status: r.status, error: r.error }),
      rows, lateEnqueueError, closingRejectedNewWork: true,
    }
  } finally { db.close() }
}

// -----------------------------------------------------------------------------
// 6. Four reader threads + one writer (queued): WAL snapshot consistency at speed
// -----------------------------------------------------------------------------
async function probeConcurrentReaders(workDir) {
  const dbPath = path.join(workDir, 'concurrent.db')
  const db = new DatabaseSync(dbPath)
  const workers = []; const exitPromises = []
  try {
    db.prepare('PRAGMA journal_mode = WAL').get()
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec('CREATE TABLE _conc_rows(seq INTEGER PRIMARY KEY, payload TEXT NOT NULL)')
    db.exec('CREATE TABLE _conc_meta(id INTEGER PRIMARY KEY, commits INTEGER NOT NULL, rows INTEGER NOT NULL)')
    db.prepare('INSERT INTO _conc_meta(id, commits, rows) VALUES (1, 0, 0)').run()
    const readerCount = 4; const transactions = 120; const rowsPerTx = 8
    const gateBuffer = new SharedArrayBuffer(4); const stopBuffer = new SharedArrayBuffer(4)
    const gate = new Int32Array(gateBuffer); const stop = new Int32Array(stopBuffer)
    let readyCount = 0; let resolveReady; const allReady = new Promise((resolve) => { resolveReady = resolve })
    const done = []
    for (let i = 0; i < readerCount; i++) {
      const worker = new Worker(READ_WORKER, { workerData: { dbPath, gate: gateBuffer, stop: stopBuffer, rowsPerTx } })
      workers.push(worker)
      exitPromises.push(new Promise((resolve) => worker.once('exit', (code) => resolve(code))))
      done.push(new Promise((resolve, reject) => {
        let settled = false
        const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value) }
        const timer = setTimeout(() => finish(reject, new Error('reader worker timeout')), 20000)
        worker.on('message', (message) => {
          if (message.type === 'ready') { readyCount++; if (readyCount === readerCount) resolveReady() }
          else if (message.type === 'result') finish(resolve, message)
        })
        worker.on('error', (error) => finish(reject, error))
        worker.on('exit', (code) => { if (code !== 0) finish(reject, new Error('reader worker exited early with code ' + code)) })
      }))
    }

    const queue = new WriteQueue()
    const insertRow = db.prepare('INSERT INTO _conc_rows(seq, payload) VALUES (?, ?)')
    const updateMeta = db.prepare('UPDATE _conc_meta SET commits = commits + 1, rows = rows + ? WHERE id = 1')
    const pending = []
    let readerResults = []; let writerError = null; let writerElapsedMs = 0
    try {
      await allReady
      const writerStart = performance.now()
      Atomics.store(gate, 0, 1); Atomics.notify(gate, 0)
      try {
        for (let tx = 0; tx < transactions; tx++) {
          pending.push(queue.enqueue(async () => {
            // Yield periodically so reader threads definitely run between commits.
            if (tx % 2 === 0) await delay(2)
            db.exec('BEGIN IMMEDIATE')
            try {
              for (let row = 0; row < rowsPerTx; row++) insertRow.run(tx * rowsPerTx + row + 1, 'tx-' + tx + '-row-' + row)
              updateMeta.run(rowsPerTx)
              db.exec('COMMIT')
            } catch (error) { try { db.exec('ROLLBACK') } catch {} throw error }
          }))
        }
        await Promise.all(pending)
      } catch (error) { writerError = errorInfo(error) } finally {
        Atomics.store(stop, 0, 1); Atomics.notify(stop, 0)
        writerElapsedMs = performance.now() - writerStart
      }
      readerResults = await Promise.all(done)
      await Promise.all(exitPromises)
    } finally {
      Atomics.store(stop, 0, 1); Atomics.notify(stop, 0)
      Atomics.store(gate, 0, 1); Atomics.notify(gate, 0)
      for (const worker of workers) { try { await worker.terminate() } catch {} }
    }
    if (writerError) throw new Error('writer queue failed: ' + JSON.stringify(writerError))
    assert(readerResults.length === readerCount && readerResults.every((r) => !r.fatal), 'all reader workers should return results')
    const failures = readerResults.filter((r) => r.errors !== 0 || r.mismatches !== 0 || r.reads === 0)
    assert(failures.length === 0, 'readers should have zero errors/mismatches and positive reads: ' + JSON.stringify(failures))
    const meta = db.prepare('SELECT commits, rows FROM _conc_meta WHERE id = 1').get()
    assert(Number(meta.commits) === transactions && Number(meta.rows) === transactions * rowsPerTx, 'writer should commit all transactions')
    assert(queue.pending === 0, 'writer queue should be drained')
    const observedMin = Math.min(...readerResults.map((r) => r.commitsObserved.min ?? Infinity))
    const observedMax = Math.max(...readerResults.map((r) => r.commitsObserved.max ?? -1))
    // Readers sample continuously: each spans the start and end, and a large distinct
    // count is evidence that they observed many genuine mid-write commit states.
    const sawIntermediate = readerResults.some((r) => r.commitsObserved.distinct >= 3 && r.commitsObserved.max > 0 && r.commitsObserved.max <= transactions)
    assert(sawIntermediate, 'at least one reader should observe a mid-write commit count: ' + JSON.stringify(readerResults))
    return {
      readerThreads: readerCount, writerThreads: 1, transactions, rowsPerTx, finalCommits: Number(meta.commits), finalRows: Number(meta.rows),
      writerQueueMaxPending: queue.maxPending, writerElapsedMs: round(writerElapsedMs),
      totalReads: readerResults.reduce((sum, r) => sum + r.reads, 0),
      aggregateCommitsObserved: { min: Number.isFinite(observedMin) ? observedMin : null, max: observedMax, sawIntermediate },
      walBytesAtEnd: fileBytes(dbPath + '-wal'),
      readers: readerResults.map((r) => ({ reads: r.reads, errors: r.errors, mismatches: r.mismatches, busyErrors: r.busyErrors, firstError: r.firstError, elapsedMs: r.elapsedMs, commitsObserved: r.commitsObserved })),
    }
  } finally {
    for (const worker of workers) { try { await worker.terminate() } catch {} }
    try { db.close() } catch {}
  }
}

function buildReport({ tag, checks }) {
  const cpu = os.cpus()[0] ?? {}
  const failed = []
  const ok = (name, cond, detail) => { if (!cond) failed.push(detail) }
  ok('core', checks.core?.fts5?.enabled === true && checks.core?.reopen?.integrityCheck?.[0] === 'ok', 'core check incomplete')
  ok('backup', checks.backupRestore?.restoreFromVacuumSnapshot?.rows === 200, 'backup check incomplete')
  ok('crash', checks.crash?.reopened?.rowsByKind?.committed === 40 && checks.crash?.reopened?.rowsByKind?.uncommitted === undefined, 'crash check incomplete')
  ok('busyTimeout', checks.busyTimeout?.retryAfterRelease?.succeeded === true, 'busy timeout check incomplete')
  ok('queue', checks.writeQueue?.rows?.length === 7, 'queue check incomplete')
  ok('concurrency', checks.concurrentReaders?.finalRows === 120 * 8 && (checks.concurrentReaders?.totalReads ?? 0) > 0, 'concurrency check incomplete')
  return {
    schema: 'dsh-engram.m0.sqlite-probe.v1',
    tag: tag ?? null,
    generatedAt: new Date().toISOString(),
    runtime: {
      executable: process.execPath, nodeVersion: process.version, nodeVersions: process.versions,
      platform: process.platform, arch: process.arch, osRelease: os.release(),
      cpuCount: os.cpus().length, cpuModel: cpu.model ?? null,
      totalMemoryMB: Math.round(os.totalmem() / 1048576),
    },
    isolation: { tempRootKind: 'fs.mkdtemp(path.join(os.tmpdir(), "dsh-engram-m0-storage-"))', realStoreAccessed: false, cleanupByDefault: true },
    checks,
    failedChecks: failed,
  }
}

async function main() {
  let options
  try { options = parseArgs(process.argv.slice(2)) } catch (error) { process.stderr.write(String(error.message) + '\n'); process.exitCode = 2; return }
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m0-storage-'))
  const checks = {}
  let report; let failure = null
  try {
    process.stderr.write('[probe] runtime ' + process.version + ' / sqlite ' + (process.versions.sqlite ?? 'n/a') + '\n')
    checks.core = probeCore(workDir); process.stderr.write('[probe] core/transaction/FTS5 ok\n')
    checks.backupRestore = await probeBackupRestore(workDir); process.stderr.write('[probe] backup/VACUUM INTO/restore ok\n')
    checks.crash = probeCrash(workDir); process.stderr.write('[probe] SIGKILL crash recovery ok\n')
    checks.busyTimeout = probeBusyTimeout(workDir); process.stderr.write('[probe] busy_timeout contention ok\n')
    checks.writeQueue = await probeWriteQueue(workDir); process.stderr.write('[probe] WriteQueue prototype ok\n')
    checks.concurrentReaders = await probeConcurrentReaders(workDir); process.stderr.write('[probe] concurrent readers + single writer ok\n')
    if (!options.skipBenchmark) {
      checks.benchmark = runBenchmark({
        workDir,
        onScale: (result) => process.stderr.write('[probe] benchmark ' + result.scale + 'x done: rows=' + result.input.nodes + ' nodes/' + result.input.edges + ' edges load=' + result.bulkLoad.ms + 'ms total=' + result.stageMs.total + 'ms\n'),
        onProgress: (p) => process.stderr.write('[probe] benchmark ' + p.scale + 'x ' + p.stage + ' ' + p.ms + 'ms\n'),
      })
    }
    report = buildReport({ tag: options.tag, checks })
    if (report.failedChecks.length) throw new Error('checks failed: ' + report.failedChecks.join('; '))
  } catch (error) {
    failure = errorInfo(error)
    failure.stack = error && error.stack ? error.stack : null
    report = { schema: 'dsh-engram.m0.sqlite-probe.v1', tag: options.tag ?? null, generatedAt: new Date().toISOString(), runtime: { executable: process.execPath, nodeVersion: process.version, nodeVersions: process.versions }, checks, failure }
    process.exitCode = 1
  } finally {
    if (options.keepTemp) { report.tempKept = workDir } else {
      try { fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3 }) } catch (error) { report.cleanupWarning = errorInfo(error); if (!process.exitCode) process.exitCode = 1 }
    }
  }
  const text = JSON.stringify(report, null, 2) + '\n'
  if (options.out) {
    const outPath = path.resolve(options.out)
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    fs.writeFileSync(outPath, text)
  }
  process.stdout.write(text)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { process.stderr.write((error && error.stack ? error.stack : String(error)) + '\n'); process.exitCode = 1 })
}
