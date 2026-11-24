import fs from "node:fs"
const { readStore } = await import("../kernel/store.js")
const dir = "C:/Users/yh/WorkDeepSeek/.exp"
const store = readStore(dir)
const manifest = JSON.parse(fs.readFileSync(dir + "/manifest.json", "utf8"))
const lib = fs.readdirSync(dir + "/library")
console.log(JSON.stringify({
  rows: store.experiences.length,
  families: new Set(store.experiences.map((row) => String(row.family || "未分族"))).size,
  layout: manifest.layout,
  schema: manifest.schema,
  buckets: manifest.buckets.length,
  libraryFiles: lib.filter((name) => name.endsWith(".jsonl")).length,
  libraryDirs: lib.filter((name) => { try { return fs.statSync(dir + "/library/" + name).isDirectory() } catch { return false } }),
  index: fs.existsSync(dir + "/library/_index.json"),
  bucketsDir: fs.existsSync(dir + "/buckets"),
  sampleType: store.experiences[0] && { typeId: store.experiences[0].typeId, typeName: store.experiences[0].typeName },
}, null, 2))
