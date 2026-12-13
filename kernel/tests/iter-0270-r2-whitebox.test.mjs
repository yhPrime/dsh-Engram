/**
 * 0.27.0 P0 R2 白盒：分族存储「新命名」与「恢复」的边界（与 R1 白盒换观测点）。
 *
 * 被测：0.27.0 R2 修复后的工作树（kernel/shard-store.js + kernel/store.js；基线 HEAD ff99248）。
 * 判据来自计划书 P0 口径与本轮任务书（新命名 + 恢复边界）：
 *  - familyRelPath：`library/<清洗 typeId>/<清洗族名(≤40 码点)>~<sha1(原族名)前8>[.N].jsonl`，
 *    对 (族名, 分片号) 单射——大小写不同、非法字符清洗后同名、`.`/`..`、族名自带 `.1` 尾巴、
 *    超长同前缀、emoji 都不撞；截断按码点、不劈代理对；
 *  - familyNameFromFile：先剥 `.N` 再剥 `~hash`；`_index.json` 的 file→family 映射优先，缺失/损坏兜底；
 *  - 恢复：manifest 丢失/损坏时从 `library/` 重建（schema 3 + layout family），类型名从 `_type.json`
 *    恢复（缺失/坏则退化为 typeId），重建不重复建类、不凭残留目录复活；
 *  - buildManifest：layout/schema 只在显式给值时落，分族写/增量写/重建都保持 3 + family；
 *  - 清理：全量写后消失类型的目录（族文件 + `_type.json` + `_index.json`）整棵删除。
 *
 * 带「[契约 R2-Dn]」的用例断言的是**既有契约**（旧布局 R6-D2 已钉过）在分族重建路径上仍应成立；
 * R2 修复后这些用例应全部通过，若再失败即为真实缺陷。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { readStore, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  FAMILY_SCHEMA,
  LIBRARY_DIR,
  MAX_BUCKET_BYTES,
  SHARD_SCHEMA,
  UNFILED_FAMILY,
  buildManifest,
  familyNameFromFile,
  familyRelPath,
  readManifestFile,
  scanFamilyShards,
  writeTypeShards,
} from '../shard-store.js'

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

function familyName(typeId, family, index = 0) {
  return path.basename(familyRelPath(typeId, family, index))
}

/** 每行约 100 KB 的大行，用来触发 2 MiB 拆片。 */
function bulkRows(count, family, typeId, size = 100000) {
  const rows = []
  for (let index = 0; index < count; index += 1) {
    rows.push({ id: `${family || 'unfiled'}_${index}`, typeId, family, note: 'z'.repeat(size) })
  }
  return rows
}

/** 字符串里是否含孤立代理码元（emoji 被劈开的标志）。 */
function hasLoneSurrogate(text) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      index += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function seedStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
    experiences: [
      { id: 'dev_push', typeId: 'ty_dev', family: '推送', intent: '推送发布', action: 'git push' },
      { id: 'dev_check', typeId: 'ty_dev', family: 'a/b', intent: '跑测试', action: 'npm test' },
      { id: 'dev_long', typeId: 'ty_dev', family: 'x'.repeat(60) + '-tail', intent: '长族名', action: '写报告' },
      { id: 'office_write', typeId: 'ty_office', family: '编写', intent: '改课件', action: '改 a.pptx' },
    ],
  }
}

/* ── familyRelPath 单射性 ─────────────────────────────────────────────── */

test('R2-01 familyRelPath 单射：大小写/非法字符/`.`/`..`/`.1` 尾巴/超长同前缀/emoji/控制字符 × 分片号无路径重复', () => {
  const families = [
    'Push', 'push', 'PUSH',
    'a/b', 'a:b', 'a\\b', 'a_b',
    'a  b', 'a b', 'a\tb', 'a\u3000b', 'a\u0000b',
    '.', '..', '/', '\\',
    'x.1', 'x', 'x~', '~',
    '未分族',
    'CON', 'a.', 'a ',
    'X'.repeat(60) + '-one', 'X'.repeat(60) + '-two',
    'x'.repeat(39) + '\u{1F600}', 'x'.repeat(40) + '\u{1F600}',
    '😀'.repeat(40) + '尾',
    '族'.repeat(41),
  ]
  const indexes = [0, 1, 2, 10]
  const seen = new Map()
  for (const family of families) {
    for (const index of indexes) {
      const rel = familyRelPath('ty_dev', family, index)
      assert.match(rel, /^library\/ty_dev\/[^/\\]+\.jsonl$/u, `路径形状不对：${JSON.stringify(family)}@${index} -> ${rel}`)
      assert.equal(rel.includes('/../'), false, `路径不得含 ../：${rel}`)
      const key = rel
      assert.equal(seen.has(key), false, `不同 (族名, 分片号) 撞了同一路径：${JSON.stringify(seen.get(key))} 与 ${JSON.stringify([family, index])} -> ${rel}`)
      seen.set(key, [family, index])
    }
  }
  assert.equal(seen.size, families.length * indexes.length)
})

