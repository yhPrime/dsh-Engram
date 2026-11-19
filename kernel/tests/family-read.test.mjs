/** 0.37 P6：按动作族读一个分片（readFamilyByName）。造库用 mkdtemp + writeStore，真实库只读冒烟。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureDefaultTypes, writeStore } from '../store.js'
import { readFamilyByName } from '../shard-store.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'engram-family-read-'))

const FAMILY_A = 'git 推送'
const FAMILY_B = '跑测试'
const FAMILY_C = '改代码'
const COUNTS = { [FAMILY_A]: 3, [FAMILY_B]: 2, [FAMILY_C]: 4 }
const REAL_DIR = 'C:\\Users\\yh\\WorkDeepSeek\\.exp'

function row(id, family, intent, action, typeId = 'ty_dev') {
  return { id, typeId, family, intent, action, context: ['DSH插件'] }
}

function seedStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
    experiences: [
      row('ex_a1', FAMILY_A, '推送发布', 'git push'),
      row('ex_a2', FAMILY_A, '打标签发版', 'git tag; git push --tags'),
      row('ex_a3', FAMILY_A, '改远程地址', 'git remote set-url origin'),
      row('ex_b1', FAMILY_B, '跑校验', 'npm test'),
      row('ex_b2', FAMILY_B, '跑构建', 'npm run build'),
      row('ex_c1', FAMILY_C, '改页面', '改 client.js'),
      row('ex_c2', FAMILY_C, '改内核', '改 kernel/store.js'),
      row('ex_c3', FAMILY_C, '改计划书', '改 docs/计划书/*.md'),
      row('ex_c4', FAMILY_C, '改测试', '改 kernel/tests/*.test.mjs'),
    ],
  }
}

/** 造一个含 3 个动作族的库：family-flat + manifest.buckets 每族一项。 */
function makeLibrary() {
  const dir = tmp()
  ensureDefaultTypes(dir)
  writeStore(dir, seedStore(), { layout: 'family-flat' })
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  return { dir, manifest }
}

const idsOf = (rows) => rows.map((item) => String(item.id)).sort()
const bucketOf = (manifest, family) => manifest.buckets.find((item) => String(item.family) === family)

const lib = makeLibrary()

check('造库：manifest.buckets 登记 3 个族，count 与写入条数一致', () => {
  const families = lib.manifest.buckets.map((bucket) => String(bucket.family)).sort()
  assert.deepEqual(families, [FAMILY_A, FAMILY_B, FAMILY_C].sort())
  for (const family of Object.keys(COUNTS)) {
    const bucket = bucketOf(lib.manifest, family)
    assert.ok(bucket, `manifest 缺族 ${family}`)
    assert.equal(Number(bucket.count), COUNTS[family], `${family} 的 manifest count`)
    assert.ok(String(bucket.file).endsWith('.jsonl'))
  }
})

check('按族名取：每个族的条数与 manifest 里该族 count 一致', () => {
  for (const [family, expected] of Object.entries(COUNTS)) {
    const rows = readFamilyByName(lib.dir, family)
    const bucket = bucketOf(lib.manifest, family)
    assert.equal(rows.length, expected, `族 ${family} 条数`)
    assert.equal(rows.length, Number(bucket.count), `族 ${family} 条数应等于 manifest count`)
  }
})

check('按族取到的是该族全部记录（id 精确对上）', () => {
  const expectedIds = { [FAMILY_A]: ['ex_a1', 'ex_a2', 'ex_a3'], [FAMILY_B]: ['ex_b1', 'ex_b2'], [FAMILY_C]: ['ex_c1', 'ex_c2', 'ex_c3', 'ex_c4'] }
  for (const family of Object.keys(COUNTS)) {
    assert.deepEqual(idsOf(readFamilyByName(lib.dir, family)), expectedIds[family].sort(), `族 ${family} 的记录集合`)
  }
})

check('不串族：三族并集 = 全库 9 条，互相无重叠，行内族的族键一致', () => {
  const seen = new Set()
  const all = []
  for (const family of Object.keys(COUNTS)) {
    for (const item of readFamilyByName(lib.dir, family)) {
      assert.equal(String(item.family), family, `族 ${family} 里混进了 ${item.id}`)
      assert.equal(seen.has(String(item.id)), false, `${item.id} 在多个族里重复出现`)
      seen.add(String(item.id))
      all.push(String(item.id))
    }
  }
  assert.equal(all.length, 9)
  assert.deepEqual([...seen].sort(), ['ex_a1', 'ex_a2', 'ex_a3', 'ex_b1', 'ex_b2', 'ex_c1', 'ex_c2', 'ex_c3', 'ex_c4'])
})

check('族名大小写不同也能取到（lower 兜底）', () => {
  const base = idsOf(readFamilyByName(lib.dir, FAMILY_A))
  assert.deepEqual(idsOf(readFamilyByName(lib.dir, 'GIT 推送')), base)
  assert.deepEqual(idsOf(readFamilyByName(lib.dir, 'Git 推送')), base)
  assert.equal(readFamilyByName(lib.dir, 'GIT 推送').length, COUNTS[FAMILY_A])
})

check('不存在的族抛错，错误信息带「没有这个族」', () => {
  assert.throws(
    () => readFamilyByName(lib.dir, '不存在的族'),
    (error) => {
      assert.ok(error instanceof Error)
      assert.match(String(error.message), /没有这个族/)
      assert.match(String(error.message), /不存在的族/)
      return true
    },
  )
})

check('空串 / 纯空白 / null 抛错（不静默回退全库）', () => {
  for (const value of ['', '   ', null]) {
    assert.throws(() => readFamilyByName(lib.dir, value), /族名不能为空/, `入参 ${JSON.stringify(value)}`)
  }
})

check('undefined 抛错', () => {
  assert.throws(() => readFamilyByName(lib.dir, undefined), /族名不能为空/)
})

check('只读目标分片：删掉别的族文件后，目标族照常取到（不扫全库）', () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    writeStore(dir, seedStore(), { layout: 'family-flat' })
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    const target = bucketOf(manifest, FAMILY_C)
    for (const bucket of manifest.buckets) {
      if (String(bucket.family) === FAMILY_C) continue
      fs.rmSync(path.join(dir, String(bucket.file)))
    }
    const rows = readFamilyByName(dir, FAMILY_C)
    assert.deepEqual(idsOf(rows), ['ex_c1', 'ex_c2', 'ex_c3', 'ex_c4'])
    assert.ok(fs.existsSync(path.join(dir, String(target.file))))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('真实库冒烟：按「未分族」取到 166 条（只读）', () => {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在：${REAL_DIR}`)
  const rows = readFamilyByName(REAL_DIR, '未分族')
  assert.equal(rows.length, 166)
  assert.ok(rows.every((item) => item !== null && typeof item === 'object'))
  assert.ok(new Set(rows.map((item) => String(item.id))).size >= 166, '真实库未分族不应出现大量重复 id')
})

fs.rmSync(lib.dir, { recursive: true, force: true })
console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
