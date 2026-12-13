/**
 * 0.27.0 P0 R1 白盒：分族存储的「族键与分组 / 路径安全 / chunk 拆分 / manifest 字段 / _index 计数」。
 *
 * 被测：HEAD 89da997（kernel/shard-store.js + kernel/store.js + kernel/tools.js）。
 * 判据来自计划书 P0 口径：
 *  - 族键：`family` 字段优先；空值 → `未分族`；未知类型 → `ty_other`；
 *  - 路径（R1 修复后）：`library/<清洗 typeId>/<清洗族名(≤40 码点)>~<sha1(原族名)前8>.jsonl`，
 *    中文原样保留在头部、非法字符清洗、超长按码点截断后仍靠哈希尾缀区分；
 *  - chunk：单族 > 2 MiB 生成 `<...>~<hash>.1.jsonl`；
 *  - manifest：schema 3 + `layout: "family"`，buckets 条目带 `family`，`normalizeManifest` 保留 layout；
 *  - `_index.json`：`families` / `unfiled` / `total` 与磁盘自洽。
 *
 * 带「[缺陷 R1-Dn]」的用例是**契约不成立**的复现（断言的是正确行为，目前失败）：
 *  D1 族名清洗后撞名（非法字符/空白折叠）→ 静默覆盖丢行；
 *  D1b `'.'` 被规范成 `未分族`，与真正未分族的行撞同一文件；
 *  D2 分片后缀 `.N` 与族名同构（族 `族.1` 撞 `族` 的第 2 片）→ 丢行 + 之后读库硬失败；
 *  D3 族名按 UTF-16 码元截到 60 → 劈开代理对，文件被自己的清理误删、manifest 声明缺失 → 全库不可读
 *     （R1 修复后按码点截 40，不再劈开代理对）；
 *  D4 全量写把某类型/整库清空后族文件残留，自愈重建把删掉的行复活；
 *  D5 大小写不同的族名在 Windows（大小写不敏感）撞同一文件 → 丢行；
 *  D6 `familyDirOf` 不清洗 typeId，与 `familyRelPath` 清洗后的目录不一致。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { readManifest, readStore, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  FAMILY_SCHEMA,
  LIBRARY_DIR,
  MAX_BUCKET_BYTES,
  UNFILED_FAMILY,
  buildManifest,
  familyDirOf,
  familyOf,
  familyRelPath,
  groupRecordsByFamily,
  readFamilyRecords,
  readManifestFile,
  scanFamilyShards,
  writeTypeShards,
} from '../shard-store.js'
import { createTools } from '../engine.js'

/* ── 夹具 ────────────────────────────────────────────────────────────── */

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function typeDirOf(dir, typeId) {
  return path.join(dir, LIBRARY_DIR, typeId)
}

function jsonlNames(dir) {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort()
}

function linesOf(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

/** 0.27.0 R1 命名：族文件名由 familyRelPath 产出（清洗名 + ~哈希 + 可选分片号）。 */
function familyName(typeId, family, index = 0) {
  return path.basename(familyRelPath(typeId, family, index))
}

/** 每行约 100 KB 的大行，用来触发 2 MiB 拆片。 */
function bulkRows(count, family, typeId, size = 100000) {
  const rows = []
  for (let index = 0; index < count; index += 1) {
    const row = { id: `${family || 'unfiled'}_${index}`, typeId, note: 'z'.repeat(size) }
    if (family !== null) row.family = family
    rows.push(row)
  }
  return rows
}

function seedStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
    experiences: [
      { id: 'ex_push', typeId: 'ty_dev', family: '推送', intent: '推送发布', action: 'git push' },
      { id: 'ex_verify', typeId: 'ty_dev', family: '校验', intent: '跑测试', action: 'npm test' },
      { id: 'ex_unfiled', typeId: 'ty_dev', intent: '无族经验', action: '写文档' },
      { id: 'ex_office', typeId: 'ty_office', family: '编写', intent: '改课件', action: '改 a.pptx' },
    ],
  }
}

/* ── 族键与分组 ──────────────────────────────────────────────────────── */

test('R1-01 familyOf：family 字段优先、值去首尾空白，不走动作标签推导', () => {
  assert.equal(familyOf({ family: '推送' }), '推送')
  assert.equal(familyOf({ family: '  推送  ' }), '推送', 'family 必须 trim')
  assert.equal(familyOf({ family: '\t校验\n' }), '校验', '换行/制表也属首尾空白')
  // family 优先：动作标签只用于 engram_record 写入时推导，grouping 阶段不参与
  assert.equal(familyOf({ family: '推送', context: ['DSH插件', '校验'] }), '推送')
  assert.equal(familyOf({ family: '未分族' }), '未分族')
})