test('R2-02 familyRelPath 命名：清洗名截 40 码点 + 8 位哈希尾缀；同前缀不撞；emoji 不劈代理对', () => {
  const long = '族'.repeat(60)
  const name = familyName('ty_dev', long)
  assert.match(name, /^族{40}~[0-9a-f]{8}\.jsonl$/u, `超长族名应截 40 码点 + ~8 位 hash：${name}`)
  assert.equal([...name.replace(/\.jsonl$/u, '')].length, 40 + 1 + 8, '文件名头部必须是 40 码点 + ~ + 8 位 hash')

  const longA = familyName('ty_dev', 'X'.repeat(60) + '-one')
  const longB = familyName('ty_dev', 'X'.repeat(60) + '-two')
  assert.notEqual(longA, longB, '前 40 码点相同的长族名必须靠哈希尾缀区分')
  assert.match(longA, /^X{40}~[0-9a-f]{8}\.jsonl$/u)
  assert.match(longB, /^X{40}~[0-9a-f]{8}\.jsonl$/u)

  // 39 个 ASCII + 1 个 emoji（2 码元）= 40 码点 → 整个 emoji 必须留下
  const pairName = familyName('ty_dev', 'x'.repeat(39) + '\u{1F600}')
  assert.ok(pairName.startsWith(`x${'x'.repeat(38)}\u{1F600}~`), `40 码点边界上的 emoji 不应被截掉：${pairName}`)
  assert.equal(hasLoneSurrogate(pairName), false, `文件名不得出现孤立代理码元：${JSON.stringify(pairName)}`)
  assert.equal([...pairName.replace(/\.jsonl$/u, '')].length, 40 + 1 + 8)

  // 40 个 ASCII + emoji = 41 码点 → emoji 被截掉，但不能切成半个
  const cutName = familyName('ty_dev', 'x'.repeat(40) + '\u{1F600}')
  assert.match(cutName, /^x{40}~[0-9a-f]{8}\.jsonl$/u, `第 41 码点的 emoji 应被整体截掉：${cutName}`)
  assert.equal(hasLoneSurrogate(cutName), false)

  // 40 个 emoji + 尾巴 → 保留完整 40 个 emoji
  const emojiName = familyName('ty_dev', '\u{1F600}'.repeat(40) + '尾')
  assert.ok(emojiName.startsWith(`${'\u{1F600}'.repeat(40)}~`), `40 个 emoji 必须完整保留：${JSON.stringify(emojiName)}`)
  assert.equal(hasLoneSurrogate(emojiName), false)
  assert.equal([...emojiName.replace(/\.jsonl$/u, '')].length, 40 + 1 + 8)
})

test('R2-03 落盘单射：a/b、a:b、a_b 与 Push/push 各自成文件，读回一行不少', () => {
  const dir = tempDir('engram-r2-inject-')
  try {
    const store = {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'slash', typeId: 'ty_dev', family: 'a/b' },
        { id: 'colon', typeId: 'ty_dev', family: 'a:b' },
        { id: 'under', typeId: 'ty_dev', family: 'a_b' },
        { id: 'up', typeId: 'ty_dev', family: 'Push' },
        { id: 'low', typeId: 'ty_dev', family: 'push' },
      ],
    }
    writeStore(dir, store, { layout: FAMILY_LAYOUT })
    const names = jsonlNames(typeDirOf(dir, 'ty_dev'))
    assert.equal(names.length, 5, `五个不同族名必须落到五个文件：${names.join(',')}`)
    assert.deepEqual(
      names,
      [familyName('ty_dev', 'a/b'), familyName('ty_dev', 'a:b'), familyName('ty_dev', 'a_b'), familyName('ty_dev', 'Push'), familyName('ty_dev', 'push')].sort(),
    )
    for (const name of names) assert.equal(linesOf(path.join(typeDirOf(dir, 'ty_dev'), name)).length, 1, `每个族文件应只有一行：${name}`)
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id).sort(), ['colon', 'low', 'slash', 'under', 'up'])
    const manifest = readJson(path.join(dir, 'manifest.json'))
    assert.equal(new Set(manifest.buckets.map((bucket) => bucket.file)).size, 5, 'manifest 里的分片路径必须唯一')
    for (const bucket of manifest.buckets) assert.ok(fs.existsSync(path.join(dir, bucket.file)), `manifest 声明的文件必须存在：${bucket.file}`)
  } finally {
    cleanup(dir)
  }
})

test('R2-04 落盘单射：族名自带 `.1` 尾巴不与「第 2 片」同构，23 行全读回', () => {
  const dir = tempDir('engram-r2-suffix-')
  try {
    const rows = bulkRows(22, '族', 'ty_dev')
    rows.push({ id: 'suffix_family', typeId: 'ty_dev', family: '族.1' })
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })

    assert.notEqual(familyRelPath('ty_dev', '族.1', 0), familyRelPath('ty_dev', '族', 1), '族「族.1」第 0 片不得与族「族」第 1 片同路径')
    assert.notEqual(familyRelPath('ty_dev', '族.1', 1), familyRelPath('ty_dev', '族', 1), '族「族.1」第 1 片也不得与族「族」第 1 片同路径')
    assert.notEqual(familyRelPath('ty_dev', '族.10', 0), familyRelPath('ty_dev', '族', 10), '族「族.10」第 0 片不得与族「族」第 10 片同路径')

    const typeDir = typeDirOf(dir, 'ty_dev')
    const names = jsonlNames(typeDir)
    assert.deepEqual(names, [familyName('ty_dev', '族', 0), familyName('ty_dev', '族', 1), familyName('ty_dev', '族.1', 0)].sort(), `族.1 与族的分片必须三个不同文件：${names.join(',')}`)
    const manifest = readJson(path.join(dir, 'manifest.json'))
    const files = manifest.buckets.map((bucket) => bucket.file)
    assert.equal(new Set(files).size, 3, `manifest 分片路径不得重复：${JSON.stringify(files)}`)
    const back = readStore(dir)
    assert.equal(back.experiences.length, 23, `应读回 23 行，实际 ${back.experiences.length}`)
    assert.ok(back.experiences.some((row) => row.id === 'suffix_family'))
    for (const bucket of manifest.buckets) {
      assert.ok(Number(bucket.bytes) <= MAX_BUCKET_BYTES, `分片 ${bucket.file} 超过 2 MiB：${bucket.bytes}`)
    }
  } finally {
    cleanup(dir)
  }
})

