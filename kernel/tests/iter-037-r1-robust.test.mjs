/**
 * 0.37 R1 健壮性对抗（第一轮验收）
 *
 * 覆盖计划书 §6「健壮性」与 0.37 改动面：
 *  - 组名含空格 / emoji / 大小写 / 超长 / 路径穿越（../）；
 *  - 族名含 ~、中文、超长；
 *  - 空 skills 目录、skills 根是文件而非目录；
 *  - 3 层深层嵌套套件；
 *  - 22 个技能时 L0 组计数仍 ≤120 字符（含 >10 组降级）；
 *  - skills 缓存目录被删后重建的一致性；
 *  - readFamilyByName 在 manifest 缺失时明确报错。
 *
 * 夹具全部 mkdtemp；真实库只读；不写源码、不跑 git。
 * Run: node kernel/tests/iter-037-r1-robust.test.mjs
 * 退出码 0 = 全过。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { createSkill, forgetSkill, listSkills, listSkillsCached, skillGroupsOf } from '../skills.js'
import { readFamilyByName } from '../shard-store.js'
import { renderHintSlim, writeStore } from '../store.js'

let passed = 0
let failed = 0
const notes = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       复现命令：node kernel/tests/iter-037-r1-robust.test.mjs`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

const temps = []
function newDir(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-037-r1-${tag}-`))
  temps.push(dir)
  return dir
}

/** 在 `<dataDir>/skills/<rel>` 写一个技能（rel 用 / 分段，支持空格/emoji/中文）。 */
function makeSkill(dataDir, rel, name = rel, description = '') {
  const skillDir = path.join(dataDir, 'skills', ...rel.split('/'))
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description || `${name} 的一句话`}\n---\n\n## 做法\n${name} 正文\n`,
    'utf8',
  )
}

function makeTools(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false })
  return (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `工具不存在：${name}`)
    return tool.execute(args)
  }
}

function sleepSync(ms) {
  const end = Date.now() + ms
  while (Date.now() < end) { /* 等 mtime 跨过毫秒边界 */ }
}

function skillLineOf(hint) {
  return String(hint).split('\n').find((line) => line.startsWith('技能')) || ''
}

function familyLineOf(hint) {
  return String(hint).split('\n').find((line) => line.startsWith('经验族')) || ''
}

/** 造分族库：specs = { 族名: 条数 }；族名原样写进行与 manifest。 */
function writeFamilyStore(dataDir, specs) {
  const types = [{ id: 'ty_dev', name: '开发' }]
  const experiences = []
  let seq = 0
  for (const [family, count] of Object.entries(specs)) {
    for (let index = 0; index < count; index += 1) {
      seq += 1
      experiences.push({
        id: `ex_${String(seq).padStart(2, '0')}`,
        typeId: 'ty_dev',
        typeName: '开发',
        family,
        intent: `${family} 任务 ${index + 1}`,
        action: `${family} 做法 ${index + 1}`,
        outcome: 'success',
        G: 0.8,
        ts: `2026-11-19T00:00:${String(index).padStart(2, '0')}.000Z`,
        lastSeenAt: `2026-11-19T00:00:${String(index).padStart(2, '0')}.000Z`,
        verdict: 'decided',
        hits: 1,
      })
    }
  }
  writeStore(dataDir, { version: 1, types, experiences }, { layout: 'family-flat' })
  return experiences
}

const idsOf = (rows) => rows.map((row) => String(row.id)).sort()

/* ------------------------------------------------------------------ */
/* 1. 组名：空格 / emoji / 大小写                                      */
/* ------------------------------------------------------------------ */

