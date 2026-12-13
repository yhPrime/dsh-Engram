/**
 * 0.37 R1 黑盒：技能组索引导航（L0 技能组 / E0 经验族 / L1 按组取名 / E1 按族取经验）。
 *
 * 验证面只有两个：
 *   1) 工具面 —— buildTools 产出的 engram_recall / engram_record / engram_family 的公开入参与回执；
 *   2) 提示段 —— renderHint / renderHintSlim 的输出文本。
 * 不直接断言内部函数（listSkillsCached / skillGroupsOf / readFamilyByName 等）的返回。
 *
 * 真实库只读冒烟：config.usageLog=false，只走读路径，不写经验/不改分片。
 * 写入链路一律用 mkdtemp 夹具。
 *
 * 运行：node kernel/tests/iter-037-b1-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes, renderHint, renderHintSlim } from '../core.js'

/** 真实库（只读冒烟用）；可用环境变量覆盖，便于换机复跑。 */
const REAL = String(process.env.ENGRAM_REAL_EXP_DIR || 'C:\\Users\\yh\\WorkDeepSeek\\.exp')
const RUN = 'node kernel/tests/iter-037-b1-blackbox.test.mjs'

let passed = 0
let failed = 0
const failures = []

function check(name, repro, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    failures.push({ name, repro, error })
    console.log(`  FAIL ${name}`)
    console.log(`       repro: ${repro}`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

/** 只读工具面：不写 usage.jsonl。 */
function realTools() {
  return buildTools((definition) => definition, { dataDir: REAL, usageLog: false })
}
const callOf = (tools) => (name, args) => {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool, `工具不存在：${name}`)
  return tool.execute(args)
}

/** 夹具：mkdtemp + 默认类型，绝不碰真实库。 */
function setupFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-037-b1-'))
  ensureDefaultTypes(dir)
  const tools = buildTools((definition) => definition, { dataDir: dir, usageLog: false })
  return { dir, call: callOf(tools) }
}

/** 组回执「不含正文」：行只有 name/description，且整段没有换行（正文里的 markdown 会带换行）。 */
function assertNamesOnly(payload, groupName) {
  assert.equal(payload.mode, 'skill-group', `mode 应为 skill-group，实际 ${payload.mode}`)
  assert.equal(payload.group, groupName)
  assert.ok(Array.isArray(payload.skills), 'skills 应为数组')
  assert.equal(payload.count, payload.skills.length, 'count 应等于 skills.length')
  for (const row of payload.skills) {
    assert.deepEqual(Object.keys(row).sort(), ['description', 'name'], `组行只应有 name/description：${JSON.stringify(row).slice(0, 120)}`)
    assert.equal(typeof row.name, 'string')
    assert.ok(row.name.length > 0, '技能名不能为空')
    assert.ok(Array.from(row.description).length <= 80, `description 应 ≤80 字：${row.name}`)
  }
  const text = JSON.stringify(payload)
  assert.equal(text.includes('"body"'), false, '组回执不应带 body 字段')
  assert.equal(text.includes('\\n'), false, '组回执不应带正文换行')
  assert.ok(text.length < 4000, `组回执应远小于技能正文（实际 ${text.length} 字符）`)
}

// ---------- A. 真实库只读冒烟 ----------

check('前置：真实库存在，manifest 与 skills 目录可读', 'node -e "console.log(process.env.ENGRAM_REAL_EXP_DIR || \'C:\\\\Users\\\\yh\\\\WorkDeepSeek\\\\.exp\')"', () => {
  assert.ok(fs.existsSync(REAL), `真实库不存在：${REAL}`)
  assert.ok(fs.existsSync(path.join(REAL, 'manifest.json')), '缺 manifest.json')
  assert.ok(fs.existsSync(path.join(REAL, 'skills')), '缺 skills/')
})

check("engram_recall({group:'动画'}) 返回 18 条且不含正文", `${RUN}#动画`, () => {
  const call = callOf(realTools())
  const out = call('engram_recall', { group: '动画' })
  assertNamesOnly(out, '动画')
  assert.equal(out.count, 18, `期望 18 条，实际 ${out.count} 条`)
  const names = out.skills.map((row) => row.name)
  assert.equal(new Set(names).size, 18, '技能名不应重复')
  for (const name of names) assert.ok(name.startsWith('动画/'), `组内技能名应以「动画/」开头：${name}`)
})