test('R1-02 familyOf：空值 / 非字符串 / 非对象一律落未分族', () => {
  for (const row of [{}, { family: '' }, { family: '   ' }, { family: '\t\n ' }, null, undefined, 'str', 42, [], { family: 123 }, { family: ['x'] }, { family: { name: 'a' } }]) {
    assert.equal(familyOf(row), UNFILED_FAMILY, `输入 ${JSON.stringify(row)} 应落未分族`)
  }
})

test('R1-03 groupRecordsByFamily：族内按 typeId+family 分组、未知类型落 ty_other、空族落未分族', () => {
  const groups = groupRecordsByFamily({
    types: [{ id: 'ty_dev' }],
    experiences: [
      { id: 'a', typeId: 'ty_dev', family: '推送' },
      { id: 'b', typeId: 'ty_dev' },
      { id: 'c', typeId: 'ty_ghost', family: '推送' },
      { id: 'd', typeId: 'ty_dev', family: '  ' },
      { id: 'e', typeId: 'ty_dev', family: '推送' },
      { id: 'f', typeId: '' },
    ],
  })
  const byKey = new Map([...groups.entries()].map(([key, group]) => [key, group]))
  assert.deepEqual([...byKey.keys()].sort(), [
    'ty_dev\u0000推送',
    `ty_dev\u0000${UNFILED_FAMILY}`,
    'ty_other\u0000推送',
    `ty_other\u0000${UNFILED_FAMILY}`,
  ])
  assert.deepEqual(byKey.get('ty_dev\u0000推送').rows.map((row) => row.id), ['a', 'e'], '同族按原顺序合并')
  assert.deepEqual(byKey.get(`ty_dev\u0000${UNFILED_FAMILY}`).rows.map((row) => row.id), ['b', 'd'], '空白族与缺族同属未分族')
  assert.equal(byKey.get('ty_other\u0000推送').typeId, 'ty_other', '未知类型必须落 ty_other')
  assert.equal(byKey.get(`ty_other\u0000${UNFILED_FAMILY}`).typeId, 'ty_other', '空 typeId 也必须落 ty_other')
  for (const group of groups.values()) {
    assert.equal(group.rel, familyRelPath(group.typeId, group.family, 0), '组内 rel 必须由 familyRelPath 生成')
  }
})

test('R1-04 groupRecordsByFamily：跳过非对象行，rel 落在 library/<typeId>/ 下', () => {
  const groups = groupRecordsByFamily({
    types: [{ id: 'ty_dev' }],
    experiences: [null, 42, [1, 2], 'row', { id: 'ok', typeId: 'ty_dev', family: '推送' }],
  })
  assert.equal(groups.size, 1, '坏行不得产组，也不得抛错')
  const group = [...groups.values()][0]
  assert.deepEqual(group.rows.map((row) => row.id), ['ok'])
  assert.equal(group.rel, familyRelPath('ty_dev', '推送'))
  assert.equal(groupRecordsByFamily({ experiences: 'not-array' }).size, 0, 'experiences 非数组按空处理')
})

test('R1-05 路径安全：中文族名原样保留在文件名头部（带哈希尾缀），内容与索引往返一致', () => {
  const dir = tempDir('engram-r1-cn-')
  try {
    const store = {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'r1', typeId: 'ty_dev', family: '推送', intent: '发布', action: 'git push' },
        { id: 'r2', typeId: 'ty_dev', family: '课件编写', intent: '改课件', action: '改 a.pptx' },
      ],
    }
    writeStore(dir, store, { layout: FAMILY_LAYOUT })
    assert.deepEqual(jsonlNames(typeDirOf(dir, 'ty_dev')), [familyName('ty_dev', '推送'), familyName('ty_dev', '课件编写')].sort())
    const back = readStore(dir)
    assert.deepEqual(back.experiences.map((row) => [row.id, row.family]).sort(), [['r1', '推送'], ['r2', '课件编写']])
    const index = readJson(path.join(typeDirOf(dir, 'ty_dev'), '_index.json'))
    assert.deepEqual(index.families.map((entry) => entry.family).sort(), ['推送', '课件编写'].sort(), '索引里的族名是原值（不是文件名）')
    assert.equal(index.total, 2)
  } finally {
    cleanup(dir)
  }
})

