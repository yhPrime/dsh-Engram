/**
 * 0.27.0 P0 分族存储 —— R1 健壮性（边界 / 损坏 / 并发 / 中断 / 旧库兼容）。
 *
 * 只测「不静默丢行、不静默覆盖」这类硬约束；读写形状与布局细节由 family-store-0270 白盒覆盖。
 * 所有数据目录都建在 os.tmpdir()，不碰真实经验库；仓库内不写任何数据。
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { createTools } from '../engine.js'
import { readStore, writeStore } from '../store.js'
import { FAMILY_LAYOUT, familyRelPath } from '../shard-store.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function runMigrate(dir, extra = []) {
  return execFileSync(process.execPath, [MIGRATE, '--data-dir', dir, ...extra], { encoding: 'utf8' })
}

function manifestOf(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
}

/** 0.27.0 R1 命名：`library/<清洗 typeId>/<清洗族名(≤40 码点)>~<sha1前8>.jsonl`。 */
function familyFile(dir, typeId, family) {
  return path.join(dir, familyRelPath(typeId, family))
}

function familyBase(typeId, family) {
  return path.basename(familyRelPath(typeId, family))
}

function idsOf(store) {
  return store.experiences.map((row) => String(row.id)).sort()
}

function makeTools(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
}

function recordTool(dir) {
  return makeTools(dir).find((tool) => tool.name === 'engram_record')
}

function seedStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }],
    experiences: [
      { id: 'ex_push_a', typeId: 'ty_dev', family: '推送', intent: '推送发布 A', action: 'git push a', context: ['推送'] },
      { id: 'ex_push_b', typeId: 'ty_dev', family: '推送', intent: '推送发布 B', action: 'git push b', context: ['推送'] },
      { id: 'ex_unfiled', typeId: 'ty_dev', intent: '没有族键的经验', action: '记一条', context: [] },
    ],
  }
}

function emptyStore() {
  // 保留 ty_dev：空库迁移后 engram_record 用 typeName='开发' 时能解析到同一个分类，
  // 测试才能断言确定的 library/ty_dev/<族~hash>.jsonl 路径。
  return { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: [] }
}

/** 读一次，返回 {store, error}，让断言能带上观测值。 */
function tryRead(dir) {
  try {
    return { store: readStore(dir), error: null }
  } catch (error) {
    return { store: null, error }
  }
}