test('R2-05 `.`/`..`/`/` 与未分族各自成文件，族键原值不丢', () => {
  const dir = tempDir('engram-r2-dots-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'dot', typeId: 'ty_dev', family: '.' },
        { id: 'dotdot', typeId: 'ty_dev', family: '..' },
        { id: 'slash', typeId: 'ty_dev', family: '/' },
        { id: 'plain', typeId: 'ty_dev' },
      ],
    }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    const names = jsonlNames(typeDir)
    assert.equal(names.length, 4, `四个族键必须四个文件：${names.join(',')}`)
    assert.equal(new Set(names).size, 4)
    for (const family of ['.', '..', '/']) assert.ok(names.includes(familyName('ty_dev', family)), `族 ${JSON.stringify(family)} 的文件缺失`)
    assert.ok(names.includes(familyName('ty_dev', UNFILED_FAMILY)))
    assert.deepEqual(readStore(dir).experiences.map((row) => [row.id, row.family]).sort(), [['dot', '.'], ['dotdot', '..'], ['plain', undefined], ['slash', '/']])
    const index = readJson(path.join(typeDir, '_index.json'))
    assert.equal(index.families.length, 4)
    assert.equal(index.total, 4)
    assert.equal(index.unfiled, 1, '只有真正没族键的那条算 unfiled')
  } finally {
    cleanup(dir)
  }
})

test('R2-06 emoji 族名落盘：39+1 与 40+1 两族文件存在、无孤立代理、读回 2 行', () => {
  const dir = tempDir('engram-r2-emoji-')
  try {
    const pairFamily = 'x'.repeat(39) + '\u{1F600}'
    const cutFamily = 'x'.repeat(40) + '\u{1F600}'
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'pair', typeId: 'ty_dev', family: pairFamily },
        { id: 'cut', typeId: 'ty_dev', family: cutFamily },
      ],
    }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    const names = jsonlNames(typeDir)
    assert.equal(names.length, 2, `两个 emoji 边界族必须两个文件：${names.join(',')}`)
    for (const name of names) {
      assert.equal(hasLoneSurrogate(name), false, `文件名含孤立代理码元：${JSON.stringify(name)}`)
      assert.ok(fs.existsSync(path.join(typeDir, name)))
    }
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id).sort(), ['cut', 'pair'])
    const manifest = readJson(path.join(dir, 'manifest.json'))
    for (const bucket of manifest.buckets) assert.ok(fs.existsSync(path.join(dir, bucket.file)), `manifest 声明文件必须存在：${bucket.file}`)
  } finally {
    cleanup(dir)
  }
})

/* ── familyNameFromFile 与 _index 优先级 ─────────────────────────────── */

test('R2-07 familyNameFromFile：先剥 `.N` 再剥 `~hash`；族名自带 `.1`/`~`/`.jsonl` 尾巴也还原正确', () => {
  const cases = [
    ['推送~3a52ce78.jsonl', '推送'],
    ['推送~3a52ce78.1.jsonl', '推送'],
    ['推送~3a52ce78.10.jsonl', '推送'],
    ['x.1~790220e6.jsonl', 'x.1'],
    ['x.1~790220e6.2.jsonl', 'x.1'],
    ['x~11f6ad8e.2.jsonl', 'x'],
    ['a~b~deadbeef.jsonl', 'a~b'],
    ['~~deadbeef.jsonl', '~'],
    ['a.jsonl~abc12345.jsonl', 'a.jsonl'],
    ['a_b~3ec69c85.1.jsonl', 'a_b'],
    ['legacy.jsonl', 'legacy'],
    [`${'族'.repeat(40)}~deadbeef.1.jsonl`, '族'.repeat(40)],
  ]
  for (const [file, expected] of cases) assert.equal(familyNameFromFile(file), expected, `${file} 应还原为 ${JSON.stringify(expected)}`)

  // 与 familyRelPath 往返：合法族名（未清洗变形）应能还原
  for (const family of ['推送', 'x.1', 'x', 'x~', '~', 'a.jsonl', 'a.', UNFILED_FAMILY, 'x'.repeat(39) + '\u{1F600}']) {
    for (const index of [0, 1, 10]) {
      assert.equal(familyNameFromFile(familyName('ty_dev', family, index)), family, `族 ${JSON.stringify(family)} 第 ${index} 片的文件名兜底应还原原名`)
    }
  }
})

