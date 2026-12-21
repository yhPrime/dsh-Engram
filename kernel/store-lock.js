/**
 * 存储目录锁（store.js 重新导出 withStoreLock）。
 *
 * 仅承诺：同一台 Windows 主机、同一 PID 命名空间、同步 fn、支持目录 rename 不覆盖的本地盘。
 * 发布协议：先把带随机 token 的 owner.json 完全写进唯一候选目录，再将候选目录原子 rename 为固定锁目录。
 * 因此公开的锁目录（如果存在）从出现的第一刻起就有完整 owner；没有“先 mkdir、后写 pid”的窗口。
 * 旧版仅有 pid/heartbeat、没有可验证 owner.json 的目录不能证明是活锁还是刚启动的锁，一律 fail-closed，
 * 不按 mtime、pid 数字或统计错误自动回收。
 *
 * 回收死持有者：先独占创建独立回收门 <lock>.reclaim（同样候选目录改名发布），在门下重新读取锁目录，
 * 确认 token/pid 与先前观察的同一个死持有者，才删除锁目录；新持有者若已换锁，仅释放自己的回收门。
 * 回收门自身若因回收者被强杀而遗留，后来者不抢占（否则会复制同一 ABA）；死锁仍未删则需人工确认清理。
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const FILE_NAME = 'exp-lib.json'

export function storeFile(dataDir) {
  return path.join(dataDir, FILE_NAME)
}

/** 同步睡眠（不忙等，锁/重试用）。 */
export function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const until = Date.now() + ms
    while (Date.now() < until) { /* 退化为忙等 */ }
  }
}

const heldLocks = new Set()
const LOCK_WAIT_MS = 10000
const LOCK_OWNER_FILE = 'owner.json'
const LOCK_OWNER_VERSION = 1
const LOCK_TOKEN_RE = /^[0-9a-f]{32}$/
const RECLAIM_GATE_SUFFIX = '.reclaim'
const MAX_RECLAIM_ATTEMPTS = 3
// 目录 rename 在目标已存在时 Windows 报 EEXIST；删除/创建中间态可报 EPERM/EACCES/EBUSY；
// POSIX 非空目录报 ENOTEMPTY，目录对文件报 ENOTDIR。其他错误不当作竞争。
const PUBLISH_CONFLICT_CODES = new Set(['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EPERM', 'EACCES', 'EBUSY'])

function isPublishConflict(error) {
  return Boolean(error) && PUBLISH_CONFLICT_CODES.has(error.code)
}

/** pid 判活：ESRCH = 进程不存在（残留）；EPERM = 进程在但没权限（视为仍持有）。 */
function pidIsAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return Boolean(error && error.code !== 'ESRCH')
  }
}

function parseOwner(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const keys = Object.keys(raw).sort()
  if (keys.length !== 4 || keys[0] !== 'createdAt' || keys[1] !== 'pid' || keys[2] !== 'token' || keys[3] !== 'version') return null
  if (raw.version !== LOCK_OWNER_VERSION) return null
  if (typeof raw.token !== 'string' || !LOCK_TOKEN_RE.test(raw.token)) return null
  if (!Number.isSafeInteger(raw.pid) || raw.pid <= 0) return null
  if (!Number.isSafeInteger(raw.createdAt) || raw.createdAt <= 0) return null
  return Object.freeze({ version: raw.version, token: raw.token, pid: raw.pid, createdAt: raw.createdAt })
}

/**
 * 只读观察固定锁路径。missing=此刻路径不存在；invalid=存在任何不是本协议完整 owner 的东西；
 * valid=owner.json 通过严格形状检查（不表示活）。symlink、普通文件、旧 pid/heartbeat、坏 JSON 都归 invalid。
 */
function readDirectoryOwner(dirPath) {
  let stat
  try {
    stat = fs.lstatSync(dirPath)
  } catch (error) {
    if (error && error.code === 'ENOENT') return { kind: 'missing' }
    return { kind: 'invalid', reason: 'inspect-failed:' + String(error && error.code || 'unknown') }
  }
  if (!stat.isDirectory()) return { kind: 'invalid', reason: 'not-a-directory' }
  const ownerFile = path.join(dirPath, LOCK_OWNER_FILE)
  let ownerStat
  try {
    ownerStat = fs.lstatSync(ownerFile)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      // 目录可能在 lstat 与读取之间刚被真正持有者释放；再观察一次以区分“消失”和“目录内没有 owner”。
      try {
        if (!fs.lstatSync(dirPath).isDirectory()) return { kind: 'invalid', reason: 'not-a-directory' }
      } catch (retryError) {
        if (retryError && retryError.code === 'ENOENT') return { kind: 'missing' }
      }
      return { kind: 'invalid', reason: 'owner-missing' }
    }
    return { kind: 'invalid', reason: 'owner-inspect-failed:' + String(error && error.code || 'unknown') }
  }
  if (!ownerStat.isFile()) return { kind: 'invalid', reason: 'owner-not-regular-file' }
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(ownerFile, 'utf8'))
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'EISDIR')) return { kind: 'invalid', reason: 'owner-unreadable' }
    return { kind: 'invalid', reason: error instanceof SyntaxError ? 'owner-malformed-json' : 'owner-read-failed' }
  }
  const owner = parseOwner(raw)
  return owner === null ? { kind: 'invalid', reason: 'owner-invalid-shape' } : { kind: 'valid', owner }
}

