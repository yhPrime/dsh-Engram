/**
 * 0.49.0 T1.7：端到端 A/B harness 骨架。
 *
 * 本版只交付骨架：12 条任务、双臂开关、产物断言位、token 统计。
 * --dry-run 校验任务集；--smoke 用桩执行 1 条任务，验证两端接线与账本。
 * smoke 结果不作为 0.49 验收结论。
 *
 * 用法：
 *   node tools/eval-e2e.mjs --dry-run
 *   node tools/eval-e2e.mjs --smoke
 *   node tools/eval-e2e.mjs --smoke --report docs/过程/eval-e2e-2026-12-03.md
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { PASSIVE_KIND, createPassiveRecallHook, resetPassiveStateForTests } from '../kernel/passive-recall.js'
import { defaultDataDir, resolveEngramDataDir } from '../kernel/settings.js'
import { readStore, readUsage, upsertExperience, writeStore } from '../kernel/store.js'

const CWD = process.cwd()
const FIXTURE = path.join(CWD, 'tools', 'fixtures', 'e2e-tasks', 'tasks.json')
const args = process.argv.slice(2)
const has = (name) => args.includes(name)
const valueOf = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 && typeof args[index + 1] === 'string' ? args[index + 1] : fallback
}
const dryRun = has('--dry-run') || (!has('--smoke') && !has('--report'))
const smoke = has('--smoke')
const reportPath = valueOf('--report', '')

function refuseRealDataDir(dir) {
  const targets = [resolveEngramDataDir(), defaultDataDir()].map((item) => path.resolve(String(item || '')))
  if (targets.includes(path.resolve(dir))) {
    console.error('拒绝在真实经验库上运行：' + dir)
    process.exit(2)
  }
}

function validate(fixture) {
  const problems = []
  const tasks = Array.isArray(fixture.tasks) ? fixture.tasks : []
  if (tasks.length !== 12) problems.push('任务数应为 12，实际 ' + tasks.length)
  const ids = new Set()
  for (const task of tasks) {
    if (!task || typeof task !== 'object') { problems.push('任务项不是对象'); continue }
    if (!/^t\d{2}$/.test(String(task.id || ''))) problems.push('任务 id 不合规：' + task.id)
    if (ids.has(task.id)) problems.push('任务 id 重复：' + task.id)
    ids.add(task.id)
    if (!task.prompt || !String(task.prompt).trim()) problems.push(task.id + ' 缺 prompt')
    if (!task.artifact || path.isAbsolute(task.artifact) || String(task.artifact).includes('..')) problems.push(task.id + ' 产物路径不合规')
    if (!task.memory || !task.memory.intent || !task.memory.action) problems.push(task.id + ' 缺 memory')
  }
  return { tasks, problems }
}

const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))
const { tasks, problems } = validate(fixture)
if (!Array.isArray(fixture.arms) || fixture.arms.join(',') !== 'off,on') problems.push('arms 必须为 off,on')

console.log('')
console.log('一痕端到端 A/B harness 骨架（0.49.0 T1.7）')
console.log('任务数：' + tasks.length + '；双臂：' + (fixture.arms || []).join(' / '))
if (problems.length > 0) {
  for (const item of problems) console.log('  FAIL ' + item)
  process.exit(1)
}
console.log('  ok   dry-run：任务集结构通过')
if (!smoke) {
  console.log('')
  console.log('未指定 --smoke；骨架校验完成。')
  process.exit(0)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-eval-e2e-'))
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-eval-e2e-ws-'))
refuseRealDataDir(dir)

const store = readStore(dir)
for (const task of tasks) upsertExperience(store, task.memory)
writeStore(dir, store)

const task = tasks[0]
const config = {
  passiveRecall: 'on',
  passiveRecallMaxItems: 2,
  passiveRecallMaxChars: 600,
  passiveRecallMinScore: 0.2,
  passiveRecallCooldownTurns: 0,
  passiveRecallUsageLog: true,
}

function makeSession(id, text) {
  const events = [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } },
  ]
  return { id, surface: { nodes: [1, 2] }, eventAt: (seq) => events.find((event) => event.seq === seq) || null }
}

async function runArm(arm) {
  resetPassiveStateForTests()
  const decision = { messages: [] }
  const hook = createPassiveRecallHook({ config: { ...config, passiveRecall: arm }, dataDirOf: () => dir })
  const agent = { id: 'e2e-' + arm, session: makeSession('e2e-' + arm, task.prompt) }
  await hook.listener({ agent }, async () => decision)
  const injected = decision.messages.find((message) => message.source && message.source.kind === PASSIVE_KIND) || null
  const injectedChars = injected ? Array.from(injected.content[0].text).length : 0

  // 桩：只用 prompt 生成固定形态产物，不消费注入内容；验证的是管线而非模型收益。
  const outPath = path.join(workspace, arm, task.artifact)
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, '## 结果\n\n任务已完成（桩）。\n', 'utf8')
  const artifactText = fs.readFileSync(outPath, 'utf8')
  const artifactChecks = {
    exists: true,
    nonEmpty: artifactText.length > 10,
    heading: artifactText.includes('## 结果'),
  }
  const baseChars = 900 + Array.from(task.prompt).length
  return {
    arm,
    injected: Boolean(injected),
    ids: injected ? injected.source.ids : [],
    injectedChars,
    estimatedInputTokens: Math.ceil((baseChars + injectedChars) / 4),
    injectedRatio: Number((injectedChars / baseChars).toFixed(4)),
    artifact: { path: path.relative(workspace, outPath), ...artifactChecks },
    usageRows: readUsage(dir).filter((row) => row.sessionId === 'e2e-' + arm).length,
  }
}

const off = await runArm('off')
const on = await runArm('on')
const plumbingOk = off.artifact.exists && off.artifact.nonEmpty && off.artifact.heading
  && on.artifact.exists && on.artifact.nonEmpty && on.artifact.heading
  && off.injected === false && on.injected === true && on.injectedChars > 0

console.log('')
console.log('  ' + (off.injected === false ? 'ok  ' : 'FAIL') + ' off 臂：无注入')
console.log('  ' + (on.injected ? 'ok  ' : 'FAIL') + ' on 臂：注入 ' + on.injectedChars + ' 字符，ids=' + on.ids.join(','))
console.log('  ' + (plumbingOk ? 'ok  ' : 'FAIL') + ' 双臂产物断言位通过（桩）')
console.log('')
console.log('smoke 结果：' + (plumbingOk ? '管线接通' : '接线未通过') + '（不作为 0.49 验收结论）')

const report = {
  at: new Date().toISOString(),
  kind: 'smoke',
  task: task.id,
  workspace,
  arms: [off, on],
  plumbingOk,
  note: '桩执行，仅验证双臂接线与产物断言位；任务完成度与 token 收益留待 0.50 真实模型 A/B。',
}
if (reportPath !== '') {
  const md = [
    '# 端到端 A/B harness smoke（0.49.0 T1.7）',
    '',
    '- 时间：' + report.at,
    '- 任务：' + task.id + ' ' + task.title,
    '- 结论：' + (plumbingOk ? '管线接通（桩）' : '接线未通过'),
    '- 说明：桩执行，不作为 0.49 验收结论。',
    '',
    '| 臂 | 注入 | 注入字符 | 估算输入 token | 产物存在 |',
    '|---|---:|---:|---:|---:|',
    ...report.arms.map((arm) => '| ' + arm.arm + ' | ' + (arm.injected ? '是' : '否') + ' | ' + arm.injectedChars + ' | ' + arm.estimatedInputTokens + ' | ' + (arm.artifact.exists ? '是' : '否') + ' |'),
    '',
    '任务集：12 条；双臂：off / on；本版只跑 1 条 smoke。',
    '',
  ].join('\n')
  fs.mkdirSync(path.dirname(reportPath), { recursive: true })
  fs.writeFileSync(reportPath, md, 'utf8')
  fs.writeFileSync(reportPath.replace(/\.md$/, '.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.log('报告：' + reportPath + ' / ' + reportPath.replace(/\.md$/, '.json'))
}

try {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(workspace, { recursive: true, force: true })
} catch {}
process.exit(plumbingOk ? 0 : 1)
