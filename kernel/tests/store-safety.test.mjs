import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { PRESET_TYPES, ensureDefaultTypes, readStore, storeFile, withStoreLock, writeStore } from '../store.js'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), 'engram-safety-'))

check('文件不存在：按空库处理', () => {
  const dir = fresh()
  const store = readStore(dir)
  assert.equal(store.experiences.length, 0)
  assert.ok(Array.isArray(store.types))
})

check('库文件损坏：抛错，不返回空库', () => {
  const dir = fresh()
  fs.mkdirSync(dir, { recursive: true })
  const file = storeFile(dir)
  fs.writeFileSync(file, '{"version":1,"experiences":[{"id":"x"', 'utf8')
  assert.throws(() => readStore(dir), /读取失败/, '损坏时必须抛错')
})

check('写盘正常：round-trip + 无 .tmp/.lock 残留', () => {
  const dir = fresh()
  const store = readStore(dir)
  store.experiences.push({ id: 'ex_a', intent: '冒烟', action: '写一条', outcome: 'success', G: 0.8, GOutcome: 0.8, ts: new Date().toISOString(), verdict: 'decided' })
  writeStore(dir, store)
  const back = readStore(dir)
  assert.equal(back.experiences.length, 1)
  const leftovers = fs.readdirSync(dir).filter((name) => name.endsWith('.tmp') || name.endsWith('.lock'))
  assert.deepEqual(leftovers, [])
})

check('锁：异常时也会释放（不会永久锁死）', () => {
  const dir = fresh()
  fs.mkdirSync(dir, { recursive: true })
  assert.throws(() => withStoreLock(dir, () => { throw new Error('boom') }), /boom/)
  const leftovers = fs.existsSync(`${storeFile(dir)}.lock`)
  assert.equal(leftovers, false, '锁目录应被清掉')
  // 还能再次加锁
  const value = withStoreLock(dir, () => 42)
  assert.equal(value, 42)
})

check('锁：同进程重入不互锁（writeStore 在锁内被调用）', () => {
  const dir = fresh()
  fs.mkdirSync(dir, { recursive: true })
  const value = withStoreLock(dir, () => withStoreLock(dir, () => 'inner'))
  assert.equal(value, 'inner')
})

check('锁：可验证死亡 owner 残留 → 自动回收并成功；旧格式无 owner 残留 → 人工清理 fail closed', () => {
  const timeIt = (fn) => {
    const t0 = process.hrtime.bigint()
    const value = fn()
    return [Number(process.hrtime.bigint() - t0) / 1e6, value]
  }
  const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true })
  assert.equal(dead.status, 0)
  const deadDir = fresh()
  fs.mkdirSync(deadDir, { recursive: true })
  const deadLock = `${storeFile(deadDir)}.lock`
  fs.mkdirSync(deadLock)
  fs.writeFileSync(path.join(deadLock, 'owner.json'), JSON.stringify({ version: 1, pid: dead.pid, token: 'a'.repeat(32), createdAt: Date.now() - 60000 }), 'utf8')
  const [deadMs, deadValue] = timeIt(() => withStoreLock(deadDir, () => 42))
  assert.equal(deadValue, 42)
  assert.ok(deadMs <= 2000, `死亡 owner 残留锁应很快清理，实际 ${deadMs.toFixed(1)}ms`)
  assert.equal(fs.existsSync(deadLock), false, '残留锁目录应被清掉')
  const legacyDir = fresh()
  fs.mkdirSync(legacyDir, { recursive: true })
  const legacyLock = `${storeFile(legacyDir)}.lock`
  fs.mkdirSync(legacyLock)
  fs.writeFileSync(path.join(legacyLock, 'pid'), '999999', 'utf8')
  fs.writeFileSync(path.join(legacyLock, 'heartbeat'), JSON.stringify({ pid: 999999, at: Date.now() - 60000 }), 'utf8')
  const legacyBefore = fs.readFileSync(path.join(legacyLock, 'pid'), 'utf8')
  assert.throws(() => withStoreLock(legacyDir, () => 'unsafe', { waitMs: 0 }), (error) => error.code === 'STORE_LOCK_MANUAL_CLEANUP')
  assert.equal(fs.readFileSync(path.join(legacyLock, 'pid'), 'utf8'), legacyBefore, '不可验证的旧锁不得自动删除')
})

