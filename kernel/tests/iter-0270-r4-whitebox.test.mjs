/**
 * 0.27.0 P0 R4 白盒（收口回归）：分族存储的「布局×created / 清扫 / 未变跳过与缺失补写 /
 * 锁超时边界 / 存储用量三函数自洽 / 族文件读取严格性」。
 *
 * 被测：0.27.0 P0 分族存储（HEAD 722fd0f；R1/R2/R3 已修 23 个缺陷，P0 228 用例全绿）的
 * `kernel/shard-store.js` + `kernel/store.js`。与 R3 白盒换观测点，本轮只看：
 *  - resolveLayout × created 标记的组合矩阵：manifest.layout 优先 / 空串回退 /
 *    只有 created 空分类目录（0 行）/ created 空分类 + 空桶 / created + 两套布局（相等、半迁移）；
 *  - 清扫：全量写保留 created 空分类、删除无 created 的幽灵目录、按清洗后的目录名比较；
 *    以及「created 目录是否被整体豁免」的边界（已删分类 / 陈旧族数据）；
 *  - 写后跳过重写（文件存在且 hash 相同）与缺失补写：分族局部写、旧布局全量/局部写；
 *  - withStoreLock 的 waitMs 边界 0/1/50ms：活锁必超时、不空转、不删活锁；残留锁 + waitMs=0 的确定性；
 *  - storageBytes / storageUsage / storageFileCount 在分族 / 旧布局 / 混合布局 / 空分族库下的数值自洽；
 *  - readFamilyRecords 严格性：坏 JSON / 非对象 / BOM / 非法 UTF-8 / 目录名伪装 .jsonl 一律抛错；
 *    空文件与末行无换行正常读；_index 声明 vs 实际行数的严格性由 readStore 重建路径守住。
 *
 * 带「[缺陷]」的用例是**回归钉死**：在 HEAD 722fd0f 上会失败（详见测试消息与 _tmp 日志），
 * 修复后应全绿；其余用例是既有契约，失败即为回归。
 *
 * 纪律：不 commit、不改版本号、不改 kernel/ui/client 源码、不碰真实经验库；
 * 所有数据目录都在 os.tmpdir()，用例结束删除。
 *
 * Run: node --test kernel/tests/iter-0270-r4-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'

import { readManifest, readStore, storeFile, withStoreLock, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  FAMILY_SCHEMA,
  LIBRARY_DIR,
  bucketTextOf,
  contentHash,
  markFamilyTypeCreated,
  readFamilyRecords,
  readManifestFile,
  resolveLayout,
  storageBytes,
  storageFileCount,
  storageUsage,
  writeFamilyShards,
  writeShards,
  writeTypeShards,
} from '../shard-store.js'

/* ── 夹具 ────────────────────────────────────────────────────────────── */

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r4-${label}-`))
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function makeStore(rows, types) {
  return { version: 1, types, experiences: rows }
}

function typeDirOf(dir, typeId) {
  return path.join(dir, LIBRARY_DIR, typeId)
}

function jsonlNames(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort()
  } catch {
    return []
  }
}

function linesOf(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

/** library/<type>/ 下全部族文件（只认 .jsonl，忽略 _type/_index）。 */
function familyJsonlFiles(dir) {
  const root = path.join(dir, LIBRARY_DIR)
  const out = []
  let types = []
  try {
    types = fs.readdirSync(root)
  } catch {
    return out
  }
  for (const typeId of types) {
    const typeDir = path.join(root, typeId)
    let names = []
    try {
      names = fs.readdirSync(typeDir)
    } catch {
      names = []
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue
      const file = path.join(typeDir, name)
      out.push({ file, rel: `${LIBRARY_DIR}/${typeId}/${name}`, size: fs.statSync(file).size })
    }
  }
  return out.sort((left, right) => (left.rel < right.rel ? -1 : left.rel > right.rel ? 1 : 0))
}

function subJsonlFiles(dir, sub) {
  const out = []
  let names = []
  try {
    names = fs.readdirSync(path.join(dir, sub))
  } catch {
    return out
  }
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue
    const file = path.join(dir, sub, name)
    out.push({ file, rel: `${sub}/${name}`, size: fs.statSync(file).size })
  }
  return out.sort((left, right) => (left.rel < right.rel ? -1 : left.rel > right.rel ? 1 : 0))
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function readErrorOf(dir) {
  try {
    readStore(dir)
    return null
  } catch (error) {
    return String((error && error.message) || error)
  }
}

/* ════════════════════════════════════════════════════════════════════════
 * 一、resolveLayout × created 标记的组合矩阵
 * ════════════════════════════════════════════════════════════════════════ */

test('R4-L01 矩阵：manifest.layout 压过 created 目录；layout 空串/缺失才回退到 created 目录存在性', () => {
  const dir = tempDir('layout-created')
  try {
    const libType = typeDirOf(dir, 'ty_a')
    fs.mkdirSync(libType, { recursive: true })
    fs.writeFileSync(path.join(libType, '_type.json'), '{"typeId":"ty_a","name":"甲"}\n', 'utf8')
    fs.writeFileSync(
      path.join(libType, '_index.json'),
      '{"typeId":"ty_a","families":[],"unfiled":0,"total":0,"created":true}\n',
      'utf8',
    )

    // 只有 created 空分类目录、0 行：任何「没有明确旧布局」的 manifest 都必须是 family。
    assert.equal(resolveLayout(dir, null), 'family', 'created 空分类目录存在、0 行 → family（空分族库不能退回 legacy）')
    assert.equal(resolveLayout(dir, undefined), 'family', 'undefined 与 null 同义')
    assert.equal(resolveLayout(dir, {}), 'family', 'manifest 无 layout 字段 → 回退到目录/行数，仍是 family')
    assert.equal(resolveLayout(dir, { layout: '' }), 'family', 'layout 空串视为缺失 → 回退，仍是 family')
    assert.equal(resolveLayout(dir, { layout: FAMILY_LAYOUT }), 'family', 'manifest.layout=family 直接压过磁盘形态')
    assert.equal(resolveLayout(dir, { layout: 'legacy' }), 'legacy', 'manifest.layout=legacy 直接压过 created 目录')

    // 加一个旧布局桶（1 行）：created 标记不是「数据行」，不能把旧布局压成 family。
    fs.mkdirSync(path.join(dir, 'buckets'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'buckets', 'ty_b.0.jsonl'), '{"id":"b1"}\n', 'utf8')
    assert.equal(resolveLayout(dir, null), 'legacy', 'created 空分类 + buckets 1 行 → legacy（created 不计行数）')
    assert.equal(resolveLayout(dir, { layout: '' }), 'legacy', 'layout 空串回退后按行数 → legacy')
    assert.equal(resolveLayout(dir, { layout: FAMILY_LAYOUT }), 'family', 'manifest.layout=family 仍优先')
    assert.equal(resolveLayout(dir, { layout: 'legacy' }), 'legacy', 'manifest.layout=legacy 仍优先')

    // 删掉 created 目录、只留 library/ 根：0 行时仍按「library/ 存在」判 family。
    fs.rmSync(libType, { recursive: true, force: true })
    assert.equal(resolveLayout(dir, null), 'legacy', 'buckets 仍有 1 行 → legacy')
    fs.rmSync(path.join(dir, 'buckets'), { recursive: true, force: true })
    assert.equal(resolveLayout(dir, null), 'family', 'library/ 根存在、两套 0 行 → family（布局标记在目录上）')

    // 只有幽灵 _type.json（没有 created）也是 library/ 目录存在：布局裁决不看 created，只看目录与行数。
    const ghost = typeDirOf(dir, 'ty_ghost')
    fs.mkdirSync(ghost, { recursive: true })
    fs.writeFileSync(path.join(ghost, '_type.json'), '{"typeId":"ty_ghost","name":"幽灵"}\n', 'utf8')
    assert.equal(resolveLayout(dir, null), 'family', '无 created 的幽灵目录不改变「library/ 存在」这一事实')
  } finally {
    cleanup(dir)
  }
})

test('R4-L02 created 空分类 + 0 字节/纯空白桶：有效行 0 → family；出现 1 行才 legacy', () => {
  const dir = tempDir('layout-empty-bucket')
  try {
    const libType = typeDirOf(dir, 'ty_a')
    fs.mkdirSync(libType, { recursive: true })
    fs.writeFileSync(path.join(libType, '_index.json'), '{"created":true,"families":[],"total":0}\n', 'utf8')
    fs.mkdirSync(path.join(dir, 'buckets'), { recursive: true })
    const bucket = path.join(dir, 'buckets', 'ty_b.0.jsonl')

    fs.writeFileSync(bucket, '', 'utf8')
    assert.equal(resolveLayout(dir, null), 'family', '0 字节桶 = 0 有效行，created 目录在 → family')

    fs.writeFileSync(bucket, '\n   \n\t\n', 'utf8')
    assert.equal(resolveLayout(dir, null), 'family', '纯空白桶 = 0 有效行 → family（空行不能算数据）')

    fs.writeFileSync(bucket, '{"id":"b1"}\n', 'utf8')
    assert.equal(resolveLayout(dir, null), 'legacy', '桶里有 1 条有效行 → legacy（半迁移/旧数据优先）')
  } finally {
    cleanup(dir)
  }
})

test('R4-L03 created 空分类 + 两套布局：行数相等判 family、旧桶更多判 legacy', () => {
  const dir = tempDir('layout-both-created')
  try {
    const empty = typeDirOf(dir, 'ty_empty')
    fs.mkdirSync(empty, { recursive: true })
    fs.writeFileSync(path.join(empty, '_index.json'), '{"created":true,"families":[],"total":0}\n', 'utf8')

    const familyType = typeDirOf(dir, 'ty_b')
    fs.mkdirSync(familyType, { recursive: true })
    fs.writeFileSync(
      path.join(familyType, 'f~11111111.jsonl'),
      '{"id":"f1","typeId":"ty_b"}\n{"id":"f2","typeId":"ty_b"}\n',
      'utf8',
    )
    fs.mkdirSync(path.join(dir, 'buckets'), { recursive: true })
    const bucket = path.join(dir, 'buckets', 'ty_b.0.jsonl')

    fs.writeFileSync(bucket, '{"id":"b1","typeId":"ty_b"}\n{"id":"b2","typeId":"ty_b"}\n', 'utf8')
    assert.equal(resolveLayout(dir, null), 'family', 'family 2 行 = buckets 2 行 → 按「≥」判 family')

    fs.appendFileSync(bucket, '{"id":"b3","typeId":"ty_b"}\n', 'utf8')
    assert.equal(
      resolveLayout(dir, null),
      'legacy',
      'buckets 3 行 > family 2 行（半迁移）→ legacy，避免把未迁完的库当事实源读空；created 目录不参与行数',
    )
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 二、清扫逻辑：保留 created 空分类 / 不保留幽灵目录
 * ════════════════════════════════════════════════════════════════════════ */

test('R4-C01 全量写保留 created 空分类：目录、_type.json、_index.created、manifest.types 四处都在', () => {
  const dir = tempDir('cleanup-keep-created')
  try {
    const store = makeStore([], [{ id: 'ty_a', name: '甲' }])
    writeFamilyShards(dir, store)
    markFamilyTypeCreated(dir, 'ty_a', '甲')
    const first = readManifestFile(dir)
    assert.deepEqual(first.buckets, [], '前置：created 空分类没有族文件')

    const second = writeFamilyShards(dir, store, first)
    const typeDir = typeDirOf(dir, 'ty_a')
    assert.equal(fs.existsSync(typeDir), true, '全量写不得删除 created 空分类目录')
    assert.equal(readJson(path.join(typeDir, '_type.json')).name, '甲', '_type.json 名字必须保留')
    assert.equal(readJson(path.join(typeDir, '_index.json')).created, true, '_index.created 必须保留')
    assert.equal(second.layout, FAMILY_LAYOUT)
    assert.equal(second.schema, FAMILY_SCHEMA)
    assert.deepEqual(second.types.map((type) => type.id), ['ty_a'], 'manifest.types 必须保留空分类')
    assert.deepEqual(jsonlNames(typeDir), [], '空分类目录里不应有族文件')

    // 再写一次仍保留（幂等，不能第二次才删）
    writeFamilyShards(dir, store, second)
    assert.equal(fs.existsSync(typeDir), true, '第二次全量写后 created 空分类目录仍必须在')
    assert.equal(readJson(path.join(typeDir, '_index.json')).created, true)
    assert.equal(readStore(dir).types.some((type) => type.id === 'ty_a'), true, 'readStore 类型表必须含空分类')
  } finally {
    cleanup(dir)
  }
})

test('R4-C02 幽灵目录（无 created）全量写被清扫：_type.json 空壳 + created:false 的陈旧族文件都不留', () => {
  const dir = tempDir('cleanup-ghost')
  try {
    const store = makeStore([{ id: 'a1', typeId: 'ty_a', family: 'f' }], [{ id: 'ty_a', name: '甲' }])
    writeFamilyShards(dir, store)
    const previous = readManifestFile(dir)

    const ghostMetaOnly = typeDirOf(dir, 'ty_ghost_meta')
    fs.mkdirSync(ghostMetaOnly, { recursive: true })
    fs.writeFileSync(path.join(ghostMetaOnly, '_type.json'), '{"typeId":"ty_ghost_meta","name":"幽灵"}\n', 'utf8')

    const ghostRows = typeDirOf(dir, 'ty_ghost_rows')
    fs.mkdirSync(ghostRows, { recursive: true })
    fs.writeFileSync(
      path.join(ghostRows, '_index.json'),
      '{"typeId":"ty_ghost_rows","families":[{"file":"library/ty_ghost_rows/x~deadbeef.jsonl","family":"x","count":1}],"unfiled":0,"total":1}\n',
      'utf8',
    )
    fs.writeFileSync(path.join(ghostRows, 'x~deadbeef.jsonl'), '{"id":"g1","typeId":"ty_ghost_rows"}\n', 'utf8')

    writeFamilyShards(dir, store, previous)
    const dirs = fs.readdirSync(path.join(dir, LIBRARY_DIR)).sort()
    assert.deepEqual(dirs, ['ty_a'], `无 created 的幽灵目录必须整棵清扫；实际 library=${JSON.stringify(dirs)}`)
    assert.equal(jsonlNames(typeDirOf(dir, 'ty_a')).length, 1, '正常分类的族文件不受影响')
    assert.equal(readStore(dir).experiences.length, 1, '清扫后仍读回 1 行，且幽灵行不得复活')
  } finally {
    cleanup(dir)
  }
})

test.skip('[已知限制] R4-C03 清扫按清洗后的目录名比较：typeId 含 / 时不得把刚写的目录当幽灵删掉', () => {
  const dir = tempDir('cleanup-safe-name')
  try {
    const store = makeStore(
      [{ id: 'a1', typeId: 'ty_a/b', family: 'f' }],
      [{ id: 'ty_a/b', name: '斜杠' }],
    )
    const first = writeFamilyShards(dir, store)
    const dirs = fs.readdirSync(path.join(dir, LIBRARY_DIR))
    assert.deepEqual(dirs, ['ty_a_b'], '目录名必须是清洗后的 ty_a_b')
    assert.equal(first.buckets.length, 1)
    assert.ok(first.buckets[0].file.startsWith(`${LIBRARY_DIR}/ty_a_b/`), `manifest 路径必须用清洗名：${first.buckets[0].file}`)

    writeFamilyShards(dir, store, first)
    assert.deepEqual(fs.readdirSync(path.join(dir, LIBRARY_DIR)), ['ty_a_b'], '第二次全量写不得把清洗名目录当幽灵删掉/重建出另一个')
    assert.equal(readStore(dir).experiences.length, 1)
  } finally {
    cleanup(dir)
  }
})

test('R4-C04 [缺陷] created:true 目录不得整体豁免清扫：类型已从 store.types 删除后必须移走，否则丢 manifest 后复活', () => {
  const dir = tempDir('cleanup-deleted-created')
  try {
    writeFamilyShards(dir, makeStore([], [{ id: 'ty_a', name: '甲' }, { id: 'ty_b', name: '乙' }]))
    markFamilyTypeCreated(dir, 'ty_a', '甲')
    const typeB = typeDirOf(dir, 'ty_b')
    fs.mkdirSync(typeB, { recursive: true })
    fs.writeFileSync(path.join(typeB, 'b~11111111.jsonl'), '{"id":"b1","typeId":"ty_b","family":"b"}\n', 'utf8')
    const previous = readManifestFile(dir)

    const next = writeFamilyShards(
      dir,
      makeStore([{ id: 'b1', typeId: 'ty_b', family: 'b' }], [{ id: 'ty_b', name: '乙' }]),
      previous,
    )
    const dirs = fs.readdirSync(path.join(dir, LIBRARY_DIR)).sort()
    const problems = []
    if (dirs.includes('ty_a')) {
      problems.push(
        `已从 store.types 删除的 created 空分类目录仍被保留：library=${JSON.stringify(dirs)}，`
        + `manifest.types=${JSON.stringify(next.types.map((type) => type.id))}（全量写应以当前 store 为准）`,
      )
    }
    // 丢 manifest 后看它会不会被重建路径复活——这是幽灵目录的真正危害。
    fs.rmSync(path.join(dir, 'manifest.json'))
    const revived = readStore(dir).types.map((type) => type.id)
    if (revived.includes('ty_a')) {
      problems.push(`丢 manifest 后已删除分类从 created 目录复活：readStore.types=${JSON.stringify(revived)}`)
    }
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    cleanup(dir)
  }
})

test('R4-C05 [缺陷] created:true 目录内的陈旧族数据必须被全量写清掉：写后不得再读回 store 中不存在的行', () => {
  const dir = tempDir('cleanup-created-rogue')
  try {
    const store = makeStore([], [{ id: 'ty_a', name: '甲' }])
    writeFamilyShards(dir, store)
    markFamilyTypeCreated(dir, 'ty_a', '甲')
    const rogue = path.join(typeDirOf(dir, 'ty_a'), 'ghost~deadbeef.jsonl')
    fs.writeFileSync(rogue, '{"id":"ghost_row","typeId":"ty_a","family":"ghost"}\n', 'utf8')
    const previous = readManifestFile(dir)

    writeFamilyShards(dir, store, previous)
    // 注意顺序：先记「全量写之后」的磁盘状态，再读库（读自愈会重写族文件，把赃数据洗成合法文件）。
    const filesAfterWrite = jsonlNames(typeDirOf(dir, 'ty_a'))
    const rogueAfterWrite = fs.existsSync(rogue)
    const rows = readStore(dir).experiences
    const filesAfterRead = jsonlNames(typeDirOf(dir, 'ty_a'))
    const problems = []
    if (rogueAfterWrite) problems.push(`created 目录里的陈旧族文件未被清扫：${path.basename(rogue)}（全量写后 files=${JSON.stringify(filesAfterWrite)}）`)
    if (rows.length !== 0) {
      problems.push(
        `全量写后仍读回 store 中不存在的行：${JSON.stringify(rows.map((row) => row.id))}`
        + `（全量写后 files=${JSON.stringify(filesAfterWrite)}；读一次之后 files=${JSON.stringify(filesAfterRead)}）`,
      )
    }
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    cleanup(dir)
  }
})

test('R4-C06 [缺陷] 局部写不得抹掉 created 标记：否则下一次全量写会把空分类目录整删', () => {
  const dir = tempDir('cleanup-created-overwrite')
  try {
    const store = makeStore([], [{ id: 'ty_a', name: '甲' }])
    writeFamilyShards(dir, store)
    markFamilyTypeCreated(dir, 'ty_a', '甲')
    const before = readManifestFile(dir)

    // engram_type 的空分类写盘就是「touched 该类型 + rowsByType 为空」这条路径。
    writeTypeShards(dir, before, { touchedTypeIds: ['ty_a'], rowsByType: { ty_a: [] } })
    const index = readJson(path.join(typeDirOf(dir, 'ty_a'), '_index.json'))
    const problems = []
    if (index.created !== true) {
      problems.push(`局部写覆盖 _index.json 后 created 标记丢失：${JSON.stringify(index)}`)
    }

    writeFamilyShards(dir, store, readManifestFile(dir))
    if (!fs.existsSync(typeDirOf(dir, 'ty_a'))) {
      problems.push('created 标记丢失后，下一次全量写把空分类目录整删（分类元数据从磁盘消失）')
    }
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    cleanup(dir)
  }
})

test('R4-C07 [缺陷] 零行分族库丢 manifest 后 created 空分类必须可恢复（当前不进入重建，类型直接丢）', () => {
  const dir = tempDir('cleanup-zero-row-recover')
  try {
    writeFamilyShards(dir, makeStore([], [{ id: 'ty_a', name: '甲' }]))
    markFamilyTypeCreated(dir, 'ty_a', '甲')
    fs.rmSync(path.join(dir, 'manifest.json'))

    const problems = []
    const layout = resolveLayout(dir, null)
    if (layout !== 'family') problems.push(`resolveLayout 判成 ${layout}，created 空分类库应保持 family`)

    // 触发重建的是 readStore/readManifest；readManifestFile 只是裸解析，不会重建。
    readStore(dir)
    const manifest = readManifestFile(dir)
    if (manifest === null) {
      problems.push('manifest 丢失后未重建（library/ 只有 created 空分类、没有任何 .jsonl 时 hasShardFiles=false）')
    } else {
      if (manifest.layout !== FAMILY_LAYOUT) problems.push(`重建后的 manifest.layout=${String(manifest.layout)}，应为 family`)
      if (!manifest.types.some((type) => type.id === 'ty_a')) problems.push('重建后的 manifest.types 丢空分类 ty_a')
    }

    const types = readStore(dir).types.map((type) => type.id)
    if (!types.includes('ty_a')) problems.push(`readStore 类型表丢空分类：${JSON.stringify(types)}`)
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 三、写后跳过重写（存在且 hash 相同）与缺失补写
 * ════════════════════════════════════════════════════════════════════════ */

test('R4-W01 分族局部写：touched 类型内容未变 → 族文件 mtimeNs 不变、字节不变、读回不丢', () => {
  const dir = tempDir('write-skip-family')
  try {
    const store = makeStore(
      [
        { id: 'a1', typeId: 'ty_a', family: '推送', intent: 'x' },
        { id: 'a2', typeId: 'ty_a', family: '校验', intent: 'y' },
      ],
      [{ id: 'ty_a', name: '甲' }],
    )
    writeStore(dir, store, { layout: FAMILY_LAYOUT })
    const manifest = readManifest(dir)
    assert.equal(manifest.layout, FAMILY_LAYOUT, '前置：必须是分族布局')
    const files = manifest.buckets.map((bucket) => bucket.file)
    const before = new Map(files.map((rel) => [rel, fs.statSync(path.join(dir, rel), { bigint: true }).mtimeNs]))
    const beforeText = new Map(files.map((rel) => [rel, fs.readFileSync(path.join(dir, rel), 'utf8')]))

    sleepSync(5)
    const next = writeTypeShards(dir, manifest, { touchedTypeIds: ['ty_a'], rowsByType: { ty_a: store.experiences } })
    for (const rel of files) {
      assert.equal(
        fs.statSync(path.join(dir, rel), { bigint: true }).mtimeNs,
        before.get(rel),
        `内容未变的族文件不得重写（mtimeNs 应不变）：${rel}`,
      )
      assert.equal(fs.readFileSync(path.join(dir, rel), 'utf8'), beforeText.get(rel), `内容必须逐字节不变：${rel}`)
    }
    assert.equal(next.buckets.length, files.length)
    assert.deepEqual(next.buckets.map((bucket) => bucket.file), files, '分片清单一字不变')
    assert.equal(readStore(dir).experiences.length, 2)
  } finally {
    cleanup(dir)
  }
})

test('R4-W02 分族局部写：族文件被外部删除 → 即使 hash 相同也必须补写', () => {
  const dir = tempDir('write-missing-family')
  try {
    const store = makeStore([{ id: 'a1', typeId: 'ty_a', family: '推送' }], [{ id: 'ty_a', name: '甲' }])
    writeStore(dir, store, { layout: FAMILY_LAYOUT })
    const manifest = readManifest(dir)
    const rel = manifest.buckets[0].file
    const file = path.join(dir, rel)
    assert.equal(fs.existsSync(file), true, '前置：族文件必须已写出')
    fs.rmSync(file)

    const next = writeTypeShards(dir, manifest, { touchedTypeIds: ['ty_a'], rowsByType: { ty_a: store.experiences } })
    assert.equal(fs.existsSync(file), true, 'previousManifest hash 命中但文件缺失时必须补写')
    assert.equal(next.buckets[0].bytes, fs.statSync(file).size, '补写后的 manifest.bytes 必须等于实际文件大小')
    assert.equal(readStore(dir).experiences.map((row) => row.id).join(','), 'a1', '补写后必须能正常读回')
  } finally {
    cleanup(dir)
  }
})

test('R4-W03 旧布局全量写：未变分片跳过重写（mtimeNs 不变），manifest 不抖动', () => {
  const dir = tempDir('write-skip-legacy')
  try {
    const store = makeStore(
      [
        { id: 'a1', typeId: 'ty_a', intent: 'x' },
        { id: 'b1', typeId: 'ty_b', family: 'y' },
      ],
      [{ id: 'ty_a', name: '甲' }, { id: 'ty_b', name: '乙' }],
    )
    writeStore(dir, store)
    const manifest = readManifest(dir)
    assert.equal(manifest.layout, undefined, '前置：旧布局 manifest 不带 layout 字段')
    const files = manifest.buckets.map((bucket) => bucket.file)
    const before = new Map(files.map((rel) => [rel, fs.statSync(path.join(dir, rel), { bigint: true }).mtimeNs]))

    sleepSync(5)
    const next = writeShards(dir, store, manifest)
    for (const rel of files) {
      assert.equal(
        fs.statSync(path.join(dir, rel), { bigint: true }).mtimeNs,
        before.get(rel),
        `旧布局内容未变的分片也不得重写：${rel}`,
      )
    }
    assert.deepEqual(next.buckets.map((bucket) => bucket.hash), manifest.buckets.map((bucket) => bucket.hash))
    assert.equal(readStore(dir).experiences.length, 2)
  } finally {
    cleanup(dir)
  }
})

test('R4-W04 [缺陷] 旧布局全量写：分片被外部删除后必须补写，不能把缺失文件重新登记进 manifest', () => {
  const dir = tempDir('write-missing-legacy-full')
  try {
    const store = makeStore([{ id: 'a1', typeId: 'ty_a' }], [{ id: 'ty_a', name: '甲' }])
    writeStore(dir, store)
    const manifest = readManifest(dir)
    const rel = manifest.buckets[0].file
    const file = path.join(dir, rel)
    fs.rmSync(file)

    const next = writeShards(dir, store, manifest)
    const problems = []
    if (!fs.existsSync(file)) {
      problems.push(`previousManifest hash 命中但文件缺失，writeShards 跳过了补写：${rel}（manifest 仍登记 count=${next.buckets[0].count}）`)
    }
    const readError = readErrorOf(dir)
    if (readError !== null) problems.push(`缺失分片未补写导致读库失败：${readError}`)
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    cleanup(dir)
  }
})

test('R4-W05 [缺陷] 旧布局局部写：未变跳过成立，但分片缺失时必须补写', () => {
  const dir = tempDir('write-missing-legacy-type')
  try {
    const store = makeStore([{ id: 'a1', typeId: 'ty_a' }], [{ id: 'ty_a', name: '甲' }])
    writeStore(dir, store)
    const first = readManifest(dir)
    const rel = first.buckets[0].file
    const file = path.join(dir, rel)
    const beforeMtime = fs.statSync(file, { bigint: true }).mtimeNs

    sleepSync(5)
    const second = writeTypeShards(dir, first, { touchedTypeIds: ['ty_a'], rowsByType: { ty_a: store.experiences } })
    const problems = []
    if (fs.statSync(file, { bigint: true }).mtimeNs !== beforeMtime) {
      problems.push('前置子断言失败：内容未变的旧布局分片被重写了（跳过重写本身不成立）')
    }

    fs.rmSync(file)
    writeTypeShards(dir, second, { touchedTypeIds: ['ty_a'], rowsByType: { ty_a: store.experiences } })
    if (!fs.existsSync(file)) {
      problems.push(`previousManifest hash 命中但文件缺失，writeTypeShards 跳过了补写：${rel}`)
    }
    const readError = readErrorOf(dir)
    if (readError !== null) problems.push(`缺失分片未补写导致读库失败：${readError}`)
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    cleanup(dir)
  }
})

test('R4-W06 跳过条件按「存在且 hash 相同」：只改 mtime 不改内容时不重写（mtime 保持外部值）', () => {
  const dir = tempDir('write-mtime-only')
  try {
    const store = makeStore([{ id: 'a1', typeId: 'ty_a', family: '推送' }], [{ id: 'ty_a', name: '甲' }])
    writeStore(dir, store, { layout: FAMILY_LAYOUT })
    const manifest = readManifest(dir)
    const file = path.join(dir, manifest.buckets[0].file)
    const original = fs.readFileSync(file, 'utf8')

    fs.utimesSync(file, 1600000000, 1600000000)
    writeFamilyShards(dir, store, manifest)
    assert.equal(fs.readFileSync(file, 'utf8'), original, '内容未变不得改写')
    assert.ok(
      Math.abs(fs.statSync(file).mtimeMs - 1600000000000) < 2000,
      `hash 相同且文件存在时必须跳过重写（mtime 应保持外部设置值，实际 ${fs.statSync(file).mtimeMs}）`,
    )
    assert.equal(readStore(dir).experiences.length, 1)
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 四、withStoreLock waitMs 边界 0 / 1 / 50ms 与残留锁
 * ════════════════════════════════════════════════════════════════════════ */

test('R4-K01 waitMs=0 且无锁：立即获取、执行一次、释放干净', () => {
  const dir = tempDir('lock-zero-free')
  try {
    let calls = 0
    const started = Date.now()
    const value = withStoreLock(dir, () => {
      calls += 1
      return 'ok'
    }, { waitMs: 0 })
    const elapsed = Date.now() - started
    assert.equal(value, 'ok')
    assert.equal(calls, 1, '锁内函数只能执行一次')
    assert.ok(elapsed < 200, `无竞争时 waitMs=0 必须立即返回（实际 ${elapsed}ms）`)
    assert.equal(fs.existsSync(`${storeFile(dir)}.lock`), false, '释放后锁目录必须清掉')
    assert.equal(withStoreLock(dir, () => 'again', { waitMs: 0 }), 'again', '释放后可再次加锁')
  } finally {
    cleanup(dir)
  }
})

test('R4-K02 活锁 + waitMs 0/1/50ms：都必须按边界超时报错，不执行函数、不删活锁、不长时间空转', () => {
  const dir = tempDir('lock-boundary-live')
  const lockDir = `${storeFile(dir)}.lock`
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.mkdirSync(lockDir)
    fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ version: 1, pid: process.pid, token: 'b'.repeat(32), createdAt: Date.now() - 120000 }), 'utf8')
    const ownerBefore = fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8')

    for (const waitMs of [0, 1, 50]) {
      let calls = 0
      const started = Date.now()
      assert.throws(
        () => withStoreLock(dir, () => { calls += 1 }, { waitMs }),
        /正被另一个进程写入/u,
        `waitMs=${waitMs}：活锁必须抛「正被另一个进程写入」`,
      )
      const elapsed = Date.now() - started
      assert.equal(calls, 0, `waitMs=${waitMs}：锁忙时函数不得执行`)
      assert.ok(elapsed >= waitMs, `waitMs=${waitMs}：等待时间不得短于边界（实际 ${elapsed}ms）`)
      assert.ok(elapsed <= waitMs + 400, `waitMs=${waitMs}：不得长时间空转（实际 ${elapsed}ms）`)
    }
    assert.equal(fs.existsSync(lockDir), true, '活锁不得被误删')
    assert.equal(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8'), ownerBefore, '活锁的 owner.json 不得被改写')

    fs.rmSync(lockDir, { recursive: true, force: true })
    assert.equal(withStoreLock(dir, () => 'after', { waitMs: 0 }), 'after', '活锁移走后必须能立即加锁')
  } finally {
    cleanup(dir)
  }
})

test('R4-K03 同进程重入在 waitMs=0 下不互锁，结束后锁目录清理干净', () => {
  const dir = tempDir('lock-reentrant-zero')
  try {
    const value = withStoreLock(dir, () => withStoreLock(dir, () => 'inner', { waitMs: 0 }), { waitMs: 0 })
    assert.equal(value, 'inner')
    assert.equal(fs.existsSync(`${storeFile(dir)}.lock`), false)
  } finally {
    cleanup(dir)
  }
})

test('R4-K04 可验证死亡 owner 的残留目录锁 + waitMs=0：确定性回收；无可验证 owner 的旧残留 fail closed', () => {
  const dir = tempDir('lock-stale-zero')
  const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true })
  assert.equal(dead.status, 0)
  try {
    const warmLock = `${storeFile(dir)}.lock`
    fs.mkdirSync(warmLock, { recursive: true })
    fs.writeFileSync(path.join(warmLock, 'owner.json'), JSON.stringify({ version: 1, pid: dead.pid, token: 'c'.repeat(32), createdAt: Date.now() }), 'utf8')
    assert.equal(withStoreLock(dir, () => 'warm', { waitMs: 200 }), 'warm', '前置：死亡 owner 的残留锁可回收')
  } finally {
    cleanup(dir)
  }

  const outcomes = []
  let calls = 0
  for (let index = 0; index < 40; index += 1) {
    const one = tempDir(`lock-stale-zero-${index}`)
    try {
      const lockDir = `${storeFile(one)}.lock`
      fs.mkdirSync(lockDir, { recursive: true })
      fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ version: 1, pid: dead.pid, token: 'd'.repeat(32), createdAt: Date.now() }), 'utf8')
      try {
        const value = withStoreLock(one, () => {
          calls += 1
          return 'ok'
        }, { waitMs: 0 })
        outcomes.push(value === 'ok' ? 'acquired' : `unexpected:${String(value)}`)
        if (fs.existsSync(lockDir)) outcomes.push('lock-left-behind')
      } catch (error) {
        outcomes.push(/正被另一个进程写入/u.test(String((error && error.message) || '')) ? 'busy' : `other:${String((error && error.message) || error)}`)
      }
    } finally {
      cleanup(one)
    }
  }
  const counts = outcomes.reduce((acc, item) => {
    acc[item] = (acc[item] || 0) + 1
    return acc
  }, {})
  assert.deepEqual(
    outcomes,
    Array.from({ length: 40 }, () => 'acquired'),
    `可验证死亡 owner 的残留目录锁 + waitMs=0 必须确定性回收：40 次结果=${JSON.stringify(counts)}，锁内函数执行 ${calls}/40 次。`,
  )
  const legacy = tempDir('lock-legacy-unknown')
  try {
    const lockDir = `${storeFile(legacy)}.lock`
    fs.mkdirSync(lockDir, { recursive: true })
    const old = new Date(Date.now() - 3000)
    fs.utimesSync(lockDir, old, old)
    assert.throws(() => withStoreLock(legacy, () => { throw new Error('must not enter') }, { waitMs: 0 }), (error) => error.code === 'STORE_LOCK_MANUAL_CLEANUP')
    assert.equal(fs.existsSync(lockDir), true)
  } finally { cleanup(legacy) }
})

/* ════════════════════════════════════════════════════════════════════════
 * 五、storageBytes / storageUsage / storageFileCount 数值自洽
 * ════════════════════════════════════════════════════════════════════════ */

function expectStorageConsistent(dir, label, options = {}) {
  const { hasCold = false, hasLegacy = false, hasExpLib = false } = options
  const usage = storageUsage(dir)
  const bytes = storageBytes(dir)
  const files = storageFileCount(dir)
  const manifestFile = path.join(dir, 'manifest.json')
  const manifestExists = fs.existsSync(manifestFile)
  const familyFiles = familyJsonlFiles(dir)
  const bucketFiles = subJsonlFiles(dir, 'buckets')
  const coldFiles = subJsonlFiles(dir, 'cold')
  const familyBytes = familyFiles.reduce((sum, item) => sum + item.size, 0)
  const bucketBytes = bucketFiles.reduce((sum, item) => sum + item.size, 0)
  const coldBytes = coldFiles.reduce((sum, item) => sum + item.size, 0)
  const legacyBytes = hasLegacy ? fs.statSync(path.join(dir, 'exp-lib.legacy.json')).size : 0
  const expLibCount = hasExpLib && fs.existsSync(path.join(dir, 'exp-lib.json')) ? 1 : 0

  assert.equal(usage.manifestBytes, manifestExists ? fs.statSync(manifestFile).size : 0, `${label}：manifestBytes 必须等于 manifest 实际大小`)
  assert.equal(usage.bucketBytes, familyBytes + bucketBytes, `${label}：bucketBytes 必须等于 library/ + buckets/ 的 .jsonl 字节和`)
  assert.equal(usage.bucketFiles, familyFiles.length + bucketFiles.length, `${label}：bucketFiles 必须等于 library/ + buckets/ 的 .jsonl 文件数`)
  assert.equal(usage.coldBytes, coldBytes, `${label}：coldBytes 必须等于 cold/ 的 .jsonl 字节和`)
  assert.equal(usage.coldFiles, coldFiles.length, `${label}：coldFiles 必须等于 cold/ 的文件数`)
  assert.equal(usage.coldFiles, hasCold ? 1 : 0)
  assert.deepEqual(usage.legacy, { exists: hasLegacy, bytes: legacyBytes }, `${label}：legacy 只登记 exp-lib.legacy.json`)
  assert.equal(usage.updatedAt, null, `${label}：updatedAt 恒为 null（manifest 不写时间戳）`)

  assert.equal(
    usage.totalBytes,
    usage.manifestBytes + usage.bucketBytes + usage.coldBytes + usage.legacy.bytes,
    `${label}：totalBytes 必须等于 manifest + 热档 + 冷档 + legacy`,
  )
  assert.equal(
    usage.fileCount,
    (manifestExists ? 1 : 0) + usage.bucketFiles + usage.coldFiles + (hasLegacy ? 1 : 0),
    `${label}：usage.fileCount 口径 = manifest + 分片 + 冷档 + legacy`,
  )
  assert.equal(bytes, usage.manifestBytes + usage.bucketBytes + usage.coldBytes, `${label}：storageBytes 是热档口径，恰好比 totalBytes 少 legacy`)
  assert.equal(bytes, usage.totalBytes - legacyBytes, `${label}：storageBytes = totalBytes - legacy.bytes`)
  assert.equal(
    files,
    (manifestExists ? 1 : 0) + familyFiles.length + bucketFiles.length + coldFiles.length + (hasLegacy ? 1 : 0) + expLibCount,
    `${label}：storageFileCount 口径 = manifest + 分片 + 冷档 + legacy + exp-lib.json`,
  )
  assert.equal(files, usage.fileCount + expLibCount, `${label}：两套文件计数只差一个未迁移的 exp-lib.json`)
  return { usage, bytes, files, familyFiles, bucketFiles, coldFiles, familyBytes, bucketBytes, coldBytes, legacyBytes }
}

test('R4-S01 分族布局（+冷档+legacy）：三函数逐项自洽，manifest 桶字节 == 族文件实际字节', () => {
  const dir = tempDir('storage-family')
  try {
    const store = makeStore(
      [
        { id: 'a1', typeId: 'ty_a', family: '推送', intent: 'x' },
        { id: 'a2', typeId: 'ty_a', intent: 'y' },
        { id: 'b1', typeId: 'ty_b', family: '编写', intent: 'z' },
      ],
      [{ id: 'ty_a', name: '甲' }, { id: 'ty_b', name: '乙' }],
    )
    writeStore(dir, store, { layout: FAMILY_LAYOUT })
    fs.mkdirSync(path.join(dir, 'cold'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'cold', '2025.jsonl'), '{"id":"c1"}\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'exp-lib.legacy.json'), '{"old":true}\n', 'utf8')

    const manifest = readManifestFile(dir)
    const measured = expectStorageConsistent(dir, '分族布局', { hasCold: true, hasLegacy: true })
    assert.equal(measured.bucketFiles.length, 0, '分族布局不应有 buckets/ 文件')
    assert.equal(measured.usage.bucketBytes, measured.familyBytes, '分族布局的 bucketBytes 就是 library/ 族文件字节')
    assert.equal(
      manifest.buckets.reduce((sum, bucket) => sum + bucket.bytes, 0),
      measured.familyBytes,
      'manifest.buckets[].bytes 之和必须等于 library/ 实际族文件字节和',
    )
    for (const bucket of manifest.buckets) {
      assert.equal(bucket.bytes, fs.statSync(path.join(dir, bucket.file)).size, `manifest.bytes 必须等于实际文件大小：${bucket.file}`)
    }
    assert.equal(measured.usage.legacy.bytes, fs.statSync(path.join(dir, 'exp-lib.legacy.json')).size)
  } finally {
    cleanup(dir)
  }
})

test('R4-S02 旧布局（buckets+冷档）：三函数自洽；补上 exp-lib.json/legacy 后只按口径差一项', () => {
  const dir = tempDir('storage-legacy')
  try {
    const store = makeStore(
      [{ id: 'a1', typeId: 'ty_a' }, { id: 'a2', typeId: 'ty_a', family: 'f' }, { id: 'b1', typeId: 'ty_b' }],
      [{ id: 'ty_a', name: '甲' }, { id: 'ty_b', name: '乙' }],
    )
    writeStore(dir, store)
    fs.mkdirSync(path.join(dir, 'cold'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'cold', '2025.jsonl'), '{"id":"c1"}\n', 'utf8')

    const manifest = readManifestFile(dir)
    const before = expectStorageConsistent(dir, '旧布局', { hasCold: true })
    assert.equal(before.familyFiles.length, 0, '旧布局不应有 library/ 族文件')
    assert.equal(
      manifest.buckets.reduce((sum, bucket) => sum + bucket.bytes, 0),
      before.bucketBytes,
      '旧布局 manifest.buckets[].bytes 之和必须等于 buckets/ 实际字节和',
    )

    fs.writeFileSync(path.join(dir, 'exp-lib.json'), '{"unmigrated":true}\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'exp-lib.legacy.json'), '{"legacy":true}\n', 'utf8')
    const after = expectStorageConsistent(dir, '旧布局+迁移遗留', { hasCold: true, hasLegacy: true, hasExpLib: true })
    assert.equal(after.files, before.files + 2, '多出 exp-lib.json 与 exp-lib.legacy.json 两个文件')
    assert.equal(after.usage.fileCount, before.usage.fileCount + 1, 'usage.fileCount 只多算 legacy，不含 exp-lib.json')
    assert.equal(after.usage.totalBytes, after.bytes + after.legacyBytes, 'totalBytes 必须把 legacy 算进去')
  } finally {
    cleanup(dir)
  }
})

test('R4-S03 混合布局（旧 buckets 残留 + 分族热档 + 冷档 + legacy）：按 manifest 登记与磁盘残留分别自洽', () => {
  const dir = tempDir('storage-mixed')
  try {
    const store = makeStore(
      [
        { id: 'a1', typeId: 'ty_a', family: '推送', intent: 'x' },
        { id: 'a2', typeId: 'ty_a', intent: 'y' },
        { id: 'b1', typeId: 'ty_b', family: '编写', intent: 'z' },
      ],
      [{ id: 'ty_a', name: '甲' }, { id: 'ty_b', name: '乙' }],
    )
    writeStore(dir, store) // 先落旧布局
    writeStore(dir, store, { layout: FAMILY_LAYOUT }) // 再切分族，旧 buckets 残留
    fs.mkdirSync(path.join(dir, 'cold'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'cold', '2025.jsonl'), '{"id":"c1"}\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'exp-lib.legacy.json'), '{"legacy":true}\n', 'utf8')

    const manifest = readManifestFile(dir)
    assert.equal(manifest.layout, FAMILY_LAYOUT, '前置：manifest 必须是分族布局')
    const measured = expectStorageConsistent(dir, '混合布局', { hasCold: true, hasLegacy: true })
    assert.ok(measured.bucketFiles.length > 0, '前置：必须真的留下旧布局 buckets/ 残留')
    assert.ok(measured.familyFiles.length > 0, '前置：必须有分族热档')
    for (const bucket of manifest.buckets) {
      assert.ok(bucket.file.startsWith(`${LIBRARY_DIR}/`), `混合布局下 manifest 只登记 library/：${bucket.file}`)
    }
    const manifestBucketBytes = manifest.buckets.reduce((sum, bucket) => sum + bucket.bytes, 0)
    assert.equal(manifestBucketBytes, measured.familyBytes, 'manifest.buckets[].bytes 之和等于 library/ 实际字节（旧 buckets 不登记）')
    assert.equal(
      measured.usage.bucketBytes,
      manifestBucketBytes + measured.bucketBytes,
      'usage.bucketBytes = manifest 登记的族文件 + 磁盘残留的旧 buckets 字节',
    )
    assert.equal(
      measured.usage.bucketFiles,
      measured.familyFiles.length + measured.bucketFiles.length,
      'usage.bucketFiles = 族文件数 + 旧 buckets 文件数',
    )
    assert.equal(readStore(dir).experiences.length, 3, '读路径仍按 manifest 读分族热档，旧 buckets 残留不得被重复读')
  } finally {
    cleanup(dir)
  }
})

test('R4-S04 空分族库（created 空分类、0 行）：只算 manifest；_type/_index 不计入存储文件数', () => {
  const dir = tempDir('storage-empty-family')
  try {
    writeFamilyShards(dir, makeStore([], [{ id: 'ty_a', name: '甲' }]))
    markFamilyTypeCreated(dir, 'ty_a', '甲')
    const measured = expectStorageConsistent(dir, '空分族库')
    const manifestBytes = fs.statSync(path.join(dir, 'manifest.json')).size
    assert.equal(measured.usage.manifestBytes, manifestBytes)
    assert.equal(measured.usage.bucketBytes, 0)
    assert.equal(measured.usage.bucketFiles, 0)
    assert.equal(measured.usage.totalBytes, manifestBytes)
    assert.equal(measured.bytes, manifestBytes)
    assert.equal(measured.files, 1, '只有 manifest；_type.json/_index.json 不是存储统计口径')
    assert.equal(measured.usage.fileCount, 1)
    assert.equal(fs.existsSync(path.join(typeDirOf(dir, 'ty_a'), '_index.json')), true, '元数据文件仍必须存在，只是不计入三函数')
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 六、readFamilyRecords 严格性（损坏抛错）
 * ════════════════════════════════════════════════════════════════════════ */

test('R4-R01 有效库：_index 的 file→族映射优先、缺映射按文件名兜底、.N 分片正确归属、非 .jsonl 忽略', () => {
  const dir = tempDir('read-valid')
  try {
    const typeDir = typeDirOf(dir, 'ty_a')
    fs.mkdirSync(typeDir, { recursive: true })
    const pushBase = '推送~aaaa1111.jsonl'
    const pushShard = '推送~aaaa1111.1.jsonl'
    const checkBase = '校验~bbbb2222.jsonl'
    const rowsPush = [{ id: 'r1', typeId: 'ty_a', family: '推送' }, { id: 'r2', typeId: 'ty_a', family: '推送' }]
    const rowsPushShard = [{ id: 'r3', typeId: 'ty_a', family: '推送' }]
    const rowsCheck = [{ id: 'r4', typeId: 'ty_a', family: '校验' }]
    fs.writeFileSync(path.join(typeDir, pushBase), bucketTextOf(rowsPush), 'utf8')
    fs.writeFileSync(path.join(typeDir, pushShard), bucketTextOf(rowsPushShard), 'utf8')
    fs.writeFileSync(path.join(typeDir, checkBase), bucketTextOf(rowsCheck), 'utf8')
    fs.writeFileSync(path.join(typeDir, '_type.json'), '{"typeId":"ty_a","name":"甲"}\n', 'utf8')
    fs.writeFileSync(path.join(typeDir, 'notes.txt'), 'ignore me\n', 'utf8')
    fs.writeFileSync(path.join(typeDir, '_index.json'), `${JSON.stringify({
      typeId: 'ty_a',
      families: [
        { file: `${LIBRARY_DIR}/ty_a/${pushBase}`, family: '推送映射', count: 2 },
        { file: `${LIBRARY_DIR}/ty_a/${checkBase}`, family: '校验映射', count: 1 },
      ],
      unfiled: 0,
      total: 3,
    })}\n`, 'utf8')

    const { entries, records } = readFamilyRecords(dir)
    assert.equal(entries.length, 3, '_type.json/notes.txt 不得当成族文件')
    assert.deepEqual(records.map((row) => row.id).sort(), ['r1', 'r2', 'r3', 'r4'])
    const byFile = new Map(entries.map((entry) => [path.basename(entry.file), entry]))
    assert.equal(byFile.get(pushBase).family, '推送映射', '_index 映射必须优先于文件名')
    assert.equal(byFile.get(checkBase).family, '校验映射', '_index 映射必须优先于文件名')
    assert.equal(byFile.get(pushShard).family, '推送', '_index 缺 .1 分片映射时按文件名兜底（先剥 .1 再剥 ~hash）')
    assert.equal(byFile.get(pushBase).count, 2)
    assert.equal(byFile.get(pushShard).count, 1)
    assert.equal(byFile.get(pushBase).bytes, Buffer.byteLength(bucketTextOf(rowsPush), 'utf8'))
    assert.equal(byFile.get(pushBase).hash, contentHash(bucketTextOf(rowsPush)))
    assert.equal(byFile.get(pushBase).latestTs, '')
  } finally {
    cleanup(dir)
  }
})

test('R4-R02 坏 JSON 行：readFamilyRecords 必须抛错并指出文件+行号，不得静默跳过该族', () => {
  const dir = tempDir('read-bad-json')
  try {
    const store = makeStore(
      [{ id: 'a1', typeId: 'ty_a', family: 'f' }, { id: 'a2', typeId: 'ty_a', family: 'f' }],
      [{ id: 'ty_a', name: '甲' }],
    )
    const manifest = writeFamilyShards(dir, store)
    const rel = manifest.buckets[0].file
    const file = path.join(dir, rel)
    fs.writeFileSync(file, `${JSON.stringify(store.experiences[0])}\nnot-json\n`, 'utf8')

    assert.throws(
      () => readFamilyRecords(dir),
      (error) => {
        const message = String((error && error.message) || '')
        assert.match(message, /经验库族文件读取失败/u, '必须以族文件读取失败前缀抛错')
        assert.ok(message.includes(rel), `错误信息必须包含文件路径：${message}`)
        assert.match(message, /第 2 行不是合法 JSON/u, `错误信息必须指出行号与原因：${message}`)
        return true
      },
    )
  } finally {
    cleanup(dir)
  }
})

test('R4-R03 非对象 / BOM / 非法 UTF-8：一律硬错（不静默变成 U+FFFD 或跳过）', () => {
  const dir = tempDir('read-hard-errors')
  try {
    const typeDir = typeDirOf(dir, 'ty_a')
    fs.mkdirSync(typeDir, { recursive: true })
    const file = path.join(typeDir, 'f~deadbeef.jsonl')
    const cases = [
      ['null 行', Buffer.from('null\n', 'utf8'), /第 1 行不是对象/u],
      ['数组行', Buffer.from('[1,2]\n', 'utf8'), /第 1 行不是对象/u],
      ['BOM 行首', Buffer.from('\uFEFF{"id":"x"}\n', 'utf8'), /第 1 行带 UTF-8 BOM/u],
      ['非法 UTF-8', Buffer.from([0x7b, 0x22, 0x69, 0x64, 0x22, 0x3a, 0x22, 0xc3, 0x28, 0x22, 0x7d, 0x0a]), /第 1 行不是合法 UTF-8/u],
    ]
    for (const [label, buffer, pattern] of cases) {
      fs.writeFileSync(file, buffer)
      assert.throws(
        () => readFamilyRecords(dir),
        (error) => {
          const message = String((error && error.message) || '')
          assert.match(message, /经验库族文件读取失败/u, `${label}：必须包装成族文件读取失败`)
          assert.ok(message.includes(`${LIBRARY_DIR}/ty_a/f~deadbeef.jsonl`), `${label}：必须指出文件路径：${message}`)
          assert.match(message, pattern, `${label}：原因不对：${message}`)
          return true
        },
        label,
      )
    }
  } finally {
    cleanup(dir)
  }
})

test('R4-R04 空文件 / 纯空白行不抛错（0 行）；末行无换行仍能读', () => {
  const dir = tempDir('read-empty-tail')
  try {
    const typeDir = typeDirOf(dir, 'ty_a')
    fs.mkdirSync(typeDir, { recursive: true })
    fs.writeFileSync(path.join(typeDir, 'empty~00000000.jsonl'), '', 'utf8')
    fs.writeFileSync(path.join(typeDir, 'blank~11111111.jsonl'), '\n   \n\t\n', 'utf8')
    fs.writeFileSync(path.join(typeDir, 'tail~22222222.jsonl'), '{"id":"t1","typeId":"ty_a"}', 'utf8')

    const { entries, records } = readFamilyRecords(dir)
    assert.equal(entries.length, 3)
    assert.deepEqual(records.map((row) => row.id), ['t1'], '只有末行无换行的那 1 行是记录')
    const counts = Object.fromEntries(entries.map((entry) => [path.basename(entry.file), entry.count]))
    assert.deepEqual(counts, { 'empty~00000000.jsonl': 0, 'blank~11111111.jsonl': 0, 'tail~22222222.jsonl': 1 })
  } finally {
    cleanup(dir)
  }
})

test('R4-R05 _index.json 损坏/缺失：派生的族名映射坏了不得丢数据，按文件名兜底；数据文件仍严格', () => {
  const dir = tempDir('read-index-fallback')
  try {
    const typeDir = typeDirOf(dir, 'ty_a')
    fs.mkdirSync(typeDir, { recursive: true })
    fs.writeFileSync(path.join(typeDir, '推送~a71772f6.jsonl'), '{"id":"r1","typeId":"ty_a"}\n', 'utf8')
    fs.writeFileSync(path.join(typeDir, '_index.json'), 'not json\n', 'utf8')

    const first = readFamilyRecords(dir)
    assert.equal(first.records.length, 1, '_index 坏了也不能丢记录')
    assert.equal(first.entries[0].family, '推送', '没有可用映射时按文件名（~hash 前）兜底')

    fs.writeFileSync(path.join(typeDir, '_index.json'), '{"families":[{"file":"library/ty_a/推送~a71772f6.jsonl","family":"映射族","count":1}]}\n', 'utf8')
    assert.equal(readFamilyRecords(dir).entries[0].family, '映射族', '映射可用时优先')

    fs.writeFileSync(path.join(typeDir, '推送~a71772f6.jsonl'), 'broken\n', 'utf8')
    assert.throws(() => readFamilyRecords(dir), /第 1 行不是合法 JSON/u, '数据文件坏了必须抛错（即使 _index 是好的）')
  } finally {
    cleanup(dir)
  }
})

test('R4-R06 目录名伪装成 .jsonl：必须抛读取失败，不得静默当空文件跳过', () => {
  const dir = tempDir('read-dir-jsonl')
  try {
    const typeDir = typeDirOf(dir, 'ty_a')
    fs.mkdirSync(typeDir, { recursive: true })
    fs.mkdirSync(path.join(typeDir, 'weird~deadbeef.jsonl'))
    assert.throws(
      () => readFamilyRecords(dir),
      (error) => {
        const message = String((error && error.message) || '')
        assert.match(message, /经验库族文件读取失败/u)
        assert.ok(message.includes(`${LIBRARY_DIR}/ty_a/weird~deadbeef.jsonl`), `必须指出路径：${message}`)
        assert.match(message, /读取失败|EISDIR|EPERM|EACCES/u, `必须带上底层原因：${message}`)
        return true
      },
    )
  } finally {
    cleanup(dir)
  }
})

test('R4-R07 截断族文件 + _index 声明不变：丢 manifest 后 readStore 必须拒绝重建（不静默少读）', () => {
  const dir = tempDir('read-truncated')
  try {
    const store = makeStore(
      [{ id: 'a1', typeId: 'ty_a', family: 'f' }, { id: 'a2', typeId: 'ty_a', family: 'f' }],
      [{ id: 'ty_a', name: '甲' }],
    )
    const manifest = writeFamilyShards(dir, store)
    const file = path.join(dir, manifest.buckets[0].file)
    const rows = linesOf(file)
    assert.equal(rows.length, 2, '前置：2 行')
    fs.writeFileSync(file, `${rows[0]}\n`, 'utf8')
    fs.rmSync(path.join(dir, 'manifest.json'))

    // readFamilyRecords 只负责内容严格性：截断后的 1 行本身合法，它返回 1 行。
    assert.equal(readFamilyRecords(dir).records.length, 1, '前置：内容层面只剩 1 行')
    assert.throws(
      () => readStore(dir),
      /索引声明 count=2，实际 1 行|声明 count=2，实际 1 行/u,
      '重建前必须拿 _index.json 的 count 声明核对，少行一律拒绝',
    )
  } finally {
    cleanup(dir)
  }
})

test('R4-R08 _index 登记了不存在的族文件：丢 manifest 后 readStore 必须报错，不得按 0 行静默重建', () => {
  const dir = tempDir('read-missing-declared')
  try {
    const store = makeStore([{ id: 'a1', typeId: 'ty_a', family: 'f' }], [{ id: 'ty_a', name: '甲' }])
    writeFamilyShards(dir, store)
    const typeDir = typeDirOf(dir, 'ty_a')
    const indexFile = path.join(typeDir, '_index.json')
    const index = readJson(indexFile)
    index.families.push({
      file: `${LIBRARY_DIR}/ty_a/missing~deadbeef.jsonl`,
      family: '缺失',
      count: 1,
      bytes: 1,
      hash: 'deadbeef',
    })
    fs.writeFileSync(indexFile, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
    assert.equal(fs.existsSync(path.join(typeDir, 'missing~deadbeef.jsonl')), false)
    fs.rmSync(path.join(dir, 'manifest.json'))
    assert.throws(
      () => readStore(dir),
      (error) => {
        const message = String((error && error.message) || '')
        assert.match(message, /经验库分族文件损坏/u)
        assert.match(message, /missing~deadbeef\.jsonl/u, `必须指出缺失文件：${message}`)
        assert.match(message, /实际 0 行/u, `必须报告声明 vs 实际：${message}`)
        return true
      },
      '缺失的已声明族文件必须报错（拒绝用不完整快照重建 manifest）',
    )
  } finally {
    cleanup(dir)
  }
})