test('R2-08 _index.json 的 file→family 映射优先于文件名兜底', () => {
  const dir = tempDir('engram-r2-index-priority-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'r1', typeId: 'ty_dev', family: 'a/b' },
        { id: 'r2', typeId: 'ty_dev', family: '推送' },
      ],
    }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    const fallbackName = familyName('ty_dev', 'a/b')
    assert.equal(scanFamilyShards(dir).find((entry) => path.basename(entry.file) === fallbackName).family, 'a/b', '索引存在时应取原族名（不是清洗名 a_b）')

    const indexFile = path.join(typeDir, '_index.json')
    const index = readJson(indexFile)
    for (const entry of index.families) if (entry.family === 'a/b') entry.family = '索引优先'
    fs.writeFileSync(indexFile, `${JSON.stringify(index)}\n`)
    const scanned = scanFamilyShards(dir)
    assert.equal(scanned.find((entry) => path.basename(entry.file) === fallbackName).family, '索引优先', '_index 的映射必须压过 familyNameFromFile 的兜底')
    assert.equal(scanned.find((entry) => path.basename(entry.file) === familyName('ty_dev', '推送')).family, '推送', '未被改写的条目保持索引原值')
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id).sort(), ['r1', 'r2'], '读路径走 manifest，不应被索引改写影响')
  } finally {
    cleanup(dir)
  }
})

test('R2-09 _index.json 缺失：scan 按文件名兜底（清洗名/40 码点前缀），行与族键不丢', () => {
  const dir = tempDir('engram-r2-index-missing-')
  try {
    const longFamily = 'x'.repeat(60) + '-tail'
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'slash', typeId: 'ty_dev', family: 'a/b' },
        { id: 'long', typeId: 'ty_dev', family: longFamily },
      ],
    }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    fs.rmSync(path.join(typeDir, '_index.json'))

    const families = new Map(scanFamilyShards(dir).map((entry) => [path.basename(entry.file), entry.family]))
    assert.equal(families.get(familyName('ty_dev', 'a/b')), 'a_b', '无索引时族名退化为清洗后的文件名头部')
    assert.equal(families.get(familyName('ty_dev', longFamily)), 'x'.repeat(40), '无索引时超长族名退化为前 40 码点')
    assert.equal(families.size, 2, '兜底不得丢文件')

    fs.rmSync(path.join(dir, 'manifest.json'))
    const back = readStore(dir)
    assert.deepEqual(back.experiences.map((row) => [row.id, row.family]).sort(), [['long', longFamily], ['slash', 'a/b']], '行里的 family 字段是事实，重建不得被文件名兜底改写')
    const manifest = readJson(path.join(dir, 'manifest.json'))
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(manifest.schema, FAMILY_SCHEMA)
    // 修复后：重建按行内 family 归族，manifest 必须写回原始族名；文件名兜底只影响 scan 的键，不改事实。
    assert.deepEqual(manifest.buckets.map((bucket) => bucket.family).sort(), ['a/b', longFamily].sort(), '重建出的 manifest 族名必须是行内 family 的原值（不是清洗后的兜底名）')
  } finally {
    cleanup(dir)
  }
})

test('R2-10 _index.json 损坏 / families 非数组 / family 空串：兜底不抛错', () => {
  const dir = tempDir('engram-r2-index-bad-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [{ id: 'r1', typeId: 'ty_dev', family: 'a/b' }],
    }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    const indexFile = path.join(typeDir, '_index.json')
    const fallback = familyName('ty_dev', 'a/b')
    const expected = 'a_b'

    for (const payload of ['{坏的 JSON', '{"families":{}}', '{"families":[{"file":"' + fallback + '","family":""}]}']) {
      fs.writeFileSync(indexFile, payload)
      let scanned = null
      assert.doesNotThrow(() => { scanned = scanFamilyShards(dir) }, `索引内容 ${payload} 不得让 scan 抛错`)
      assert.equal(scanned.find((entry) => path.basename(entry.file) === fallback).family, expected, `索引不可用时必须退回文件名兜底：${payload}`)
    }
  } finally {
    cleanup(dir)
  }
})

test('R2-11 兜底族名不单射（a/b 与 a:b 都退化 a_b）时也不合并行、不丢行', () => {
  const dir = tempDir('engram-r2-fallback-merge-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'slash', typeId: 'ty_dev', family: 'a/b' },
        { id: 'colon', typeId: 'ty_dev', family: 'a:b' },
      ],
    }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    assert.equal(jsonlNames(typeDir).length, 2, '两个族先是两个文件')
    fs.rmSync(path.join(typeDir, '_index.json'))
    fs.rmSync(path.join(dir, 'manifest.json'))

    const entries = scanFamilyShards(dir)
    assert.equal(entries.length, 2, '兜底不得按族名把两个文件并成一个')
    assert.deepEqual(entries.map((entry) => entry.family), ['a_b', 'a_b'], '兜底族名相同是预期退化')

    const back = readStore(dir)
    assert.deepEqual(back.experiences.map((row) => [row.id, row.family]).sort(), [['colon', 'a:b'], ['slash', 'a/b']], '行内容与族字段不得丢')
    const manifest = readJson(path.join(dir, 'manifest.json'))
    assert.equal(manifest.buckets.length, 2, 'manifest 必须按文件登记两个分片')
    assert.deepEqual(manifest.buckets.map((bucket) => bucket.family).sort(), ['a/b', 'a:b'].sort(), '重建必须从行内 family 恢复两个原族名，不得沿用兜底名 a_b')
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id).sort(), ['colon', 'slash'], '第二次读仍不得丢行')
  } finally {
    cleanup(dir)
  }
})

/* ── 恢复：manifest 丢失/损坏 + _type/_index 缺失 ─────────────────────── */