check('组名含空格：L1 按原名取到套件入口 + 子技能，L0 组名不折行', () => {
  const dir = newDir('group-space')
  makeSkill(dir, 'my suite', '套件入口')
  makeSkill(dir, 'my suite/child-a', '子技能甲')
  const call = makeTools(dir)

  const out = call('engram_recall', { group: 'my suite' })
  assert.equal(out.mode, 'skill-group')
  assert.equal(out.group, 'my suite')
  assert.equal(out.count, 2, `组内应 2 个技能，实际 ${out.count}`)
  assert.deepEqual(out.skills.map((item) => item.name).sort(), ['my suite', 'my suite/child-a'])

  const grouped = skillGroupsOf(listSkillsCached(dir, { onlyLocal: true }))
  assert.deepEqual(grouped.groups.map((item) => item.name), ['my suite'], '空格组名应原样保留')
  assert.equal(grouped.ungrouped.length, 0)

  const line = skillLineOf(renderHintSlim({ dataDir: dir, hintMode: 'slim', hintSkills: true }, 1400))
  assert.ok(line.includes('my suite 2'), `L0 应包含带空格的组名与计数：${line}`)
})

check('组名含 emoji：按原名命中，L0 计数正确', () => {
  const dir = newDir('group-emoji')
  makeSkill(dir, '动画🎬', '动画入口')
  makeSkill(dir, '动画🎬/choreograph', '编排')
  const call = makeTools(dir)

  const out = call('engram_recall', { group: '动画🎬' })
  assert.equal(out.group, '动画🎬')
  assert.equal(out.count, 2)
  assert.deepEqual(out.skills.map((item) => item.name).sort(), ['动画🎬', '动画🎬/choreograph'])

  const line = skillLineOf(renderHintSlim({ dataDir: dir, hintMode: 'slim', hintSkills: true }, 1400))
  assert.ok(line.includes('动画🎬 2'), `L0 应包含 emoji 组名：${line}`)
  assert.ok(Array.from(line).length <= 120, `L0 不应超 120 码点：${Array.from(line).length}`)
})

check('组名大小写：UPPER / upper / Upper 都命中同一组，返回目录原名', () => {
  const dir = newDir('group-case')
  makeSkill(dir, 'UPPER', '入口')
  makeSkill(dir, 'UPPER/kid', '子技能')
  const call = makeTools(dir)
  for (const query of ['UPPER', 'upper', 'Upper']) {
    const out = call('engram_recall', { group: query })
    assert.equal(out.group, 'UPPER', `查询 ${query} 应返回目录原名 UPPER，实际 ${out.group}`)
    assert.equal(out.count, 2, `查询 ${query} 应取到 2 个`)
  }
})

/* ------------------------------------------------------------------ */
/* 2. 组名：超长 / 路径穿越                                            */
/* ------------------------------------------------------------------ */

check('组名边界：恰好 100 字符的目录可用；>100 字符的目录不拖垮其它技能', () => {
  const dir = newDir('group-long')
  const name100 = `g${'x'.repeat(99)}`
  makeSkill(dir, `${name100}/kid`, '边界组子技能')
  makeSkill(dir, 'survivor', '幸存技能')
  const call = makeTools(dir)

  const out = call('engram_recall', { group: name100 })
  assert.equal(out.count, 1, `100 字符组名应能命中，实际 ${out.count}`)
  assert.equal(out.skills[0].name, `${name100}/kid`)

  // 计划书只要求「超长输入不炸」；>100 字符的路径段受 assertSafePathSegment 上限约束，
  // 这里记录现状：整段被跳过，但不会让 listSkills 抛错、也不会吞掉其它技能。
  const longName = `L${'y'.repeat(114)}`
  makeSkill(dir, `${longName}/kid`, '超长组子技能')
  const skills = listSkills(dir, { onlyLocal: true })
  assert.ok(skills.some((skill) => skill.slug === 'survivor'), '超长目录不应拖垮其它技能')
  assert.ok(!skills.some((skill) => skill.slug.startsWith(`${longName}/`)), '>100 字符路径段按现有上限被跳过')
  assert.ok(Array.isArray(listSkillsCached(dir, { onlyLocal: true })), '缓存路径也不应抛错')
  notes.push('组目录段 >100 字符时被 assertSafePathSegment 上限跳过（不报错、不影响兄弟技能）')
})