test('R1-06 路径安全：非法字符替换为下划线，路径穿越被清洗在分类目录内', () => {
  // 单元口径：只清洗，不改变族键本身；文件名 = 清洗名 + ~8 位哈希
  assert.match(familyRelPath('ty_dev', 'a/b\\c:d*e?f"g<h>i|j', 0), /^library\/ty_dev\/a_b_c_d_e_f_g_h_i_j~[0-9a-f]{8}\.jsonl$/)
  assert.match(familyRelPath('ty_dev', '..\\..\\evil', 0), /^library\/ty_dev\/\.\._\.\._evil~[0-9a-f]{8}\.jsonl$/)
  const dotPath = familyRelPath('ty_dev', '.', 0)
  assert.match(dotPath, /^library\/ty_dev\/_~[0-9a-f]{8}\.jsonl$/, '族名 . 不许当目录，也不许并进未分族')
  assert.notEqual(dotPath, familyRelPath('ty_dev', UNFILED_FAMILY, 0), '族名 . 不得与未分族撞同一文件')
  assert.match(familyRelPath('ty_dev', '..', 0), /^library\/ty_dev\/_~[0-9a-f]{8}\.jsonl$/, '族名 .. 不许当目录')
  assert.match(familyRelPath('ty_dev', '/', 0), /^library\/ty_dev\/_~[0-9a-f]{8}\.jsonl$/)
  assert.match(familyRelPath('', '族', 0), /^library\/ty_other\/族~[0-9a-f]{8}\.jsonl$/, '空 typeId 落 ty_other')

  // 落盘口径：穿越字符族的文件必须留在 library/ty_dev 内
  const dir = tempDir('engram-r1-safe-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [{ id: 'r1', typeId: 'ty_dev', family: '../../../etc/passwd' }],
    }, { layout: FAMILY_LAYOUT })
    const names = jsonlNames(typeDirOf(dir, 'ty_dev'))
    assert.deepEqual(names, [familyName('ty_dev', '../../../etc/passwd')])
    assert.equal(fs.existsSync(path.join(dir, '..', 'etc')), false, '不得在库外创建目录')
    const manifest = readJson(path.join(dir, 'manifest.json'))
    for (const bucket of manifest.buckets) {
      assert.ok(bucket.file.startsWith(`${LIBRARY_DIR}/ty_dev/`), `分片路径不得越界：${bucket.file}`)
      assert.equal(bucket.file.includes('/../'), false)
    }
  } finally {
    cleanup(dir)
  }
})

test('R1-07 路径安全：族名清洗后截 40 码点 + ~8 位哈希，超长/同前缀族名靠哈希防撞', () => {
  const sixty = '族'.repeat(60)
  const exact = path.basename(familyRelPath('ty_dev', sixty, 0))
  assert.match(exact, /^族{40}~[0-9a-f]{8}\.jsonl$/u, '族名按码点截 40 字并带哈希尾缀')
  for (const family of ['族'.repeat(61), 'X'.repeat(60) + '-tail-one', 'X'.repeat(60) + '-tail-two']) {
    const name = path.basename(familyRelPath('ty_dev', family, 0))
    assert.match(name, /^[\s\S]{40}~[0-9a-f]{8}\.jsonl$/u, `超长族名必须 40 码点 + 哈希尾缀：${name}`)
  }
  // 码点边界：39 个 x + 1 个 emoji（2 码元）不得被截掉半个代理对
  const emojiName = path.basename(familyRelPath('ty_dev', 'x'.repeat(39) + '\u{1F600}', 0))
  assert.match(emojiName, /^x{39}\u{1F600}~[0-9a-f]{8}\.jsonl$/u, `超长族名必须按码点截断，不得劈开代理对：${emojiName}`)
  const longA = path.basename(familyRelPath('ty_dev', 'X'.repeat(60) + '-tail-one', 0))
  const longB = path.basename(familyRelPath('ty_dev', 'X'.repeat(60) + '-tail-two', 0))
  assert.notEqual(longA, longB, '前 40 字相同、尾缀不同的长族名必须靠哈希区分')

  // 落盘与读回：两个长族名各自成文件、两行都在
  const dir = tempDir('engram-r1-long-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'l1', typeId: 'ty_dev', family: 'X'.repeat(60) + '-tail-one' },
        { id: 'l2', typeId: 'ty_dev', family: 'X'.repeat(60) + '-tail-two' },
      ],
    }, { layout: FAMILY_LAYOUT })
    assert.equal(jsonlNames(typeDirOf(dir, 'ty_dev')).length, 2, '防撞尾缀必须落出两个文件')
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id).sort(), ['l1', 'l2'])
  } finally {
    cleanup(dir)
  }
})

/* ── 缺陷：族名 → 文件名不是单射 ─────────────────────────────────────── */

test('[缺陷 R1-D1] 族名清洗后撞名：a/b 与 a\\b（以及空白折叠）共用一个文件，先写的行被静默覆盖', () => {
  const dir = tempDir('engram-r1-d1-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'x1', typeId: 'ty_dev', family: 'a/b', intent: '甲', action: 'act-a' },
        { id: 'x2', typeId: 'ty_dev', family: 'a\\b', intent: '乙', action: 'act-b' },
        { id: 'x3', typeId: 'ty_dev', family: 'a  b', intent: '丙', action: 'act-c' },
        { id: 'x4', typeId: 'ty_dev', family: 'a b', intent: '丁', action: 'act-d' },
      ],
    }, { layout: FAMILY_LAYOUT })
    const names = jsonlNames(typeDirOf(dir, 'ty_dev'))
    const onDisk = names.reduce((sum, name) => sum + linesOf(path.join(typeDirOf(dir, 'ty_dev'), name)).length, 0)
    const back = readStore(dir).experiences.map((row) => row.id).sort()
    const index = readJson(path.join(typeDirOf(dir, 'ty_dev'), '_index.json'))
    assert.equal(onDisk, 4, `四个不同族名应各自成文件并保留四行；实际文件名 ${names.join(',')}、磁盘共 ${onDisk} 行（索引 total=${index.total} 与磁盘不符）`)
    assert.deepEqual(back, ['x1', 'x2', 'x3', 'x4'], `读回丢了行：${back.join(',')}`)
  } finally {
    cleanup(dir)
  }
})