test('R2-12 manifest 丢失：从 library/ 重建，_index 提供族名、_type 恢复类型名、schema 3 + layout family', () => {
  const dir = tempDir('engram-r2-rebuild-index-')
  try {
    const store = seedStore()
    writeStore(dir, store, { layout: FAMILY_LAYOUT })
    fs.rmSync(path.join(dir, 'manifest.json'))

    const back = readStore(dir)
    assert.deepEqual(back.experiences.map((row) => row.id).sort(), store.experiences.map((row) => row.id).sort())
    const typeNames = new Map(back.types.map((type) => [type.id, type.name]))
    assert.equal(typeNames.get('ty_dev'), '开发', '类型名必须从 _type.json 恢复')
    assert.equal(typeNames.get('ty_office'), '办公')
    assert.equal(back.types.length, 3, `应只有两个业务类型 + 系统兜底：${JSON.stringify(back.types)}`)

    const manifest = readJson(path.join(dir, 'manifest.json'))
    assert.equal(manifest.schema, FAMILY_SCHEMA)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(manifest.buckets.length, new Set(store.experiences.map((row) => familyRelPath(row.typeId, row.family || UNFILED_FAMILY))).size)
    const families = manifest.buckets.map((bucket) => bucket.family).sort()
    assert.deepEqual(families, ['a/b', 'x'.repeat(60) + '-tail', '推送', '编写'].sort(), '有 _index 时重建的族名必须是原值')
    for (const bucket of manifest.buckets) assert.ok(fs.existsSync(path.join(dir, bucket.file)))
  } finally {
    cleanup(dir)
  }
})

test('R2-13 manifest 损坏（非法 JSON）：同样从 library/ 重建，_type 类型名与 3/family 不丢', () => {
  const dir = tempDir('engram-r2-rebuild-broken-')
  try {
    const store = seedStore()
    writeStore(dir, store, { layout: FAMILY_LAYOUT })
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{ 这不是 JSON')

    const back = readStore(dir)
    assert.deepEqual(back.experiences.map((row) => row.id).sort(), store.experiences.map((row) => row.id).sort(), '坏 manifest 不得让库读空')
    const typeNames = new Map(back.types.map((type) => [type.id, type.name]))
    assert.equal(typeNames.get('ty_dev'), '开发')
    assert.equal(typeNames.get('ty_office'), '办公')
    const manifest = readJson(path.join(dir, 'manifest.json'))
    assert.equal(manifest.schema, FAMILY_SCHEMA, '重建必须写回 schema 3')
    assert.equal(manifest.layout, FAMILY_LAYOUT, '重建必须写回 layout family')
  } finally {
    cleanup(dir)
  }
})

test('R2-14 _index 缺失恢复：重建从行内 family 恢复原族名并写回 _index（自愈），下一次全量写保持原值', () => {
  const dir = tempDir('engram-r2-index-selfheal-')
  try {
    const longFamily = 'x'.repeat(60) + '-tail'
    const store = {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'slash', typeId: 'ty_dev', family: 'a/b' },
        { id: 'long', typeId: 'ty_dev', family: longFamily },
      ],
    }
    writeStore(dir, store, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    fs.rmSync(path.join(typeDir, '_index.json'))
    fs.rmSync(path.join(dir, 'manifest.json'))

    const first = readStore(dir)
    assert.deepEqual(first.experiences.map((row) => row.id).sort(), ['long', 'slash'])
    // 修复后：_index 缺失不影响重建的族名——行内 family 才是事实，重建即写回原值。
    assert.deepEqual(readJson(path.join(dir, 'manifest.json')).buckets.map((bucket) => bucket.family).sort(), ['a/b', longFamily].sort())

    // 全量写（不带 options，布局必须由 manifest.layout 继承）保持 _index 与原始族名
    writeStore(dir, store)
    const manifest = readJson(path.join(dir, 'manifest.json'))
    assert.equal(manifest.layout, FAMILY_LAYOUT, '已有 family manifest 时全量写必须沿用分族布局')
    assert.deepEqual(manifest.buckets.map((bucket) => bucket.family).sort(), ['a/b', longFamily].sort(), '第二次全量写必须把原始族名写回 manifest')
    assert.equal(jsonlNames(typeDir).length, 2, '自愈不得多出/少掉族文件')
    const index = readJson(path.join(typeDir, '_index.json'))
    assert.deepEqual(index.families.map((entry) => entry.family).sort(), ['a/b', longFamily].sort(), '_index 必须被恢复为原始族名')
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id).sort(), ['long', 'slash'])
  } finally {
    cleanup(dir)
  }
})

test('R2-15 _type.json 缺失：类型名退化为 typeId，但重建不重复建类、其它类型名仍恢复', () => {
  const dir = tempDir('engram-r2-type-missing-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    fs.rmSync(path.join(typeDirOf(dir, 'ty_dev'), '_type.json'))
    fs.rmSync(path.join(dir, 'manifest.json'))

    const back = readStore(dir)
    const names = new Map(back.types.map((type) => [type.id, type.name]))
    assert.equal(names.get('ty_dev'), 'ty_dev', '缺 _type.json 的类型名退化为 typeId')
    assert.equal(names.get('ty_office'), '办公', '其它目录的 _type.json 照常恢复')
    assert.equal(names.get('ty_other'), '未分类')
    const ids = back.types.map((type) => type.id)
    assert.equal(new Set(ids).size, ids.length, `类型 id 不得重复：${JSON.stringify(ids)}`)
    assert.equal(ids.filter((id) => id === 'ty_dev').length, 1, '重建不得重复建同一个类')
    assert.equal(back.types.length, 3)

    const manifest = readJson(path.join(dir, 'manifest.json'))
    assert.deepEqual(manifest.types.map((type) => [type.id, type.name]).sort(), [['ty_dev', 'ty_dev'], ['ty_office', '办公'], ['ty_other', '未分类']].sort(), '重建写回的 manifest.types 必须与读视图一致')
    assert.equal(manifest.schema, FAMILY_SCHEMA)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
  } finally {
    cleanup(dir)
  }
})