check("engram_recall({group:'ai-base-tools'}) 返回 8 条", `${RUN}#ai-base-tools`, () => {
  const call = callOf(realTools())
  const out = call('engram_recall', { group: 'ai-base-tools' })
  assertNamesOnly(out, 'ai-base-tools')
  assert.equal(out.count, 8, `期望 8 条（套件入口 1 + 子技能 7），实际 ${out.count} 条`)
  const names = out.skills.map((row) => row.name)
  assert.equal(names.filter((name) => name.startsWith('ai-base-tools/')).length, 7, '子技能应为 7 个')
  assert.ok(names.includes('ai-base-tools'), '套件入口技能 ai-base-tools 也应算进本组')
})

check("engram_recall({group:'未分组'}) 返回 2 条（L0 第三个组名）", `${RUN}#未分组`, () => {
  const call = callOf(realTools())
  const out = call('engram_recall', { group: '未分组' })
  assertNamesOnly(out, '未分组')
  assert.equal(out.count, 2, `期望 2 条，实际 ${out.count} 条`)
  assert.deepEqual(out.skills.map((row) => row.name).sort(), ['ppt-master', '插件市场收录申请'])
})

check('不存在的组：明确报错并列出三个组名', `${RUN}#坏组`, () => {
  const call = callOf(realTools())
  assert.throws(
    () => call('engram_recall', { group: '根本没有这个组' }),
    (error) => {
      const message = String(error && error.message)
      assert.match(message, /没有这个技能组/u)
      for (const name of ['ai-base-tools', '动画', '未分组']) assert.ok(message.includes(name), `报错应列出组名「${name}」：${message}`)
      return true
    },
  )
})

check("engram_recall({family:'写断言'}) 条数与 manifest buckets 一致", `${RUN}#写断言`, () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REAL, 'manifest.json'), 'utf8'))
  const expected = (Array.isArray(manifest.buckets) ? manifest.buckets : [])
    .filter((bucket) => String(bucket && bucket.family || '').trim() === '写断言')
    .reduce((sum, bucket) => sum + (Math.trunc(Number(bucket.count) || 0)), 0)
  assert.ok(expected > 0, 'manifest 里应有「写断言」族')
  const call = callOf(realTools())
  const out = call('engram_recall', { family: '写断言', limit: 3 })
  assert.equal(out.mode, 'family')
  assert.equal(out.family, '写断言')
  assert.equal(out.count, expected, `期望 ${expected} 条（manifest），实际 ${out.count} 条`)
})

check('family 回执契约：candidates 是数组、不超过 limit、带 note', `${RUN}#family契约`, () => {
  const call = callOf(realTools())
  const out = call('engram_recall', { family: '写断言', limit: 5 })
  assert.ok(Array.isArray(out.candidates), 'candidates 应为数组')
  assert.ok(out.candidates.length <= 5, `candidates 不应超过 limit=5，实际 ${out.candidates.length}`)
  for (const row of out.candidates) {
    assert.equal(typeof row.id, 'string')
    assert.equal(typeof row.intent, 'string')
  }
  assert.equal(typeof out.note, 'string')
  assert.ok(out.note.length > 0, 'note 不应为空')
})

check('提示段：含三个组名与「经验族」行', `${RUN}#hint`, () => {
  const text = renderHintSlim({ dataDir: REAL })
  for (const name of ['ai-base-tools', '动画', '未分组']) {
    assert.ok(text.includes(name), `提示段缺组名「${name}」：\n${text}`)
  }
  assert.ok(text.includes('经验族'), `提示段缺「经验族」行：\n${text}`)
})

check('提示段：技能组计数与工具面一致（8 / 18 / 2，共 28）', `${RUN}#hint计数`, () => {
  const text = renderHintSlim({ dataDir: REAL })
  assert.ok(text.includes('ai-base-tools 8'), `期望 ai-base-tools 8：\n${text}`)
  assert.ok(text.includes('动画 18'), `期望 动画 18：\n${text}`)
  assert.ok(text.includes('未分组 2'), `期望 未分组 2：\n${text}`)
  assert.ok(text.includes('共 28'), `期望 共 28：\n${text}`)
})

