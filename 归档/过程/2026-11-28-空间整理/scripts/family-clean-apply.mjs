import fs from 'node:fs'
import { readStore, writeStore, visibleExperiences } from '../kernel/store.js'

const d = process.argv[2] || 'C:\\Users\\yh\\WorkDeepSeek\\.exp'
const decisions = JSON.parse(fs.readFileSync('_tmp/clean-decisions.json', 'utf8'))
const byId = new Map(decisions.map(x => [x.id, x]))

const store = readStore(d)
const before = store.experiences.length
const next = []
let dropped = 0, reassigned = 0, retyped = 0
for (const row of store.experiences) {
  const dec = byId.get(row.id)
  if (!dec) { next.push(row); continue }           // 不在判定里的行（如墓碑）原样保留
  if (dec.op === 'delete') { dropped++; continue }
  const fam = dec.op === 'reassign' ? dec.to : row.family
  if (dec.op === 'reassign') reassigned++
  // 统一 family=actionFamily；分类退场：所有保留行归 ty_action（消除同族跨 typeId 的写损坏触发条件）
  const r = { ...row, family: fam, actionFamily: fam }
  if (row.typeId !== 'ty_action') { r.typeId = 'ty_action'; r.typeName = '动作经验'; retyped++ }
  next.push(r)
}
store.experiences = next
writeStore(d, store, { layout: 'family-flat' })

// 读回校验
const verify = readStore(d)
const vis = visibleExperiences(verify)
const problems = []
if (dropped !== decisions.filter(x => x.op === 'delete').length) problems.push(`删除数不符：期望 ${decisions.filter(x=>x.op==='delete').length}，实际 ${dropped}`)
if (vis.some(r => r.family === '未分族')) problems.push('仍有未分族残留')
if (vis.some(r => r.family !== r.actionFamily)) problems.push('family 与 actionFamily 不一致')
const deletedIds = new Set(decisions.filter(x => x.op === 'delete').map(x => x.id))
if (verify.experiences.some(r => deletedIds.has(r.id))) problems.push('应删的行仍在')
const famCount = {}
for (const r of vis) famCount[r.family] = (famCount[r.family] || 0) + 1
console.log('写前', before, '→ 写后可见', vis.length, '| 删除', dropped, '| 改族', reassigned, '| 归类ty_action', retyped, '| 族数', Object.keys(famCount).length)
console.log('校验:', problems.length === 0 ? '通过' : problems.join('；'))
console.log('族分布:', Object.entries(famCount).sort((a,b)=>b[1]-a[1]).map(([f,n])=>`${f}(${n})`).join('  '))
if (problems.length) process.exit(1)