check('超长组名查询（5000 字符）：明确报「没有这个技能组」，不崩溃', () => {
  const dir = newDir('group-huge-query')
  makeSkill(dir, 'tiny/kid', '小技能')
  const call = makeTools(dir)
  const huge = `组${'长'.repeat(4998)}`
  assert.throws(
    () => call('engram_recall', { group: huge }),
    (error) => {
      assert.ok(error instanceof Error)
      assert.match(String(error.message), /没有这个技能组/u)
      return true
    },
  )
})

check('组名路径穿越（../ 等）：只做名字比对，不读出 skills 外的目录', () => {
  const dir = newDir('group-traversal')
  makeSkill(dir, 'safe/kid', '安全组子技能')
  // skills 根之外的目录不能因为 group 参数被读到
  const evilDir = path.join(dir, 'evil')
  fs.mkdirSync(evilDir, { recursive: true })
  fs.writeFileSync(path.join(evilDir, 'SKILL.md'), '---\nname: 外部目录\n---\n\n不该被读到\n', 'utf8')
  const call = makeTools(dir)

  for (const bad of ['../evil', '..', '.', '../../..', 'safe/../evil', '..\\evil', 'skills/../evil']) {
    assert.throws(
      () => call('engram_recall', { group: bad }),
      (error) => {
        assert.ok(error instanceof Error)
        assert.match(String(error.message), /没有这个技能组/u, `入参 ${JSON.stringify(bad)} 应明确报组不存在`)
        assert.ok(!String(error.message).includes('不该被读到'), '错误信息里不应带出 skills 外的技能正文')
        return true
      },
      `入参 ${JSON.stringify(bad)}`,
    )
  }
  const listed = listSkills(dir, { onlyLocal: true }).map((skill) => skill.slug)
  assert.deepEqual(listed, ['safe/kid'], `skills 外的目录不应进入技能列表：${listed}`)
})

check('group 传纯空白：视为未传，退回「需要 intent」而不是误命中', () => {
  const dir = newDir('group-blank')
  makeSkill(dir, 'g/kid', '技能')
  const call = makeTools(dir)
  assert.throws(() => call('engram_recall', { group: '   ' }), /需要 intent/u)
})

/* ------------------------------------------------------------------ */
/* 3. 空 skills / 根是文件 / 深层嵌套                                   */
/* ------------------------------------------------------------------ */

check('空 skills 目录：列表为空、组为空、L0 不出行、未分组返回 0 条', () => {
  const dir = newDir('empty-skills')
  fs.mkdirSync(path.join(dir, 'skills'), { recursive: true })
  assert.deepEqual(listSkillsCached(dir, { onlyLocal: true }), [])
  assert.deepEqual(skillGroupsOf([]), { groups: [], ungrouped: [] })

  const call = makeTools(dir)
  const out = call('engram_recall', { group: '未分组' })
  assert.equal(out.group, '未分组')
  assert.equal(out.count, 0)
  assert.deepEqual(out.skills, [])
  assert.throws(() => call('engram_recall', { group: '不存在' }), /没有这个技能组/u)

  const hint = renderHintSlim({ dataDir: dir, hintMode: 'slim', hintSkills: true }, 1400)
  assert.equal(skillLineOf(hint), '', `空技能树不该有 L0 行：${hint}`)
})

check('skills 根是文件而非目录：所有入口都不抛错，文件原样保留', () => {
  const dir = newDir('skills-is-file')
  const marker = 'not a directory'
  fs.writeFileSync(path.join(dir, 'skills'), marker, 'utf8')

  assert.deepEqual(listSkills(dir, { onlyLocal: true }), [])
  assert.deepEqual(listSkillsCached(dir, { onlyLocal: true }), [])
  assert.equal(skillLineOf(renderHintSlim({ dataDir: dir, hintMode: 'slim', hintSkills: true }, 1400)), '')

  const call = makeTools(dir)
  assert.throws(() => call('engram_recall', { group: '任意组' }), /没有这个技能组/u)
  assert.equal(fs.readFileSync(path.join(dir, 'skills'), 'utf8'), marker, 'skills 文件不应被当成目录改写')
})

