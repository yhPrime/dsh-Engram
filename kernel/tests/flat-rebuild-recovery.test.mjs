/**
 * 第二轮回归：flat（单层族布局，0.33+ 默认）下「manifest 与磁盘不一致」时的重建行为。
 * 事故背景：
 *  - manifest 丢失时重建读不到 library 根下的族文件 → 静默读成 0 条，还写出空 manifest；
 *  - 截断/同 count 篡改没有根 _index.json 核对 → 静默接受；
 *  - 已提交的缩族/整族移除（文件+_index 已改、manifest 未写）→ 被当成数据丢失拒绝自愈。
 * Run: node kernel/tests/flat-rebuild-recovery.test.mjs
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureDefaultTypes, readStore, writeStore } from '../store.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`) }
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-flat-rebuild-'))
const sha1 = (text) => crypto.createHash('sha1').update(text, 'utf8').digest('hex')
const rowLines = (text) => text.split('\n').filter((line) => line.trim() !== '')
const libDir = (dir) => path.join(dir, 'library')
const indexPath = (dir) => path.join(libDir(dir), '_index.json')
const manifestPath = (dir) => path.join(dir, 'manifest.json')
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const readIndex = (dir) => readJson(indexPath(dir))
const writeIndex = (dir, index) => fs.writeFileSync(indexPath(dir), JSON.stringify(index, null, 2), 'utf8')
const capture = (fn) => { try { fn(); return null } catch (error) { return error } }
const messageOf = (error) => String((error && error.message) || '')

const FAMILY_A = 'git 推送'
const FAMILY_B = '跑测试'

function seedStore() {
  const row = (id, family, intent, action) => ({ id, typeId: 'ty_dev', family, intent, action, context: ['DSH插件'] })
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }],
    experiences: [
      row('ex_flat0001', FAMILY_A, '推送发布', 'git push'),
      row('ex_flat0002', FAMILY_A, '打标签发版', 'git tag; git push --tags'),
      row('ex_flat0003', FAMILY_B, '跑校验', 'npm test'),
    ],
  }
}

/** 造真实 flat 库：2 个族文件，A 2 行、B 1 行。 */
function makeFlatLibrary() {
  const dir = tmp()
  ensureDefaultTypes(dir)
  writeStore(dir, seedStore(), { layout: 'family-flat' })
  return dir
}

const shardNames = (dir) => fs.readdirSync(libDir(dir)).filter((name) => name.toLowerCase().endsWith('.jsonl'))
const shardOf = (dir, family) => {
  const index = readIndex(dir)
  const entry = index.families.find((item) => item.family === family)
  assert.ok(entry, `索引里应有族 ${family}`)
  return { entry, file: path.join(libDir(dir), path.basename(String(entry.file))) }
}
const syncEntry = (entry, file) => {
  const text = fs.readFileSync(file, 'utf8')
  entry.count = rowLines(text).length
  entry.bytes = Buffer.byteLength(text, 'utf8')
  entry.hash = sha1(text)
}
const totalRows = (dir) => readStore(dir).experiences.length

/** 伪造「另一个进程正持锁」：目录锁 + 本进程 pid（读路径会立即放弃等待）。 */
function fakeBusyLock(dir) {
  const lock = path.join(dir, 'exp-lib.json.lock')
  fs.mkdirSync(lock, { recursive: true })
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid), 'utf8')
  fs.writeFileSync(path.join(lock, 'heartbeat'), JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8')
  return lock
}

check('manifest 丢失 + flat 族文件都在：重建保留全部行，布局仍 family-flat', () => {
  const dir = makeFlatLibrary()
  fs.rmSync(manifestPath(dir))
  assert.equal(totalRows(dir), 3, '三条经验都应读回（不能静默读成 0 条）')
  assert.equal(shardNames(dir).length, 2, '两个族文件都应保留')
  assert.equal(readJson(manifestPath(dir)).layout, 'family-flat', '重建后仍应是 flat 布局')
})