check('提示段：整段 ≤ 350 字符（按码点，renderHint 与 renderHintSlim 同口径）', `${RUN}#hint预算`, () => {
  const slim = renderHintSlim({ dataDir: REAL })
  const chars = Array.from(slim).length
  assert.ok(chars <= 350, `提示段超预算：${chars} 字符 > 350\n${slim}`)
  const viaRenderHint = renderHint({ dataDir: REAL })
  assert.ok(Array.from(viaRenderHint).length <= 350, `renderHint 也超预算：${Array.from(viaRenderHint).length} 字符`)
  assert.ok(viaRenderHint.includes('经验族'), 'renderHint 默认也应是瘦身档（含经验族行）')
})

// ---------- B. 夹具写入链路（不碰真实库） ----------

check('夹具：engram_record 写族 → engram_recall({family}) 命中同一条（E1 全链路）', `${RUN}#family夹具`, () => {
  const { dir, call } = setupFixture()
  try {
    const record = call('engram_record', {
      intent: '给动画做深蓝色调 PPT',
      action: '写脚本生成动画',
      outcome: 'failed',
      typeName: '动作经验',
      family: '跑冒烟',
      force: true,
    })
    assert.equal(typeof record.id, 'string')
    const out = call('engram_recall', { family: '跑冒烟' })
    assert.equal(out.mode, 'family')
    assert.equal(out.count, 1, `期望 1 条，实际 ${out.count} 条`)
    assert.equal(out.candidates.length, 1, '族内不足 8 条时应直接给候选')
    assert.equal(out.candidates[0].id, record.id)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('夹具：engram_family list 能看到刚写入的族（工具面可用）', `${RUN}#family工具`, () => {
  const { dir, call } = setupFixture()
  try {
    call('engram_record', {
      intent: '给动画做深蓝色调 PPT',
      action: '写脚本生成动画',
      outcome: 'failed',
      typeName: '动作经验',
      family: '跑冒烟',
      force: true,
    })
    const listed = call('engram_family', { action: 'list' })
    const row = (listed.families || []).find((item) => item.family === '跑冒烟')
    assert.ok(row, `engram_family list 里应有「跑冒烟」：${JSON.stringify(listed).slice(0, 200)}`)
    assert.equal(row.count, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('夹具：技能目录存在时 engram_recall({intent}) 仍走经验路径（mode 不为 skill）', `${RUN}#intent`, () => {
  const { dir, call } = setupFixture()
  try {
    // 造一个与 intent 字面高度相似的技能：0.37 P3 之后它不应再抢走 intent 召回。
    fs.mkdirSync(path.join(dir, 'skills', 'smoke-animation-skill'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'skills', 'smoke-animation-skill', 'SKILL.md'),
      ['---', 'name: smoke-animation-skill', 'description: 给动画做深蓝色调 PPT', '---', '', '正文只由 {skill} 取。'].join('\n'),
      'utf8',
    )
    const catalog = call('engram_recall', { group: '未分组' })
    assert.equal(catalog.count, 1, '夹具里应能看到刚建的那个技能')
    const record = call('engram_record', {
      intent: '给动画做深蓝色调 PPT',
      action: '写脚本生成动画',
      outcome: 'failed',
      typeName: '动作经验',
      force: true,
    })
    assert.equal(typeof record.id, 'string')
    const out = call('engram_recall', { intent: '给动画做深蓝色调 PPT' })
    assert.notEqual(out.mode, 'skill', `intent 召回不应被技能接管，实际 mode=${out.mode}`)
    assert.equal(out.skill, undefined, 'intent 召回不应返回 skill 正文对象')
    assert.ok(Array.isArray(out.candidates), 'intent 召回应给经验 candidates')
    assert.equal(JSON.stringify(out).includes('smoke-animation-skill'), false, 'intent 召回不应把技能名/正文带进经验结果')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('失败明细：')
  for (const item of failures) {
    console.log(`- ${item.name}\n  repro: ${item.repro}\n  actual: ${String(item.error && item.error.message || item.error)}`)
  }
}
process.exit(failed === 0 ? 0 : 1)
