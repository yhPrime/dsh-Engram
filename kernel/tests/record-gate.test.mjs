/** 0.34 记录门槛（计划书 §1）：通用单步/裸泛族名/空动作拒记，失败/多步/用户口径/force 放行。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { buildTools } from '../core.js'
import { ensureDefaultTypes, readStore } from '../store.js'

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-gate-'))
  ensureDefaultTypes(dir)
  // autoBind=false：门槛用例不该依赖本机会话目录，避免测试结果随宿主会话漂移。
  const tools = buildTools((definition) => definition, { dataDir: dir, autoBind: false })
  const record = tools.find((tool) => tool.name === 'engram_record')
  assert.ok(record, 'engram_record 未注册')
  return {
    dir,
    record,
    rows: () => readStore(dir).experiences,
    close: () => fs.rmSync(dir, { recursive: true, force: true }),
  }
}

function assertSkipped(receipt, reasonPattern) {
  assert.equal(receipt.skipped, true)
  assert.equal(receipt.id, undefined, '拒记不应返回经验 id')
  assert.ok(typeof receipt.reason === 'string' && receipt.reason !== '', '拒记必须说明 reason')
  assert.ok(typeof receipt.suggestion === 'string' && receipt.suggestion !== '', '拒记必须给 suggestion')
  if (reasonPattern !== undefined) assert.match(receipt.reason, reasonPattern)
}

test('记录门槛：通用单步成功拒记（含「跑/执行」前缀）', () => {
  const h = setup()
  try {
    for (const action of ['npm test', '跑 git status', '执行 cd C:\\ws', 'Get-Content tools.js']) {
      const receipt = h.record.execute({ intent: '日常巡检', action, outcome: 'success' })
      assertSkipped(receipt, /通用单步/u)
    }
    assert.equal(h.rows().length, 0, '被拒的记录不能落库')
  } finally {
    h.close()
  }
})

test('记录门槛：两条纯命令链仍算通用单步，三条起才按多步放行', () => {
  const h = setup()
  try {
    const short = h.record.execute({ intent: '看仓库状态', action: 'git status; git log -3', outcome: 'success' })
    assertSkipped(short, /通用单步/u)

    const long = h.record.execute({ intent: '发布一条龙', action: 'git add -A; git commit -m "x"; git push origin main', outcome: 'success' })
    assert.notEqual(long.skipped, true)
    assert.equal(h.rows().length, 1, '多步交付应落库')
  } finally {
    h.close()
  }
})

test('记录门槛：失败与报错放行', () => {
  const h = setup()
  try {
    const failed = h.record.execute({ intent: '跑测试', action: 'npm test', outcome: 'failed' })
    assert.notEqual(failed.skipped, true)
    const noted = h.record.execute({ intent: '再跑测试', action: 'npm test', outcome: 'success', note: '第二次仍然报错：ENOENT 找不到产物' })
    assert.notEqual(noted.skipped, true)
    assert.equal(h.rows().length, 2)
  } finally {
    h.close()
  }
})

test('记录门槛：用户口径放行（intent 或 note）', () => {
  const h = setup()
  try {
    const byIntent = h.record.execute({ intent: '以后都先 git status 再改文件', action: 'git status', outcome: 'success' })
    assert.notEqual(byIntent.skipped, true)
    const byNote = h.record.execute({ intent: '日常操作', action: 'git status', outcome: 'success', note: '用户口径：每次动手前先看一遍状态' })
    assert.notEqual(byNote.skipped, true)
    assert.equal(h.rows().length, 2)
  } finally {
    h.close()
  }
})

test('记录门槛：force 覆盖通用单步门槛，但不放行违规族名', () => {
  const h = setup()
  try {
    const forced = h.record.execute({ intent: '记一条环境怪癖', action: 'npm test', outcome: 'success', force: true })
    assert.notEqual(forced.skipped, true)
    // 0.38：force 只覆盖记录门槛；族名合法性不可绕（「校验」是泛词，force 也不放行）。
    const forcedFamily = h.record.execute({ intent: '记一条本地事实', action: '改 a.js', outcome: 'success', family: '校验', force: true })
    assertSkipped(forcedFamily, /族名不合法|太泛/u)
    assert.equal(h.rows().length, 1)
  } finally {
    h.close()
  }
})

test('记录门槛：裸泛族名拒记，具体族名不受影响', () => {
  const h = setup()
  try {
    for (const family of ['校验', '执行', '其它动作']) {
      const receipt = h.record.execute({ intent: '整理记录', action: '改 a.js 补注释', outcome: 'success', family })
      assertSkipped(receipt, /族名太泛/u)
    }
    const specific = h.record.execute({ intent: '整理记录', action: '改 a.js 补注释', outcome: 'success', family: '改代码' })
    assert.notEqual(specific.skipped, true)
    assert.equal(h.rows().length, 1)
  } finally {
    h.close()
  }
})

test('记录门槛：空动作/纯空白拒记，force 也不放行', () => {
  const h = setup()
  try {
    assertSkipped(h.record.execute({ intent: '只有意图', action: '' }), /没有可执行动作/u)
    assertSkipped(h.record.execute({ intent: '只有意图', action: '   ', force: true }), /没有可执行动作/u)
    assert.equal(h.rows().length, 0)
  } finally {
    h.close()
  }
})

test('记录门槛：同一做法重复记录只加 hits，不新增行', () => {
  const h = setup()
  try {
    const input = { intent: '给记录入口补门槛', action: '改 tools.js 加记录门槛', outcome: 'success', typeName: '开发' }
    const first = h.record.execute(input)
    assert.notEqual(first.skipped, true)
    const second = h.record.execute(input)
    assert.notEqual(second.skipped, true)
    assert.equal(second.id, first.id, '重复记录应命中同一行')
    const rows = h.rows()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].hits, 2)
  } finally {
    h.close()
  }
})

test('记录门槛：正常的具体动作记录不受影响', () => {
  const h = setup()
  try {
    const receipt = h.record.execute({
      intent: '给插件补一次校验门槛',
      action: '改 tools.js 并跑 kernel 测试',
      outcome: 'success',
      typeName: '开发',
      context: ['校验'],
    })
    assert.notEqual(receipt.skipped, true)
    assert.equal(receipt.typeName, '开发')
    const rows = h.rows()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].intent, '给插件补一次校验门槛')
    // 0.38：族即动作——动作标签「校验」不再落进 context（族已承担动作），族按动作推为「改代码」。
    assert.equal(rows[0].context.includes('校验'), false)
    assert.equal(rows[0].family, '改代码')
  } finally {
    h.close()
  }
})
