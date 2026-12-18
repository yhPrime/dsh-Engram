/** Reader thread used by the M0 WAL concurrency probe. Read-only connection, no writes. */
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'

const { dbPath, gate, stop, rowsPerTx } = workerData
const gateView = new Int32Array(gate)
const stopView = new Int32Array(stop)
let db
try {
  db = new DatabaseSync(dbPath, { readOnly: true })
  db.exec('PRAGMA busy_timeout = 5000')
  const meta = db.prepare('SELECT commits, rows FROM _conc_meta WHERE id = 1')
  parentPort.postMessage({ type: 'ready' })
  while (Atomics.load(gateView, 0) === 0) Atomics.wait(gateView, 0, 0, 50)

  let reads = 0
  let errors = 0
  let mismatches = 0
  let busyErrors = 0
  let firstError = null
  let minCommits = Number.POSITIVE_INFINITY
  let maxCommits = -1
  const seen = new Set()
  const startedAt = performance.now()
  while (Atomics.load(stopView, 0) === 0 && errors < 5) {
    try {
      db.exec('BEGIN DEFERRED')
      const row = meta.get()
      db.exec('COMMIT')
      const commits = Number(row.commits)
      const rows = Number(row.rows)
      reads++
      if (rows !== commits * rowsPerTx) mismatches++
      if (commits < minCommits) minCommits = commits
      if (commits > maxCommits) maxCommits = commits
      if (seen.size < 4096) seen.add(commits)
    } catch (error) {
      errors++
      if (firstError === null) firstError = String(error && error.message ? error.message : error)
      if (/locked|busy/i.test(firstError)) busyErrors++
      try { db.exec('ROLLBACK') } catch {}
    }
  }
  parentPort.postMessage({
    type: 'result',
    reads,
    errors,
    mismatches,
    busyErrors,
    firstError,
    elapsedMs: +(performance.now() - startedAt).toFixed(2),
    commitsObserved: {
      min: reads ? minCommits : null,
      max: reads ? maxCommits : null,
      distinct: seen.size,
    },
  })
} catch (error) {
  parentPort.postMessage({ type: 'result', fatal: String(error && error.stack ? error.stack : error) })
} finally {
  try { db?.close() } catch {}
}
