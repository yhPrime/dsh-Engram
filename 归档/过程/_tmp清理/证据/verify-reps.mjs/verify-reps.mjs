import fs from "node:fs"
const K = "file:///C:/Users/yh/WorkDeepSeek/%E6%8F%92%E4%BB%B6/dsh-Engram-dev/kernel/"
const { readStore, rankExperiences } = await import(K + "store.js")
const s = readStore("_tmp/exp-split-test")
const out = rankExperiences(s, "推送发布 git push", 3, { routing: "off" })
for (const c of out.candidates) {
  console.log("cand", { family: c.family, rep: c.isFamilyRepresentative, ev: (c.evidence||[]).map(e=>({id:e.id,family:e.family,intent:String(e.intent).slice(0,30)})) })
}