test('[缺陷 R1-D1b] 族名 "." 与真正未分族必须落不同文件，不得共用文件而丢行', () => {
  const dir = tempDir('engram-r1-d1b-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'dot', typeId: 'ty_dev', family: '.', intent: '甲', action: 'act-a' },
        { id: 'plain', typeId: 'ty_dev', intent: '乙', action: 'act-b' },
      ],
    }, { layout: FAMILY_LAYOUT })
    const index = readJson(path.join(typeDirOf(dir, 'ty_dev'), '_index.json'))
    // 两个不同族键（"." 与 未分族）必须映射到两个文件；"." 可清洗成 `_`，但不得并进未分族。
    assert.deepEqual(
      index.families.map((entry) => entry.file).sort(),
      [familyRelPath('ty_dev', '.'), familyRelPath('ty_dev', UNFILED_FAMILY)].sort(),
      `"." 与未分族落到了同一文件：${JSON.stringify(index.families)}`,
    )
    assert.deepEqual(index.families.map((entry) => entry.family).sort(), ['.', UNFILED_FAMILY].sort())
    const back = readStore(dir).experiences.map((row) => row.id).sort()
    assert.deepEqual(back, ['dot', 'plain'], `读回丢了行：${back.join(',')}`)
  } finally {
    cleanup(dir)
  }
})

test('[缺陷 R1-D2] 分片后缀与族名同构：族 "族.1" 覆盖族 "族" 的第 2 片，丢行且之后读库硬失败', () => {
  const dir = tempDir('engram-r1-d2-')
  try {
    const rows = bulkRows(22, '族', 'ty_dev')
    rows.push({ id: 'suffix_family', typeId: 'ty_dev', family: '族.1', note: 'small' })
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })
    const manifest = readJson(path.join(dir, 'manifest.json'))
    const files = manifest.buckets.map((bucket) => bucket.file)
    assert.equal(new Set(files).size, files.length, `manifest 里不同族的分片路径不得重复：${JSON.stringify(files.slice(-3))}`)
    let error = null
    try { readStore(dir) } catch (caught) { error = caught }
    assert.equal(error, null, `族名族.1 与族的分片后缀撞名后，读库应正常；实得：${error && error.message}`)
    const back = readStore(dir).experiences.map((row) => row.id)
    assert.equal(back.length, 23, `应读回 23 行，实际 ${back.length}`)
  } finally {
    cleanup(dir)
  }
})

test('[缺陷 R1-D3] 超长族名按码元截断劈开代理对：文件写后被自身清理误删，manifest 声明缺失导致全库不可读', () => {
  const dir = tempDir('engram-r1-d3-')
  try {
    // 59 个 ASCII + 1 个 emoji（2 码元）= 61 码元 → safeFamilyFileName 在码元 60 处切在 high surrogate 上
    const family = 'x'.repeat(59) + '\u{1F600}'
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [{ id: 'r1', typeId: 'ty_dev', family }],
    }, { layout: FAMILY_LAYOUT })
    const manifest = readJson(path.join(dir, 'manifest.json'))
    const declared = manifest.buckets[0].file
    assert.ok(fs.existsSync(path.join(dir, declared)), `manifest 声明的分片必须真实存在（文件名含孤立代理项：${JSON.stringify(declared)}）`)
    let error = null
    let back = null
    try { back = readStore(dir) } catch (caught) { error = caught }
    assert.equal(error, null, `写库后读库必须成功；实得：${error && error.message}`)
    assert.equal(back.experiences.length, 1)
  } finally {
    cleanup(dir)
  }
})

test('[缺陷 R1-D4] 全量写清空某类型后族文件残留，下一次读自愈重建把删掉的行复活（旧布局无此问题）', () => {
  const dir = tempDir('engram-r1-d4-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    // 全量写：ty_office 的行被删掉
    writeStore(dir, {
      version: 1,
      types: seedStore().types,
      experiences: [seedStore().experiences[0]],
    }, { layout: FAMILY_LAYOUT })
    const stale = path.join(dir, familyRelPath('ty_office', '编写'))
    const staleExists = fs.existsSync(stale)
    const back = readStore(dir).experiences.map((row) => row.id)
    assert.deepEqual(back, ['ex_push'], `类型已无行但族文件残留=${staleExists}，自愈重建把删掉的行复活：${back.join(',')}`)
    assert.equal(staleExists, false, '类型已无行，其族文件应被清理（否则重建会读回幽灵行）')
  } finally {
    cleanup(dir)
  }
})

