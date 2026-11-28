import fs from 'node:fs'
import { readStore } from '../kernel/store.js'
const rows = readStore(process.env.EXP_DATA_DIR || 'C:/Users/yh/WorkDeepSeek/.exp').experiences || []
const cnt = (f) => { const m = new Map(); for (const r of rows) { const k = f(r); m.set(k, (m.get(k)||0)+1) } return [...m.entries()].sort((a,b)=>b[1]-a[1]) }
const lenBucket = (n) => n<10?'<10':n<20?'10-19':n<40?'20-39':n<80?'40-79':n<160?'80-159':'160+'
const prefixes = cnt((r) => { const m = String(r.intent||'').match(/^([^\s：:]{1,6})[：:]/); return m ? m[1] : '(无前缀)' })
const out = {
  prefixes: prefixes.slice(0, 20),
  sampleTask: rows.filter((r) => r.kind === 'task').slice(0,8).map((r) => ({ id:r.id, fam:r.family, intent:String(r.intent||'').slice(0,90), action:String(r.action||'').slice(0,110), note:String(r.note||'').slice(0,70), steps:Array.isArray(r.steps)?r.steps.length:r.steps })),
  shortest: rows.slice().sort((a,b)=>String(a.action||'').length-String(b.action||'').length).slice(0,14).map((r)=>({ id:r.id, fam:r.family, intent:String(r.intent||'').slice(0,45), action:String(r.action||'').slice(0,55) })),
  unknownRows: rows.filter((r)=>r.outcome==='unknown').slice(0,8).map((r)=>({ id:r.id, fam:r.family, action:String(r.action||'').slice(0,70) })),
}
fs.writeFileSync('_tmp/audit2-exp-content-20261128.json', JSON.stringify(out, null, 1))
console.log('written')