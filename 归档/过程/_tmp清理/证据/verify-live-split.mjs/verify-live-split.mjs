import fs from "node:fs"
const K = "file:///C:/Users/yh/WorkDeepSeek/%E6%8F%92%E4%BB%B6/dsh-Engram-dev/kernel/"
const { readStore, rankExperiences } = await import(K + "store.js")
const dir = "C:/Users/yh/WorkDeepSeek/.exp"
const s = readStore(dir)
const m = JSON.parse(fs.readFileSync(dir + "/manifest.json", "utf8"))
const fams = new Map()
let obj = 0
for (const r of s.experiences) {
  fams.set(r.actionFamily || r.family || "(none)", (fams.get(r.actionFamily || r.family || "(none)") || 0) + 1)
  if (Array.isArray(r.context) && r.context.some((t) => ["代码","DSH插件","PPT","Word","课件","Agent","智能体平台","脚本","网页应用","任务卡","版式","插页","Excel","WPS","DSH"].includes(String(t)))) obj += 1
}
const out = rankExperiences(s, "git push 推送发布", 5, { routing: "off" })
const ev = out.candidates.flatMap((c) => c.evidence || [])
console.log(JSON.stringify({ rows: s.experiences.length, negatives: s.experiences.filter((r)=>r.kind==="action-negative").length, layout: m.layout, schema: m.schema, types: s.types.map(t=>t.name), familyDirs: fs.readdirSync(dir + "/library"), families: [...fams.entries()].sort((a,b)=>b[1]-a[1]), objectRows: obj, recall: ev.slice(0,6).map(e=>({intent: e.intent, G: e.G, family: e.family, negative: e.outcome === "failed"})) }, null, 2))