function newOwner() {
  return Object.freeze({
    version: LOCK_OWNER_VERSION,
    token: randomBytes(16).toString('hex'),
    pid: process.pid,
    createdAt: Date.now(),
  })
}

/** 在固定目标的同级建唯一候选目录，写完整 owner 后再允许发布。 */
function createOwnerDirectory(targetDir) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const owner = newOwner()
    const candidateDir = `${targetDir}.candidate-${process.pid}-${owner.token}`
    try {
      fs.mkdirSync(candidateDir, { mode: 0o700 })
    } catch (error) {
      if (error && error.code === 'EEXIST') continue
      throw error
    }
    try {
      fs.writeFileSync(path.join(candidateDir, LOCK_OWNER_FILE), JSON.stringify(owner), { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    } catch (error) {
      try { fs.rmSync(candidateDir, { recursive: true, force: true }) } catch { /* 候选从未发布 */ }
      throw error
    }
    return { candidateDir, owner }
  }
  throw new Error('无法创建唯一的锁候选目录')
}

function removeOwnCandidate(candidateDir) {
  try { fs.rmSync(candidateDir, { recursive: true, force: true }) } catch { /* 仅清自己未发布的随机候选 */ }
}

/**
 * 候选 -> 固定目录。目标已存在就先返回 false，绝不尝试覆盖。
 * Windows 的 Node rename 会替换同名普通文件（仅对非空目录报 EEXIST），而未知普通文件/旧残留必须保留给人工；
 * 先 lstat 再做协议内 rename：正常并发创建的都是非空目录，rename 本身仍原子且不覆盖任何持锁目录。
 * 冲突返回 false（候选仍在）；无法确认目标是否为空或 rename 非冲突错误则抛出/不发布。
 */
function tryPublishDirectory(candidateDir, targetDir) {
  try {
    fs.lstatSync(targetDir)
    return false
  } catch (error) {
    if (!error || error.code !== 'ENOENT') return false
  }
  try {
    fs.renameSync(candidateDir, targetDir)
    return true
  } catch (error) {
    if (isPublishConflict(error)) return false
    throw error
  }
}

/** 只删除仍带本次 token/pid 的已发布目录；读取失败或 token 已变一律不删。 */
function releaseOwnedDirectory(targetDir, owner) {
  const current = readDirectoryOwner(targetDir)
  if (current.kind !== 'valid') return false
  if (current.owner.token !== owner.token || current.owner.pid !== owner.pid || current.owner.pid !== process.pid) return false
  try {
    fs.rmSync(targetDir, { recursive: true, force: true })
    return true
  } catch {
    // 删除失败只能留给持有者退出后的死 pid 回收；不能在这里删一个不确定的新目录。
    return false
  }
}

function acquireReclaimGate(gateDir) {
  // 快路：门已存在（活回收者或遗留）就完全不碰；原子性仍由 rename 不覆盖保证。
  try {
    fs.lstatSync(gateDir)
    return null
  } catch (error) {
    if (!error || error.code !== 'ENOENT') return null
  }
  const prepared = createOwnerDirectory(gateDir)
  try {
    if (tryPublishDirectory(prepared.candidateDir, gateDir)) return prepared
  } catch (error) {
    removeOwnCandidate(prepared.candidateDir)
    throw error
  }
  removeOwnCandidate(prepared.candidateDir)
  return null
}

/**
 * 先占独立回收门，再在门下复核同一个死 owner，最后才删锁目录。
 * 返回 attempted=true 表示确实拿到过门（可计入有界回收尝试）；gateBusy 不碰锁目录。
 */
