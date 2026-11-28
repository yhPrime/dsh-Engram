#!/usr/bin/env node
/**
 * 2026-11-28 经验库整理（按 0.46 规则）：
 * 1) 删掉 context 上的 7 个泛词标签（既非方向也非主题；「失败」与 outcome 重复）
 * 2) 族名合规：裸泛词「校验」→ 具体族；空族 → 未分族
 * 3) 同义族归一（6 组），族注册表记 retired 旧名防复活
 * 不动 hits / G / outcome / note / ts，不改行数；写盘后读回校验。
 */
import fs from 'node:fs'
import path from 'node:path'

import { readStore, writeStore } from '../kernel/store.js'
import { isGenericFamilyName, FAMILY_INVISIBLE_RE, FAMILY_NAME_MAX_CHARS, normalizeFamilyName } from '../kernel/family-name.js'
import { readFamilyRegistry, writeFamilyRegistry, mergeFamilyEntries } from '../kernel/family-registry.js'

export const DATA_DEFAULT = 'C:/Users/yh/WorkDeepSeek/.exp'
export const UNFILED = '未分族'

export const GENERIC_TAGS = Object.freeze(['其它动作', '失败', '执行', '整理', '分析', '部署', '配置'])

/** 目标族 → 并入的来源族（同义归一）。 */
export const MERGES = Object.freeze({
  核对结果: ['对比结果', '统计结果'],
  生成产物: ['新建产物'],
  整理目录: ['分类整理'],
  安装插件: ['安装注册'],
  改文档: ['编写文档'],
  修改配置: ['改 provider'],
})

/** 裸泛词族 → 具体族（按该行 action 判得出的唯一去向）。 */
export const FAMILY_FIX = Object.freeze({ 校验: '定位问题' })

const BACKUP_ROOT = '备份'
const BACKUP_PREFIX = 'exp-before-tidy-'

function backupTargetOf(dataDir, now = new Date()) {
  const day = now.toISOString().slice(0, 10)
  const stamp = now.toISOString().replace(/[:.]/gu, '-')
  const root = path.join(path.dirname(dataDir), BACKUP_ROOT, day)
  fs.mkdirSync(root, { recursive: true })
  let target = path.join(root, BACKUP_PREFIX + stamp)
  let n = 1
  while (fs.existsSync(target)) { n += 1; target = path.join(root, BACKUP_PREFIX + stamp + '-' + n) }
  return target
}

export function planTidy(rows = []) {
  const nextRows = []
  const familyChanges = []
  const tagsRemoved = {}
  let tagInstancesBefore = 0
  let tagInstancesAfter = 0
  let rowsWithTagChange = 0
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) continue
    const next = { ...row }
    const ctx = Array.isArray(row.context) ? row.context : null
    if (ctx !== null) {
      tagInstancesBefore += ctx.length
      const kept = []
      let removed = 0
      let changed = false
      for (const raw of ctx) {
        const tag = String(raw === undefined || raw === null ? '' : raw).trim()
        if (GENERIC_TAGS.includes(tag)) {
          tagsRemoved[tag] = (tagsRemoved[tag] || 0) + 1
          removed += 1
          continue
        }
        if (tag !== '' && kept.includes(tag)) { changed = true; continue }
        if (tag !== '' ) kept.push(tag)
        else changed = true
      }
      tagInstancesAfter += kept.length
      if (removed > 0 || changed) { next.context = kept; rowsWithTagChange += 1 }
    }
    const before = normalizeFamilyName(row.family === undefined || row.family === null ? '' : row.family)
    let after = before
    if (before === '') after = UNFILED
    else if (isGenericFamilyName(before)) after = FAMILY_FIX[before] || UNFILED
    else {
      const hit = Object.keys(MERGES).find((target) => MERGES[target].includes(before))
      if (hit !== undefined) after = hit
    }
    if (after !== before) {
      next.family = after
      next.actionFamily = after
      familyChanges.push({ id: row.id, from: row.family, to: after })
    }
    nextRows.push(next)
  }
  return { nextRows, familyChanges, tagsRemoved, tagInstancesBefore, tagInstancesAfter, rowsWithTagChange }
}

export function legalProblems(rows = []) {
  const problems = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = normalizeFamilyName(row.family === undefined || row.family === null ? '' : row.family)
    if (name === '') { problems.push(row.id + ' 族名为空'); continue }
    if (name === UNFILED) continue
    if (isGenericFamilyName(name)) problems.push(row.id + ' 裸泛词族：' + name)
    if ([...name].length > FAMILY_NAME_MAX_CHARS) problems.push(row.id + ' 族名超长：' + name)
    if (FAMILY_INVISIBLE_RE.test(String(row.family))) problems.push(row.id + ' 族名含不可见字符：' + name)
  }
  return problems
}