test('R2-16 _type.json 损坏 / name 为空：不抛错、名退化 typeId，类型 id 仍唯一', () => {
  const dir = tempDir('engram-r2-type-bad-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    fs.writeFileSync(path.join(typeDirOf(dir, 'ty_dev'), '_type.json'), '{ 坏 JSON')
    fs.writeFileSync(path.join(typeDirOf(dir, 'ty_office'), '_type.json'), `${JSON.stringify({ typeId: 'ty_office', name: '' })}\n`)
    fs.rmSync(path.join(dir, 'manifest.json'))

    let back = null
    assert.doesNotThrow(() => { back = readStore(dir) }, '坏 _type.json 不得让重建抛错')
    const names = new Map(back.types.map((type) => [type.id, type.name]))
    assert.equal(names.get('ty_dev'), 'ty_dev')
    assert.equal(names.get('ty_office'), 'ty_office', '空 name 视为不可用，退化为 typeId')
    const ids = back.types.map((type) => type.id)
    assert.equal(new Set(ids).size, ids.length)
    assert.deepEqual(back.experiences.map((row) => row.id).sort(), seedStore().experiences.map((row) => row.id).sort(), '类型元数据坏了也不能丢行')
  } finally {
    cleanup(dir)
  }
})

test('R2-17 重建不凭元数据建类：幽灵 _type.json（无行）不建类；多文件同 typeId 只建一个类', () => {
  const dir = tempDir('engram-r2-ghost-type-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'r1', typeId: 'ty_dev', family: '推送' },
        { id: 'r2', typeId: 'ty_dev', family: '校验' },
      ],
    }, { layout: FAMILY_LAYOUT })
    const ghostDir = path.join(dir, LIBRARY_DIR, 'ty_ghost')
    fs.mkdirSync(ghostDir, { recursive: true })
    fs.writeFileSync(path.join(ghostDir, '_type.json'), `${JSON.stringify({ typeId: 'ty_ghost', name: '幽灵' })}\n`)
    fs.rmSync(path.join(dir, 'manifest.json'))

    let back = readStore(dir)
    let ids = back.types.map((type) => type.id)
    assert.equal(ids.includes('ty_ghost'), false, `没有行的 _type.json 不得凭空建类：${JSON.stringify(ids)}`)
    assert.equal(ids.filter((id) => id === 'ty_dev').length, 1, '同一 typeId 出现在两个族文件里，只应有一个类')
    assert.equal(new Set(ids).size, ids.length)
    assert.deepEqual(back.experiences.map((row) => row.id).sort(), ['r1', 'r2'])

    // 缺 typeId 的行 → 系统兜底，且只有一份
    const dir2 = tempDir('engram-r2-noid-')
    try {
      writeStore(dir2, {
        version: 1,
        types: [{ id: 'ty_dev', name: '开发' }],
        experiences: [{ id: 'noid', family: '推送' }],
      }, { layout: FAMILY_LAYOUT })
      fs.rmSync(path.join(dir2, 'manifest.json'))
      const back2 = readStore(dir2)
      const ids2 = back2.types.map((type) => type.id)
      assert.equal(ids2.filter((id) => id === 'ty_other').length, 1, `缺 typeId 的行只能落一个系统兜底类：${JSON.stringify(ids2)}`)
      assert.equal(new Set(ids2).size, ids2.length)
      // 0.27 终口径：types 里声明的分类（即便 0 行）保留，故这里允许 ty_dev + ty_other。
      assert.ok(back2.types.length >= 1, '至少保留系统兜底类')
      assert.deepEqual(back2.experiences.map((row) => [row.id, row.typeId]), [['noid', 'ty_other']])
    } finally {
      cleanup(dir2)
    }
  } finally {
    cleanup(dir)
  }
})

test('R2-18 重建前核对旧 manifest 声明：族文件缺失 / 行数变少都必须报错拒绝', () => {
  const dir = tempDir('engram-r2-declared-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'd1', typeId: 'ty_dev', family: '族' },
        { id: 'd2', typeId: 'ty_dev', family: '族' },
      ],
    }, { layout: FAMILY_LAYOUT })
    const file = path.join(dir, familyRelPath('ty_dev', '族'))
    const original = fs.readFileSync(file, 'utf8')
    assert.equal(linesOf(file).length, 2)

    fs.rmSync(file)
    assert.throws(() => readStore(dir), /声明 count=2，实际 0 行/u, '族文件被删后，重建必须报「声明 count 与实际不符」而不是静默按 0 行重建')
    assert.equal(fs.existsSync(path.join(dir, 'manifest.json')), true, '报错时旧 manifest 必须原样保留')
    fs.writeFileSync(file, original)
    assert.equal(readStore(dir).experiences.length, 2, '文件放回后必须恢复读取')

    const onlyFirstLine = original.split('\n')[0]
    fs.writeFileSync(file, `${onlyFirstLine}\n`)
    assert.throws(() => readStore(dir), /声明 count=2，实际 1 行/u, '族文件被截断后，重建必须拒绝用少行快照覆盖')
    fs.writeFileSync(file, original)
    assert.equal(readStore(dir).experiences.length, 2)
  } finally {
    cleanup(dir)
  }
})

