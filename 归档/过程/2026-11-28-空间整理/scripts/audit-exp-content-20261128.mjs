#!/usr/bin/env node
/** 内容审计（只读）：按 0.46 记录规则给每行分类。 */
import fs from 'node:fs'
import { readStore } from '../kernel/store.js'

const DATA = process.env.EXP_DATA_DIR || 'C:/Users/yh/WorkDeepSeek/.exp'
const store = readStore(DATA)
const rows = store.experiences || []

const keys = new Set()
for (const r of rows) for (const k of Object.keys(r)) keys.add(k)

const BT = String.fromCharCode(96)
const PATHLIKE = /[A-Za-z]:[\\/]|kernel\/|tools\/|\.exp|node_modules|\.mjs\b|\.json\b|\.md\b/
const CMDLIKE = /\b(npm|pnpm|yarn|node|git|python|pip|curl|dsh|bash|powershell|pwsh|uvx)\b/
const ERRLIKE = /报错|错误|失败|Error|EXIT=|exit code|0x[0-9a-f]{8}|ENOENT|EACCES|EPERM|not found|拒绝访问/i
const VERLIKE = /\b\d+\.\d+(\.\d+)?\b/
const PARAMLIKE = /[=:]\s*[^\s]+/

function flags(text) {
  const hasBt = text.includes(BT)
  return {
    path: PATHLIKE.test(text), cmd: CMDLIKE.test(text) || hasBt, err: ERRLIKE.test(text),
    ver: VERLIKE.test(text), param: PARAMLIKE.test(text), len: text.length,
  }
}
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/gu, '').slice(0, 200)

const out = []
for (const r of rows) {
  const intent = String(r.intent || '')
  const action = String(r.action || '')
  const note = String(r.note || '')
  const text = intent + ' ' + action + ' ' + note
  const f = flags(text)
  const envSpecific = f.path || f.cmd || f.err || f.ver || f.param
  out.push({
    id: r.id, family: r.family, kind: r.kind, outcome: r.outcome, hits: r.hits,
    intent, action, note, ctx: r.context, f, envSpecific,
    dupKey: norm(action) + '|' + norm(intent),
    emptyish: !action.trim() || action.trim().length <= 2,
  })
}

const byDup = new Map()
for (const it of out) {
  const list = byDup.get(it.dupKey) || []
  list.push(it); byDup.set(it.dupKey, list)
}
const dups = [...byDup.entries()].filter(([, l]) => l.length > 1)

const buckets = {
  emptyish: out.filter((x) => x.emptyish),
  notEnv: out.filter((x) => !x.emptyish && !x.envSpecific),
  env: out.filter((x) => !x.emptyish && x.envSpecific),
  actionKind: out.filter((x) => x.kind === 'action'),
  taskKind: out.filter((x) => x.kind === 'task'),
  noNote: out.filter((x) => !x.note.trim()),
}

const sample = (list, n = 12) => list.slice(0, n).map((x) => ({ id: x.id, fam: x.family, kind: x.kind, hits: x.hits, intent: x.intent.slice(0, 40), action: x.action.slice(0, 90), note: x.note.slice(0, 40), f: Object.fromEntries(Object.entries(x.f).filter(([k, v]) => k !== 'len' && v)) }))

const report = {
  data: DATA, rows: rows.length, keys: [...keys],
  counts: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, v.length])),
  dupGroups: dups.length, dupRows: dups.reduce((a, [, l]) => a + l.length, 0),
  samples: {
    emptyish: sample(buckets.emptyish),
    notEnv: sample(buckets.notEnv, 15),
    env: sample(buckets.env, 8),
    dups: dups.slice(0, 8).map(([, l]) => l.map((x) => ({ id: x.id, fam: x.family, hits: x.hits, action: x.action.slice(0, 70) }))),
  },
}
fs.mkdirSync('_tmp', { recursive: true })
fs.writeFileSync('_tmp/exp-content-audit-20261128.json', JSON.stringify({ report, all: out }, null, 1))
console.log(JSON.stringify(report, null, 1))