import fs from 'node:fs'
import path from 'node:path'
const K = 'file:///C:/Users/yh/WorkDeepSeek/%E6%8F%92%E4%BB%B6/dsh-Engram-dev/kernel/'
const { readStore } = await import(K + 'store.js')
const dir = 'C:/Users/yh/WorkDeepSeek/.exp'
const s = readStore(dir); const m = JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'))
console.log('live rows=', s.experiences.length, 'layout=', m.layout, 'schema=', m.schema, 'libDirs=', fs.readdirSync(path.join(dir,'library')).length)
