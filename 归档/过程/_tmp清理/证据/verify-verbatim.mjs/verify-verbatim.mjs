
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'

const head = execFileSync('git', ['show', 'HEAD:kernel/skills.js'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
const files = ['kernel/skill-paths.js', 'kernel/skill-files.js', 'kernel/skill-registry.js', 'kernel/skills.js']

function itemsOf(text) {
  const lines = text.split('\n')
  function dd(line) { let d = 0; for (const ch of line) { if (ch === '{' || ch === '(' || ch === '[') d++; else if (ch === '}' || ch === ')' || ch === ']') d-- } return d }
  const isStart = (l) => /^(export\s+)?(async\s+)?function\s|^(export\s+)?(const|let|var)\s|^import\s|^class\s/.test(l)
  const raw = []; let i = 0
  while (i < lines.length) { if (isStart(lines[i])) { let d = dd(lines[i]); let j = i; while (d > 0 && j + 1 < lines.length) { j++; d += dd(lines[j]) } raw.push([i, j]); i = j + 1 } else i++ }
  const out = []; let prev = -1
  for (const [bs, be] of raw) {
    let s = bs
    while (s - 1 > prev && /^\s*(\/\/|\/\*|\*|$)/.test(lines[s - 1])) s--
    while (s < bs && lines[s].trim() === '') s++
    out.push({ s, e: be, text: lines.slice(s, be + 1).join('\n') }); prev = be
  }
  return out
}

let ok = 0
const bad = []
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8')
  const items = itemsOf(text)
  for (const it of items) {
    if (/^import\s/m.test(it.text) && it.text.trim().startsWith('import')) continue
    if (it.text.includes("from './skill-") || it.text.includes("from './retrieval.js'") || it.text.includes("from './kernel.js'")) continue
    if (it.text.trim().startsWith('export {') && it.text.includes('sleepSync')) continue
    if (/^export \{\n  (readJsonFile|writeJsonFile)/.test(it.text)) continue
    // 跳过文件头注释块（新写的）与转出块
    if (it.text.startsWith('/**\n * 技能') || it.text.startsWith('/**\n * 0.45.0')) continue
    if (head.includes(it.text)) { ok++; continue }
    // 允许两处注释归位：writeSkill 的单行 doc、HINT 常量前的孤儿注释
    const stripped = it.text.replace('/** 写技能目录（SKILL.md + skill.json）。 */\n', '')
    if (head.includes(stripped)) { ok++; continue }
    bad.push(f + ' :: ' + it.text.split('\n').find((l) => /^(export )?(function|const|let)/.test(l)))
  }
}
console.log('VERBATIM_ITEMS_OK', ok)
console.log('VERBATIM_FAILURES', bad.length)
for (const b of bad) console.log('  ' + b)
