import fs from 'node:fs'; import path from 'node:path';
const live='C:/Users/yh/WorkDeepSeek/.exp'; const backup='C:/Users/yh/WorkDeepSeek/.exp.bak-tags-2026-11-15T07-43-36-501Z';
function read(d){const m=JSON.parse(fs.readFileSync(path.join(d,'manifest.json'),'utf8'));const rows=[];for(const b of m.buckets){const p=path.join(d,b.file);if(fs.existsSync(p))for(const l of fs.readFileSync(p,'utf8').split('\n'))if(l.trim())rows.push(JSON.parse(l));}return{m,rows};}
const a=read(backup), b=read(live); const by=new Map(a.rows.map(r=>[r.id,r])); const strip=({context,...rest})=>rest; let missing=0, nonCtx=0, ctx=0; for(const r of b.rows){const o=by.get(r.id);if(!o){missing++;continue}if(JSON.stringify(o.context)!==JSON.stringify(r.context))ctx++;if(JSON.stringify(strip(o))!==JSON.stringify(strip(r)))nonCtx++;}
console.log(JSON.stringify({backupRows:a.rows.length,liveRows:b.rows.length,missing,contextChanged:ctx,nonContextDiff:nonCtx,manifestTypes:a.m.types.length+'/'+b.m.types.length}));
