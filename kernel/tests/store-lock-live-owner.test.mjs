/**
 * 实测目录锁协议：活 pid 永不按时间抢占；未知/旧格式 fail closed；
 * 真正死亡的可验证 owner 才由独占回收门回收；真实多进程下的临界区互斥。
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { storeFile, withStoreLock } from '../store-lock.js'
import { readStore } from '../store.js'

const moduleUrl = pathToFileURL(path.resolve(fileURLToPath(new URL('../store-lock.js', import.meta.url)))).href
const waitFor = async (predicate, timeoutMs, label) => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
}
const alivePid = () => process.pid
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid
const owner = (pid, token) => ({ version: 1, token, pid, createdAt: Date.now() })
const roots = []; test.after(() => { for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true }) }); const tempRoot = (_unused, prefix) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); roots.push(dir); return dir }
const spawnNode = (script) => {
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script], { cwd: process.cwd(), env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''; let stderr = ''
  child.stdout.on('data', (c) => { stdout += c }); child.stderr.on('data', (c) => { stderr += c })
  const closed = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, signal) => resolve({ code, signal, stdout, stderr })) })
  return { child, closed, output: () => ({ stdout, stderr }) }
}

test('活 pid 的长同步临界区超过 10.4s：waiter 只报占用，owner 原样保留，释放后可进入', async () => {
  const dir = tempRoot(undefined, 'engram-lock-live-owner-')
  const lockDir = `${storeFile(dir)}.lock`
  const ready = path.join(dir, 'owner-ready')
  const script = [
    "import fs from 'node:fs'",
    `import { withStoreLock } from ${JSON.stringify(moduleUrl)}`,
    `withStoreLock(${JSON.stringify(dir)}, () => {`,
    `  fs.writeFileSync(${JSON.stringify(ready)}, String(process.pid))`,
    '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 16000)',
    `  fs.writeFileSync(${JSON.stringify(path.join(dir, 'owner-done'))}, 'done')`,
    '  return 7',
    '}, { waitMs: 5000 })',
  ].join('\n')
  const { child, closed } = spawnNode(script)
  try {
    await waitFor(() => fs.existsSync(ready), 8000, '子进程写入 ready')
    assert.equal(fs.readFileSync(ready, 'utf8'), String(child.pid))
    const before = fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8')
    const parsed = JSON.parse(before)
    assert.deepEqual(Object.keys(parsed).sort(), ['createdAt', 'pid', 'token', 'version'])
    assert.equal(parsed.pid, child.pid); assert.match(parsed.token, /^[0-9a-f]{32}$/); assert.equal(parsed.version, 1)
    await waitFor(() => Date.now() - parsed.createdAt > 10400, 12000, '墙钟跨过旧心跳门槛')
    assert.equal(child.exitCode, null, '子进程必须仍活着且在同步临界区')
    let waiterRan = false
    const at = Date.now()
    assert.throws(() => withStoreLock(dir, () => { waiterRan = true; return 'stolen' }, { waitMs: 160 }), /正被另一个进程写入/)
    assert.equal(waiterRan, false, '第二持有者绝不能进入同一临界区')
    assert.ok(Date.now() - at < 2000, 'waitMs 有界')
    assert.equal(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8'), before, '活持有者 owner 不得被修改/回收')
    const result = await closed
    assert.deepEqual({ code: result.code, signal: result.signal }, { code: 0, signal: null }, result.stderr)
    assert.equal(fs.existsSync(path.join(dir, 'owner-done')), true)
    assert.equal(fs.existsSync(lockDir), false, '持有者正常释放锁目录')
    assert.equal(withStoreLock(dir, () => 42, { waitMs: 200 }), 42)
    assert.equal(fs.existsSync(lockDir), false)
  } finally { if (child.exitCode === null) { child.kill('SIGKILL'); await closed.catch(() => {}) } }
})

test('未知/旧格式/损坏的锁位置全部 fail closed：不删除、不进入，明确人工清理', () => {
  const dir = tempRoot(undefined, 'engram-lock-unknown-')
  const lockDir = `${storeFile(dir)}.lock`
  const cases = [
    ['plain file', () => fs.writeFileSync(lockDir, 'precious unknown')],
    ['empty directory', () => fs.mkdirSync(lockDir)],
    ['legacy pid and heartbeat', () => { fs.mkdirSync(lockDir); fs.writeFileSync(path.join(lockDir, 'pid'), String(deadPid())); fs.writeFileSync(path.join(lockDir, 'heartbeat'), JSON.stringify({ pid: deadPid(), at: 1 })) }],
    ['malformed owner', () => { fs.mkdirSync(lockDir); fs.writeFileSync(path.join(lockDir, 'owner.json'), '{not-json') }],
    ['owner extra key', () => { fs.mkdirSync(lockDir); fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ ...owner(deadPid(), 'a'.repeat(32)), extra: true })) }],
    ['owner bad token', () => { fs.mkdirSync(lockDir); fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify(owner(deadPid(), 'short'))) }],
    ['owner dead pid zero', () => { fs.mkdirSync(lockDir); fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify(owner(0, 'b'.repeat(32)))) }],
    ['owner.json is directory', () => { fs.mkdirSync(lockDir); fs.mkdirSync(path.join(lockDir, 'owner.json')) }],
  ]
  for (const [label, setup] of cases) {
    fs.rmSync(lockDir, { recursive: true, force: true }); setup()
    const stat = fs.lstatSync(lockDir)
    const snapshot = stat.isFile() ? fs.readFileSync(lockDir) : stat.isDirectory() ? fs.readdirSync(lockDir).map((n) => [n, (() => { const p = path.join(lockDir, n); const s = fs.lstatSync(p); return s.isFile() ? fs.readFileSync(p) : 'dir' })()]) : null
    let ran = false
    assert.throws(() => withStoreLock(dir, () => { ran = true }, { waitMs: 0 }), (e) => e.code === 'STORE_LOCK_MANUAL_CLEANUP' && /人工清理/.test(e.message), label)
    assert.equal(ran, false, label)
    const after = fs.lstatSync(lockDir)
    if (stat.isFile()) assert.deepEqual(fs.readFileSync(lockDir), snapshot, `${label}: 内容必须原样保留`)
    else if (stat.isDirectory()) assert.deepEqual(fs.readdirSync(lockDir).map((n) => [n, (() => { const p = path.join(lockDir, n); const s = fs.lstatSync(p); return s.isFile() ? fs.readFileSync(p) : 'dir' })()]), snapshot, `${label}: 目录不得被改写`)
    assert.equal(after.isDirectory(), stat.isDirectory(), label)
    assert.equal(fs.existsSync(`${lockDir}.reclaim`), false, `${label}: 不拥有可回收 owner 时不应创建回收门`)
  }
  fs.rmSync(lockDir, { recursive: true, force: true })
  assert.equal(withStoreLock(dir, () => 'manual cleanup then normal', { waitMs: 0 }), 'manual cleanup then normal')
  assert.equal(fs.existsSync(lockDir), false)
})

test('强锁内同进程 readStore 直接重入，不因新协议没有 pid 文件而等自己的锁 3s', () => {
  const dir = tempRoot(undefined, 'engram-lock-reentrant-read-')
  const lockDir = `${storeFile(dir)}.lock`
  const started = performance.now()
  const inside = withStoreLock(dir, () => {
    assert.deepEqual(fs.readdirSync(lockDir), ['owner.json'], '新协议只发布 owner.json，不写旧 pid 文件')
    const first = readStore(dir)
    const second = readStore(dir)
    return { firstCount: first.experiences.length, secondCount: second.experiences.length, lockStillOwned: fs.readdirSync(lockDir).join(',') === 'owner.json' }
  }, { waitMs: 1000 })
  const elapsed = performance.now() - started
  assert.deepEqual(inside, { firstCount: 0, secondCount: 0, lockStillOwned: true })
  assert.ok(elapsed < 1500, `重入读取不得等到 3s 超时；实测 ${elapsed.toFixed(2)}ms`)
  assert.equal(fs.existsSync(lockDir), false, '退出强锁后正常释放')
})

test('真实子进程持锁时 SIGKILL：死亡 owner 才可回收，随后正常释放', async () => {
  const dir = tempRoot(undefined, 'engram-lock-killed-')
  const lockDir = `${storeFile(dir)}.lock`
  const ready = path.join(dir, 'ready')
  const script = [
    "import fs from 'node:fs'", `import { withStoreLock } from ${JSON.stringify(moduleUrl)}`,
    `withStoreLock(${JSON.stringify(dir)}, () => { fs.writeFileSync(${JSON.stringify(ready)}, String(process.pid)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000) }, { waitMs: 3000 })`,
  ].join('\n')
  const { child, closed } = spawnNode(script)
  try {
    await waitFor(() => fs.existsSync(ready), 8000, '真实持锁子进程就绪')
    const before = JSON.parse(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8'))
    assert.equal(before.pid, child.pid)
    assert.throws(() => withStoreLock(dir, () => 'stolen', { waitMs: 0 }), /正被另一个进程写入/)
    child.kill('SIGKILL'); const result = await closed
    assert.equal(result.signal, 'SIGKILL')
    assert.equal(fs.existsSync(lockDir), true, '硬杀不会执行 finally 清锁')
    const seen = withStoreLock(dir, () => ({ entries: fs.readdirSync(lockDir), owner: JSON.parse(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8')) }), { waitMs: 0 })
    assert.deepEqual(seen.entries, ['owner.json']); assert.equal(seen.owner.pid, alivePid()); assert.notEqual(seen.owner.token, before.token)
    assert.equal(fs.existsSync(lockDir), false); assert.equal(fs.existsSync(`${lockDir}.reclaim`), false)
  } finally { if (child.exitCode === null) { child.kill('SIGKILL'); await closed.catch(() => {}) } }
})

test('回收门阻断崩溃残留：门不存在才回收；遗留的回收门不自动删除', () => {
  const dir = tempRoot(undefined, 'engram-lock-gate-')
  const lockDir = `${storeFile(dir)}.lock`; const gate = `${lockDir}.reclaim`
  const dead = deadPid()
  fs.mkdirSync(lockDir); fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify(owner(dead, 'c'.repeat(32))))
  fs.mkdirSync(gate); fs.writeFileSync(path.join(gate, 'owner.json'), JSON.stringify(owner(dead, 'e'.repeat(32))))
  let ran = false
  assert.throws(() => withStoreLock(dir, () => { ran = true }, { waitMs: 0 }), (e) => e.code === 'STORE_LOCK_MANUAL_CLEANUP' && /回收门/.test(e.message))
  assert.equal(ran, false); assert.equal(fs.existsSync(path.join(gate, 'owner.json')), true, '即使门 owner 也死亡，也不擅自清门'); assert.equal(fs.existsSync(path.join(lockDir, 'owner.json')), true)
  fs.rmSync(gate, { recursive: true, force: true })
  const entered = withStoreLock(dir, () => fs.readdirSync(lockDir).sort(), { waitMs: 0 })
  assert.deepEqual(entered, ['owner.json']); assert.equal(fs.existsSync(lockDir), false); assert.equal(fs.existsSync(gate), false)
})

test('ABA 回归：旧 owner 已判死且回收门已持有后，重新出现同名 pid 的活 owner 不会被晚到 rm 删除', async () => {
  const dir = tempRoot(undefined, 'engram-lock-aba-')
  const lockDir = `${storeFile(dir)}.lock`; const gate = `${lockDir}.reclaim`
  const entered = path.join(dir, 'reaper-entered'); const release = path.join(dir, 'release-reaper')
  const dead = deadPid()
  fs.mkdirSync(lockDir); fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify(owner(dead, 'a'.repeat(32))))
  const script = [
    "import fs from 'node:fs'", "import path from 'node:path'", `import { withStoreLock } from ${JSON.stringify(moduleUrl)}`,
    "const original = fs.renameSync; let paused = false",
    `fs.renameSync = function (src, dst) { const value = original.call(fs, src, dst); if (!paused && path.resolve(String(dst)) === path.resolve(${JSON.stringify(gate)})) { paused = true; fs.writeFileSync(${JSON.stringify(entered)}, String(process.pid)); const until = Date.now() + 10000; while (!fs.existsSync(${JSON.stringify(release)}) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20) } return value }`,
    `try { withStoreLock(${JSON.stringify(dir)}, () => 'must-not-run', { waitMs: 1800 }); console.log('UNEXPECTED_ENTERED') } catch (e) { console.log(JSON.stringify({ message: e.message, code: e.code ?? null })) }`,
  ].join('\n')
  const { child, closed } = spawnNode(script)
  try {
    await waitFor(() => fs.existsSync(entered), 6000, '回收者取得门后在 rename 后暂停')
    assert.equal(JSON.parse(fs.readFileSync(path.join(gate, 'owner.json'), 'utf8')).pid, child.pid, '暂停时回收者确已持有门')
    fs.rmSync(lockDir, { recursive: true, force: true }); fs.mkdirSync(lockDir)
    const liveOwner = owner(alivePid(), 'b'.repeat(32)); const liveText = JSON.stringify(liveOwner)
    fs.writeFileSync(path.join(lockDir, 'owner.json'), liveText)
    fs.writeFileSync(release, 'go')
    const result = await closed
    assert.deepEqual({ code: result.code, signal: result.signal }, { code: 0, signal: null }, result.stderr)
    assert.doesNotMatch(result.stdout, /UNEXPECTED_ENTERED/, '晚到回收者绝不能删除新活 owner 后进入临界区')
    assert.match(result.stdout, /正被另一个进程写入/)
    assert.equal(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8'), liveText, '新 owner 原样存活')
    assert.equal(fs.existsSync(gate), false, '回收者只释放自己持有的门')
  } finally { fs.writeFileSync(release, 'go'); if (child.exitCode === null) { child.kill('SIGKILL'); await closed.catch(() => {}) } }
})

test('真实五进程竞争死亡遗留锁：每次只有一名进入，进入/退出严格串行，全部最终成功', async () => {
  const dir = tempRoot(undefined, 'engram-lock-race-')
  const lockDir = `${storeFile(dir)}.lock`; const log = path.join(dir, 'critical.log')
  fs.mkdirSync(lockDir); fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify(owner(deadPid(), 'd'.repeat(32))))
  const script = [
    "import fs from 'node:fs'", `import { withStoreLock } from ${JSON.stringify(moduleUrl)}`,
    `const result = withStoreLock(${JSON.stringify(dir)}, () => { fs.appendFileSync(${JSON.stringify(log)}, 'enter ' + process.pid + '\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); fs.appendFileSync(${JSON.stringify(log)}, 'exit ' + process.pid + '\\n'); return process.pid }, { waitMs: 20000 })`,
    'if (result !== process.pid) throw new Error("wrong result")',
  ].join('\n')
  const children = Array.from({ length: 5 }, () => spawnNode(script))
  try {
    const results = await Promise.all(children.map((c) => c.closed))
    results.forEach((result, i) => assert.deepEqual({ code: result.code, signal: result.signal }, { code: 0, signal: null }, `child ${i}: ${result.stderr}`))
    const events = fs.readFileSync(log, 'utf8').trim().split(/\r?\n/)
    assert.equal(events.length, 10)
    const pids = new Set()
    for (let i = 0; i < events.length; i += 2) {
      const [enter, ep] = events[i].split(' '); const [exit, xp] = events[i + 1].split(' ');
      assert.equal(enter, 'enter'); assert.equal(exit, 'exit'); assert.equal(ep, xp, '紧邻的 enter/exit 必须是同一进程（无交错临界区）'); pids.add(ep)
    }
    assert.equal(pids.size, 5); assert.equal(fs.existsSync(lockDir), false); assert.equal(fs.existsSync(`${lockDir}.reclaim`), false)
    assert.equal(fs.readdirSync(dir).filter((name) => name.includes('.lock')).length, 0, '不得残留 candidate/gate')
  } finally { for (const { child, closed } of children) if (child.exitCode === null) { child.kill('SIGKILL'); await closed.catch(() => {}) } }
})