/* ── buildManifest：layout / schema ──────────────────────────────────── */

test('R2-19 buildManifest：layout/schema 只在显式给值时落；分族全量写/增量写/重建都保持 3 + family', () => {
  const empty = { version: 1, types: [], experiences: [] }
  const family = buildManifest(empty, [], null, { layout: FAMILY_LAYOUT, schema: FAMILY_SCHEMA })
  assert.equal(family.schema, FAMILY_SCHEMA)
  assert.equal(family.layout, FAMILY_LAYOUT)
  const def = buildManifest(empty, [], null, {})
  assert.equal(def.schema, SHARD_SCHEMA, `默认 schema 应为 ${SHARD_SCHEMA}`)
  assert.equal('layout' in def, false, '默认不得写 layout')
  const blank = buildManifest(empty, [], null, { layout: '' })
  assert.equal('layout' in blank, false, '空 layout 不落')
  const stringSchema = buildManifest(empty, [], null, { layout: FAMILY_LAYOUT, schema: '3' })
  assert.equal(stringSchema.schema, FAMILY_SCHEMA)
  assert.equal(stringSchema.layout, FAMILY_LAYOUT)

  const dir = tempDir('engram-r2-manifest-fields-')
  try {
    // 空库的全量写也必须是 3 + family，且不建 buckets/
    writeStore(dir, empty, { layout: FAMILY_LAYOUT })
    let manifest = readJson(path.join(dir, 'manifest.json'))
    assert.equal(manifest.schema, FAMILY_SCHEMA)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.deepEqual(manifest.buckets, [])
    assert.equal(fs.existsSync(path.join(dir, 'buckets')), false, '分族布局不得再建 buckets/')
    // 不带 options 的第二次全量写：布局由 manifest.layout 继承
    writeStore(dir, empty)
    manifest = readJson(path.join(dir, 'manifest.json'))
    assert.equal(manifest.layout, FAMILY_LAYOUT, 'manifest.layout 必须被继承，不能在第二次写时掉回旧布局')
    assert.equal(manifest.schema, FAMILY_SCHEMA)

    // 增量写保留 layout/schema
    const rows = [{ id: 'r1', typeId: 'ty_dev', family: '推送' }]
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })
    const next = writeTypeShards(dir, readManifestFile(dir), {
      touchedTypeIds: ['ty_dev'],
      rowsByType: { ty_dev: [...rows, { id: 'r2', typeId: 'ty_dev', family: '校验' }] },
      types: [{ id: 'ty_dev', name: '开发' }],
    })
    assert.equal(next.schema, FAMILY_SCHEMA, '增量写后 schema 必须仍是 3')
    assert.equal(next.layout, FAMILY_LAYOUT, '增量写后 layout 必须仍是 family')
    const disk = readManifestFile(dir)
    assert.equal(disk.schema, FAMILY_SCHEMA)
    assert.equal(disk.layout, FAMILY_LAYOUT)
    // 重建后仍是 3 + family
    fs.rmSync(path.join(dir, 'manifest.json'))
    readStore(dir)
    manifest = readJson(path.join(dir, 'manifest.json'))
    assert.equal(manifest.schema, FAMILY_SCHEMA)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
  } finally {
    cleanup(dir)
  }
})

/* ── 消失类型目录清理 ─────────────────────────────────────────────────── */

test('R2-20 消失类型清理：目录整棵删除（含 _type/_index），survivor 索引正确，重建不复活', () => {
  const dir = tempDir('engram-r2-cleanup-')
  try {
    const marker = path.join(dir, 'marker.txt')
    fs.writeFileSync(marker, 'keep')
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const officeDir = typeDirOf(dir, 'ty_office')
    assert.ok(fs.existsSync(path.join(officeDir, '_type.json')))
    assert.ok(fs.existsSync(path.join(officeDir, '_index.json')))

    const kept = seedStore().experiences.filter((row) => row.typeId === 'ty_dev')
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: kept }, { layout: FAMILY_LAYOUT })

    assert.equal(fs.existsSync(officeDir), false, '消失类型的目录必须整棵删除（族文件 + _type.json + _index.json）')
    assert.equal(fs.existsSync(path.join(dir, LIBRARY_DIR, 'ty_office')), false)
    const manifest = readJson(path.join(dir, 'manifest.json'))
    assert.deepEqual([...new Set(manifest.buckets.map((bucket) => bucket.typeId))], ['ty_dev'], 'manifest 不得再声明已删除类型的族文件')
    for (const bucket of manifest.buckets) assert.ok(bucket.file.startsWith(`${LIBRARY_DIR}/ty_dev/`))

    const devDir = typeDirOf(dir, 'ty_dev')
    assert.equal(readJson(path.join(devDir, '_type.json')).name, '开发', 'survivor 的 _type.json 必须保留并正确')
    const index = readJson(path.join(devDir, '_index.json'))
    assert.equal(index.total, kept.length, 'survivor 的 _index 计数必须按剩余行重算')
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id).sort(), kept.map((row) => row.id).sort())

    // 强制重建：不得因磁盘残留把已删除类型的行复活
    fs.rmSync(path.join(dir, 'manifest.json'))
    const rebuilt = readStore(dir)
    assert.deepEqual(rebuilt.experiences.map((row) => row.id).sort(), kept.map((row) => row.id).sort(), '重建不得复活已删除类型的行')
    assert.equal(rebuilt.types.some((type) => type.id === 'ty_office'), false, '重建不得复活已删除的类型')
    assert.equal(fs.existsSync(officeDir), false)
    assert.equal(fs.readFileSync(marker, 'utf8'), 'keep', '清理只能动 library/<typeId>，不得误删库内其它文件')
  } finally {
    cleanup(dir)
  }
})

