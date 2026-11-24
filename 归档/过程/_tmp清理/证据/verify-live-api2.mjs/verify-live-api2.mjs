import fs from "node:fs"
const K = "file:///C:/Users/yh/WorkDeepSeek/%E6%8F%92%E4%BB%B6/dsh-Engram-dev/"
const { readStore, rankExperiences } = await import(K + "kernel/store.js")
const { buildState, buildExperiences } = await import(K + "ui/shell.js")
const { tagTree, representativesOf } = await import(K + "kernel/family-tools.js")
const dir = "C:/Users/yh/WorkDeepSeek/.exp"
const store = readStore(dir)
const manifest = JSON.parse(fs.readFileSync(dir + "/manifest.json", "utf8"))
const source = { id: "live", read: () => ({ store, manifest, storage: null }), recall: (o) => rankExperiences(store, o.intent, o.limit, o) }
const state = buildState(source)
const exps = buildExperiences(source, new URLSearchParams({ limit: "5" }))
const tree = tagTree(store.experiences)
const reps = representativesOf(store)
const rec = rankExperiences(store, "git push 推送发布", 5, { routing: "off" })
const ev = rec.candidates.flatMap((c) => c.evidence || [])
console.log(JSON.stringify({
  rows: store.experiences.length,
  totals: state.totals,
  storageLayout: state.storage && state.storage.layout,
  listTotal: exps.total,
  listFirst: exps.rows[0] && { intent: exps.rows[0].intent, family: exps.rows[0].family, kind: exps.rows[0].kind },
  tagFacets: Object.keys(tree.facets),
  families: reps.size,
  recall: ev.slice(0, 6).map((e) => ({ id: e.id, family: e.family, G: e.G, ctx: e.context })),
}, null, 2))