check('3 层嵌套套件：只有叶子有 SKILL.md 时也归到顶层组，L1/L2 都能点到', () => {
  const dir = newDir('deep-3')
  makeSkill(dir, 'deep/level2/level3', '三层叶子')
  const call = makeTools(dir)

  const skills = listSkillsCached(dir, { onlyLocal: true })
  assert.equal(skills.length, 1, `应只发现 1 个技能，实际 ${skills.length}`)
  assert.equal(skills[0].slug, 'deep/level2/level3')
  assert.equal(skills[0].depth, 2)
  assert.equal(skills[0].parentPath, 'deep/level2')

  const grouped = skillGroupsOf(skills)
  assert.deepEqual(grouped.groups.map((item) => [item.name, item.skills.length]), [['deep', 1]])
  assert.equal(grouped.ungrouped.length, 0)

  const l1 = call('engram_recall', { group: 'deep' })
  assert.equal(l1.count, 1)
  assert.equal(l1.skills[0].name, 'deep/level2/level3')

  const l2 = call('engram_recall', { skill: 'deep/level2/level3' })
  assert.equal(l2.mode, 'skill')
  assert.equal(l2.skill.id, 'deep/level2/level3')
  assert.ok(l2.skill.body.includes('三层叶子 正文'), 'L2 应取到叶子正文')
})

check('3 层嵌套且每层都有 SKILL.md：入口与两层子技能同组，计数 3', () => {
  const dir = newDir('deep-3-each')
  makeSkill(dir, 'suite', '套件入口')
  makeSkill(dir, 'suite/mid', '中层')
  makeSkill(dir, 'suite/mid/leaf', '叶子')
  const call = makeTools(dir)

  const out = call('engram_recall', { group: 'suite' })
  assert.equal(out.count, 3)
  assert.deepEqual(out.skills.map((item) => item.name).sort(), ['suite', 'suite/mid', 'suite/mid/leaf'])

  const line = skillLineOf(renderHintSlim({ dataDir: dir, hintMode: 'slim', hintSkills: true }, 1400))
  assert.ok(line.includes('suite 3'), `L0 应按顶层目录计数 3：${line}`)
})

/* ------------------------------------------------------------------ */
/* 4. 22 个技能：L0 组计数 ≤120 字符                                    */
/* ------------------------------------------------------------------ */

function seed22Skills(dir) {
  for (let index = 1; index <= 10; index += 1) makeSkill(dir, `anim/skill-${index}`, `动画${index}`)
  for (let index = 1; index <= 9; index += 1) makeSkill(dir, `ai-base-tools/skill-${index}`, `工具${index}`)
  makeSkill(dir, 'solo-a', '独立甲')
  makeSkill(dir, 'solo-b', '独立乙')
  makeSkill(dir, 'solo-c', '独立丙')
}

check('22 个技能 × 3 组：L0 只报组计数，总 22、每行 ≤120 码点', () => {
  const dir = newDir('l0-22')
  seed22Skills(dir)
  const skills = listSkillsCached(dir, { onlyLocal: true })
  assert.equal(skills.length, 22, `夹具应有 22 个技能，实际 ${skills.length}`)

  const hint = renderHintSlim({ dataDir: dir, hintMode: 'slim', hintSkills: true }, 1400)
  const line = skillLineOf(hint)
  assert.notEqual(line, '', 'L0 行应存在')
  assert.ok(Array.from(line).length <= 120, `L0 应 ≤120 码点，实际 ${Array.from(line).length}：${line}`)
  assert.ok(line.includes('共 22'), `L0 应报总数 22：${line}`)
  for (const name of ['anim 10', 'ai-base-tools 9', '未分组 3']) {
    assert.ok(line.includes(name), `L0 应包含「${name}」：${line}`)
  }
  assert.ok(!line.includes('skill-1'), `L0 不应列具体技能名：${line}`)
})

