import { readStore } from '../kernel/store.js'
const rows = readStore(process.env.EXP_DATA_DIR || 'C:/Users/yh/WorkDeepSeek/.exp').experiences || []
const cnt = (f) => { const m = new Map(); for (const r of rows) { const k = f(r); m.set(k, (m.get(k)||0)+1) } return [...m.entries()].sort((a,b)=>b[1]-a[1]) }
const lenBucket = (n) => n<10?'<10':n<20?'10-19':n<40?'20-39':n<80?'40-79':n<160?'80-159':'160+'
const prefixes = cnt((r) => { const m = String(r.intent||'').match(/^([^\s：:]{1,6})[：:]/); return m ? m[1] : '(无前缀)' })
const out = {
  kinds: cnt((r) => r.kind || '(none)'),
  outcomes: cnt((r) => r.outcome || '(none)'),
  hits: cnt((r) => r.hits === 0 ? '0' : r.hits >= 5 ? '5+' : String(r.hits)),
  actionLen: cnt((r) => lenBucket(String(r.action||'').length)),
  intentLen: cnt((r) => lenBucket(String(r.intent||'').length)),
  prefixes: prefixes.slice(0, 15),
  deleted: rows.filter((r) => r.deleted_at).length,
  withNote: rows.filter((r) => String(r.note||'').trim()).length,
  taskRows: rows.filter((r) => r.kind === 'task').length,
  sampleTask: rows.filter((r) => r.kind === 'task').slice(0,6).map((r) => ({ id:r.id, fam:r.family, intent:String(r.intent||'').slice(0,80), action:String(r.action||'').slice(0,120), note:String(r.note||'').slice(0,80), steps:r.steps }) ),
  shortest: rows.slice().sort((a,b)=>String(a.action||'').length-String(b.action||'').length).slice(0,12).map((r)=>({ id:r.id, fam:r.family, intent:String(r.intent||'').slice(0,50), action:String(r.action||'').slice(0,60) })),
}
console.log(JSON.stringify(out, null, 1))