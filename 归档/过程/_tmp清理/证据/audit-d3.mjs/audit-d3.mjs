import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readStore, writeStore } from '../kernel/store.js'
import { bucketsPath, manifestPath } from '../kernel/shard-store.js'
const d=fs.mkdtempSync(path.join(os.tmpdir(),'audit-d3-'))
const types=[{id:'ty_0',name:'A',system:false},{id:'ty_1',name:'B',system:false}]
const rows=[]
for(let i=0;i<4;i++){const t=types[i%2];rows.push({id:`ex_${i}`,taskId:`ex_${i}`,kind:'task',intent:`任务 ${i}`,action:`做法 ${i}`,hits:1,G:0.8,GOutcome:0.8,GSource:'outcome',outcome:'success',typeId:t.id,typeName:t.name,verdict:'decided'})}
writeStore(d,{version:1,types,experiences:rows})
const manifestBefore=JSON.parse(fs.readFileSync(manifestPath(d),'utf8'))
const victim=manifestBefore.buckets.find(b=>b.count>0&&fs.existsSync(path.join(d,b.file)))
const file=path.join(d,victim.file)
const original=fs.readFileSync(file)
const manifestHashBefore=fs.readFileSync(manifestPath(d),'utf8')
fs.writeFileSync(file,'')
let msg=''
try{readStore(d)}catch(e){msg=e.message}
const manifestAfter=fs.readFileSync(manifestPath(d),'utf8')
const stillListed=JSON.parse(manifestAfter).buckets.some(b=>b.file===victim.file&&b.count===victim.count)
console.log('victim',victim.file,'declared',victim.count)
console.log('error',msg.slice(0,120))
console.log('manifest bytes unchanged', manifestHashBefore===manifestAfter)
console.log('still listed with same count', stillListed)
fs.writeFileSync(file,original)
console.log('after restore rows', readStore(d).experiences.length)
