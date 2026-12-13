/**
 * 0.38 · W3 白盒（第 3 轮）：第 2 轮 6 处修复点复验 + 换角度边界/回归探针
 *
 * 权威口径：docs/计划书/计划书-0.38-记录链路与对象记录-2026-11-20.md §3.6/§3.7、
 *          第 2 轮修复 commit a525d19（W2/R2/B2/S2 之后）。
 *
 * 本文件覆盖（全部换第 2 轮没打过的角度）：
 *  A) 重记 / 复活改族的方向清理边界（经 engram_record；第 2 轮实现已迁到写入口径）：
 *     行无族、族名大小写、非方向标签保留、多方向混排、同族重记。
 *  B) tag-registry.remapDirectionFamily 的 mapping 边界：
 *     空/非法 mapping 不建文件、同名（含大小写）不动、大小写不敏感来源、多项迁移、异常 pair 形状。
 *  C) tag-registry.saveTagOverride 写失败：
 *     路径被目录占用 / dataDir 是文件 → 业务错误（不含裸 EPERM 文本）、临时文件清空、索引不脏；
 *     修复现场后能正常登记。
 *  D) tools：engram_type label 全空白 family、engram_record 显式族全部空白、assign 同族边界、
 *     engram_family rename 后方向归属迁移（大小写 / 含内部多空格的规范同族）。
 *  E) objects.buildSteps 非法类型组合：
 *     family:0/false/{}/[]/new String、family:null/undefined、outcome:0/false/{}/['ok']、
 *     outcome:[]/new String('')、direction 非字符串（buildSteps 层 + engram_object 层）。
 *  F) tools.clipText / tag-registry.clipTag 截断边界：
 *     恰好 60 / 61 字、恰好 200 / 201 字、纯 emoji、奇偶错位的 emoji（代理对）。
 *
 * 约定：
 *  - 只读 kernel 源码；所有夹具在临时目录（fs.mkdtempSync），不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp；
 *  - 不改 kernel/client、不安装、不重启；唯一写盘产物是本测试文件；
 *  - [缺陷] 开头的用例断言的是第 2 轮修复口径 / 计划书口径，失败即代表实现与口径不一致。
 *
 * Run: node kernel/tests/iter-038-r3-w3.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { normalizeFamilyName } from '../family-name.js'
import { buildSteps, objectsFile } from '../objects.js'
import { clearStoreReadCache, readStore } from '../store.js'
import {
  TAG_REGISTRY_FILE,
  directionFamilyOf,
  ensureTagOverrides,
  facetOf,
  readTagOverrides,
  remapDirectionFamily,
  resetTagOverridesForTests,
  saveTagOverride,
  validateTagSet,
} from '../tag-registry.js'
import { buildTools } from '../tools.js'

let passed = 0
let failed = 0

const tempDirs = []
/** 每个夹具先回到内建词，避免进程级词表单例串味。 */
function newDir(tag) {
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-038-w3-${tag}-`))
  tempDirs.push(dir)
  return dir
}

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

function makeTools(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
  return (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `工具不存在：${name}`)
    return tool.execute(args)
  }
}

function rowsOf(dataDir) {
  clearStoreReadCache(dataDir)
  return readStore(dataDir).experiences
}

function rowOf(dataDir, id) {
  return rowsOf(dataDir).find((row) => row.id === id)
}

function wordlistFile(dataDir) {
  return path.join(dataDir, TAG_REGISTRY_FILE)
}

function tempLeftovers(dataDir) {
  try {
    return fs.readdirSync(dataDir).filter((name) => name.includes('.tmp'))
  } catch {
    return []
  }
}

/** 从回执 tagWarning 里取出第一条「已忽略「…」」回显的标签原文。 */
function quotedTag(warning) {
  const text = String(warning || '')
  const start = text.indexOf('「')
  const end = start < 0 ? -1 : text.indexOf('」', start + 1)
  if (start < 0 || end < 0) return null
  return text.slice(start + 1, end)
}

function isWellFormedText(text) {
  const value = String(text)
  return typeof value.isWellFormed === 'function' ? value.isWellFormed() : true
}

// 全局词表入口统一从这里开始。
resetTagOverridesForTests()

/* ================================================================== */
/* A. 重记 / 复活改族时的方向清理边界（经 engram_record）                 */
/* ================================================================== */

check('A1 改族清理：行无族 → 重记给新族时摘掉旧族方向，非方向标签保留', () => {
  const dir = newDir('prune-no-family')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: 'Word', facet: 'topic' })
  const call = makeTools(dir)
  const first = call('engram_record', {
    intent: '无族行的做法', action: '这是背景说明', outcome: 'success', context: ['契约断言', 'Word'],
  })
  assert.ok(first.id, `铺底记录应成功：${JSON.stringify(first)}`)
  assert.deepEqual(first.tags, ['契约断言', 'Word'])
  assert.equal(rowOf(dir, first.id).family, undefined, `铺底行不应有族：${JSON.stringify(rowOf(dir, first.id))}`)

  const second = call('engram_record', {
    intent: '无族行的做法', action: '这是背景说明', outcome: 'success', family: '跑测试',
  })
  assert.equal(second.action, 'updated', `同任务应就地更新：${JSON.stringify(second)}`)
  assert.deepEqual(
    second.tags,
    ['Word'],
    `行族=跑测试 时旧方向「契约断言」（写断言）应被摘、非方向标签保留；实际 ${JSON.stringify(second.tags)}`,
  )
  assert.match(String(second.tagWarning || ''), /契约断言/u, `摘方向要写进 tagWarning：${JSON.stringify(second.tagWarning)}`)
  assert.match(String(second.tagWarning || ''), /已摘除/u)
  assert.equal(rowOf(dir, first.id).family, '跑测试')
})

check('A2 改族清理：行无族 → 改到的族正好是方向归属族时，方向保留', () => {
  const dir = newDir('prune-no-family-owner')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: 'Word', facet: 'topic' })
  const call = makeTools(dir)
  const first = call('engram_record', {
    intent: '无族行的做法乙', action: '这是背景说明乙', outcome: 'success', context: ['契约断言', 'Word'],
  })
  assert.ok(first.id, JSON.stringify(first))
  const out = call('engram_record', {
    intent: '无族行的做法乙', action: '这是背景说明乙', outcome: 'success', family: '写断言',
  })
  assert.equal(out.action, 'updated')
  assert.deepEqual(
    out.tags,
    ['契约断言', 'Word'],
    `方向归属新族时不应被摘：${JSON.stringify(out.tags)}`,
  )
  assert.doesNotMatch(String(out.tagWarning || ''), /已摘除/u, '没有摘方向时不该出现「已摘除」告警')
})

check('A3 改族清理：族名只差大小写 → 不误判为跨族、方向保留', () => {
  const dir = newDir('prune-case')
  saveTagOverride(dir, { name: 'PR 回写', facet: 'direction', family: 'GIT 推送' })
  saveTagOverride(dir, { name: 'Word', facet: 'topic' })
  const call = makeTools(dir)
  const first = call('engram_record', {
    intent: '推送前核对远端', action: '推送并核对远端', outcome: 'success',
    family: 'GIT 推送', context: ['PR 回写', 'Word'],
  })
  assert.ok(first.id, JSON.stringify(first))
  assert.equal(rowOf(dir, first.id).family, 'git 推送', '族键应按规范名落库')
  const second = call('engram_record', {
    intent: '推送前核对远端', action: '推送并核对远端', outcome: 'success', family: 'git 推送',
  })
  assert.equal(second.action, 'updated', `族名只改大小写仍应合并：${JSON.stringify(second)}`)
  assert.deepEqual(
    second.tags,
    ['PR 回写', 'Word'],
    `方向归属同族（大小写不敏感）时不能摘：${JSON.stringify(second.tags)}`,
  )
  assert.doesNotMatch(String(second.tagWarning || ''), /已摘除/u)
})

check('A4 改族清理：重记改族只摘跨族方向，非方向标签保留', () => {
  const dir = newDir('prune-keep')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: 'Word', facet: 'topic' })
  const call = makeTools(dir)
  const first = call('engram_record', {
    intent: '混合标签的做法', action: '混合标签的动作', outcome: 'success',
    family: '写断言', context: ['契约断言', 'Word'],
  })
  assert.ok(first.id, JSON.stringify(first))
  const out = call('engram_record', {
    intent: '混合标签的做法', action: '混合标签的动作', outcome: 'success', family: '跑测试',
  })
  assert.deepEqual(out.tags, ['Word'], `应只摘「契约断言」；实际 ${JSON.stringify(out.tags)}`)
  assert.match(String(out.tagWarning || ''), /契约断言/u)
  assert.match(String(out.tagWarning || ''), /跑测试/u)
})

check('A5 改族清理：多方向混排（本族/异族/异族/非方向）→ 只留本族方向与非方向标签', () => {
  const dir = newDir('prune-mixed')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: '回归断言', facet: 'direction', family: '跑测试' })
  saveTagOverride(dir, { name: 'PR 回写', facet: 'direction', family: 'GIT 推送' })
  saveTagOverride(dir, { name: 'Word', facet: 'topic' })
  const call = makeTools(dir)
  // 行无族时先落三条方向，再一并改到「跑测试」：只应留「回归断言」+「Word」。
  const first = call('engram_record', {
    intent: '多方向混排的做法', action: '这是背景说明丁', outcome: 'success',
    context: ['契约断言', '回归断言', 'PR 回写', 'Word'],
  })
  assert.ok(first.id, JSON.stringify(first))
  assert.deepEqual(first.tags, ['契约断言', '回归断言', 'PR 回写', 'Word'])
  const out = call('engram_record', {
    intent: '多方向混排的做法', action: '这是背景说明丁', outcome: 'success', family: '跑测试',
  })
  assert.deepEqual(
    out.tags,
    ['回归断言', 'Word'],
    `应摘掉「契约断言」「PR 回写」且保持顺序；实际 ${JSON.stringify(out.tags)}`,
  )
  assert.match(String(out.tagWarning || ''), /契约断言/u)
  assert.match(String(out.tagWarning || ''), /PR 回写/u)
  assert.doesNotMatch(String(out.tagWarning || ''), /方向「回归断言」/u, '本族方向不应被告警摘除')
})

check('A6 改族清理：复活路径（retired → 再失败）同样重校验方向归属', () => {
  const dir = newDir('prune-revive')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: 'Word', facet: 'topic' })
  const call = makeTools(dir)
  const first = call('engram_record', {
    intent: '复活路径的做法', action: '复活路径的动作', outcome: 'failed',
    family: '写断言', context: ['契约断言', 'Word'],
  })
  assert.ok(first.id, JSON.stringify(first))
  const second = call('engram_record', {
    intent: '复活路径的做法', action: '复活路径的动作', outcome: 'success', family: '跑测试',
  })
  assert.equal(second.action, 'added', `成功后应新开一条并把失败条退休：${JSON.stringify(second)}`)
  assert.ok(
    Array.isArray(second.retired) && second.retired.includes(first.id),
    `失败条应被退休：${JSON.stringify(second.retired)}`,
  )
  const third = call('engram_record', {
    intent: '复活路径的做法', action: '复活路径的动作', outcome: 'failed', family: '跑测试',
  })
  assert.equal(third.action, 'revived', `同任务再失败应复活旧条：${JSON.stringify(third)}`)
  assert.equal(third.id, first.id)
  assert.deepEqual(
    third.tags,
    ['Word'],
    `复活改族后旧方向应摘、非方向标签保留；实际 ${JSON.stringify(third.tags)}`,
  )
  assert.match(String(third.tagWarning || ''), /契约断言/u, '复活路径摘方向也必须告警')
  const row = rowOf(dir, first.id)
  assert.equal(row.family, '跑测试')
  assert.deepEqual(row.context, ['Word'])
})

check('A7 改族清理：同族重记（family 不变）不动方向、不告警', () => {
  const dir = newDir('prune-same-family')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: 'Word', facet: 'topic' })
  const call = makeTools(dir)
  const first = call('engram_record', {
    intent: '同族重记的做法', action: '同族重记的动作', outcome: 'success',
    family: '写断言', context: ['契约断言', 'Word'],
  })
  assert.ok(first.id, JSON.stringify(first))
  const same = call('engram_record', {
    intent: '同族重记的做法', action: '同族重记的动作', outcome: 'success', family: '写断言',
  })
  assert.equal(same.action, 'updated')
  assert.deepEqual(same.tags, ['契约断言', 'Word'], '同族重记不应摘任何方向')
  assert.doesNotMatch(String(same.tagWarning || ''), /已摘除/u)
})

/* ================================================================== */
/* B. remapDirectionFamily 的 mapping 边界                             */
/* ================================================================== */

check('B1 remap：空/非法 mapping 与空目录 → moved=0，且不创建词表文件', () => {
  const dir = newDir('remap-empty')
  const mappings = [
    undefined, null, [], 'x', 42, {},
    [null], [['', 'x']], [['x', '']], [[null, 'y']], [['x', null]], [[undefined, undefined]],
  ]
  for (const mapping of mappings) {
    const out = remapDirectionFamily(dir, mapping)
    assert.equal(out.moved, 0, `mapping=${JSON.stringify(mapping)} 应为空操作：${JSON.stringify(out)}`)
  }
  assert.equal(fs.existsSync(wordlistFile(dir)), false, '空 mapping 不应写出 tag-registry.json')
})

check('B2 remap：同名（精确 / 前后空白 / 只差大小写）→ moved=0，文件字节不变', () => {
  const dir = newDir('remap-same')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: 'PR 回写', facet: 'direction', family: 'GIT 推送' })
  const before = fs.readFileSync(wordlistFile(dir), 'utf8')
  const cases = [
    [['写断言', '写断言']],
    [[' 写断言 ', '写断言  ']],
    [['GIT 推送', 'git 推送']],
    [['gIt 推送', 'GIT 推送']],
  ]
  for (const mapping of cases) {
    assert.equal(
      remapDirectionFamily(dir, mapping).moved,
      0,
      `同名 mapping ${JSON.stringify(mapping)} 不该算迁移`,
    )
  }
  assert.equal(fs.readFileSync(wordlistFile(dir), 'utf8'), before, '同名 mapping 不应改写词表文件（连空白/时间戳都不该动）')
})

check('B3 remap：来源大小写不敏感；目标按给定写法保存；其它面不动', () => {
  const dir = newDir('remap-case')
  saveTagOverride(dir, { name: 'PR 回写', facet: 'direction', family: 'GIT 推送' })
  saveTagOverride(dir, { name: 'Word', facet: 'topic' })
  const out = remapDirectionFamily(dir, [['git 推送', '交付推送']])
  assert.equal(out.moved, 1, `大小写不同的来源应命中：${JSON.stringify(out)}`)
  const disk = readTagOverrides(dir)
  assert.equal(disk.find((item) => item.name === 'PR 回写').family, '交付推送')
  assert.equal(disk.find((item) => item.name === 'Word').family, '', '主题面不应被带上族')
  resetTagOverridesForTests()
  assert.equal(ensureTagOverrides(dir), true)
  assert.equal(directionFamilyOf('PR 回写'), '交付推送')
})

check('B4 remap：多项映射按来源逐个迁移，未命中的方向/其它面原样保留', () => {
  const dir = newDir('remap-multi')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: 'PR 回写', facet: 'direction', family: 'GIT 推送' })
  saveTagOverride(dir, { name: '未命中方向', facet: 'direction', family: '其它族' })
  saveTagOverride(dir, { name: 'Word', facet: 'topic' })
  const out = remapDirectionFamily(dir, [
    ['写断言', '写断言2'],
    ['git 推送', '交付推送'],
    ['Word', 'Word2'],
  ])
  assert.equal(out.moved, 2, `只有两条 direction 应迁移（主题面不算）：${JSON.stringify(out)}`)
  const disk = readTagOverrides(dir)
  assert.equal(disk.find((item) => item.name === '契约断言').family, '写断言2')
  assert.equal(disk.find((item) => item.name === 'PR 回写').family, '交付推送')
  assert.equal(disk.find((item) => item.name === '未命中方向').family, '其它族')
  assert.equal(disk.find((item) => item.name === 'Word').family, '')
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
  assert.equal(directionFamilyOf('契约断言'), '写断言2')
  assert.equal(directionFamilyOf('PR 回写'), '交付推送')
  assert.equal(directionFamilyOf('未命中方向'), '其它族')
})

check('B5 remap：畸形 pair（单元素/多余元素/非数组来源）不崩且结果确定', () => {
  const dir = newDir('remap-shape')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  assert.equal(remapDirectionFamily(dir, [['写断言']]).moved, 0, '缺目标族应视为空操作')
  const out = remapDirectionFamily(dir, [['写断言', '写断言3', '多余第三项']])
  assert.equal(out.moved, 1, `多余元素应被忽略、仍按前两项迁移：${JSON.stringify(out)}`)
  const disk = readTagOverrides(dir)
  assert.equal(disk.find((item) => item.name === '契约断言').family, '写断言3')
})

/* ================================================================== */
/* C. saveTagOverride 写失败：业务错误 / 临时文件 / 索引完整性         */
/* ================================================================== */

check('C1 saveTagOverride：路径被目录占用 → 业务错误、无裸 fs 文本、临时文件清空', () => {
  const dir = newDir('save-occupied')
  const file = wordlistFile(dir)
  fs.mkdirSync(file, { recursive: true })
  fs.writeFileSync(path.join(file, 'junk.txt'), 'x', 'utf8')
  let error = null
  try {
    saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  } catch (caught) {
    error = caught
  }
  assert.ok(error, '词表路径被目录占用时必须抛业务错误，不能静默成功')
  const message = String(error && error.message || '')
  assert.match(message, /词表写入失败/u, `错误应是可读业务错误：${message}`)
  assert.doesNotMatch(
    message,
    /EPERM|EACCES|EISDIR|ENOTEMPTY|EEXIST|operation not permitted|rename/iu,
    `错误消息不得包含裸 fs 文本：${message}`,
  )
  assert.deepEqual(tempLeftovers(dir), [], `写失败必须清掉临时文件，实际残留 ${JSON.stringify(tempLeftovers(dir))}`)
  assert.deepEqual(readTagOverrides(dir), [], '词表位置是目录时应按空词表处理')
  assert.equal(facetOf('校验'), 'action', '写失败不得污染进程内索引（内建词仍应可用）')
  assert.equal(directionFamilyOf('契约断言'), null, '写失败的方向不得进入索引')
})

check('C2 saveTagOverride：dataDir 本身是文件 → 同样是业务错误、临时文件清空', () => {
  const base = newDir('save-file-dir')
  const asFile = path.join(base, 'not-a-dir.txt')
  fs.writeFileSync(asFile, 'x', 'utf8')
  let error = null
  try {
    saveTagOverride(asFile, { name: '契约断言', facet: 'direction', family: '写断言' })
  } catch (caught) {
    error = caught
  }
  assert.ok(error, 'dataDir 是文件时应抛业务错误')
  const message = String(error && error.message || '')
  assert.match(message, /词表写入失败/u, `错误应是可读业务错误：${message}`)
  assert.doesNotMatch(message, /EPERM|operation not permitted|EEXIST|ENOTDIR|EACCES/iu)
  assert.deepEqual(tempLeftovers(base), [], '失败后 base 目录不得残留临时文件')
  assert.deepEqual(readTagOverrides(asFile), [])
})

check('C3 saveTagOverride：修复现场后能正常登记（失败不粘住）', () => {
  const dir = newDir('save-recover')
  const file = wordlistFile(dir)
  fs.mkdirSync(file, { recursive: true })
  assert.throws(
    () => saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' }),
    /词表写入失败/u,
  )
  assert.deepEqual(tempLeftovers(dir), [])
  fs.rmSync(file, { recursive: true, force: true })
  const saved = saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  assert.equal(saved.name, '契约断言')
  assert.equal(saved.facet, 'direction')
  const disk = readTagOverrides(dir)
  assert.deepEqual(disk.map((item) => ({ name: item.name, facet: item.facet, family: item.family })), [
    { name: '契约断言', facet: 'direction', family: '写断言' },
  ])
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
  assert.equal(directionFamilyOf('契约断言'), '写断言')
})

/* ================================================================== */
/* D. tools：空白族名 / assign 同族边界 / rename 后的方向迁移          */
/* ================================================================== */

const BLANK_FAMILIES = ['   ', '\t\n ', '\u3000', '\u00a0', '\ufeff']

check('D1 engram_type label：全空白 family（半角/制表/全角/NBSP/BOM）→ 明确拒，不写词表', () => {
  const dir = newDir('tools-label-blank')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  assert.ok(seed.id, JSON.stringify(seed))
  for (const family of BLANK_FAMILIES) {
    assert.throws(
      () => call('engram_type', {
        action: 'label', id: seed.id, labels: ['空白族方向'], facet: 'direction', family,
      }),
      /必须给 family|族名不能为空/u,
      `family=${JSON.stringify(family)} 应报「必须给 family / 族名不能为空」`,
    )
  }
  assert.equal(fs.existsSync(wordlistFile(dir)), false, '被拒的登记不得在词表里留半条')
})

check('D2 engram_record：显式族全部空白 → skipped；空串 family 视为未提供（对照）', () => {
  const dir = newDir('tools-record-blank')
  const call = makeTools(dir)
  const before = rowsOf(dir).length
  for (const family of BLANK_FAMILIES) {
    const out = call('engram_record', {
      intent: `显式空白族名探针 ${JSON.stringify(family)}`, action: '按宿主契约写断言并跑绿', outcome: 'success', family,
    })
    assert.equal(out.skipped, true, `family=${JSON.stringify(family)} 应明确拒记：${JSON.stringify(out)}`)
    assert.match(String(out.reason || ''), /族名不能为空/u)
  }
  assert.equal(rowsOf(dir).length, before, '空白族名的记录不得落库')

  const emptyString = call('engram_record', {
    intent: '空串族名按未提供处理', action: '按宿主契约写断言并跑绿（空串族名对照）', outcome: 'success', family: '',
  })
  assert.notEqual(emptyString.skipped, true, `空串 family 应走「未提供」而不是拒收：${JSON.stringify(emptyString)}`)
  assert.equal(rowOf(dir, emptyString.id).family, '写断言', '空串 family 时应按动作推导族')
})

check('[缺陷] engram_record：只含零宽/不可见字符的族名绕过「全空白」校验、落成不可见族名', () => {
  const dir = newDir('tools-record-zero-width')
  const call = makeTools(dir)
  const problems = []
  for (const family of ['\u200b', '\u200c\u200d']) {
    const out = call('engram_record', {
      intent: `零宽族名探针 ${JSON.stringify(family)}`, action: '按宿主契约写断言并跑绿（零宽族）', outcome: 'success', family,
    })
    if (out.skipped !== true) {
      const row = rowOf(dir, out.id)
      problems.push(
        `family=${JSON.stringify(family)} 未被拒收（回执 id=${out.id}，落库族=${JSON.stringify(row && row.family)}）；`
        + '预期：只含零宽/不可见字符的族名与「全空白」同口径拒收，否则会落一条看不见的族名',
      )
    }
  }
  assert.equal(problems.length, 0, problems.join('；'))
})

check('D4 engram_family assign → 换族时摘掉旧族方向、保留非方向标签', () => {
  const dir = newDir('tools-assign')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: 'Word', facet: 'topic' })
  const call = makeTools(dir)
  const row = call('engram_record', {
    intent: '写契约断言的做法', action: '按契约逐字段写断言', outcome: 'success',
    family: '写断言', context: ['契约断言', 'Word'],
  })
  assert.ok(row.id, JSON.stringify(row))
  assert.deepEqual(rowOf(dir, row.id).context, ['契约断言', 'Word'])
  const moved = call('engram_family', { action: 'assign', ids: [row.id], family: '跑测试' })
  assert.equal(moved.changed, 1, JSON.stringify(moved))
  const after = rowOf(dir, row.id)
  assert.equal(after.family, '跑测试')
  assert.deepEqual(
    after.context,
    ['Word'],
    `assign 换族应摘掉「契约断言」（写断言）并保留「Word」；实际 ${JSON.stringify(after.context)}`,
  )
})

check('[缺陷] engram_family assign：指派到同一族（词表族名含内部多空格）时误摘本族方向', () => {
  const dir = newDir('tools-assign-same')
  const call = makeTools(dir)
  const row = call('engram_record', {
    intent: '推送前核对远端', action: '推送并核对远端', outcome: 'success', family: 'git 推送',
  })
  assert.ok(row.id, JSON.stringify(row))
  // engram_type label 接受并登记了带内部多空格的族名（规范同族），词表落的是原样字符串。
  const labeled = call('engram_type', {
    action: 'label', id: row.id, labels: ['PR 回写'], facet: 'direction', family: '  GIT   推送  ',
  })
  assert.ok((labeled.labels || []).includes('PR 回写'), JSON.stringify(labeled))
  const registryFamily = readTagOverrides(dir).find((item) => item.name === 'PR 回写').family
  const before = rowOf(dir, row.id)
  assert.deepEqual(before.context, ['PR 回写'], '铺底：方向应在经验上')

  const out = call('engram_family', { action: 'assign', ids: [row.id], family: 'git 推送' })
  assert.equal(out.changed, 1, JSON.stringify(out))
  const after = rowOf(dir, row.id)
  assert.deepEqual(
    after.context,
    ['PR 回写'],
    `assign 到同一族（规范化后都是 git 推送；词表族名=${JSON.stringify(registryFamily)}）不该摘本族方向；`
    + `实际 context=${JSON.stringify(after.context)}，row.family=${JSON.stringify(after.family)}`,
  )
})

check('D6 engram_family rename（规范同族、只差大小写）→ 方向归属跟着迁移、方向仍可用', () => {
  const dir = newDir('tools-rename-case')
  const call = makeTools(dir)
  const row = call('engram_record', {
    intent: '推送前核对远端（改名）', action: '推送并核对远端（改名）', outcome: 'success', family: 'git 推送',
  })
  call('engram_type', { action: 'label', id: row.id, labels: ['PR 回写'], facet: 'direction', family: ' GIT 推送 ' })
  const renamed = call('engram_family', { action: 'rename', family: 'git 推送', newName: '交付推送' })
  assert.equal(renamed.target, '交付推送', JSON.stringify(renamed))
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
  assert.equal(normalizeFamilyName(directionFamilyOf('PR 回写')), '交付推送', `rename 后方向归属应迁移：${JSON.stringify(directionFamilyOf('PR 回写'))}`)
  const after = rowOf(dir, row.id)
  assert.equal(after.family, '交付推送')
  assert.deepEqual(after.context, ['PR 回写'], 'rename 不应丢掉行上的方向')
  const reused = call('engram_record', {
    intent: '改名后继续用方向', action: '推送并核对远端（改名后）', outcome: 'success', family: '交付推送', context: ['PR 回写'],
  })
  assert.notEqual(reused.skipped, true, `迁移后方向应仍可用于新族：${JSON.stringify(reused)}`)
})

check('D7 engram_family rename：词表族名含内部多空格（规范同族）→ 方向归属仍按规范族键迁移', () => {
  const dir = newDir('tools-rename-space')
  const call = makeTools(dir)
  const row = call('engram_record', {
    intent: '推送前核对远端（空白族）', action: '推送并核对远端（空白族）', outcome: 'success', family: 'git 推送',
  })
  call('engram_type', { action: 'label', id: row.id, labels: ['PR 回写'], facet: 'direction', family: '  GIT   推送  ' })
  const registryFamily = readTagOverrides(dir).find((item) => item.name === 'PR 回写').family
  call('engram_family', { action: 'rename', family: 'git 推送', newName: '交付推送' })
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
  const problems = []
  const migrated = directionFamilyOf('PR 回写')
  if (normalizeFamilyName(migrated) !== '交付推送') {
    problems.push(
      `rename 后方向「PR 回写」仍归属 ${JSON.stringify(migrated)}（词表族名 ${JSON.stringify(registryFamily)}），`
      + '不是「交付推送」；预期：迁移按规范化族键匹配（NFKC/混合空白折叠），而不是按 raw 小写比较',
    )
  }
  let reused = null
  try {
    reused = call('engram_record', {
      intent: '改名后继续用方向（空白族）', action: '推送并核对远端（改名后空白族）', outcome: 'success',
      family: '交付推送', context: ['PR 回写'],
    })
  } catch (error) {
    problems.push(`改名后引用方向抛错：${error.message}`)
  }
  if (reused !== null && reused.skipped === true) {
    problems.push(`改名后合法方向被当跨族拒记：${reused.reason}`)
  }
  assert.equal(problems.length, 0, problems.join('；'))
})

/* ================================================================== */
/* E. objects.buildSteps：非法类型组合                                 */
/* ================================================================== */

const resolveFamily = (name) => `fam:${name}`

check('E1 buildSteps：family 非字符串（0/false/true/{}/[]/NaN/new String）→ 明确拒，解析器不被调用', () => {
  let calls = 0
  const countingResolver = (name) => {
    calls += 1
    return `fam:${name}`
  }
  const cases = [0, false, true, {}, [], Number.NaN, new String('跑测试')]
  for (const family of cases) {
    assert.throws(
      () => buildSteps([{ family }], countingResolver),
      /每一步的族名必须是字符串/u,
      `family=${Object.prototype.toString.call(family)} ${String(family)} 应报「族名必须是字符串」`,
    )
  }
  assert.equal(calls, 0, '被拒的步不应触发族解析（不能先解析再报错）')
})

check('E2 buildSteps：family 为 null/undefined/缺失/纯空白 → 报「每一步都要有族名」', () => {
  for (const step of [{ family: null }, { family: undefined }, {}, { family: '   ' }, { family: '\u3000\u3000' }, null, undefined]) {
    assert.throws(
      () => buildSteps([step], resolveFamily),
      /每一步都要有族名/u,
      `step=${JSON.stringify(step)} 应报「每一步都要有族名」`,
    )
  }
})

check('E3 buildSteps：步骤是原始值（字符串/数字/false/null）的边界', () => {
  const ok = buildSteps(['跑测试'], resolveFamily)
  assert.deepEqual(ok, [{ familyId: 'fam:跑测试' }], `字符串步应按族名简写接受：${JSON.stringify(ok)}`)
  for (const [label, item] of [['数字', 42], ['布尔', false], ['数组', []]]) {
    assert.throws(() => buildSteps([item], resolveFamily), /每一步的族名必须是字符串/u, `${label}步应明确拒`)
  }
  assert.throws(() => buildSteps([null], resolveFamily), /每一步都要有族名/u, 'null 步应报缺族名')
  assert.throws(() => buildSteps([], resolveFamily), /至少要有 1 步/u, '空 steps 应报至少一步')
  assert.throws(() => buildSteps(null, resolveFamily), /至少要有 1 步/u, 'steps 非数组应报至少一步')
})

check('E4 buildSteps：outcome 非字符串（0/false/{}/[ok]/new String(ok)/小数）→ 明确拒', () => {
  const cases = [0, false, true, {}, ['ok'], new String('ok'), 9.9]
  for (const outcome of cases) {
    assert.throws(
      () => buildSteps([{ family: '跑测试', outcome }], resolveFamily),
      /收到非字符串/u,
      `outcome=${Object.prototype.toString.call(outcome)} ${String(outcome)} 应报「收到非字符串」`,
    )
  }
})

check('[缺陷] buildSteps：outcome 为空数组/空串数组/空 String 对象 → 绕过非字符串校验、被静默当未提供', () => {
  const problems = []
  for (const outcome of [[], [''], new String('')]) {
    let step = null
    try {
      step = buildSteps([{ family: '跑测试', outcome }], resolveFamily)
    } catch {
      continue
    }
    problems.push(
      `outcome=${Object.prototype.toString.call(outcome)} ${JSON.stringify(String(outcome))} 未报错，`
      + `被静默当未提供（结果 ${JSON.stringify(step)}）；预期：非字符串一律明确拒，与 family 校验一致`,
    )
  }
  assert.equal(problems.length, 0, problems.join('；'))
})

check('E5 buildSteps：outcome 合法值/缺省值边界（ok 不落、failed 落、空与空白视为未给、大写拒）', () => {
  assert.equal(buildSteps([{ family: '跑测试', outcome: 'ok' }], resolveFamily)[0].outcome, undefined, 'ok 是默认值不应落库')
  assert.equal(buildSteps([{ family: '跑测试', outcome: ' failed ' }], resolveFamily)[0].outcome, 'failed', '两端空白应归一')
  for (const outcome of [undefined, null, '', '   ']) {
    assert.equal(
      buildSteps([{ family: '跑测试', outcome }], resolveFamily)[0].outcome,
      undefined,
      `outcome=${JSON.stringify(outcome)} 应视为未提供`,
    )
  }
  assert.throws(() => buildSteps([{ family: '跑测试', outcome: 'OK' }], resolveFamily), /outcome 只能是/u, 'outcome 大小写敏感')
})

check('E7 direction 非字符串：buildSteps 只把字符串交给解析器；engram_object 拒未登记值且不写对象', () => {
  const seen = []
  const resolver = (family, direction) => {
    seen.push({ direction, type: typeof direction })
    return `dir:${direction}`
  }
  for (const direction of [0, false, {}]) {
    const step = buildSteps([{ family: '跑测试', direction }], resolveFamily, { resolveDirection: resolver })[0]
    assert.equal(typeof step.direction, 'string', `direction=${String(direction)} 解析后必须是字符串`)
  }
  assert.deepEqual(seen.map((item) => item.type), ['string', 'string', 'string'], '解析器只应收到字符串')
  for (const direction of [null, undefined, '', '   ', []]) {
    const step = buildSteps([{ family: '跑测试', direction }], resolveFamily, { resolveDirection: resolver })[0]
    assert.equal(step.direction, undefined, `direction=${JSON.stringify(direction)} 应视为未提供`)
  }

  const dir = newDir('tools-object-direction-type')
  const call = makeTools(dir)
  for (const direction of [0, false, {}]) {
    assert.throws(
      () => call('engram_object', { action: 'create', object: `方向类型探针 ${String(direction)}`, chain: [{ family: '跑测试', direction }] }),
      /方向/u,
      `engram_object direction=${String(direction)} 应因「方向受控」被拒`,
    )
  }
  assert.equal(fs.existsSync(objectsFile(dir)), false, '被拒的对象步不应写出 objects.jsonl')
})

/* ================================================================== */
/* F. clipText / clipTag 截断边界（60 / 200 / emoji）                  */
/* ================================================================== */

function recordWithTag(call, label, tag) {
  return call('engram_record', {
    intent: `超长标签回执截断 ${label}`,
    action: `按宿主契约写断言并跑绿（截断 ${label}）`,
    outcome: 'success',
    family: '写断言',
    context: [tag],
  })
}

check('F1 clipText：恰好 60 字不截、61 字截成 60+省略号（tagWarning 通道）', () => {
  const dir = newDir('clip-60')
  const call = makeTools(dir)
  const tag60 = 'a'.repeat(60)
  const out60 = recordWithTag(call, '60', tag60)
  const clip60 = quotedTag(out60.tagWarning)
  assert.equal(clip60, tag60, `60 字应原样回显（无省略号）：${JSON.stringify(clip60)}`)

  const tag61 = 'a'.repeat(61)
  const out61 = recordWithTag(call, '61', tag61)
  const clip61 = quotedTag(out61.tagWarning)
  assert.equal(clip61, `${tag61.slice(0, 60)}…`, `61 字应截成前 60 字 + 省略号：${JSON.stringify(clip61)}`)
  assert.equal(clip61.length, 61, '60+省略号 = 61 个码元')
})

check('F2 clipText：恰好 200 字不截、201 字截成 200+省略号（tagsRejected 通道）', () => {
  const dir = newDir('clip-200')
  const call = makeTools(dir)
  const tag200 = 'b'.repeat(200)
  const out200 = recordWithTag(call, '200', tag200)
  assert.deepEqual(out200.tagsRejected, [tag200], '200 字应原样回显')
  assert.equal(out200.tagsRejected[0].length, 200)

  const tag201 = 'b'.repeat(201)
  const out201 = recordWithTag(call, '201', tag201)
  assert.deepEqual(out201.tagsRejected, [`${tag201.slice(0, 200)}…`], '201 字应截成前 200 字 + 省略号')
  assert.equal(out201.tagsRejected[0].length, 201)
})

check('F3 clipText：纯 emoji 的 60 码元边界不截、62 码元截断且仍是合法文本', () => {
  const dir = newDir('clip-emoji')
  const call = makeTools(dir)
  const emoji30 = '😀'.repeat(30) // 60 个 UTF-16 码元
  const out30 = recordWithTag(call, 'emoji30', emoji30)
  assert.equal(quotedTag(out30.tagWarning), emoji30, '60 码元的纯 emoji 不应被截')

  const emoji31 = '😀'.repeat(31) // 62 个码元
  const out31 = recordWithTag(call, 'emoji31', emoji31)
  const clipped = quotedTag(out31.tagWarning)
  assert.ok(clipped.endsWith('…'), `62 码元应被截断：${JSON.stringify(clipped)}`)
  assert.equal(isWellFormedText(clipped), true, '按偶数边界截断时不得留下孤立代理项')
  assert.equal(clipped.length, 61, '应截成 60 码元 + 省略号')
})

check('[缺陷] clipText：奇偶错位的 emoji 截断劈开代理对（tagWarning/tagsRejected/engram_type 报错）', () => {
  const dir = newDir('clip-surrogate')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  assert.ok(seed.id, JSON.stringify(seed))

  const problems = []
  // 61 码元：警告按 60 截，正好落在 emoji 代理对中间。
  const odd61 = `a${'😀'.repeat(30)}`
  const out61 = recordWithTag(call, 'odd61', odd61)
  const warningTag = quotedTag(out61.tagWarning)
  if (!isWellFormedText(warningTag)) {
    problems.push(`tagWarning 回显含孤立代理项（输入 ${odd61.length} 码元，回显 ${JSON.stringify(warningTag)} 尾码元=${warningTag.charCodeAt(warningTag.length - 2).toString(16)}）`)
  }
  // 201 码元：tagsRejected 按 200 截，同样劈开代理对。
  const odd201 = `a${'😀'.repeat(100)}`
  const out201 = recordWithTag(call, 'odd201', odd201)
  const rejected = out201.tagsRejected && out201.tagsRejected[0]
  if (!isWellFormedText(rejected)) {
    problems.push(`tagsRejected 回显含孤立代理项（输入 ${odd201.length} 码元，回显末码元=${rejected.charCodeAt(rejected.length - 2).toString(16)}）`)
  }
  // engram_type 报错按 40 截：41 码元输入同样落在代理对中间。
  const odd40 = `a${'😀'.repeat(20)}`
  let message = ''
  try {
    call('engram_type', { action: 'label', id: seed.id, labels: [odd40], facet: 'direction', family: '写断言' })
  } catch (error) {
    message = String(error && error.message || '')
  }
  if (!isWellFormedText(message)) {
    problems.push('engram_type 报错消息含孤立代理项（按 40 码元截断时劈开 emoji）')
  }
  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；预期：截断按码点边界（或至少保证输出 isWellFormed），不能把 emoji 劈成半个`,
  )
})

check('[缺陷] tag-registry.clipTag：validateTagSet.warning 同样会劈开代理对', () => {
  const tag = `a${'😀'.repeat(31)}` // 63 码元 > 60
  const warning = validateTagSet([tag]).warning
  assert.ok(warning.includes('已忽略'), `校验告警应包含被拒标签：${JSON.stringify(warning)}`)
  assert.equal(
    isWellFormedText(warning),
    true,
    `validateTagSet.warning 含孤立代理项（输入 ${tag.length} 码元、按 60 截断）：${JSON.stringify(warning)}`,
  )
})

/* ================================================================== */
/* 收尾                                                                */
/* ================================================================== */

resetTagOverridesForTests()
for (const dir of tempDirs) {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    // 临时目录清不掉不影响结论
  }
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