test('[缺陷 R1-D5] 大小写不同的族名在大小写不敏感文件系统上撞同一文件而丢行', () => {
  const dir = tempDir('engram-r1-d5-')
  try {
    // 探测本机文件系统是否大小写不敏感（Windows/macOS 默认是）
    const probe = path.join(dir, 'CaseProbe')
    fs.writeFileSync(probe, 'x')
    const caseInsensitive = fs.existsSync(path.join(dir, 'caseprobe'))
    fs.rmSync(probe)
    if (!caseInsensitive) {
      console.log('      本机文件系统大小写敏感，跳过该缺陷复现')
      return
    }
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'up', typeId: 'ty_dev', family: 'Push', intent: '甲', action: 'act-a' },
        { id: 'low', typeId: 'ty_dev', family: 'push', intent: '乙', action: 'act-b' },
      ],
    }, { layout: FAMILY_LAYOUT })
    const names = jsonlNames(typeDirOf(dir, 'ty_dev'))
    const back = readStore(dir).experiences.map((row) => row.id).sort()
    assert.equal(names.length, 2, `Push/push 必须是两个族文件；实际 ${names.join(',')}（读回 ${back.join(',')}）`)
    assert.deepEqual(back, ['low', 'up'], `读回丢了行：${back.join(',')}`)
  } finally {
    cleanup(dir)
  }
})

/* ── chunk 拆分 ──────────────────────────────────────────────────────── */

test('R1-11 chunk 拆分：单族 > 2 MiB 生成 .1.jsonl，各片不超过上限且读回全量', () => {
  const dir = tempDir('engram-r1-chunk-')
  try {
    const rows = bulkRows(30, '大族', 'ty_dev')
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    assert.deepEqual(jsonlNames(typeDir), [familyName('ty_dev', '大族', 0), familyName('ty_dev', '大族', 1)].sort(), '第 2 片必须命名 <族~hash>.1.jsonl')
    const manifest = readJson(path.join(dir, 'manifest.json'))
    const chunks = manifest.buckets.filter((bucket) => bucket.family === '大族')
    assert.equal(chunks.length, 2, '30 行 100KB 应拆成 2 片')
    for (const chunk of chunks) {
      assert.ok(chunk.bytes <= MAX_BUCKET_BYTES, `分片 ${chunk.file} 声明 ${chunk.bytes} 字节，超过 2 MiB 上限`)
      assert.equal(chunk.bytes, fs.statSync(path.join(dir, chunk.file)).size, 'manifest.bytes 必须等于磁盘字节')
      assert.equal(chunk.count, linesOf(path.join(dir, chunk.file)).length, 'manifest.count 必须等于磁盘行数')
    }
    assert.equal(chunks.reduce((sum, chunk) => sum + chunk.count, 0), 30, '分片行数之和必须等于总行数')
    assert.equal(readStore(dir).experiences.length, 30, '读路径必须跨片拼回全部行')
    const index = readJson(path.join(typeDir, '_index.json'))
    assert.equal(index.families.length, 2, '_index.families 每片一条')
    assert.equal(index.total, 30)
    assert.equal(index.unfiled, 0)
  } finally {
    cleanup(dir)
  }
})

test('R1-12 chunk 拆分：未分族同样按 2 MiB 拆片，unfiled 跨片累加', () => {
  const dir = tempDir('engram-r1-chunk-unfiled-')
  try {
    const rows = bulkRows(25, null, 'ty_dev')
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    assert.deepEqual(jsonlNames(typeDir), [familyName('ty_dev', UNFILED_FAMILY, 0), familyName('ty_dev', UNFILED_FAMILY, 1)].sort())
    const index = readJson(path.join(typeDir, '_index.json'))
    assert.equal(index.families.length, 2)
    assert.equal(index.unfiled, 25, 'unfiled 必须把未分族的各片行数累加')
    assert.equal(index.total, 25)
    assert.equal(readStore(dir).experiences.length, 25)
  } finally {
    cleanup(dir)
  }
})

/* ── _index.json 计数自洽 ────────────────────────────────────────────── */