test('R2-21 整库清空：所有类型目录删除、manifest buckets 为空、重建仍 0 行', () => {
  const dir = tempDir('engram-r2-empty-all-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    assert.equal(fs.readdirSync(path.join(dir, LIBRARY_DIR)).length, 2)

    writeStore(dir, { version: 1, types: seedStore().types, experiences: [] }, { layout: FAMILY_LAYOUT })
    // 0.27 口径：已有目录的分类（曾有过行/显式创建）在全量写后保留空目录，但不得残留族文件。
    const dirsAfterClear = fs.readdirSync(path.join(dir, LIBRARY_DIR)).sort()
    for (const typeId of dirsAfterClear) {
      assert.deepEqual(fs.readdirSync(path.join(dir, LIBRARY_DIR, typeId)).filter((name) => name.endsWith('.jsonl')), [], '空分类不得残留族文件')
    }
    let manifest = readJson(path.join(dir, 'manifest.json'))
    assert.deepEqual(manifest.buckets, [])
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(manifest.schema, FAMILY_SCHEMA)
    assert.equal(readStore(dir).experiences.length, 0)

    fs.rmSync(path.join(dir, 'manifest.json'))
    assert.equal(readStore(dir).experiences.length, 0, '没有分片时重建/读库必须是 0 行，不能从残留目录造出幽灵行')
  } finally {
    cleanup(dir)
  }
})

/* ── 附加：恢复路径上的既有契约（旧布局 R6-D2） ─────────────────────── */

test('[契约 R2-D1] 分族重建遇到重复 id：必须登记 duplicates，且第二次读不得再重写 manifest（与旧布局一致）', () => {
  const row = { id: 'dup_row', typeId: 'ty_dev', family: '族', intent: '重复 id 探针', action: '同一做法', outcome: 'success', hits: 1, G: 0.8 }
  const duplicateFirstLine = (file) => {
    const line = fs.readFileSync(file, 'utf8').trimEnd()
    // 外部合并/复制把同一条写了两份（Git 行级 merge 的典型结果）
    fs.writeFileSync(file, `${line}\n${line}\n`)
  }
  const waitForDistinctMtime = () => {
    const until = Date.now() + 60
    while (Date.now() < until) { /* 等出一个可分辨的 mtime 粒度 */ }
  }

  // 对照：旧布局（buckets/）在同样输入下重建一次即稳定，duplicates 标记齐全
  const controlDir = tempDir('engram-r2-dup-control-')
  try {
    writeStore(controlDir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: [row] })
    const bucketName = fs.readdirSync(path.join(controlDir, 'buckets')).find((name) => name.endsWith('.jsonl'))
    duplicateFirstLine(path.join(controlDir, 'buckets', bucketName))
    assert.equal(readStore(controlDir).experiences.length, 1)
    assert.equal(Number(readManifestFile(controlDir).duplicates), 1, '对照：旧布局重建必须登记 duplicates=1')
    const controlManifest = path.join(controlDir, 'manifest.json')
    const controlBefore = fs.statSync(controlManifest).mtimeMs
    waitForDistinctMtime()
    readStore(controlDir)
    assert.equal(fs.statSync(controlManifest).mtimeMs, controlBefore, '对照：旧布局第二次读不得再重写 manifest')
  } finally {
    cleanup(controlDir)
  }

  // 被测：分族布局（library/）同一场景
  const dir = tempDir('engram-r2-dup-')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: [row] }, { layout: FAMILY_LAYOUT })
    duplicateFirstLine(path.join(dir, familyRelPath('ty_dev', '族')))

    const first = readStore(dir)
    const problems = []
    if (first.experiences.length !== 1 || new Set(first.experiences.map((item) => item.id)).size !== 1) {
      problems.push(`读视图应把同 id 去重成 1 行（实测 ${first.experiences.length} 行）`)
    }
    const manifestAfterFirst = readManifestFile(dir)
    if (Number(manifestAfterFirst.duplicates) !== 1) {
      problems.push(`重建时应登记 duplicates=1，供下一次 engram_record 退全量清副本（实测 ${manifestAfterFirst.duplicates}）`)
    }
    const manifestFile = path.join(dir, 'manifest.json')
    const beforeSecond = fs.statSync(manifestFile).mtimeMs
    waitForDistinctMtime()
    const second = readStore(dir)
    const afterSecond = fs.statSync(manifestFile).mtimeMs
    if (second.experiences.length !== 1) problems.push(`第二次读仍应是 1 行（实测 ${second.experiences.length}）`)
    if (beforeSecond !== afterSecond) {
      problems.push('重复 id 存在时第二次读又重写了 manifest——声明 count 与去重后的记录数不一致，会无限自愈重写（旧布局扫描时就按去重后的行登记 count）')
    }
    assert.deepEqual(problems, [], `分族重建的重复 id 收敛契约不成立：\n${problems.join('\n')}`)
  } finally {
    cleanup(dir)
  }
})
