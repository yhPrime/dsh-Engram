/**
 * P5 迁移/演练 CLI（计划书 §7）。
 *
 * 用法：
 *   node tools/gam-migrate.mjs backup --data-dir <dir> [--backup-dir <dir>] --apply
 *   node tools/gam-migrate.mjs verify-backup --backup-dir <dir>
 *   node tools/gam-migrate.mjs restore --backup-dir <dir> --target-dir <dir> --apply
 *   node tools/gam-migrate.mjs backfill --data-dir <dir> [--apply]
 *   node tools/gam-migrate.mjs coverage --data-dir <dir>
 *   node tools/gam-migrate.mjs dual-run --data-dir <dir> [--limit 100]
 *   node tools/gam-migrate.mjs drill --data-dir <dir> [--work-dir <dir>] [--limit 100] --apply
 *
 * 默认 dry-run：backup/restore/backfill/drill 只有显式 --apply 才写盘。
 * drill 永远在副本上操作，不碰 --data-dir 源库。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { resolveEngramDataDir } from '../kernel/settings.js'
import { readStore } from '../kernel/store.js'
import { backfillStore, verifyBackfill } from '../kernel/migrate/backfill.js'
import { createBackup, verifyBackup, restoreBackup, copyDataDir } from '../kernel/migrate/backup.js'
import { makeQueries, runDualRun } from '../kernel/migrate/dual-run.js'
import { importPrimeMemories, scanPrimeMemories, verifyPrimeImport } from '../kernel/migrate/prime-memory.js'

const USAGE = [
  '用法：node tools/gam-migrate.mjs <command> [options]',
  '',
  'commands:',
  '  backup        全量备份库目录（需 --apply）',
  '  verify-backup 复核备份清单哈希',
  '  restore       恢复到空目标目录（需 --apply）',
  '  backfill      老经验回填事件/页/图（默认 dry-run，--apply 写盘）',
  '  coverage      回填覆盖率',
  '  prime-import  元忆（prime-memory）记忆导入 GAM（默认 dry-run，--apply 写盘）',
  '  prime-coverage 元忆导入覆盖率',
  '  dual-run      legacy 与 graph 双跑对比',
  '  drill         备份→副本→回填→双跑→恢复演练（需 --apply，只在副本上跑）',
  '',
  'options:',
  '  --data-dir <dir>    源库目录（默认 ENGRAM_DATA_DIR 或设置里的数据根）',
  '  --backup-dir <dir>  备份目录（默认源库同级 <name>-backup-<stamp>）',
  '  --target-dir <dir>  恢复目标目录（默认备份同级 <name>-restore）',
  '  --source-dir <dir>  元忆源目录（默认 %USERPROFILE%/.dsh/memory）',
  '  --include-disabled  连 *.memory.md.disable（停用/被取代版本）一起导入',
  '  --work-dir <dir>    drill 副本目录（默认源库同级 <name>-drill-<stamp>）',
  '  --limit <n>         双跑查询条数，默认 100',
  '  --git-head <sha>    写入备份清单的 git 版本',
  '  --apply             真正写盘',
].join('\n')

function fail(message, code) {
  const error = new Error(message)
  error.code = code || 'GAM_MIGRATE'
  throw error
}

function parseArgs(argv) {
  const flags = { _: [] }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (!arg.startsWith('--')) { flags._.push(arg); continue }
    const name = arg.slice(2)
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) { flags[name] = true; continue }
    flags[name] = next
    index += 1
  }
  return flags
}

function stamp(date = new Date()) {
  return date.toISOString().replace(/[-:TZ.]/gu, '').slice(0, 14)
}

function numberOption(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback
}

function dataDirOf(flags) {
  const explicit = typeof flags['data-dir'] === 'string' ? flags['data-dir'] : ''
  return explicit !== '' ? path.resolve(explicit) : resolveEngramDataDir({})
}

function sourceDirOf(flags) {
  const explicit = typeof flags['source-dir'] === 'string' ? flags['source-dir'] : ''
  if (explicit !== '') return path.resolve(explicit)
  return path.join(os.homedir(), '.dsh', 'memory')
}

function backupDirOf(flags, dataDir) {
  const explicit = typeof flags['backup-dir'] === 'string' ? flags['backup-dir'] : ''
  if (explicit !== '') return path.resolve(explicit)
  return path.join(path.dirname(dataDir), path.basename(dataDir) + '-backup-' + stamp())
}

function print(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n')
}

function requireApply(flags, command) {
  if (flags.apply === true) return true
  print({ applied: false, command, hint: 'dry-run：确认后加 --apply' })
  return false
}

function main(argv) {
  const flags = parseArgs(argv)
  const command = flags._[0]
  if (command === undefined || command === 'help' || command === '--help') {
    process.stdout.write(USAGE + '\n')
    return 0
  }
  const dataDir = dataDirOf(flags)
  if (command === 'backup') {
    const backupDir = backupDirOf(flags, dataDir)
    if (!requireApply(flags, command)) return 0
    const result = createBackup({ dataDir, backupDir, gitHead: flags['git-head'] })
    print({ command, dataDir, ...result })
    return 0
  }
  if (command === 'verify-backup') {
    const backupDir = typeof flags['backup-dir'] === 'string' ? path.resolve(flags['backup-dir']) : ''
    if (backupDir === '') fail('verify-backup needs --backup-dir', 'GAM_MIGRATE_NO_BACKUP_DIR')
    print({ command, ...verifyBackup({ backupDir }) })
    return 0
  }
  if (command === 'restore') {
    const backupDir = typeof flags['backup-dir'] === 'string' ? path.resolve(flags['backup-dir']) : ''
    const targetDir = typeof flags['target-dir'] === 'string' ? path.resolve(flags['target-dir']) : ''
    if (backupDir === '' || targetDir === '') fail('restore needs --backup-dir and --target-dir', 'GAM_MIGRATE_NO_PATH')
    if (!requireApply(flags, command)) return 0
    print({ command, ...restoreBackup({ backupDir, targetDir }) })
    return 0
  }
  if (command === 'backfill') {
    const store = readStore(dataDir)
    const result = backfillStore({ dataDir, store, apply: flags.apply === true })
    print({ command, dataDir, ...result })
    return 0
  }
  if (command === 'coverage') {
    const store = readStore(dataDir)
    print({ command, dataDir, ...verifyBackfill({ dataDir, store }) })
    return 0
  }
  if (command === 'prime-import') {
    const sourceDir = sourceDirOf(flags)
    const includeDisabled = flags['include-disabled'] === true
    const scan = scanPrimeMemories({ sourceDir, includeDisabled })
    const result = importPrimeMemories({ dataDir, sourceDir, includeDisabled, scan, apply: flags.apply === true })
    print({ command, dataDir, ...result })
    return 0
  }
  if (command === 'prime-coverage') {
    const sourceDir = sourceDirOf(flags)
    print({ command, dataDir, ...verifyPrimeImport({ dataDir, sourceDir, includeDisabled: flags['include-disabled'] === true }) })
    return 0
  }
  if (command === 'dual-run') {
    const limit = numberOption(flags.limit, 100)
    const store = readStore(dataDir)
    const queries = makeQueries({ dataDir, store, limit })
    if (queries.length === 0) fail('no queries: store has no intents', 'GAM_MIGRATE_NO_QUERIES')
    const result = runDualRun({ dataDir, queries, limit: 3 })
    print({ command, dataDir, ...result })
    return 0
  }
  if (command === 'drill') {
    const workDir = typeof flags['work-dir'] === 'string'
      ? path.resolve(flags['work-dir'])
      : path.join(path.dirname(dataDir), path.basename(dataDir) + '-drill-' + stamp())
    const backupDir = backupDirOf(flags, dataDir)
    const restoreDir = typeof flags['target-dir'] === 'string'
      ? path.resolve(flags['target-dir'])
      : path.join(path.dirname(backupDir), path.basename(backupDir) + '-restore')
    if (!requireApply(flags, command)) {
      print({ command, dataDir, workDir, backupDir, restoreDir, hint: 'dry-run：确认后加 --apply；drill 只操作副本' })
      return 0
    }
    if (!fs.existsSync(dataDir)) fail('data-dir does not exist: ' + dataDir, 'GAM_MIGRATE_NO_DATA')
    if (fs.existsSync(workDir)) fail('work-dir already exists: ' + workDir, 'GAM_MIGRATE_WORK_EXISTS')
    const copied = copyDataDir({ from: dataDir, to: workDir })
    const backup = createBackup({ dataDir: workDir, backupDir, gitHead: flags['git-head'] })
    const backupCheck = verifyBackup({ backupDir })
    if (!backupCheck.ok) fail('backup verify failed', 'GAM_MIGRATE_BACKUP_BAD')
    const restored = restoreBackup({ backupDir, targetDir: restoreDir })
    if (!restored.ok) fail('restore failed', 'GAM_MIGRATE_RESTORE_BAD')
    const store = readStore(workDir)
    const backfilled = backfillStore({ dataDir: workDir, store, apply: true })
    const coverage = verifyBackfill({ dataDir: workDir, store: readStore(workDir) })
    const limit = numberOption(flags.limit, 100)
    const queries = makeQueries({ dataDir: workDir, limit })
    const dual = queries.length > 0 ? runDualRun({ dataDir: workDir, queries, limit: 3 }) : null
    print({
      command,
      source: dataDir,
      workDir,
      backupDir,
      restoreDir,
      copied,
      backup,
      backupCheck,
      restored,
      backfilled,
      coverage,
      queries: queries.length,
      dual,
      ok: backupCheck.ok && restored.ok && coverage.coverage === 1 && (dual === null || dual.ok),
    })
    return 0
  }
  fail('unknown command: ' + command, 'GAM_MIGRATE_UNKNOWN_COMMAND')
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  process.stderr.write(JSON.stringify({ ok: false, code: error.code || 'GAM_MIGRATE', message: error.message }, null, 2) + '\n')
  process.exitCode = 1
}