check('22 个技能 × 12 组：降级成「技能 12 组（共 22）」，仍 ≤120 码点', () => {
  const dir = newDir('l0-groups-degrade')
  // 10 个组各 2 个技能 + 2 个组各 1 个技能 = 22
  for (let groupIndex = 1; groupIndex <= 10; groupIndex += 1) {
    makeSkill(dir, `g${groupIndex}/a`, `组${groupIndex}甲`)
    makeSkill(dir, `g${groupIndex}/b`, `组${groupIndex}乙`)
  }
  makeSkill(dir, 'h1/a', '组十一甲')
  makeSkill(dir, 'h2/a', '组十二甲')
  const skills = listSkillsCached(dir, { onlyLocal: true })
  assert.equal(skills.length, 22)

  const hint = renderHintSlim({ dataDir: dir, hintMode: 'slim', hintSkills: true }, 1400)
  const line = skillLineOf(hint)
  assert.equal(line, '技能 12 组（共 22）', `>10 组应降级为计数：${line}`)
  assert.ok(Array.from(line).length <= 120)
})

/* ------------------------------------------------------------------ */
/* 5. 缓存目录被删 / 重建                                               */
/* ------------------------------------------------------------------ */

check('skills 树被外部删掉后重建：不抛错，重建后当次可见新技能', () => {
  const dir = newDir('cache-rebuild')
  makeSkill(dir, 'alpha', '阿尔法')
  const first = listSkillsCached(dir, { onlyLocal: true })
  assert.equal(first.length, 1)

  sleepSync(30)
  fs.rmSync(path.join(dir, 'skills'), { recursive: true, force: true })
  const during = listSkillsCached(dir, { onlyLocal: true })
  assert.ok(Array.isArray(during), '目录被删时缓存路径必须仍返回数组')
  // 0.37 设计：签名拿不到时退回 TTL 缓存，允许短暂给陈旧结果；关键是不崩、不误报。
  assert.ok(during.length === 0 || during.length === 1, `目录被删后应返回空或 TTL 内的陈旧列表，实际 ${during.length}`)
  if (during.length === 1) notes.push('skills 根被删后，TTL（10s）内缓存路径仍返回陈旧技能列表（源码注释定性为故意的兜底）')
  assert.equal(listSkills(dir, { onlyLocal: true }).length, 0, '非缓存路径应立即看到目录已删')

  sleepSync(30)
  makeSkill(dir, 'beta', '贝塔')
  const after = listSkillsCached(dir, { onlyLocal: true })
  assert.deepEqual(after.map((skill) => skill.slug), ['beta'], `重建后应重扫，实际 ${after.map((skill) => skill.slug)}`)
})

check('3 层嵌套里经 createSkill 新增：缓存应「当次可见」（计划书 P0 判据）', () => {
  const dir = newDir('cache-deep-add')
  createSkill(dir, { id: 'deep/level2', name: '二层技能', description: '铺底' })
  const before = listSkillsCached(dir, { onlyLocal: true })
  assert.equal(before.length, 1, `铺底应 1 个技能，实际 ${before.length}`)

  // 新技能挂在第三层：只改 deep/level2 的 mtime，不改 skills 根。写路径清缓存负责当次可见。
  createSkill(dir, { id: 'deep/level2/level3', name: '三层新增', description: '深层' })
  const after = listSkillsCached(dir, { onlyLocal: true })
  assert.deepEqual(
    after.map((skill) => skill.slug).sort(),
    ['deep/level2', 'deep/level2/level3'],
    `经 createSkill 写深层技能应立刻可见，实际 ${JSON.stringify(after.map((skill) => skill.slug))}`,
  )
})

