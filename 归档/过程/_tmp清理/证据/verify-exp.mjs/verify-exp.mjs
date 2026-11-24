import { pathToFileURL } from 'node:url'
const KERNEL = 'C:/Users/yh/WorkDeepSeek/插件/dsh-Engram-dev/kernel/store.js'
const { readStore, readManifest, visibleExperiences } = await import(pathToFileURL(KERNEL).href)
const dir = 'C:/Users/yh/WorkDeepSeek/.exp'
const store = readStore(dir)
const visible = visibleExperiences(store)
const noType = visible.filter(r => r.typeId === 'ty_other')
const noCtx = visible.filter(r => !Array.isArray(r.context) || r.context.length === 0)
console.log(JSON.stringify({ total: store.experiences.length, visible: visible.length, noType: noType.length, noCtx: noCtx.length }))
const m = readManifest(dir)
console.log('manifest', m === null ? 'none' : JSON.stringify({ experiences: m.experiences, stats: m.stats }))
