#!/usr/bin/env node
/**
 * 0.34 迁移：把宽族按 action 重拆成具体族；只删除“完全无动作信息”的行。
 *
 * 用法：
 *   node tools/refine-families.mjs --data-dir <dir> [--dry-run]
 *   node tools/refine-families.mjs --data-dir <dir> --apply
 *
 * 约定（计划书 §3，2026-11-19）：
 * - 先 dry-run 统计：改族 N 条、删除 M 条、剩余族列表；不写盘、不建备份。
 * - --apply 前整库备份（备份目录在数据目录同级 `备份/<日期>/`）；先把结果算成新行再写，
 *   写后用 readStore 读回校验（行数、删除的 id 已不在、无宽族残留）。
 * - 只删「完全无动作信息」的行（空/纯标点空白）；有文字但规则认不出的落「未分族」，不删。
 * - 幂等：没有需要改族/删除的行时，apply 也不写盘、不建备份，回执 `applied:false`。
 *
 * 导出 planRefinement / summarizePlan / runRefinement / main 供测试直接调用（不靠 spawn）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { readStore, writeStore } from '../kernel/store.js'
import { hasNoActionInfo, specificFamilyOf } from '../kernel/family-name.js'

export const USAGE = '用法：node tools/refine-families.mjs --data-dir <dir> [--dry-run|--apply]'

/** 旧宽族名：迁移后不允许残留在任何行上。 */
export const WIDE_FAMILIES = Object.freeze(['执行', '其它动作'])

/** 无动作信息的行不参与族，落这个键（与 shard-store 的 UNFILED_FAMILY 同值）。 */
export const UNFILED_FAMILY = '未分族'

export const BACKUP_ROOT = '备份'
export const BACKUP_PREFIX = 'exp-before-refine-'

/** 解析 CLI 参数（只认 --data-dir / --apply / --dry-run；其它参数忽略，与旧行为一致）。 */
export function parseArgs(argv = process.argv.slice(2)) {
  const list = Array.isArray(argv) ? argv : []
  const index = list.indexOf('--data-dir')
  return {
    dataDir: index >= 0 ? String(list[index + 1] || '').trim() : '',
    apply: list.includes('--apply'),
  }
}

/**
 * 纯函数：算出迁移后的行与清单，不写盘、不改入参行。
 *
 * @param {object[]} rows 存量经验行
 * @returns {{nextRows: object[], reassigned: string[], deleted: string[]}}
 */
export function planRefinement(rows = []) {
  const reassigned = []
  const deleted = []
  const nextRows = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) continue
    const family = specificFamilyOf(row.action)
    if (family !== '') {
      if (row.family !== family) reassigned.push(row.id)
      nextRows.push({ ...row, family, actionFamily: family })
      continue
    }
    // 规则认不出：只有「完全无动作信息」才允许删；有文字的一律保留待模型归类。
    if (hasNoActionInfo(row.action)) {
      deleted.push(row.id)
      continue
    }
    if (row.family !== UNFILED_FAMILY) reassigned.push(row.id)
    nextRows.push({ ...row, family: UNFILED_FAMILY, actionFamily: UNFILED_FAMILY })
  }
  return { nextRows, reassigned, deleted }
}

/** 纯函数：把计划压成回执统计（含计划书要求的「剩余族列表」）。 */
export function summarizePlan(rowsBefore, plan, dryRun) {
  const familyList = [...new Set(plan.nextRows.map((row) => row.family))].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
  return {
    rowsBefore,
    rowsAfter: plan.nextRows.length,
    reassigned: plan.reassigned.length,
    deleted: plan.deleted.length,
    unfiled: plan.nextRows.filter((row) => row.family === UNFILED_FAMILY).length,
    families: familyList.length,
    familyList,
    dryRun,
  }
}

/** 备份目标：数据目录同级的 `备份/<日期>/exp-before-refine-<时间戳>`；撞名时加序号，绝不合并进旧备份。 */
function backupTargetOf(dataDir, now = new Date()) {
  const day = now.toISOString().slice(0, 10)
  const stamp = now.toISOString().replace(/[:.]/gu, '-')
  const root = path.join(path.dirname(dataDir), BACKUP_ROOT, day)
  fs.mkdirSync(root, { recursive: true })
  let target = path.join(root, `${BACKUP_PREFIX}${stamp}`)
  let suffix = 1
  while (fs.existsSync(target)) {
    suffix += 1
    target = path.join(root, `${BACKUP_PREFIX}${stamp}-${suffix}`)
  }
  return target
}

