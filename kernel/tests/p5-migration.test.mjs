/**
 * P5 回填/备份/双跑验收：老条目 → 事件(source=backfill)+页+双粒度节点+指针；
 * 覆盖率 100%；二次回填零增量；备份哈希可复核、可恢复到空目录；100 条双跑无回归。
 * Run: node kernel/tests/p5-migration.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { openEventLog } from '../event/event-log.js'
import { openPageStore } from '../event/page-store.js'
import { openGraphStore } from '../graph/graph-store.js'
import { readStore } from '../store.js'
import { backfillStore, verifyBackfill } from '../migrate/backfill.js'
import { createBackup, verifyBackup, restoreBackup } from '../migrate/backup.js'
import { makeQueries, runDualRun } from '../migrate/dual-run.js'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-p5-'))
}

function recordToolFor(dataDir) {
  const tools = buildTools((definition) => definition, {
    dataDir,
    autoBind: false,
    autoRecord: false,
    skillAutoDraft: false,
    usageLog: false,
    gamStore: false,
  })
  return tools.find((tool) => tool.name === 'engram_record')
}

const SEED_ROWS = [
  ['整理会议纪要并确认行动项', '把讨论结论写成清单'],
  ['修复登录接口的超时重试', '给请求加退避并补测试'],
  ['给研学课件补一张路线图', '画出集合点到营地的路径'],
  ['排查磁盘空间占用并清理日志', '按目录汇总后删除旧日志'],
  ['设计机器人循迹赛道的参数', '调整弯道半径与电机功率'],
  ['撰写家长沟通的课后反馈', '说明课堂表现与下次安排'],
  ['对比两个记忆插件的召回率', '用同一组查询跑双跑'],
  ['给语音模块加静音检测', '按能量阈值切掉空白段'],
  ['规划雪假活动的接送安排', '列出车辆与集合时间'],
  ['复现构建失败并定位依赖版本', '从锁文件还原后重跑'],
  ['整理课堂点名表的缺勤统计', '按班级汇总缺勤次数'],
  ['给技能库补一条回滚清单', '写清恢复命令与验证步骤'],
]

function seedLegacy(dataDir, count) {
  const tool = recordToolFor(dataDir)
  for (let index = 0; index < count; index += 1) {
    const row = SEED_ROWS[index % SEED_ROWS.length]
    const typeName = index % 2 === 0 ? '测试甲' : '测试乙'
    const receipt = tool.execute({
      intent: row[0],
      action: row[1],
      outcome: index % 3 === 0 ? 'failed' : 'success',
      typeName,
      context: ['P5', typeName],
      force: true,
    }, {})
    assert.equal(receipt.skipped, undefined, JSON.stringify(receipt))
  }
  return readStore(dataDir)
}

test('回填：12 条老经验覆盖率 100%，二次回填零增量，事件 source=backfill', () => {
  const dataDir = tempRoot()
  try {
    seedLegacy(dataDir, 12)
    const first = backfillStore({ dataDir, apply: true })
    assert.equal(first.experiences, 12)
    assert.equal(first.eventsAppended, 12)
    assert.equal(first.pagesCreated, 12)
    assert.equal(first.atomicNodesCreated, 12)
    assert.equal(first.themeNodesCreated, 2)
    assert.equal(first.warnings.length, 0, JSON.stringify(first.warnings))
    assert.ok(first.ok)

    const coverage = verifyBackfill({ dataDir })
    assert.equal(coverage.coverage, 1, JSON.stringify(coverage))
    assert.ok(coverage.ok, JSON.stringify(coverage))

    const second = backfillStore({ dataDir, apply: true })
    assert.equal(second.alreadyBackfilled, 12)
    assert.equal(second.eventsAppended, 0)
    assert.equal(second.pagesCreated, 0)
    assert.equal(second.atomicNodesCreated, 0)
    assert.equal(second.themeNodesCreated, 0)
    assert.equal(second.edgesCreated, 0)

    const gamRoot = path.join(dataDir, 'gam')
    const events = openEventLog({ root: gamRoot, lock: false })
    const pages = openPageStore({ root: gamRoot })
    const graph = openGraphStore({ root: gamRoot, lock: false })
    try {
      const rows = events.readAll().filter((event) => event.kind === 'record')
      assert.equal(rows.length, 12)
      for (const event of rows) {
        assert.equal(event.source.kind, 'backfill')
        assert.ok(event.payload.experienceId)
        assert.ok(pages.has(event.payload.pageId), event.payload.pageId)
      }
      const stats = graph.stats()
      assert.equal(stats.atomics, 12)
      assert.equal(stats.themes, 2)
      assert.equal(stats.edges, 36)
      assert.ok(graph.verify().ok)
    } finally {
      graph.close()
      events.close()
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('备份：清单逐文件哈希可复核，恢复只写空目标目录', () => {
  const root = tempRoot()
  const source = path.join(root, 'source')
  const backup = path.join(root, 'backup')
  const restored = path.join(root, 'restored')
  try {
    fs.mkdirSync(path.join(source, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(source, 'a.txt'), 'alpha\n', 'utf8')
    fs.writeFileSync(path.join(source, 'sub', 'b.bin'), Buffer.from([1, 2, 3, 4]))
    fs.mkdirSync(path.join(source, 'writer.lock'))
    fs.writeFileSync(path.join(source, 'writer.lock', 'pid'), '123')
    const made = createBackup({ dataDir: source, backupDir: backup })
    assert.equal(made.count, 2)
    assert.deepEqual(verifyBackup({ backupDir: backup }).mismatch, [])
    assert.ok(verifyBackup({ backupDir: backup }).ok)
    const manifest = JSON.parse(fs.readFileSync(path.join(backup, 'backup-manifest.json'), 'utf8'))
    assert.equal(manifest.count, 2)
    assert.equal(manifest.files.some((item) => item.path.includes('writer.lock')), false)
    const restoredResult = restoreBackup({ backupDir: backup, targetDir: restored })
    assert.ok(restoredResult.ok, JSON.stringify(restoredResult))
    assert.equal(fs.readFileSync(path.join(restored, 'a.txt'), 'utf8'), 'alpha\n')
    assert.deepEqual([...fs.readFileSync(path.join(restored, 'sub', 'b.bin'))], [1, 2, 3, 4])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('双跑：回填后 12 条历史查询 top-3 无回归', () => {
  const dataDir = tempRoot()
  try {
    seedLegacy(dataDir, 12)
    backfillStore({ dataDir, apply: true })
    const queries = makeQueries({ dataDir, limit: 100 })
    assert.equal(queries.length, 12)
    const result = runDualRun({ dataDir, queries, limit: 3 })
    assert.equal(result.queries, 12)
    assert.equal(result.legacy.hits, 12, JSON.stringify(result.legacy.misses))
    assert.equal(result.graph.hits, 12, JSON.stringify(result.graph.misses))
    assert.equal(result.regressions.length, 0, JSON.stringify(result.regressions))
    assert.ok(result.ok)
    assert.ok(Number.isFinite(result.legacy.p95Ms))
    assert.ok(Number.isFinite(result.graph.p95Ms))
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})