check('3 层嵌套里经 forgetSkill 删除：缓存应「当次可见」', () => {
  const dir = newDir('cache-deep-remove')
  createSkill(dir, { id: 'deep/level2', name: '二层技能', description: '铺底' })
  createSkill(dir, { id: 'deep/level2/level3', name: '三层待删', description: '深层' })
  assert.equal(listSkillsCached(dir, { onlyLocal: true }).length, 2)

  forgetSkill(dir, 'deep/level2/level3')
  const after = listSkillsCached(dir, { onlyLocal: true })
  assert.deepEqual(
    after.map((skill) => skill.slug),
    ['deep/level2'],
    `经 forgetSkill 删深层技能应立刻可见，实际 ${JSON.stringify(after.map((skill) => skill.slug))}`,
  )
})

check('skills 根改名后缓存路径不抛错，改回后恢复完整列表', () => {
  const dir = newDir('cache-rename')
  makeSkill(dir, 'alpha', '阿尔法')
  makeSkill(dir, 'beta', '贝塔')
  assert.equal(listSkillsCached(dir, { onlyLocal: true }).length, 2)

  sleepSync(30)
  fs.renameSync(path.join(dir, 'skills'), path.join(dir, 'skills-off'))
  assert.ok(Array.isArray(listSkillsCached(dir, { onlyLocal: true })), '根目录改名后缓存路径不应抛错')

  sleepSync(30)
  fs.renameSync(path.join(dir, 'skills-off'), path.join(dir, 'skills'))
  const back = listSkillsCached(dir, { onlyLocal: true })
  assert.deepEqual(back.map((skill) => skill.slug), ['alpha', 'beta'], '改回后应恢复两个技能')
})

/* ------------------------------------------------------------------ */
/* 6. readFamilyByName：族名 ~ / 中文 / 超长 / manifest 缺失            */
/* ------------------------------------------------------------------ */

check('族名含 ~ 与中文：按原名精确取到，L0/E0 不误伤', () => {
  const dir = newDir('family-tilde')
  const specs = { '~推送~': 2, '写断言': 3 }
  writeFamilyStore(dir, specs)

  assert.equal(readFamilyByName(dir, '~推送~').length, 2, '含 ~ 的族应可精确取到')
  assert.equal(readFamilyByName(dir, '写断言').length, 3, '中文族应可精确取到')
  assert.deepEqual(idsOf(readFamilyByName(dir, '~推送~')), ['ex_01', 'ex_02'].sort())

  const call = makeTools(dir)
  const out = call('engram_recall', { family: '~推送~' })
  assert.equal(out.mode, 'family')
  assert.equal(out.family, '~推送~')
  assert.equal(out.count, 2, `按族召回条数应 2，实际 ${out.count}`)

  const hint = renderHintSlim({ dataDir: dir, hintMode: 'slim', hintSkills: false }, 1400)
  const e0 = familyLineOf(hint)
  assert.ok(e0.includes('~推送~ 2'), `E0 应包含含 ~ 的族名：${e0}`)
  assert.ok(e0.includes('写断言 3'), `E0 应包含中文族：${e0}`)
  assert.ok(Array.from(e0).length <= 120, `E0 应 ≤120 码点，实际 ${Array.from(e0).length}`)
})

check('族名只有一个 ~：文件名清洗后仍能按族取回', () => {
  const dir = newDir('family-tilde-only')
  writeFamilyStore(dir, { '~': 1, 'A~B': 2 })
  assert.deepEqual(idsOf(readFamilyByName(dir, '~')), ['ex_01'])
  assert.deepEqual(idsOf(readFamilyByName(dir, 'A~B')), ['ex_02', 'ex_03'])
})

