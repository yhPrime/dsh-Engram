import fs from 'node:fs';
import path from 'node:path';
const archive=process.argv[2];
const mode=process.argv[3]||'list';
const fd=fs.openSync(archive,'r');
const pre=Buffer.alloc(16); fs.readSync(fd,pre,0,16,0);
const headerSize=pre.readUInt32LE(4); const jsonLen=pre.readUInt32LE(12); const buf=Buffer.alloc(headerSize); fs.readSync(fd,buf,0,headerSize,8);
const jsonStart=8; const tree=JSON.parse(buf.toString('utf8',jsonStart,jsonStart+jsonLen)); const base=8+headerSize;
const files=[]; (function walk(node,prefix){for(const [name,child] of Object.entries(node.files||{})){const p=prefix?prefix+'/'+name:name;if(child.files)walk(child,p);else files.push({p,size:child.size,offset:Number(child.offset),unpacked:!!child.unpacked});}})(tree,'');
if(mode==='list'){const re=new RegExp(process.argv[4]||'.','i');for(const f of files.filter(f=>re.test(f.p)).slice(0,200))console.log(f.size+' '+f.p);}
else if(mode==='dump'){const re=new RegExp(process.argv[4]); const f=files.find(f=>re.test(f.p)); if(!f)throw Error('not found'); if(f.unpacked){console.log(fs.readFileSync(archive+'.unpacked/'+f.p,'utf8'));}else{const b=Buffer.alloc(f.size);fs.readSync(fd,b,0,f.size,base+f.offset);console.log(b.toString('utf8'));}}
else if(mode==='grep'){const re=new RegExp(process.argv[4]);const ctxN=Number(process.argv[5]||3);const preRe=new RegExp(process.argv[6]||'.','i');for(const f of files.filter(f=>preRe.test(f.p)&&!f.unpacked&&/\.(m?js|json|ts)$/.test(f.p))){const b=Buffer.alloc(f.size);fs.readSync(fd,b,0,f.size,base+f.offset);const lines=b.toString('utf8').split(/\r?\n/);const hit=[];for(let i=0;i<lines.length;i++)if(re.test(lines[i]))hit.push(i);if(hit.length){console.log('### '+f.p);for(const i of hit.slice(0,12)){for(let j=Math.max(0,i-ctxN);j<=Math.min(lines.length-1,i+ctxN);j++)console.log((j+1)+': '+lines[j].slice(0,800));}}}}
fs.closeSync(fd);