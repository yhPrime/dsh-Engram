// Test-only worker for genuine process-kill rollback/recovery tests.
import { applyM1Rollback, recoverM1Rollback } from '../../persistence/rollback-m1.js'

const [mode, dataDir, exportDir, runId] = process.argv.slice(2)
try {
  if (mode === 'apply') {
    const result = await applyM1Rollback({ dataDir, exportDir, runId: runId || 'crashkid' })
    process.stdout.write('ENGRAM_ROLLBACK_CHILD_DONE ' + JSON.stringify({ rollbackId: result.rollbackId }) + '\n')
  } else if (mode === 'recover') {
    const result = await recoverM1Rollback({ dataDir })
    process.stdout.write('ENGRAM_ROLLBACK_CHILD_DONE ' + JSON.stringify({ recovered: result.recovered.map((item) => ({ rollbackId: item.rollbackId, outcome: item.outcome })) }) + '\n')
  } else {
    throw new Error('unknown child mode: ' + mode)
  }
} catch (error) {
  process.stderr.write('ENGRAM_ROLLBACK_CHILD_ERROR ' + JSON.stringify({ code: error && error.code || null, message: String(error && error.message || error), rollback: error && error.rollback || null }) + '\n')
  process.exitCode = 1
}
