#!/usr/bin/env node
/**
 * 自有技能迁移执行器（默认只读预演；只有显式 --apply 才写入官方技能目录 ~/.dsh/skills）。
 * 迁移策略：重复不迁；中文/非法名先改英文 kebab-case；仅新增，不覆盖已存在目录；旧 .exp/skills 源目录不动。
 * 用法：node tools/skills-migrate.mjs [--apply] [--data-dir <engram数据根>]
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { previewMigration } from './skills-migrate-preview.mjs'

function argValue(argv, name) { const i = argv.indexOf(name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : '' }

export function officialSkillsRoot(env = process.env) { return path.join(env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'skills') }

function rewriteFrontmatterName(document, slug) {
  const text = String(document || '')
  const m = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)
  if (!m) return text
  const block = m[1]
  const nextBlock = /^name:.*$/mu.test(block) ? block.replace(/^name:.*$/mu, `name: ${slug}`) : `name: ${slug}\n${block}`
  return text.slice(0, m.index) + '---\n' + nextBlock + '\n---' + text.slice(m.index + m[0].length)
}

export function applyMigration(report, options = {}) {
  const root = options.targetRoot || officialSkillsRoot()
  const applied = []
  const skipped = []
  for (const row of report.rows) {
    if (row.duplicate || !row.targetSlug) { skipped.push({ id: row.id, reason: row.duplicate ? 'duplicate' : 'missing-target-name' }); continue }
    const sourceDir = row.path
    const targetDir = path.join(root, row.targetSlug)
    if (fs.existsSync(targetDir)) { skipped.push({ id: row.id, reason: 'target-exists', targetDir }); continue }
    const skillFile = path.join(sourceDir, 'SKILL.md')
    if (!fs.existsSync(skillFile)) { skipped.push({ id: row.id, reason: 'source-missing' }); continue }
    fs.mkdirSync(root, { recursive: true })
    const staging = targetDir + '.migrating-' + process.pid
    fs.rmSync(staging, { recursive: true, force: true })
    fs.cpSync(sourceDir, staging, { recursive: true, errorOnExist: true, force: false })
    const doc = fs.readFileSync(path.join(staging, 'SKILL.md'), 'utf8')
    fs.writeFileSync(path.join(staging, 'SKILL.md'), rewriteFrontmatterName(doc, row.targetSlug), 'utf8')
    fs.renameSync(staging, targetDir)
    applied.push({ id: row.id, targetSlug: row.targetSlug, targetDir })
  }
  return { targetRoot: root, applied, skipped }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2)
  const dataDir = argValue(argv, '--data-dir') || undefined
  const report = await previewMigration(dataDir)
  if (!argv.includes('--apply')) {
    console.log('只读预演（未写入）。加 --apply 才会复制到 ' + officialSkillsRoot())
    console.log(JSON.stringify(report.counts))
  } else {
    const result = applyMigration(report)
    console.log('已迁移：' + result.applied.length + '；跳过：' + result.skipped.length + '；目标根：' + result.targetRoot)
    for (const row of result.applied) console.log('  + ' + row.id + ' -> ' + row.targetDir)
  }
}
