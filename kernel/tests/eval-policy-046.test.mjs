/**
 * 0.46.0 A3：eval-policy 的路径硬校验与输出契约。
 * 覆盖：缺 dataDir / 外部 dataDir / 越界 out 返回 exit 2；_tmp 小副本 code 0 且字段齐；
 *       同副本两次运行三个比率一致、P50 允许 20% 波动；不往副本写 .cache。
 * Run: node kernel/tests/eval-policy-046.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { readStore, upsertExperience, writeStore } from '../store.js'
import { runCli } from '../../tools/eval-policy.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const TMP_ROOT = path.join(REPO_ROOT, '_tmp')

let passed = 0
let failed = 0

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

function makeCopy() {
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'eval-046-'))
  const store = readStore(dir)
  upsertExperience(store, { intent: '做研学课 PPT 插页', action: '先定主题色再排版', outcome: 'success', type: 'PPT / 课件' })
  upsertExperience(store, { intent: '做研学课 PPT 插页（浅色）', action: '直接套模板', outcome: 'unknown', type: 'PPT / 课件' })
  upsertExperience(store, { intent: '整理培训课件大纲', action: '先列三级大纲', outcome: 'failed', type: 'PPT / 课件', note: '页脚错位' })
  writeStore(dir, store)
  return dir
}

check('拒绝真实库/外部路径：缺 --data-dir、os.tmpdir、--out 越界都返回 code 2', () => {
  const noData = runCli(['--out', path.join(TMP_ROOT, 'eval-046-should-not-write.json')])
  assert.equal(noData.code, 2, `缺 data-dir code=${noData.code}`)
  assert.match(noData.message, /_tmp/)
  const outside = runCli(['--data-dir', path.join(os.tmpdir(), 'not-a-copy'), '--out', path.join(TMP_ROOT, 'x.json')])
  assert.equal(outside.code, 2, `外部 data-dir code=${outside.code}`)
  assert.match(outside.message, /_tmp/)
  const dir = makeCopy()
  try {
    const badOut = runCli(['--data-dir', dir, '--out', path.join(REPO_ROOT, 'report.json')])
    assert.equal(badOut.code, 2, `越界 out code=${badOut.code}`)
    assert.match(badOut.message, /_tmp/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('_tmp 小副本：四档都给出完整字段，且不往副本写 .cache', () => {
  const dir = makeCopy()
  const out = path.join(TMP_ROOT, 'eval-046-report-a.json')
  try {
    const result = runCli(['--data-dir', dir, '--out', out, '--modes', 'auto,advantage,evidence,blend', '--limit', '5', '--max', '10'])
    assert.equal(result.code, 0, `code=${result.code} message=${result.message}`)
    const report = result.report
    assert.equal(report.dataDir, dir)
    assert.match(report.manifestSha256, /^[0-9a-f]{64}$/)
    assert.equal(report.queryCount, 3)
    assert.deepEqual(Object.keys(report.modes).sort(), ['advantage', 'auto', 'blend', 'evidence'])
    for (const mode of Object.values(report.modes)) {
      assert.equal(typeof mode.hitAt5, 'number')
      assert.equal(typeof mode.mrrAt5, 'number')
      assert.equal(typeof mode.irrelevantRatio, 'number')
      assert.equal(typeof mode.p50Ms, 'number')
      assert.equal(mode.queries, 3)
      for (const value of [mode.hitAt5, mode.mrrAt5, mode.irrelevantRatio]) {
        assert.ok(value >= 0 && value <= 1, `${mode.mode} 比率越界：${value}`)
      }
    }
    assert.equal(fs.existsSync(path.join(dir, '.cache')), false, '不应往副本写 .cache')
    assert.ok(fs.existsSync(out), '报告应写进 _tmp')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(out, { force: true })
  }
})

check('同副本两次运行：三个比率完全一致，P50 波动 ≤20%（绝对值至少 5ms）', () => {
  const dir = makeCopy()
  const outA = path.join(TMP_ROOT, 'eval-046-report-b1.json')
  const outB = path.join(TMP_ROOT, 'eval-046-report-b2.json')
  try {
    const first = runCli(['--data-dir', dir, '--out', outA, '--limit', '5', '--max', '10'])
    const second = runCli(['--data-dir', dir, '--out', outB, '--limit', '5', '--max', '10'])
    assert.equal(first.code, 0, first.message)
    assert.equal(second.code, 0, second.message)
    for (const mode of Object.keys(first.report.modes)) {
      const a = first.report.modes[mode]
      const b = second.report.modes[mode]
      assert.equal(b.hitAt5, a.hitAt5, `${mode} hitAt5 两次不一致`)
      assert.equal(b.mrrAt5, a.mrrAt5, `${mode} mrrAt5 两次不一致`)
      assert.equal(b.irrelevantRatio, a.irrelevantRatio, `${mode} 无关率两次不一致`)
      const tolerance = Math.max(5, a.p50Ms * 0.2)
      assert.ok(Math.abs(b.p50Ms - a.p50Ms) <= tolerance, `${mode} P50 波动过大`)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(outA, { force: true })
    fs.rmSync(outB, { force: true })
  }
})

console.log(`\neval-policy-046: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