check('锁：活 pid + owner 很旧 → 不得回收，必须报占用', () => {
  const dir = fresh()
  fs.mkdirSync(dir, { recursive: true })
  const lockDir = `${storeFile(dir)}.lock`
  fs.mkdirSync(lockDir)
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ version: 1, pid: process.pid, token: 'b'.repeat(32), createdAt: Date.now() - 600000 }), 'utf8')
  const old = new Date(Date.now() - 600000)
  fs.utimesSync(lockDir, old, old)
  try {
    // 没有心跳和过期回收：活 pid 始终是占用证据。
    assert.throws(() => withStoreLock(dir, () => 'never', { waitMs: 150 }), /正被另一个进程写入/)
    assert.equal(fs.existsSync(lockDir), true, '活 pid 的锁目录不得被删除')
    assert.equal(JSON.parse(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8')).pid, process.pid)
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true })
  }
})

check('锁：真占用（活进程 owner）→ 明确错误且不抢锁', () => {
  const dir = fresh()
  fs.mkdirSync(dir, { recursive: true })
  const lockDir = `${storeFile(dir)}.lock`
  fs.mkdirSync(lockDir)
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ version: 1, pid: process.pid, token: 'c'.repeat(32), createdAt: Date.now() }), 'utf8')
  try {
    // 等 300ms 就抛错（真占用最多等 10s）；关键是**不能**被误判成残留而抢锁。
    assert.throws(() => withStoreLock(dir, () => 'never', { waitMs: 300 }), /正被另一个进程写入/)
    assert.equal(fs.existsSync(lockDir), true, '活进程的锁不能被抢走/删掉')
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true })
  }
})

check('experiences 非数组：抛结构损坏，不返回空库', () => {
  const dir = fresh()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(storeFile(dir), JSON.stringify({ version: 1, types: [{ id: 'ty_a', name: '甲' }], experiences: { bad: true } }), 'utf8')
  assert.throws(() => readStore(dir), /结构损坏/)
})

check('types 非数组：抛结构损坏', () => {
  const dir = fresh()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(storeFile(dir), JSON.stringify({ version: 1, types: 'oops', experiences: [] }), 'utf8')
  assert.throws(() => readStore(dir), /结构损坏/)
})

check('types 含 null：过滤掉，不崩', () => {
  const dir = fresh()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(storeFile(dir), JSON.stringify({ version: 1, types: [null, { id: 'ty_a', name: '甲' }], experiences: [] }), 'utf8')
  const store = readStore(dir)
  assert.ok(store.types.every((type) => type && typeof type.id === 'string'))
})

check('typeId 悬空：读时归未分类', () => {
  const dir = fresh()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(storeFile(dir), JSON.stringify({ version: 1, types: [], experiences: [{ id: 'ex_a', intent: 'x', action: 'y', outcome: 'success', typeId: 'ty_ghost', typeName: '幽灵' }] }), 'utf8')
  const store = readStore(dir)
  assert.equal(store.experiences[0].typeId, 'ty_other')
})

/**
 * 数据安全回归（0.13.0，2026-11-11 复核发现后补）：
 *  - 库文件损坏时必须抛错，绝不静默返回空库（空快照被写回会清空整库）；
 *  - 文件不存在时仍按空库处理（首次运行）；
 *  - 写盘不留 .tmp / .lock 残留；锁异常时也会释放。
 *
 * Run: node tests/store-safety.test.mjs
 */
check('崩溃残留 tmp：写入后清理掉旧的临时文件', () => {
  const dir = fresh()
  fs.mkdirSync(dir, { recursive: true })
  writeStore(dir, { types: [], experiences: [] })
  const tmp = path.join(dir, 'exp-lib.json.999.1.tmp')
  fs.writeFileSync(tmp, '{"half":', 'utf8')
  const old = new Date(Date.now() - 11 * 60 * 1000)
  fs.utimesSync(tmp, old, old)
  writeStore(dir, { types: [], experiences: [] })
  assert.equal(fs.existsSync(tmp), false, '旧 tmp 应被清掉')
})

/* ------------------------------------------------------------------------- *
 * 0.44.1 P0-A：ensureDefaultTypes 的锁边界
 *
 * 修复前：先读快照、最后才由 writeStore 抢锁 → 另一个写者在等待期间落了经验，
 * 初始化会用旧快照把它覆盖掉。修复后：整段「读—检查—建目录/manifest—写回」在
 * 同一把 withStoreLock 内，锁内无缓存重读，并发写入的经验必须保留。
 *
 * 并发写者用子进程模拟（同进程锁可重入，构造不出真等待）。
 * ------------------------------------------------------------------------- */