test('R1-13 _index.json 自洽：families 与磁盘一一对应，unfiled 只算未分族，total = Σcount', () => {
  const dir = tempDir('engram-r1-index-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
      experiences: [
        { id: 'a1', typeId: 'ty_dev', family: '推送' },
        { id: 'a2', typeId: 'ty_dev', family: '推送' },
        { id: 'a3', typeId: 'ty_dev' },
        { id: 'a4', typeId: 'ty_dev', family: '  ' },
        { id: 'b1', typeId: 'ty_office', family: '编写' },
        { id: 'g1', typeId: 'ty_ghost', family: '幽灵' },
      ],
    }, { layout: FAMILY_LAYOUT })
    const devDir = typeDirOf(dir, 'ty_dev')
    const devIndex = readJson(path.join(devDir, '_index.json'))
    const devFiles = jsonlNames(devDir)
    assert.deepEqual(devIndex.families.map((entry) => entry.file).sort(), devFiles.map((name) => `library/ty_dev/${name}`).sort(), 'families.file 必须与磁盘文件名一一对应')
    for (const entry of devIndex.families) {
      assert.equal(entry.count, linesOf(path.join(dir, entry.file)).length, `条目 count 与磁盘行数不一致：${entry.file}`)
      assert.equal(entry.bytes, fs.statSync(path.join(dir, entry.file)).size, `条目 bytes 与磁盘字节不一致：${entry.file}`)
      assert.match(entry.hash, /^[0-9a-f]{40}$/)
      assert.equal(typeof entry.latestTs, 'string')
      assert.equal(typeof entry.family, 'string')
    }
    assert.equal(new Set(devIndex.families.map((entry) => entry.file)).size, devIndex.families.length, 'families 里不得出现重复文件名')
    assert.equal(devIndex.total, devIndex.families.reduce((sum, entry) => sum + entry.count, 0), 'total 必须等于 Σcount')
    assert.equal(devIndex.total, 4, 'ty_dev 四行')
    assert.equal(devIndex.unfiled, 2, 'unfiled 只算族键为 未分族 的条目')
    assert.deepEqual(readJson(path.join(devDir, '_type.json')), { typeId: 'ty_dev', name: '开发' })

    const officeDir = typeDirOf(dir, 'ty_office')
    assert.deepEqual(jsonlNames(officeDir), [familyName('ty_office', '编写')])
    assert.deepEqual(readJson(path.join(officeDir, '_index.json')).families.map((entry) => entry.family), ['编写'])

    // 未知类型落 ty_other 目录（_type.json 名字为空字符串）
    const otherDir = typeDirOf(dir, 'ty_other')
    assert.deepEqual(jsonlNames(otherDir), [familyName('ty_other', '幽灵')])
    assert.deepEqual(readJson(path.join(otherDir, '_type.json')), { typeId: 'ty_other', name: '' })
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id).sort(), ['a1', 'a2', 'a3', 'a4', 'b1', 'g1'])
  } finally {
    cleanup(dir)
  }
})

test('R1-14 _index.json 在增量写（writeTypeShards 分族分支）后仍自洽', () => {
  const dir = tempDir('engram-r1-index-inc-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [{ id: 'r1', typeId: 'ty_dev', family: '推送' }],
    }, { layout: FAMILY_LAYOUT })
    const before = readManifest(dir)
    const next = writeTypeShards(dir, before, {
      touchedTypeIds: ['ty_dev'],
      rowsByType: {
        ty_dev: [
          { id: 'r1', typeId: 'ty_dev', family: '推送' },
          { id: 'r2', typeId: 'ty_dev', family: '未分族' },
          { id: 'r3', typeId: 'ty_dev' },
        ],
      },
      types: [{ id: 'ty_dev', name: '开发2' }],
    })
    assert.equal(next.layout, FAMILY_LAYOUT, '增量写必须走分族分支')
    assert.equal(next.schema, FAMILY_SCHEMA)
    const typeDir = typeDirOf(dir, 'ty_dev')
    const index = readJson(path.join(typeDir, '_index.json'))
    assert.equal(index.total, 3)
    assert.equal(index.unfiled, 2)
    assert.equal(index.total, index.families.reduce((sum, entry) => sum + entry.count, 0))
    assert.deepEqual(jsonlNames(typeDir), [familyName('ty_dev', '推送'), familyName('ty_dev', UNFILED_FAMILY)].sort())
    assert.deepEqual(readJson(path.join(typeDir, '_type.json')), { typeId: 'ty_dev', name: '开发2' }, '增量写传入的 types 要刷新 _type.json')
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id).sort(), ['r1', 'r2', 'r3'])
  } finally {
    cleanup(dir)
  }
})

test('R1-15 族内行删空后：族文件与 _index 条目一起清理', () => {
  const dir = tempDir('engram-r1-index-prune-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [{ id: 'r1', typeId: 'ty_dev', family: '推送' }, { id: 'r2', typeId: 'ty_dev', family: '校验' }],
    }, { layout: FAMILY_LAYOUT })
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [{ id: 'r2', typeId: 'ty_dev', family: '校验' }],
    }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    assert.deepEqual(jsonlNames(typeDir), [familyName('ty_dev', '校验')], '空族的文件必须删除')
    const index = readJson(path.join(typeDir, '_index.json'))
    assert.deepEqual(index.families.map((entry) => entry.family), ['校验'])
    assert.equal(index.total, 1)
    assert.equal(index.unfiled, 0)
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id), ['r2'])
  } finally {
    cleanup(dir)
  }
})

