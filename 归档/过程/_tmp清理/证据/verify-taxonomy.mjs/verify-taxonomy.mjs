import fs from 'node:fs'
const root='C:\\Users\\yh\\WorkDeepSeek\\.exp'
const m=JSON.parse(fs.readFileSync(root+'\\manifest.json','utf8'))
console.log(m.types.map(t=>`${t.name}:${t.id}`).join(' | '))
for(const id of ['ty_1448e81c','ty_22336e6b','ty_57bd58e6','ty_1a1f6dff','ty_163aec91']){
  let sample=null
  for(const f of fs.readdirSync(root+'\\buckets').filter(x=>x.startsWith(id+'.'))){
    const rows=fs.readFileSync(root+'\\buckets\\'+f,'utf8').split('\n').filter(Boolean).map(JSON.parse)
    if(rows.length){sample=rows[0];break}
  }
  console.log(id, sample && sample.context, sample && sample.intent.slice(0,30))
}
