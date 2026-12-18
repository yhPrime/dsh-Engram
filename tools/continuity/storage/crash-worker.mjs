/** Child process for the M0 crash-recovery probe. It commits one transaction, writes
 * a second uncommitted transaction, then kills itself without closing SQLite. */
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const [dbPath, committedRowsArg, uncommittedRowsArg] = process.argv.slice(2)
const committedRows = Number.parseInt(committedRowsArg, 10)
const uncommittedRows = Number.parseInt(uncommittedRowsArg, 10)
const db = new DatabaseSync(dbPath)
try {
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('PRAGMA synchronous = FULL')
  const insert = db.prepare('INSERT INTO _crash_rows(kind, note) VALUES (?, ?)')
  db.exec('BEGIN IMMEDIATE')
  for (let i = 0; i < committedRows; i++) insert.run('committed', 'committed-' + i)
  db.exec('COMMIT')
  fs.writeSync(1, 'COMMITTED ' + committedRows + '\n')

  db.exec('BEGIN IMMEDIATE')
  for (let i = 0; i < uncommittedRows; i++) insert.run('uncommitted', 'uncommitted-' + i)
  fs.writeSync(1, 'UNCOMMITTED_WRITTEN ' + uncommittedRows + '\n')
  // Hard termination while the transaction is open: no ROLLBACK, no db.close(),
  // no checkpoint. The OS releases locks; the next opener must recover the WAL.
  process.kill(process.pid, 'SIGKILL')
} finally {
  // Deliberately not reached on the kill path; keeps syntax/lint tools honest for normal exits.
  try { db.close() } catch {}
}
