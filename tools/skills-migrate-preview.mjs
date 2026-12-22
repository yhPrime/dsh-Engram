#!/usr/bin/env node
/**
 * 自有技能迁移只读预演（W4 / 2026-12-22）。不写任何文件。
 * 读取旧 Engram 技能库 `.exp/skills`（递归 listSkills）与全机技能来源（vendor 扫描），
 * 输出：每个自有技能的合法英文目标名、是否与全机既有技能重复（重复则不迁）。
 * 用法：node tools/skills-migrate-preview.mjs [--data-dir <engram数据根>] [--json]
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listSkills } from '../kernel/skill-registry.js'
import { readSkillSource } from '../kernel/skill-source.js'

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
// 中文/含符号旧名的目标英文名（经用户确认前只用于预演；不存在自动音译）
export const RENAME_MAP = Object.freeze({
  '插件市场收录申请': 'plugin-market-listing-application',
  '定位问题-提交最后一批-feedback-后立刻用-feed-status-校验并判断周期是否已': 'diagnose-feedback-batch-feed-status',
  '跑校验-解析-feed-format-agent-输出时按行定位-local-batch-之后的': 'verify-feed-format-agent-output',
  '配置排查-surface-只取-focus-participation-动作用-kind-fla': 'diagnose-surface-focus-participation',
  'git-推送-node-脚本从-settings-git-tokenenc-解-token-用': 'git-push-node-tokenenc-token',
})

function argValue(argv, name) { const i = argv.indexOf(name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : '' }
const argv = process.argv.slice(2)
const dataDir = path.resolve(argValue(argv, '--data-dir') || (process.env.ENGRAM_DATA_DIR || path.join(process.env.USERPROFILE || '', 'WorkDeepSeek', '.exp')))

export async function previewMigration(dataDirPath = dataDir) {
  const own = listSkills(dataDirPath)
  const source = await readSkillSource({})
  const existing = new Map()
  for (const row of source.skills) {
    if (!row.loadable) continue
    for (const key of [row.slug, row.declaredName, row.name]) { const k = String(key || '').toLowerCase(); if (k !== '' && !existing.has(k)) existing.set(k, { rootKey: row.rootKey, path: row.path }) }
  }
  const rows = own.map((skill) => {
    const declared = String(skill.meta && skill.meta.name ? skill.meta.name : skill.name || '').trim()
    const fallback = RENAME_MAP[skill.id] || ''
    const target = KEBAB.test(declared) ? declared : (KEBAB.test(fallback) ? fallback : '')
    const hit = target === '' ? null : (existing.get(target.toLowerCase()) || null)
    return { id: skill.id, declaredName: declared, validName: KEBAB.test(declared), targetSlug: target, duplicate: hit !== null, duplicateOf: hit ? hit.rootKey : '', path: skill.dir || path.resolve(dataDirPath, 'skills', skill.path) }
  })
  const duplicates = rows.filter((row) => row.duplicate)
  const missingNames = rows.filter((row) => row.targetSlug === '')
  const rename = rows.filter((row) => !row.validName && row.targetSlug !== '')
  return {
    dataDir: dataDirPath,
    counts: { own: own.length, validName: rows.filter((row) => row.validName).length, renameNeeded: rename.length, duplicates: duplicates.length, missingTargetName: missingNames.length, toMigrate: rows.filter((row) => !row.duplicate && row.targetSlug !== '').length },
    rows, rename, duplicates, missingNames,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const report = await previewMigration(dataDir)
  if (argv.includes('--json')) console.log(JSON.stringify(report, null, 2))
  else {
    console.log('自有技能预演（只读）：' + JSON.stringify(report.counts))
    console.log('待改名：')
    for (const row of report.rename) console.log(`  ${row.id} -> ${row.targetSlug}`)
    console.log('重复跳过：')
    for (const row of report.duplicates) console.log(`  ${row.id} -> ${row.targetSlug}（已存在于 ${row.duplicateOf}）`)
    if (report.missingNames.length > 0) { console.log('缺少英文目标名：'); for (const row of report.missingNames) console.log('  ' + row.id) }
  }
}