check('超长族名（320 字符中文）：按原名取到，manifest 指向的族文件不越界', () => {
  const dir = newDir('family-huge')
  const family = `族${'超'.repeat(319)}`
  writeFamilyStore(dir, { [family]: 2 })
  const rows = readFamilyByName(dir, family)
  assert.equal(rows.length, 2, `超长族名应可精确取到 2 条，实际 ${rows.length}`)
  assert.ok(rows.every((row) => String(row.family) === family), '取回行的族键应与原名一致')

  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  const bucket = manifest.buckets.find((item) => String(item.family) === family)
  assert.ok(bucket, 'manifest 应登记超长族名')
  assert.ok(!String(bucket.file).includes('..'), `族文件路径不应含穿越：${bucket.file}`)
  assert.equal(path.isAbsolute(String(bucket.file)), false, '族文件应是库内相对路径')
})

check('超长族名查询（5000 字符）：明确报「没有这个族」，不崩溃', () => {
  const dir = newDir('family-huge-query')
  writeFamilyStore(dir, { '写断言': 1 })
  const huge = `族${'长'.repeat(4998)}`
  assert.throws(
    () => readFamilyByName(dir, huge),
    (error) => {
      assert.ok(error instanceof Error)
      assert.match(String(error.message), /没有这个族/u)
      return true
    },
  )
})

check('族名空白：空串 / 纯空白 / null / undefined 都明确报「族名不能为空」', () => {
  const dir = newDir('family-blank')
  writeFamilyStore(dir, { '写断言': 1 })
  for (const value of ['', '   ', null, undefined]) {
    assert.throws(() => readFamilyByName(dir, value), /族名不能为空/u, `入参 ${JSON.stringify(value)}`)
  }
})

check('manifest 缺失：readFamilyByName 明确报「经验库缺少 manifest」，不抛 ENOENT', () => {
  const emptyDir = newDir('family-no-manifest-empty')
  assert.throws(
    () => readFamilyByName(emptyDir, '写断言'),
    (error) => {
      assert.ok(error instanceof Error)
      assert.match(String(error.message), /经验库缺少 manifest/u)
      assert.ok(!/ENOENT/u.test(String(error.message)), `不应把底层 ENOENT 抛给调用方：${error.message}`)
      return true
    },
  )

  // 有完整 library/ 但 manifest 被删：readFamilyByName 自己不自愈，必须明确报缺 manifest。
  const dir = newDir('family-no-manifest-present')
  writeFamilyStore(dir, { '写断言': 1 })
  fs.rmSync(path.join(dir, 'manifest.json'), { force: true })
  assert.throws(() => readFamilyByName(dir, '写断言'), /经验库缺少 manifest/u)
})

/* ------------------------------------------------------------------ */
/* 7. 对抗补充：真实目录名与保留伪组「未分组」撞名                        */
/* ------------------------------------------------------------------ */

check('目录名恰好是「未分组」：L0 能看到它，group 参数也应点到它（策划 §3.1 组名=目录原文）', () => {
  const dir = newDir('group-reserved-name')
  makeSkill(dir, '未分组/kid', '撞名组子技能')
  const call = makeTools(dir)

  const grouped = skillGroupsOf(listSkillsCached(dir, { onlyLocal: true }))
  assert.deepEqual(grouped.groups.map((item) => [item.name, item.skills.length]), [['未分组', 1]], '磁盘上确实有一个名为「未分组」的组')
  assert.equal(grouped.ungrouped.length, 0)

  const line = skillLineOf(renderHintSlim({ dataDir: dir, hintMode: 'slim', hintSkills: true }, 1400))
  assert.ok(line.includes('未分组 1'), `L0 会把这个组报成「未分组 1」：${line}`)

  const out = call('engram_recall', { group: '未分组' })
  assert.equal(out.count, 1, `L0 报了「未分组 1」，按名取也应取到 1 个；实际 ${out.count}（被伪组遮住）`)
})

/* ------------------------------------------------------------------ */
/* 收尾                                                                */
/* ------------------------------------------------------------------ */

for (const dir of temps) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录清不掉不影响判定 */ }
}

if (notes.length > 0) {
  console.log('')
  for (const note of notes) console.log(`  note  ${note}`)
}
console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
