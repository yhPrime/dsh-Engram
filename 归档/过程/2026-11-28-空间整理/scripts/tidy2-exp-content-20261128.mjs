import fs from 'node:fs'
import path from 'node:path'
import { readStore, writeStore, forgetExperience } from '../kernel/store.js'

const DATA_DIR = process.env.EXP_DATA_DIR || 'C:/Users/yh/WorkDeepSeek/.exp'
const DRY = process.env.APPLY !== '1'
const BACKUP_ROOT = 'C:/Users/yh/WorkDeepSeek/备份'

const PREFIX_TOKENS = ['其它动作失败','其它动作','同行方法','四轮测试白盒轮','校验失败','校验','验收失败','验收','执行失败','执行','整理失败','整理','分析失败','分析','提交失败','提交','推送失败','推送','注册失败','注册','编写失败','编写','沉淀失败','沉淀','配置','分类','部署','恢复失败','恢复','修复失败','修复']
const PREFIX_RE = new RegExp('^(' + PREFIX_TOKENS.join('|') + ')\\s*[：:]\\s*')
const norm = (s) => String(s || '').replace(/[\\s，。；、：:（）()「」『』“”\"'！？!?,.]/g, '').toLowerCase()

const stripIntent = (row) => {
  const raw = String(row.intent || '')
  const next = raw.replace(PREFIX_RE, '')
  return next.trim() ? next : raw
}

function planContent(rows) {
  const changes = []
  const del = []
  const truncated = []
  for (const row of rows) {
    const a = String(row.action || '')
    const intentBefore = String(row.intent || '')
    const intentAfter = stripIntent(row)
    if (intentAfter !== intentBefore) changes.push({ id: row.id, family: row.family, intentBefore, intentAfter })
    const isRestatement = norm(intentAfter) === norm(a) && a.length <= 14 && !String(row.note || '').trim() && row.kind === 'action'
    if (isRestatement) del.push({ id: row.id, family: row.family, action: a })
    const unbalanced = (s) => { for (const [o, c] of Object.entries({ '「': '」', '（': '）', '(': ')', '“': '”', '《': '》' })) { let n = 0; for (const ch of s) { if (ch === o) n++; else if (ch === c) n-- } if (n !== 0) return true } return false }
    if (unbalanced(a)) truncated.push({ id: row.id, family: row.family, action: a.slice(0, 60) })
  }
  return { changes, del, truncated }
}

const store = readStore(DATA_DIR)
const rows = store.experiences
const plan = planContent(rows)
const activeCount = rows.filter((r) => !r.deleted_at).length

if (DRY) {
  console.log(JSON.stringify({
    dryRun: true, rows: rows.length, active: activeCount,
    intentRewrites: plan.changes.length, softDeletes: plan.del.length,
    truncatedLeftAsIs: plan.truncated.length,
    deleteSamples: plan.del.slice(0, 25),
    rewriteSamples: plan.changes.slice(0, 8),
  }, null, 1))
  process.exit(0)
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const day = stamp.slice(0, 10)
const backupDir = path.join(BACKUP_ROOT, day, 'exp-before-content-' + stamp)
fs.mkdirSync(backupDir, { recursive: true })
fs.cpSync(DATA_DIR, backupDir, { recursive: true })

const byId = new Map(rows.map((r) => [r.id, r]))
for (const c of plan.changes) { const row = byId.get(c.id); if (row) row.intent = c.intentAfter }
let deleted = 0
for (const d of plan.del) { if (forgetExperience(store, d.id)) deleted++ }
writeStore(DATA_DIR, store, { layout: 'family-flat' })

const back = readStore(DATA_DIR)
const leftPrefix = back.experiences.filter((r) => PREFIX_RE.test(String(r.intent || ''))).length
const tomb = back.experiences.filter((r) => r.deleted_at).length
console.log(JSON.stringify({
  applied: true, backupDir, rows: back.experiences.length, tombstoned: tomb, deletedNow: deleted,
  activeNow: back.experiences.filter((r) => !r.deleted_at).length,
  intentRewrites: plan.changes.length, residualPrefix: leftPrefix,
  verify: { sameRowCount: back.experiences.length === rows.length, prefixCleared: leftPrefix === 0 },
}, null, 1))