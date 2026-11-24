#!/usr/bin/env node
/**
 * P0（计划书-技能变种与渐进式披露 §6 P0）记录提示词基线：只读，不写真实库。
 *
 * 产出：当前 slim/full 提示段全文与字符数、召回空结果建议、RECORD_TOOL 描述与参数说明、
 * 技能 L0→L3 字符漏斗（组计数 / 技能索引 / 正文 / 脚本资源），写到 _tmp/p0-baseline/baseline.json。
 *
 * 用法：node tools/p0-record-baseline.mjs [dataDir]
 */
import fs from 'node:fs'
import path from 'node:path'
import { renderHint } from '../kernel/store.js'
import { listSkills, readSkill } from '../kernel/skills.js'
import { RECORD_TOOL } from '../kernel/tool-schemas.js'

const dataDir = process.argv[2] || 'C:/Users/yh/WorkDeepSeek/.exp'
const outDir = path.join(process.cwd(), '_tmp', 'p0-baseline')
fs.mkdirSync(outDir, { recursive: true })

const chars = (text) => Array.from(String(text || '')).length
const slim = renderHint({ dataDir })
const full = renderHint({ dataDir, hintMode: 'full' })

// 召回空结果建议：直接从源码取当前文案（避免手工抄写漂移）。
const storeSrc = fs.readFileSync(path.join(process.cwd(), 'kernel', 'store.js'), 'utf8')
const emptyRecall = (storeSrc.match(/没有相似度[^`]*`/) || ['(未找到)'])[0].replace(/`$/, '')

const recordDesc = RECORD_TOOL.description
const recordParams = Object.entries(RECORD_TOOL.parameters || RECORD_TOOL.params || {}).map(([k, v]) => ({ name: k, description: v && v.description, required: Boolean(v && v.required) }))

const skills = listSkills(dataDir, { onlyLocal: true })
let l1 = 0, l2 = 0, l3Bytes = 0, l3Files = 0
const rows = []
for (const skill of skills) {
  const body = String(skill.body || '')
  const nameLine = chars(skill.name) + chars(skill.description)
  l1 += nameLine
  l2 += chars(body)
  const pkg = (skill.meta && skill.meta.package) || null
  if (pkg) { l3Bytes += Number(pkg.bytes) || 0; l3Files += Number(pkg.files) || 0 }
  rows.push({ slug: skill.slug || skill.id, path: skill.path, name: skill.name, l1: nameLine, l2: chars(body), l3Bytes: pkg ? Number(pkg.bytes) || 0 : 0 })
}
// L0：组名 + 组内技能数（按技能树的顶层路径段归类；顶层就是单个技能时算「未分组」）。
const groups = {}
for (const skill of skills) {
  const root = String(skill.path || '').includes('/') ? String(skill.path).split('/')[0] : '未分组'
  groups[root] = (groups[root] || 0) + 1
}
const l0 = chars(Object.entries(groups).map(([g, n]) => `${g} ${n}`).join(' / '))

const result = {
  generatedAt: new Date().toISOString(),
  dataDir,
  hint: {
    slim: { chars: chars(slim), text: slim },
    full: { chars: chars(full), text: full },
    maxCharacters: 900,
  },
  emptyRecallSuggestion: { chars: chars(emptyRecall), text: emptyRecall },
  recordTool: { chars: chars(recordDesc), description: recordDesc, params: recordParams, paramsChars: chars(JSON.stringify(recordParams)) },
  funnel: { skills: skills.length, groups, L0: l0, L1: l1, L2: l2, L3: { files: l3Files, bytes: l3Bytes, note: '脚本资源按 package.bytes 计（字节，不是字符）' }, totalCharsExcludingL3: l0 + l1 + l2 },
  rows,
}
fs.writeFileSync(path.join(outDir, 'baseline.json'), JSON.stringify(result, null, 2), 'utf8')
console.log('slim chars:', result.hint.slim.chars)
console.log('full chars:', result.hint.full.chars)
console.log('empty-recall chars:', result.emptyRecallSuggestion.chars)
console.log('RECORD_TOOL desc chars:', result.recordTool.chars, '| params:', recordParams.length)
console.log('funnel L0/L1/L2:', l0, l1, l2, '| L3 bytes:', l3Bytes, '| L3 files:', l3Files)
console.log('written:', path.join(outDir, 'baseline.json'))