export function familyCounts(rows) {
  const map = new Map()
  for (const row of rows) map.set(row.family, (map.get(row.family) || 0) + 1)
  return [...map.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
}

export function runTidy(options = {}) {
  const dataDir = String(options.dataDir || DATA_DEFAULT).trim()
  const apply = options.apply === true
  if (!fs.existsSync(path.join(dataDir, 'manifest.json'))) return { ok: false, code: 2, error: '不是经验库目录：' + dataDir }

  const store = readStore(dataDir)
  const rows = Array.isArray(store.experiences) ? store.experiences : []
  const plan = planTidy(rows)
  const famBefore = familyCounts(rows)
  const summary = {
    dataDir,
    dryRun: !apply,
    rowsBefore: rows.length,
    rowsAfter: plan.nextRows.length,
    tagInstancesBefore: plan.tagInstancesBefore,
    tagInstancesAfter: plan.tagInstancesAfter,
    rowsWithTagChange: plan.rowsWithTagChange,
    tagsRemoved: plan.tagsRemoved,
    familyChanges: plan.familyChanges,
    familiesBefore: famBefore.length,
    familiesAfter: familyCounts(plan.nextRows).length,
    unfiledAfter: plan.nextRows.filter((row) => row.family === UNFILED).length,
    problemsBefore: legalProblems(rows),
    problemsAfter: legalProblems(plan.nextRows),
  }
  if (!apply) return { ok: true, code: 0, applied: false, summary }

  const unchanged = plan.familyChanges.length === 0 && plan.rowsWithTagChange === 0
  if (unchanged) return { ok: true, code: 0, applied: false, unchanged: true, summary }

  let backupDir = ''
  try {
    backupDir = backupTargetOf(dataDir)
    fs.cpSync(dataDir, backupDir, { recursive: true })
  } catch (error) {
    return { ok: false, code: 1, applied: false, summary, error: '备份失败：' + (error && error.message ? error.message : String(error)) }
  }

  store.experiences = plan.nextRows
  writeStore(dataDir, store, { layout: 'family-flat' })

  let registryBefore = []
  try { registryBefore = readFamilyRegistry(dataDir) } catch { registryBefore = [] }
  const registry = registryBefore.slice()
  const registryErrors = []
  for (const target of Object.keys(MERGES)) {
    try { mergeFamilyEntries(registry, MERGES[target], target) } catch (error) { registryErrors.push(target + ': ' + (error && error.message ? error.message : String(error))) }
  }
  let registryWritten = false
  try {
    writeFamilyRegistry(dataDir, registry)
    registryWritten = true
  } catch (error) {
    registryErrors.push('writeFamilyRegistry: ' + (error && error.message ? error.message : String(error)))
  }

  const verify = readStore(dataDir)
  const problems = []
  if (verify.experiences.length !== plan.nextRows.length) problems.push('行数不符')
  const ids = new Set(verify.experiences.map((row) => row.id))
  for (const row of plan.nextRows) if (!ids.has(row.id)) problems.push('行丢失：' + row.id)
  for (const row of verify.experiences) {
    const ctx = Array.isArray(row.context) ? row.context : []
    for (const tag of ctx) if (GENERIC_TAGS.includes(String(tag).trim())) problems.push('泛词残留：' + row.id + ' / ' + tag)
  }
  problems.push(...legalProblems(verify.experiences))
  for (const change of plan.familyChanges) {
    const row = verify.experiences.find((item) => item.id === change.id)
    if (row === undefined) { problems.push('改族行缺失：' + change.id); continue }
    if (row.family !== change.to) problems.push('改族未生效：' + change.id + ' 期望 ' + change.to + ' 实际 ' + row.family)
  }

  const verifyFamilies = familyCounts(verify.experiences)
  return {
    ok: problems.length === 0 && registryErrors.length === 0,
    code: problems.length === 0 ? 0 : 1,
    applied: true,
    unchanged: false,
    backupDir,
    summary: { ...summary, dryRun: false, familiesAfter: verifyFamilies.length, familyList: verifyFamilies.map(([name, count]) => name + ' ' + count) },
    registry: { before: registryBefore.map((entry) => entry.name), after: registry.map((entry) => entry.name), written: registryWritten, errors: registryErrors },
    problems,
  }
}
