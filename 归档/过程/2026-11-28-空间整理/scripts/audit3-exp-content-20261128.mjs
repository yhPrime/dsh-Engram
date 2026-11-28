import { readStore } from '../kernel/store.js'
const rows = readStore(process.env.EXP_DATA_DIR || 'C:/Users/yh/WorkDeepSeek/.exp').experiences || []
const PREFIX = /^(其它动作失败|其它动作|同行方法|校验失败|校验|验收失败|验收|执行失败|执行|整理失败|整理|分析失败|分析|提交|推送|注册|编写|沉淀|配置|恢复|修复)?\s*[：:]\s*/
const allPrefixes = new Map()
for (const r of rows) { const m = String(r.intent || '').match(/^([^\s：:]{1,8})[：:]/); if (m) allPrefixes.set(m[1], (allPrefixes.get(m[1]) || 0) + 1) }
const strip = (s) => String(s || '').replace(PREFIX, '')
const hasPrefix = (r) => { const s = String(r.intent || ''); return strip(s) !== s && strip(s).trim().length > 0 }
const DETAIL = /[A-Za-z0-9]|报错|错误码|路径|目录|退出码/
const slogan = (r) => {
  const a = String(r.action || '').trim()
  if (a.length > 18) return false
  const text = String(r.intent || '') + ' ' + a + ' ' + String(r.note || '')
  if (/[A-Za-z]/.test(text)) return false
  if (/\d/.test(text)) return false
  if (/报错|错误码|退出码|路径|目录|文件|命令/.test(text)) return false
  return true
}
const unbalanced = (s) => { const pairs = { '「': '」', '（': '）', '(': ')', '“': '”', '《': '》' }; for (const [o, c] of Object.entries(pairs)) { let n = 0; for (const ch of s) { if (ch === o) n++; else if (ch === c) n-- } if (n !== 0) return true } return false }
const pre = rows.filter(hasPrefix)
const slog = rows.filter(slogan)
const trunc = rows.filter((r) => unbalanced(String(r.action || '')) || unbalanced(String(r.intent || '')))
const slogIds = new Set(slog.map((r) => r.id))
console.log(JSON.stringify({
  total: rows.length, withPrefix: pre.length, slogan: slog.length, truncated: trunc.length, overlap: pre.filter((r) => slogIds.has(r.id)).length,
  prefixHistogram: [...allPrefixes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40),
  sloganRows: slog.map((r) => ({ id: r.id, fam: r.family, kind: r.kind, intent: String(r.intent||'').slice(0,40), action: String(r.action||'').slice(0,40) })),
  truncRows: trunc.map((r) => ({ id: r.id, fam: r.family, action: String(r.action||'').slice(0,80) })).slice(0, 15),
  prefixSample: pre.slice(0, 12).map((r) => ({ id: r.id, before: String(r.intent||'').slice(0,26), after: strip(r.intent).slice(0,40) })),
}, null, 1))