test('空库迁移：0 条也能切到 family/schema 3，且迁移后可正常写', () => {
  const dir = tempDir('engram-0270-r1-empty-')
  try {
    writeStore(dir, emptyStore())
    const before = manifestOf(dir)
    assert.equal(before.schema, 2, '前置：旧库应是 schema 2')
    assert.equal(before.buckets.length, 0)

    runMigrate(dir)
    const first = manifestOf(dir)
    assert.equal(first.schema, 3)
    assert.equal(first.layout, FAMILY_LAYOUT)
    assert.equal(first.buckets.length, 0)
    assert.equal(readStore(dir).experiences.length, 0)
    // 幂等：再跑一次迁移不报错、不造数据
    runMigrate(dir)
    assert.equal(manifestOf(dir).schema, 3)
    assert.equal(readStore(dir).experiences.length, 0)

    // 空库切布局后，engram_record 必须能正常落族（library 目录按需创建）
    const out = recordTool(dir).execute(
      { intent: '空库后的第一条推送', action: 'git push empty', context: ['推送'], typeName: '开发' },
      { agent: { id: 's1' } },
    )
    const back = readStore(dir)
    assert.equal(back.experiences.length, 1)
    assert.equal(String(back.experiences[0].id), String(out.id))
    assert.ok(fs.existsSync(familyFile(dir, 'ty_dev', '推送')), '新写入应落分族文件')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('只有未分族的库：迁移只生成未分族族文件，manifest 丢失后可重建', () => {
  const dir = tempDir('engram-0270-r1-unfiled-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'ex_u1', typeId: 'ty_dev', intent: '无动作标签一', action: '写文档', context: [] },
        { id: 'ex_u2', typeId: 'ty_dev', intent: '无动作标签二', action: '整理资料', context: [] },
        { id: 'ex_u3', typeId: 'ty_dev', intent: '无动作标签三', action: '做记录', context: [] },
      ],
    })
    runMigrate(dir)
    const typeDir = path.join(dir, 'library', 'ty_dev')
    const files = fs.readdirSync(typeDir)
    assert.ok(files.includes(familyBase('ty_dev', '未分族')), `应只有未分族文件，实际 ${files.join(', ')}`)
    assert.equal(files.filter((name) => name.endsWith('.jsonl')).length, 1)
    const index = JSON.parse(fs.readFileSync(path.join(typeDir, '_index.json'), 'utf8'))
    assert.equal(index.unfiled, 3)
    const manifest = manifestOf(dir)
    assert.ok(manifest.buckets.every((bucket) => bucket.family === '未分族'))
    assert.deepEqual(idsOf(readStore(dir)), ['ex_u1', 'ex_u2', 'ex_u3'])

    // 迁移后 manifest 丢失：从 library/ 重建仍要 0 丢行
    fs.rmSync(path.join(dir, 'manifest.json'))
    const rebuilt = readStore(dir)
    assert.deepEqual(idsOf(rebuilt), ['ex_u1', 'ex_u2', 'ex_u3'])
    const after = manifestOf(dir)
    assert.equal(after.layout, FAMILY_LAYOUT)
    assert.equal(after.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0), 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('族文件被截断（manifest 声明 count 与实际不符）→ 读库必须拒绝，不静默丢行', () => {
  const dir = tempDir('engram-0270-r1-truncate-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const file = familyFile(dir, 'ty_dev', '推送')
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '')
    assert.equal(lines.length, 2, '前置：推送族应有 2 行')
    fs.writeFileSync(file, `${lines[0]}\n`, 'utf8')

    const before = manifestOf(dir)
    const declaredBefore = before.buckets.find((bucket) => bucket.family === '推送')
    assert.equal(declaredBefore.count, 2)
    const { store, error } = tryRead(dir)
    const after = manifestOf(dir)
    const declaredAfter = after.buckets.find((bucket) => bucket.family === '推送')
    const ids = store === null ? [] : idsOf(store)

    assert.ok(
      error !== null,
      `截断族文件后 readStore 未报错：返回 ${ids.length} 条 [${ids.join(', ')}]；`
      + `manifest 的 推送 桶 count ${declaredBefore.count} → ${declaredAfter === undefined ? '整桶被除名' : declaredAfter.count}。`
      + '应按 D3 口径拒绝不完整快照，不能把丢行当成事实写回 manifest。',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('族文件损坏（非法 JSON 行）→ 读库必须报错并保留该族登记，不静默除名', () => {
  const dir = tempDir('engram-0270-r1-corrupt-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const file = familyFile(dir, 'ty_dev', '推送')
    fs.appendFileSync(file, '{"broken": ', 'utf8')

    const before = manifestOf(dir)
    assert.equal(before.buckets.find((bucket) => bucket.family === '推送').count, 2)
    const { store, error } = tryRead(dir)
    const after = manifestOf(dir)
    const ids = store === null ? [] : idsOf(store)
    const bucketKept = after.buckets.some((bucket) => bucket.family === '推送')

    assert.ok(
      error !== null,
      `损坏族文件被静默跳过：readStore 返回 ${ids.length} 条 [${ids.join(', ')}]（原 3 条）；`
      + `manifest 中 推送 族 ${bucketKept ? '仍在' : '已被除名'}。`
      + '损坏分片必须报错（带文件+行号），不能把整族当成不存在继续运行。',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('library 目录缺失但 manifest 存在 → 明确报错，不按空库继续', () => {
  const dir = tempDir('engram-0270-r1-nolib-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
    fs.rmSync(path.join(dir, 'library'), { recursive: true, force: true })
    const { error } = tryRead(dir)
    assert.ok(error !== null, 'library/ 被整目录删掉后 readStore 不能静默返回空库')
    assert.match(String(error.message), /拒绝|损坏|丢失|count/, `报错信息应能指出分片损坏/丢失，实际：${error.message}`)
    assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBefore, '拒绝时不应改写 manifest')
    assert.equal(fs.existsSync(path.join(dir, 'library')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('并发 10 次 engram_record（10 个进程）→ 不丢、不重、锁正常', { timeout: 120000 }, async () => {
  const dir = tempDir('engram-0270-r1-concurrent-')
  const childDir = tempDir('engram-0270-r1-child-')
  try {
    writeStore(dir, emptyStore(), { layout: FAMILY_LAYOUT })
    const engineUrl = pathToFileURL(path.join(ROOT, 'kernel', 'engine.js')).href
    const child = path.join(childDir, 'record.mjs')
    fs.writeFileSync(child, `
import { createTools } from ${JSON.stringify(engineUrl)}
const [dataDir, index] = process.argv.slice(2)
const tools = createTools({ dataDir, sessionsRoot: dataDir + '/sessions' }, (definition) => definition)
const record = tools.find((tool) => tool.name === 'engram_record')
try {
  const out = record.execute({ intent: '并发压测第' + index + '条推送', action: 'git push ' + index, context: ['推送'], typeName: '开发' }, { agent: { id: 's' + index } })
  console.log(JSON.stringify({ ok: true, id: out.id }))
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: String(error && error.message) }))
}
`, 'utf8')

    const runs = []
    for (let index = 0; index < 10; index += 1) {
      runs.push(new Promise((resolve) => {
        const childProcess = spawn(process.execPath, [child, dir, String(index)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        let out = ''
        let err = ''
        childProcess.stdout.on('data', (chunk) => { out += chunk })
        childProcess.stderr.on('data', (chunk) => { err += chunk })
        childProcess.on('close', (code) => resolve({ code, out: out.trim(), err: err.trim().slice(0, 300) }))
      }))
    }
    const results = await Promise.all(runs)
    const failed = results.filter((item) => item.code !== 0)
    assert.deepEqual(failed, [], `并发进程异常退出：${JSON.stringify(failed)}`)
    const receipts = results.map((item) => JSON.parse(item.out))
    assert.ok(receipts.every((item) => item.ok === true), `并发 engram_record 有失败：${JSON.stringify(receipts)}`)
    const receiptIds = receipts.map((item) => String(item.id))
    assert.equal(new Set(receiptIds).size, 10, '每条记录应拿到不同 id')

    const store = readStore(dir)
    assert.deepEqual(idsOf(store), [...receiptIds].sort(), '读回的行集合必须与 10 个回执一一对应（不丢不重）')
    const manifest = manifestOf(dir)
    assert.equal(manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0), 10)
    const lines = fs.readFileSync(familyFile(dir, 'ty_dev', '推送'), 'utf8').split('\n').filter((line) => line !== '')
    assert.equal(lines.length, 10)
    assert.equal(fs.existsSync(path.join(dir, 'exp-lib.json.lock')), false, '锁目录应在写完后清掉')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(childDir, { recursive: true, force: true })
  }
})

test('迁移中断（半迁移 + 删一个族文件）→ 旧库仍可全量读，重跑迁移可恢复', { timeout: 120000 }, () => {
  const dir = tempDir('engram-0270-r1-interrupt-')
  const migrated = tempDir('engram-0270-r1-interrupt-src-')
  try {
    const seed = seedStore()
    writeStore(dir, seed)
    const oldManifest = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
    // 造一份「完整迁移后」的 library/，再模拟 kill：只拷进去一半、且少一个族文件
    writeStore(migrated, seed)
    runMigrate(migrated)
    fs.cpSync(path.join(migrated, 'library'), path.join(dir, 'library'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'manifest.json'), oldManifest, 'utf8')
    fs.rmSync(familyFile(dir, 'ty_dev', '推送'))

    const halfState = tryRead(dir)
    assert.equal(halfState.error, null, `半迁移状态读库不应报错：${halfState.error && halfState.error.message}`)
    assert.deepEqual(idsOf(halfState.store), ['ex_push_a', 'ex_push_b', 'ex_unfiled'], '旧 manifest 还在时应完整读旧 buckets，不能少读')

    // 重跑迁移：按旧库全量重写新布局，缺掉的族文件应补回来
    runMigrate(dir)
    const manifest = manifestOf(dir)
    assert.equal(manifest.schema, 3)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.deepEqual(idsOf(readStore(dir)), ['ex_push_a', 'ex_push_b', 'ex_unfiled'])
    assert.ok(fs.existsSync(familyFile(dir, 'ty_dev', '推送')), '重跑迁移应补齐缺失的族文件')

    // 模拟 kill 留下的陈旧临时文件：下一次写盘要清掉（>10 分钟的 *.tmp）
    const typeDir = path.join(dir, 'library', 'ty_dev')
    const staleTemp = path.join(typeDir, `${familyBase('ty_dev', '推送')}.deadbeef.tmp`)
    fs.writeFileSync(staleTemp, '{"partial":', 'utf8')
    const old = new Date(Date.now() - 20 * 60 * 1000)
    fs.utimesSync(staleTemp, old, old)
    recordTool(dir).execute(
      { intent: '迁移中断后补记一条推送', action: 'git push after kill', context: ['推送'], typeName: '开发' },
      { agent: { id: 's1' } },
    )
    assert.equal(fs.existsSync(staleTemp), false, '写盘应清掉崩溃残留的 *.tmp')
    assert.equal(readStore(dir).experiences.length, 4)

    // 旧 buckets/ 按计划书 §14.7 保留一个版本周期（迁移不删），但读路径不得再读它
    const bucketFiles = fs.readdirSync(path.join(dir, 'buckets')).filter((name) => name.endsWith('.jsonl'))
    assert.ok(bucketFiles.length > 0, '旧 buckets 应保留（回退用），迁移不应删除')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(migrated, { recursive: true, force: true })
  }
})

test('族名为空 / 全空格 / 超长 / 非法字符 → 全部落盘且能完整读回', () => {
  const dir = tempDir('engram-0270-r1-names-')
  try {
    const long = '族'.repeat(100)
    const rows = [
      { id: 'ex_blank', typeId: 'ty_dev', family: '', intent: '空族名' },
      { id: 'ex_spaces', typeId: 'ty_dev', family: '   ', intent: '全空格族名' },
      { id: 'ex_long', typeId: 'ty_dev', family: long, intent: '超长族名' },
      { id: 'ex_illegal', typeId: 'ty_dev', family: 'a/b:c*?"<>|', intent: '非法字符族名' },
      { id: 'ex_ctrl', typeId: 'ty_dev', family: `x${String.fromCharCode(0)}y`, intent: '控制字符族名' },
    ]
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })
    const typeDir = path.join(dir, 'library', 'ty_dev')
    const names = fs.readdirSync(typeDir).filter((name) => name.endsWith('.jsonl'))
    assert.ok(names.includes(familyBase('ty_dev', '未分族')), `空族名/全空格必须落未分族，实际文件：${names.join(', ')}`)
    for (const name of names) {
      assert.ok(Buffer.byteLength(name, 'utf8') <= 240, `族文件名过长（Windows 单段上限 255 字节）：${name}`)
    }
    assert.deepEqual(idsOf(readStore(dir)), rows.map((row) => row.id).sort())
    // 再读一次确认不是读取时偶然拼接出来的
    assert.equal(readStore(dir).experiences.length, rows.length)
    const byId = new Map(readStore(dir).experiences.map((row) => [row.id, row]))
    assert.equal(byId.get('ex_long').family, long, '超长族名应保留原始 family 字段')
    assert.equal(byId.get('ex_illegal').family, 'a/b:c*?"<>|')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('族名清洗后撞同一文件名（a/b vs a:b、空族 vs ..）→ 不允许互相覆盖丢行', () => {
  const dir = tempDir('engram-0270-r1-collide-')
  try {
    const rows = [
      { id: 'ex_slash', typeId: 'ty_dev', family: 'a/b', intent: '斜杠族' },
      { id: 'ex_colon', typeId: 'ty_dev', family: 'a:b', intent: '冒号族' },
      { id: 'ex_dotdot', typeId: 'ty_dev', family: '..', intent: '双点族' },
      { id: 'ex_unfiled', typeId: 'ty_dev', family: '   ', intent: '未分族' },
    ]
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })
    const typeDir = path.join(dir, 'library', 'ty_dev')
    const files = fs.readdirSync(typeDir).filter((name) => name.endsWith('.jsonl'))
    const ids = idsOf(readStore(dir))
    const missing = rows.map((row) => row.id).filter((id) => !ids.includes(id))
    assert.equal(
      ids.length,
      rows.length,
      `族名清洗碰撞导致静默丢行：写入 ${rows.length} 条只读回 ${ids.length} 条（缺 ${missing.join(', ')}）；`
      + `文件：${files.join(', ')}。不同族必须映射到不同文件（或先归一到同一族再合并写），不能后写覆盖先写。`,
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('manifest schema 2（旧布局）仍能读，且读路径不改写旧库', () => {
  const dir = tempDir('engram-0270-r1-schema2-')
  try {
    writeStore(dir, seedStore())
    const before = manifestOf(dir)
    assert.equal(before.schema, 2, '旧写路径应产出 schema 2')
    assert.equal(before.layout, undefined)
    const manifestPath = path.join(dir, 'manifest.json')
    const manifestBytes = fs.readFileSync(manifestPath, 'utf8')
    const bucketNames = fs.readdirSync(path.join(dir, 'buckets')).sort()
    assert.ok(bucketNames.some((name) => name.endsWith('.jsonl')))
    assert.equal(fs.existsSync(path.join(dir, 'library')), false, '没迁移的旧库不应凭空出现 library/')

    assert.deepEqual(idsOf(readStore(dir)), ['ex_push_a', 'ex_push_b', 'ex_unfiled'])
    assert.equal(fs.readFileSync(manifestPath, 'utf8'), manifestBytes, '只读路径不应改写旧 manifest')
    assert.deepEqual(fs.readdirSync(path.join(dir, 'buckets')).sort(), bucketNames, '只读路径不应改旧 buckets')
    assert.equal(fs.existsSync(path.join(dir, 'library')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('manifest 丢失后从 library/ 重建 → 仍应是 schema 3 + layout=family', () => {
  const dir = tempDir('engram-0270-r1-schemarebuild-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const first = manifestOf(dir)
    assert.equal(first.schema, 3)
    assert.equal(first.layout, FAMILY_LAYOUT)
    assert.equal(first.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0), 3)
    fs.rmSync(path.join(dir, 'manifest.json'))
    assert.deepEqual(idsOf(readStore(dir)), ['ex_push_a', 'ex_push_b', 'ex_unfiled'])
    const rebuilt = manifestOf(dir)
    assert.equal(
      rebuilt.schema,
      3,
      `从 library/ 重建的 manifest 掉回了 schema ${rebuilt.schema}（layout=${rebuilt.layout}）；`
      + '0.27 布局的切换标记是 schema 3 + layout=family，重建必须保持同一份契约。',
    )
    assert.equal(rebuilt.layout, FAMILY_LAYOUT)
    assert.equal(rebuilt.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0), 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('单族超过 2 MiB 拆片后，manifest 丢失重建仍保持族名与总条数', () => {
  const dir = tempDir('engram-0270-r1-chunk-')
  try {
    const rows = []
    for (let index = 0; index < 30; index += 1) {
      rows.push({ id: `ex_big_${index}`, typeId: 'ty_dev', family: '大族', intent: `大族第 ${index} 条`, note: 'x'.repeat(90000) })
    }
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })
    const first = manifestOf(dir)
    assert.ok(first.buckets.length >= 2, `前置：2 MiB 应触发拆片，实际 ${first.buckets.length} 个桶`)
    assert.ok(first.buckets.every((bucket) => bucket.family === '大族'), '写盘时拆片桶的 family 应都是大族')

    fs.rmSync(path.join(dir, 'manifest.json'))
    const back = readStore(dir)
    assert.equal(back.experiences.length, rows.length, 'manifest 丢失后重建不能少行')
    const rebuilt = manifestOf(dir)
    const observed = rebuilt.buckets.map((bucket) => `${path.basename(bucket.file)}:${bucket.family}`)
    assert.ok(
      rebuilt.buckets.every((bucket) => bucket.family === '大族'),
      `重建后分片桶的 family 被写成了文件名而不是族名：[${observed.join(', ')}]（行内 family 仍是 大族）`,
    )
    assert.equal(rebuilt.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0), rows.length)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('迁移后旧 buckets 保留但读路径不再读它（不重复计数）', () => {
  const dir = tempDir('engram-0270-r1-stalebucket-')
  try {
    writeStore(dir, seedStore())
    runMigrate(dir)
    const beforeIds = idsOf(readStore(dir))
    assert.deepEqual(beforeIds, ['ex_push_a', 'ex_push_b', 'ex_unfiled'])

    // 往旧桶追加一行「迁移后已被新布局接管」的旧数据：读路径必须忽略它
    const bucketFile = path.join(dir, 'buckets', fs.readdirSync(path.join(dir, 'buckets')).find((name) => name.endsWith('.jsonl')))
    fs.appendFileSync(bucketFile, `${JSON.stringify({ id: 'ex_stale', typeId: 'ty_dev', intent: '旧桶残留' })}\n`, 'utf8')
    const after = readStore(dir)
    assert.deepEqual(idsOf(after), beforeIds, '迁移后的读路径必须只认 library/，不能把旧 buckets 再算一遍')
    assert.equal(after.experiences.some((row) => row.id === 'ex_stale'), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('迁移后族文件被删（半写模拟）→ 读库必须拒绝重建，不得静默把该族除名', () => {
  const dir = tempDir('engram-0270-r1-deleted-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const before = manifestOf(dir)
    assert.equal(before.buckets.find((bucket) => bucket.family === '推送').count, 2)
    fs.rmSync(familyFile(dir, 'ty_dev', '推送'))

    const { store, error } = tryRead(dir)
    const after = manifestOf(dir)
    const ids = store === null ? [] : idsOf(store)
    const bucketKept = after.buckets.some((bucket) => bucket.family === '推送')
    assert.ok(
      error !== null,
      `删掉族文件后 readStore 未报错：返回 ${ids.length} 条 [${ids.join(', ')}]；`
      + `manifest 中 推送 族 ${bucketKept ? '仍在' : '已被静默除名'}。`
      + '迁移中断/半写留下的缺文件必须拒绝重建（旧布局 D3 口径），否则丢行会被写进新 manifest。',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