/* ── manifest：layout / schema ───────────────────────────────────────── */

test('R1-17 buildManifest：layout 只在显式给非空值时才落，schema 默认 2、显式才升 3', () => {
  const store = { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: [] }
  const plain = buildManifest(store, [], null, {})
  assert.equal('layout' in plain, false, '旧布局不得凭空出现 layout 字段')
  assert.equal(plain.schema, 2, '未指定 schema 时沿用 SHARD_SCHEMA=2')

  const familyOnly = buildManifest(store, [], null, { layout: FAMILY_LAYOUT })
  assert.equal(familyOnly.layout, FAMILY_LAYOUT)
  assert.equal(familyOnly.schema, 2, 'layout 与 schema 独立：只给 layout 不应擅自改 schema')

  const familySchema = buildManifest(store, [], null, { layout: FAMILY_LAYOUT, schema: FAMILY_SCHEMA })
  assert.equal(familySchema.layout, FAMILY_LAYOUT)
  assert.equal(familySchema.schema, 3)

  for (const empty of ['', null, undefined]) {
    assert.equal('layout' in buildManifest(store, [], null, { layout: empty }), false, `layout=${JSON.stringify(empty)} 不得落字段`)
  }
})

test('R1-18 normalizeManifest：layout 原样保留；非字符串 / 空串丢弃；写盘后 schema=3 + layout=family', () => {
  const dir = tempDir('engram-r1-normalize-')
  try {
    const writeManifestRaw = (raw) => fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(raw))
    writeManifestRaw({ schema: 3, layout: 'family', types: [], buckets: [] })
    assert.equal(readManifestFile(dir).layout, 'family')
    writeManifestRaw({ schema: 3, layout: 7, types: [], buckets: [] })
    assert.equal(readManifestFile(dir).layout, undefined, '非字符串 layout 不得保留')
    writeManifestRaw({ schema: 3, layout: '', types: [], buckets: [] })
    assert.equal(readManifestFile(dir).layout, undefined, '空串 layout 不得保留')
    writeManifestRaw({ schema: 3, types: [], buckets: [] })
    assert.equal(readManifestFile(dir).layout, undefined, '缺省不得补 layout')

    // 分族写盘产物：schema 3 + layout family，且 normalize 往返不丢
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const raw = readJson(path.join(dir, 'manifest.json'))
    assert.equal(raw.layout, FAMILY_LAYOUT)
    assert.equal(raw.schema, 3)
    assert.equal(readManifestFile(dir).layout, FAMILY_LAYOUT, 'normalizeManifest 必须保住 layout（否则读路径会误判为旧布局）')
    assert.equal(readManifest(dir).layout, FAMILY_LAYOUT)
  } finally {
    cleanup(dir)
  }
})

test('R1-19 分族 manifest 形状：buckets 带 family/count/bytes/hash/latestTs，readStore 返回形状不变', () => {
  const dir = tempDir('engram-r1-shape-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const manifest = readManifest(dir)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(manifest.schema, 3)
    assert.equal(manifest.buckets.length, 4)
    for (const bucket of manifest.buckets) {
      for (const field of ['file', 'typeId', 'family', 'count', 'bytes', 'latestTs', 'hash']) {
        assert.ok(field in bucket, `buckets 条目缺字段 ${field}：${JSON.stringify(bucket)}`)
      }
      assert.ok(bucket.file.startsWith(`${LIBRARY_DIR}/`), `分族分片路径必须以 library/ 开头：${bucket.file}`)
      assert.equal(typeof bucket.family, 'string')
      assert.equal(bucket.count, linesOf(path.join(dir, bucket.file)).length)
    }
    const back = readStore(dir)
    assert.ok(Array.isArray(back.experiences), 'readStore 必须返回 experiences 数组')
    assert.ok(Array.isArray(back.types), 'readStore 必须返回 types 数组')
    assert.equal(typeof back.version, 'number')
    assert.equal('buckets' in back, false, 'readStore 不得把 manifest 的 buckets 形状泄漏给调用方')
    assert.equal(back.experiences.length, 4)
    assert.deepEqual(scanFamilyShards(dir).map((entry) => entry.file).sort(), manifest.buckets.map((bucket) => bucket.file).sort(), 'scan 与 manifest 的分片集合必须一致')
  } finally {
    cleanup(dir)
  }
})

