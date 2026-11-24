import fs from "node:fs"
const K = "file:///C:/Users/yh/WorkDeepSeek/%E6%8F%92%E4%BB%B6/dsh-Engram-dev/kernel/"
const { readStore, rankExperiences } = await import(K + "store.js")
const { derivedFamilyOf } = await import(K + "family-tools.js")
const dir = "_tmp/exp-split-test"
const s = readStore(dir)
const fams = new Map()
let neg = 0
for (const r of s.experiences) { const f = derivedFamilyOf(r); fams.set(f,(fams.get(f)||0)+1); if (r.kind === "action-negative") neg += 1 }
const m = JSON.parse(fs.readFileSync(dir + "/manifest.json", "utf8"))
console.log(JSON.stringify({ rows: s.experiences.length, negatives: neg, visible: s.experiences.filter(r=>!r.deleted_at).length, layout: m.layout, schema: m.schema, types: s.types.map(t=>t.name), familyDirs: fs.readdirSync(dir + "/library"), fams: [...fams.entries()].sort((a,b)=>b[1]-a[1]) }, null, 2))
const out = rankExperiences(s, "推送发布 git push", 5, { routing: "off" })
console.log("recall candidates", out.candidates.length, "evidence", out.candidates.flatMap(c=>c.evidence||[]).slice(0,8).map(e=>({intent:e.intent, G:e.G, family:e.family, neg: e.outcome==="failed"})))
