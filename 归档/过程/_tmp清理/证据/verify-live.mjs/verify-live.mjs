import fs from 'node:fs'
import path from 'node:path'
const K = 'file:///C:/Users/yh/WorkDeepSeek/%E6%8F%92%E4%BB%B6/dsh-Engram-dev/kernel/'
const { readStore } = await import(K + 'store.js')
const dir = 'C:/Users/yh/WorkDeepSeek/.exp'
const s = readStore(dir)
const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
const lib = path.join(dir, 'library')
const dirs = fs.readdirSync(lib)
console.log(JSON.stringify({ rows: s.experiences.length, types: s.types.length, layout: m.layout, schema: m.schema, buckets: m.buckets.length, libraryDirs: dirs.length, bucketsKept: fs.existsSync(path.join(dir, 'buckets')) }, null, 2))