test('[缺陷 R1-D6] familyDirOf 未清洗 typeId：族文件目录与 _type/_index 目录不一致（"../x" 还写到 library 之外）', () => {
  const dir = tempDir('engram-r1-d6-')
  try {
    for (const typeId of ['a/b', '../x']) {
      const relDir = path.dirname(path.join(dir, familyRelPath(typeId, '族', 0)))
      const indexDir = familyDirOf(dir, typeId)
      assert.equal(indexDir, relDir, `typeId=${typeId} 时族文件目录 ${relDir} 与索引目录 ${indexDir} 必须一致`)
    }
    const escape = familyDirOf(dir, '../x')
    assert.ok(escape.startsWith(path.join(dir, LIBRARY_DIR)), `索引目录不得写到 library/ 之外：${escape}`)
  } finally {
    cleanup(dir)
  }
})

test('R1-20 分族布局的 typeId 目录名也走清洗（分片路径不越界）', () => {
  assert.equal(path.dirname(familyRelPath('a/b', '族', 0)), 'library/a_b')
  assert.equal(path.dirname(familyRelPath('../x', '族', 0)), 'library/___x')
  assert.equal(path.dirname(familyRelPath('', '族', 0)), 'library/ty_other')
  assert.match(familyRelPath('a/b', '族', 0), /^library\/a_b\/族~[0-9a-f]{8}\.jsonl$/)

  const dir = tempDir('engram-r1-typename-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'a/b', name: '斜杠' }],
      experiences: [{ id: 'r1', typeId: 'a/b', family: '族' }],
    }, { layout: FAMILY_LAYOUT })
    const manifest = readJson(path.join(dir, 'manifest.json'))
    assert.deepEqual(manifest.buckets.map((bucket) => bucket.file), [familyRelPath('a/b', '族')])
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id), ['r1'], '分片路径清洗后仍必须能读回')
  } finally {
    cleanup(dir)
  }
})

/* ── 端到端：engram_record 自动推导族键 ────────────────────────────────── */

test('R1-21 engram_record 写入时把第一个动作标签推导为族键，落对应族文件', () => {
  const dir = tempDir('engram-r1-record-')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: FAMILY_LAYOUT })
    const tools = createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
    const record = tools.find((tool) => tool.name === 'engram_record')
    const out = record.execute({ intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], typeName: '开发' }, { agent: { id: 's1' } })
    const store = readStore(dir)
    const row = store.experiences.find((item) => item.id === out.id)
    assert.ok(row !== undefined, '刚写的经验必须能读回')
    assert.equal(row.family, '推送', '第一个动作标签应成为族键')
    assert.ok(fs.existsSync(path.join(dir, familyRelPath(String(row.typeId), '推送'))), '族文件必须按族键命名')
    const index = readJson(path.join(typeDirOf(dir, String(row.typeId)), '_index.json'))
    assert.equal(index.total, 1)
    assert.equal(index.unfiled, 0)
  } finally {
    cleanup(dir)
  }
})

test('R1-23 族键 trim 后同族：前后空白不产生两个族文件，索引只一条', () => {
  const dir = tempDir('engram-r1-trim-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 't1', typeId: 'ty_dev', family: '推送' },
        { id: 't2', typeId: 'ty_dev', family: ' 推送 ' },
      ],
    }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    assert.deepEqual(jsonlNames(typeDir), [familyName('ty_dev', '推送')])
    assert.equal(linesOf(path.join(dir, familyRelPath('ty_dev', '推送'))).length, 2)
    const index = readJson(path.join(typeDir, '_index.json'))
    assert.equal(index.families.length, 1)
    assert.equal(index.total, 2)
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id).sort(), ['t1', 't2'])
  } finally {
    cleanup(dir)
  }
})

test('R1-24 scan/readFamilyRecords 与 manifest 一致：文件集合、字节、行数、族名（非碰撞族名）', () => {
  const dir = tempDir('engram-r1-scan-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const entries = scanFamilyShards(dir)
    assert.equal(entries.length, 4)
    assert.deepEqual(new Set(entries.map((entry) => entry.family)), new Set(['推送', '校验', '未分族', '编写']))
    const declared = new Map(readJson(path.join(dir, 'manifest.json')).buckets.map((bucket) => [bucket.file, bucket.family]))
    for (const entry of entries) {
      assert.ok(fs.existsSync(path.join(dir, entry.file)))
      assert.equal(entry.count, linesOf(path.join(dir, entry.file)).length)
      assert.equal(entry.bytes, fs.statSync(path.join(dir, entry.file)).size)
      assert.equal(entry.family, declared.get(entry.file), 'scan 出的族名必须与 manifest 登记一致')
      assert.equal(entry.file, familyRelPath(entry.typeId, entry.family), '族文件名必须由族名按新命名生成')
      assert.equal(entry.typeId, path.basename(path.dirname(entry.file)))
    }
    const { records } = readFamilyRecords(dir)
    assert.deepEqual(records.map((row) => row.id).sort(), ['ex_office', 'ex_push', 'ex_unfiled', 'ex_verify'])
  } finally {
    cleanup(dir)
  }
})
