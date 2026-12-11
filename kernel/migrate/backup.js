/**
 * P5 备份与回滚演练（计划书 §7）：库目录全量复制 + 逐文件 sha256 清单 + 恢复到目标目录。
 *
 * 约定：restore 只写 targetDir，绝不原地覆盖；生产切主前只能在副本上演练。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const BACKUP_MANIFEST = 'backup-manifest.json'

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function isLockPath(rel) {
  return rel.split(/[\\/]/u).some((part) => part.endsWith('.lock') || part === '.tmp')
}

function walk(root, rel, out, skipAbs) {
  const dir = path.join(root, rel)
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const entry of entries) {
    const childRel = rel === '' ? entry.name : rel + '/' + entry.name
    const abs = path.join(root, childRel)
    if (skipAbs !== null && (abs === skipAbs || abs.startsWith(skipAbs + path.sep))) continue
    if (isLockPath(childRel)) continue
    if (entry.isDirectory()) walk(root, childRel, out, skipAbs)
    else if (entry.isFile()) out.push(childRel)
  }
}

function listFiles(root, skipAbs) {
  const out = []
  walk(root, '', out, skipAbs)
  out.sort()
  return out
}

function hashTree(root, skipAbs) {
  const files = []
  let bytes = 0
  for (const rel of listFiles(root, skipAbs)) {
    const abs = path.join(root, rel)
    const size = fs.statSync(abs).size
    files.push({ path: rel, bytes: size, sha256: sha256File(abs) })
    bytes += size
  }
  return { files, bytes }
}

function ensureEmptyTarget(target) {
  if (!fs.existsSync(target)) return
  const entries = fs.readdirSync(target)
  if (entries.length > 0) {
    const error = new Error('target directory is not empty: ' + target)
    error.code = 'BACKUP_TARGET_NOT_EMPTY'
    throw error
  }
}

function copyFiles(fromRoot, toRoot, files) {
  fs.mkdirSync(toRoot, { recursive: true })
  for (const item of files) {
    const from = path.join(fromRoot, item.path)
    const to = path.join(toRoot, item.path)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(from, to)
  }
}

/** 备份一个库目录；backupDir 会写入清单与全部文件。 */
export function createBackup(options = {}) {
  const dataDir = path.resolve(String(options.dataDir || ''))
  const backupDir = path.resolve(String(options.backupDir || ''))
  if (dataDir === path.resolve('') || backupDir === path.resolve('')) {
    const error = new Error('createBackup needs dataDir and backupDir')
    error.code = 'BACKUP_NO_PATH'
    throw error
  }
  ensureEmptyTarget(backupDir)
  fs.mkdirSync(backupDir, { recursive: true })
  const tree = hashTree(dataDir, backupDir)
  copyFiles(dataDir, backupDir, tree.files)
  const manifest = {
    version: 1,
    createdAt: new Date(typeof options.now === 'function' ? options.now() : Date.now()).toISOString(),
    source: dataDir,
    gitHead: options.gitHead ? String(options.gitHead) : null,
    count: tree.files.length,
    bytes: tree.bytes,
    files: tree.files,
  }
  fs.writeFileSync(path.join(backupDir, BACKUP_MANIFEST), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  return { ok: true, backupDir, manifestPath: path.join(backupDir, BACKUP_MANIFEST), count: tree.files.length, bytes: tree.bytes }
}

/** 复核备份清单：文件缺失、大小或哈希不符都算失败。 */
export function verifyBackup(options = {}) {
  const backupDir = path.resolve(String(options.backupDir || ''))
  const manifestPath = path.join(backupDir, BACKUP_MANIFEST)
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const missing = []
  const mismatch = []
  let bytes = 0
  for (const item of manifest.files) {
    const abs = path.join(backupDir, item.path)
    if (!fs.existsSync(abs)) { missing.push(item.path); continue }
    const size = fs.statSync(abs).size
    bytes += size
    const sha = sha256File(abs)
    if (size !== item.bytes || sha !== item.sha256) mismatch.push({ path: item.path, expected: item.sha256, actual: sha, bytes: size })
  }
  return { ok: missing.length === 0 && mismatch.length === 0, backupDir, count: manifest.files.length, bytes, missing, mismatch }
}

/** 恢复到空目标目录，并复核恢复后的哈希。 */
export function restoreBackup(options = {}) {
  const backupDir = path.resolve(String(options.backupDir || ''))
  const targetDir = path.resolve(String(options.targetDir || ''))
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, BACKUP_MANIFEST), 'utf8'))
  ensureEmptyTarget(targetDir)
  copyFiles(backupDir, targetDir, manifest.files)
  const missing = []
  const mismatch = []
  for (const item of manifest.files) {
    const abs = path.join(targetDir, item.path)
    if (!fs.existsSync(abs)) { missing.push(item.path); continue }
    if (fs.statSync(abs).size !== item.bytes || sha256File(abs) !== item.sha256) mismatch.push(item.path)
  }
  return { ok: missing.length === 0 && mismatch.length === 0, targetDir, count: manifest.files.length, missing, mismatch }
}

/** 副本演练用：复制一个目录（跳过锁与临时文件），不要求目标是空的。 */
export function copyDataDir(options = {}) {
  const from = path.resolve(String(options.from || ''))
  const to = path.resolve(String(options.to || ''))
  if (from === path.resolve('') || to === path.resolve('')) {
    const error = new Error('copyDataDir needs from and to')
    error.code = 'COPY_NO_PATH'
    throw error
  }
  const tree = hashTree(from, to)
  copyFiles(from, to, tree.files)
  return { ok: true, from, to, count: tree.files.length, bytes: tree.bytes }
}