check('manifest 丢失 + 族文件被截断（根索引仍声明 2 行）：报分片不一致，不静默丢行', () => {
  const dir = makeFlatLibrary()
  const { file } = shardOf(dir, FAMILY_A)
  const original = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, rowLines(original).slice(0, 1).join('\n') + '\n', 'utf8')
  fs.rmSync(manifestPath(dir))
  const error = capture(() => readStore(dir))
  assert.ok(error, '应抛错：根索引声明 2 行、实际 1 行，不能当事实重建')
  assert.match(messageOf(error), /manifest\/分片不一致/u, `应带统一前缀：${messageOf(error)}`)
  assert.match(messageOf(error), /索引声明 count=2，实际 1 行/u, `应带声明/实际行数：${messageOf(error)}`)
})

check('manifest 丢失 + 同 count 内容被改：抛 hash 不符（带声明/实际前 8 位）', () => {
  const dir = makeFlatLibrary()
  const { file } = shardOf(dir, FAMILY_A)
  const text = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, text.replace('git push', 'git pull'), 'utf8')
  fs.rmSync(manifestPath(dir))
  const error = capture(() => readStore(dir))
  assert.ok(error, '应抛错：内容与根索引声明不符')
  assert.match(messageOf(error), /hash 不符/u, `应说明 hash 不符：${messageOf(error)}`)
  assert.match(messageOf(error), /声明 [0-9a-f]{8}／实际 [0-9a-f]{8}/u, `应带声明/实际 hash 前 8 位：${messageOf(error)}`)
})

check('已提交缩族（文件 + 根索引同步、manifest 未写）：自愈为实际行数', () => {
  const dir = makeFlatLibrary()
  const index = readIndex(dir)
  const entry = index.families.find((item) => item.family === FAMILY_A)
  const file = path.join(libDir(dir), path.basename(String(entry.file)))
  const original = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, rowLines(original).slice(0, 1).join('\n') + '\n', 'utf8')
  syncEntry(entry, file)
  writeIndex(dir, index)
  assert.equal(totalRows(dir), 2, 'A 剩 1 行 + B 1 行 = 2')
})

check('已提交整族移除（文件删、根索引去条目、manifest 未写）：自愈为剩余行', () => {
  const dir = makeFlatLibrary()
  const index = readIndex(dir)
  const entry = index.families.find((item) => item.family === FAMILY_A)
  fs.rmSync(path.join(libDir(dir), path.basename(String(entry.file))))
  index.families = index.families.filter((item) => item !== entry)
  writeIndex(dir, index)
  assert.equal(totalRows(dir), 1, '只剩 B 的 1 行')
  assert.equal(shardNames(dir).length, 1, 'A 的族文件不应被找回')
})

check('外部追加行（未改索引）：自愈保留新增行', () => {
  const dir = makeFlatLibrary()
  const { file } = shardOf(dir, FAMILY_A)
  const extra = JSON.stringify({ id: 'ex_flat0004', typeId: 'ty_dev', family: FAMILY_A, intent: '外部追加', action: '手工 append' })
  fs.appendFileSync(file, `${extra}\n`, 'utf8')
  assert.equal(totalRows(dir), 4, '原 3 行 + 追加 1 行')
})

check('外进程锁忙 + 需要重建：降级读旧 manifest，不抛、不读到半态', () => {
  const dir = makeFlatLibrary()
  const { file } = shardOf(dir, FAMILY_A)
  const extra = JSON.stringify({ id: 'ex_flat0005', typeId: 'ty_dev', family: FAMILY_A, intent: '锁期间追加', action: '手工 append' })
  fs.appendFileSync(file, `${extra}\n`, 'utf8')
  const lock = fakeBusyLock(dir)
  const rows = readStore(dir).experiences.length
  assert.ok(rows >= 3, `至少读到旧 3 行，实际 ${rows}`)
  const declaredTotal = readJson(manifestPath(dir)).buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  assert.equal(declaredTotal, 3, '锁忙时不能重建 manifest（旧声明应保持 3）')
  assert.ok(fs.existsSync(lock), '读路径不应清掉别人的锁')
})

check('外进程锁忙 + manifest 丢失：明确报锁忙，不能读成空库', () => {
  const dir = makeFlatLibrary()
  fs.rmSync(manifestPath(dir))
  fakeBusyLock(dir)
  const error = capture(() => readStore(dir))
  assert.ok(error, '应抛错：manifest 缺失且自愈被锁跳过')
  assert.match(messageOf(error), /正被另一个进程写入/u, `应报锁忙：${messageOf(error)}`)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