/** 写盘后读回：行数、删除的 id、宽族残留、族键一致性。返回问题列表（空=通过）。 */
export function verifyRefinement(dataDir, plan) {
  const verify = readStore(dataDir)
  const problems = []
  if (verify.experiences.length !== plan.nextRows.length) {
    problems.push(`行数不符：期望 ${plan.nextRows.length}，实际 ${verify.experiences.length}`)
  }
  const ids = new Set(verify.experiences.map((row) => row.id))
  for (const id of plan.deleted) {
    if (ids.has(id)) problems.push(`应删除的行仍在：${id}`)
  }
  for (const row of verify.experiences) {
    if (WIDE_FAMILIES.includes(row.family)) problems.push(`仍有宽族残留：${row.id} → ${row.family}`)
    if (row.family !== row.actionFamily) problems.push(`族键不一致：${row.id}（family=${row.family} actionFamily=${row.actionFamily}）`)
  }
  return problems
}

/**
 * 执行迁移（不打印、不 exit，方便测试）。
 *
 * @param {{dataDir?: string, apply?: boolean}} [options]
 * @returns {{
 *   ok: boolean, code: number, applied: boolean, unchanged: boolean,
 *   summary?: object, backupDir?: string, deletedSample?: string[], error?: string, problems?: string[]
 * }}
 */
export function runRefinement(options = {}) {
  const dataDir = String(options.dataDir || '').trim()
  const apply = options.apply === true
  if (dataDir === '') return { ok: false, code: 2, applied: false, unchanged: false, error: USAGE }
  if (!fs.existsSync(path.join(dataDir, 'manifest.json'))) {
    return { ok: false, code: 2, applied: false, unchanged: false, error: `不是经验库目录（缺 manifest.json）：${dataDir}` }
  }

  const store = readStore(dataDir)
  const rows = Array.isArray(store.experiences) ? store.experiences : []
  const plan = planRefinement(rows)
  const summary = summarizePlan(rows.length, plan, !apply)
  const deletedSample = plan.deleted.slice(0, 10)

  if (!apply) return { ok: true, code: 0, applied: false, unchanged: false, summary, deletedSample }

  // 幂等：没有要改的就行，不写盘、不建备份。
  if (plan.reassigned.length === 0 && plan.deleted.length === 0) {
    return { ok: true, code: 0, applied: false, unchanged: true, summary: { ...summary, dryRun: false }, deletedSample }
  }

  let backupDir = ''
  try {
    backupDir = backupTargetOf(dataDir)
    fs.cpSync(dataDir, backupDir, { recursive: true })
  } catch (error) {
    return { ok: false, code: 1, applied: false, unchanged: false, summary, error: `备份失败：${error && error.message ? error.message : String(error)}` }
  }

  store.experiences = plan.nextRows
  writeStore(dataDir, store, { layout: 'family-flat' })

  const problems = verifyRefinement(dataDir, plan)
  const finalSummary = { ...summary, dryRun: false, backupDir }
  if (problems.length > 0) {
    return { ok: false, code: 1, applied: true, unchanged: false, summary: finalSummary, backupDir, problems, deletedSample }
  }
  const verify = readStore(dataDir)
  return {
    ok: true,
    code: 0,
    applied: true,
    unchanged: false,
    summary: { ...finalSummary, rowsAfter: verify.experiences.length },
    backupDir,
    deletedSample,
  }
}

/** CLI：打印回执并返回退出码（2=参数/目录错误，1=校验失败，0=正常/无变更）。 */
export function main(argv = process.argv.slice(2)) {
  const { dataDir, apply } = parseArgs(argv)
  const result = runRefinement({ dataDir, apply })

  if (!result.ok) {
    console.error(result.error)
    for (const problem of Array.isArray(result.problems) ? result.problems : []) console.error(` - ${problem}`)
    return result.code
  }

  console.log(JSON.stringify(result.summary, null, 2))
  console.log('deleted sample', result.deletedSample)
  if (!result.applied) {
    if (result.unchanged) {
      console.log('[refine-families] 无变更：不写盘、不建备份')
      return 0
    }
    console.log('[refine-families] dry-run：只统计，不写盘')
    return 0
  }
  console.log(`[refine-families] 备份：${result.backupDir}`)
  console.log('[refine-families] 迁移完成，校验通过')
  return 0
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (invokedDirectly) process.exitCode = main()