function reclaimDeadOwner(lockDir, observed) {
  const gateDir = `${lockDir}${RECLAIM_GATE_SUFFIX}`
  const gate = acquireReclaimGate(gateDir)
  if (gate === null) return { attempted: false, gateBusy: true, reclaimed: false, error: null }
  try {
    const current = readDirectoryOwner(lockDir)
    if (current.kind !== 'valid') return { attempted: true, gateBusy: false, reclaimed: false, error: null }
    if (current.owner.token !== observed.token || current.owner.pid !== observed.pid) {
      return { attempted: true, gateBusy: false, reclaimed: false, error: null }
    }
    if (pidIsAlive(current.owner.pid)) return { attempted: true, gateBusy: false, reclaimed: false, error: null }
    try {
      fs.rmSync(lockDir, { recursive: true, force: true })
    } catch (error) {
      return { attempted: true, gateBusy: false, reclaimed: false, error }
    }
    return { attempted: true, gateBusy: false, reclaimed: true, error: null }
  } finally {
    // 只清自己的门；哪怕删锁失败/换锁也绝不动后来者的回收门。
    releaseOwnedDirectory(gateDir, gate.owner)
    removeOwnCandidate(gate.candidateDir)
  }
}

function cleanupHint(observation, gateBusy, reclaimError) {
  if (observation && observation.kind === 'invalid') {
    return '锁位置没有可验证的 owner.json（可能是旧版/损坏/未知残留）：已拒绝自动回收；请确认没有写入者后人工清理。'
  }
  if (observation && observation.kind === 'valid' && !pidIsAlive(observation.owner.pid)) {
    if (gateBusy) return '持有者进程已不存在，但回收门正被占用或为崩溃遗留：未抢占；请确认没有回收者后人工清理。'
    if (reclaimError) return '持有者进程已不存在，但清理旧锁目录失败：已停止自动回收；请确认没有写入者后人工清理。'
  }
  return ''
}

export function lockBusyError(error) {
  return Boolean(error) && /正被另一个进程写入/.test(String(error.message || ''))
}

/** 当前进程是否正持有该库的锁（writeStore 用它决定要不要再加锁）。 */
export function isStoreLockHeld(dataDir) {
  return heldLocks.has(path.resolve(String(dataDir || '')))
}

export function withStoreLock(dataDir, fn, options = {}) {
  const key = path.resolve(String(dataDir || ''))
  if (heldLocks.has(key)) return fn()
  const lockDir = `${storeFile(key)}.lock`
  // 数据目录可能还不存在（首次记录）：先建父目录，否则候选/发布 rename 会 ENOENT。
  fs.mkdirSync(path.dirname(lockDir), { recursive: true })
  const waitMs = Number.isFinite(Number(options.waitMs)) && Number(options.waitMs) >= 0 ? Number(options.waitMs) : LOCK_WAIT_MS
  const deadline = Date.now() + waitMs
  // 先完整写候选 owner，再允许发布。候选写失败就立即抛出，绝不带着空目录或半截 owner 发布。
  const prepared = createOwnerDirectory(lockDir)
  let acquired = false
  try {
    let reclaimAttempts = 0
    let gateBusy = false
    let reclaimError = null
    let observation = null
    for (;;) {
      const published = tryPublishDirectory(prepared.candidateDir, lockDir)
      if (published) {
        acquired = true
        break
      }
      observation = readDirectoryOwner(lockDir)
      gateBusy = false
      reclaimError = null
      if (observation.kind === 'valid' && !pidIsAlive(observation.owner.pid) && reclaimAttempts < MAX_RECLAIM_ATTEMPTS) {
        const result = reclaimDeadOwner(lockDir, observation.owner)
        if (result.attempted) reclaimAttempts += 1
        if (result.gateBusy) gateBusy = true
        if (result.error) reclaimError = result.error
        // 回收成功说明固定锁路径已空：立刻重新竞争发布，不能因为 waitMs=0 先抛忙。
        if (result.reclaimed) continue
      }
      if (Date.now() >= deadline) {
        const hint = cleanupHint(observation, gateBusy, reclaimError)
        const error = new Error(`经验库正被另一个进程写入（锁 ${lockDir}），稍后重试${hint ? '。' + hint : ''}`)
        if (hint !== '') error.code = 'STORE_LOCK_MANUAL_CLEANUP'
        error.lockDir = lockDir
        throw error
      }
      sleepSync(20)
    }
    heldLocks.add(key)
    try {
      return fn()
    } finally {
      heldLocks.delete(key)
      // 常规释放：只删本次发布且 token/pid 仍匹配的目录；不触碰任何回收门或候选。
      releaseOwnedDirectory(lockDir, prepared.owner)
    }
  } finally {
    if (!acquired) removeOwnCandidate(prepared.candidateDir)
  }
}