function checkAsync(name, fn) {
  return (async () => {
    try {
      await fn()
      passed += 1
      console.log(`  ok   ${name}`)
    } catch (error) {
      failed += 1
      console.log(`  FAIL ${name}`)
      console.log(`       ${error && error.stack ? error.stack : error}`)
    }
  })()
}

function waitForFile(file, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const tick = () => {
      if (fs.existsSync(file)) return resolve()
      if (Date.now() > deadline) return reject(new Error(`等待子进程就绪超时：${file}`))
      setTimeout(tick, 5)
    }
    tick()
  })
}

const CHILD_WRITER = (storeUrl) => `import fs from 'node:fs'
import { readStore, withStoreLock, writeStore } from ${JSON.stringify(storeUrl)}

const [dir, readyFile] = process.argv.slice(2)
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
withStoreLock(dir, () => {
  fs.writeFileSync(readyFile, 'ready')
  // 持锁 4500ms > readStoreUncached 的 3s 读等待上限：
  // 修复前父进程等锁超时后读到旧快照，随后用旧快照覆盖这条经验；
  // 修复后父进程在 withStoreLock 里一直等到这里提交完，再读最新库。
  sleep(4500)
  const store = readStore(dir)
  store.experiences.push({
    id: 'ex_concurrent_init',
    ts: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    hits: 1,
    intent: '初始化等待期间并发写入的经验',
    action: '另一个进程先写入',
    outcome: 'success',
    G: 0.8,
    GOutcome: 0.8,
    GSource: 'outcome',
    typeId: 'ty_other',
    typeName: '未分类',
    context: [],
  })
  writeStore(dir, store)
})
`

await checkAsync('ensureDefaultTypes 并发：另一写者持锁落经验 → 经验不丢、默认分类不重复、无锁/tmp 残留', async () => {
  const dir = fresh()
  const systemType = { id: 'ty_other', name: '未分类', description: '', system: true }
  const legacyRow = {
    id: 'ex_before_init',
    ts: '2026-11-20T00:00:00.000Z',
    lastSeenAt: '2026-11-20T00:00:00.000Z',
    hits: 1,
    intent: '老安装先落的经验',
    action: '升级前先写了一条',
    outcome: 'success',
    G: 0.8,
    GOutcome: 0.8,
    GSource: 'outcome',
    typeId: 'ty_other',
    typeName: '未分类',
    context: [],
  }
  writeStore(dir, { types: [systemType], experiences: [legacyRow] })
  const toolDir = fresh()
  const childFile = path.join(toolDir, 'concurrent-writer.mjs')
  const readyFile = path.join(toolDir, 'ready')
  fs.writeFileSync(childFile, CHILD_WRITER(new URL('../store.js', import.meta.url).href), 'utf8')
  const child = spawn(process.execPath, [childFile, dir, readyFile], { stdio: 'ignore' })
  const done = new Promise((resolve) => child.on('exit', resolve))
  try {
    await waitForFile(readyFile)
    ensureDefaultTypes(dir)
  } finally {
    child.kill()
    await done
  }
  const after = readStore(dir)
  assert.ok(after.experiences.some((row) => row.id === 'ex_before_init'), '初始化前的老经验不能丢')
  assert.ok(after.experiences.some((row) => row.id === 'ex_concurrent_init'), '等待期间并发写入的经验不能丢')
  const business = after.types.filter((type) => type && type.system !== true)
  assert.deepEqual(
    business.map((type) => type.name).sort(),
    PRESET_TYPES.map((type) => type.name).sort(),
    '默认分类必须补齐且不重复',
  )
  const typeIds = after.types.map((type) => type.id)
  assert.equal(new Set(typeIds).size, typeIds.length, '类型 id 必须唯一')
  assert.deepEqual(lockOrTempLeftovers(dir), [], '不允许锁目录 / tmp 残留')
  // 幂等：第二次调用不重复补分类，也不覆盖并发写入。
  ensureDefaultTypes(dir)
  const again = readStore(dir)
  assert.equal(again.types.filter((type) => type && type.system !== true).length, business.length)
  assert.ok(again.experiences.some((row) => row.id === 'ex_concurrent_init'))
})

function lockOrTempLeftovers(root) {
  const out = []
  const walk = (dir) => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.name.endsWith('.lock') || entry.name.endsWith('.tmp')) out.push(full)
      if (entry.isDirectory() && !entry.name.endsWith('.lock')) walk(full)
    }
  }
  walk(root)
  return out
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
