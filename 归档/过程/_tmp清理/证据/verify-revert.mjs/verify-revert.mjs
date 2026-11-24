const K = 'file:///C:/Users/yh/WorkDeepSeek/%E6%8F%92%E4%BB%B6/dsh-Engram-dev/kernel/'
const { shadowReport } = await import(K + 'tag-rank.js')
const { readStore, visibleExperiences } = await import(K + 'store.js')
const rows = visibleExperiences(readStore('C:/Users/yh/WorkDeepSeek/.exp'))
const df = new Map()
for (const r of rows) for (const t of new Set(r.context || [])) df.set(t, (df.get(t) || 0) + 1)
console.log(JSON.stringify({ coverage: shadowReport('C:/Users/yh/WorkDeepSeek/.exp').coverage, 编写: df.get('编写'), 校验: df.get('校验'), 代码: df.get('代码'), 验收: df.get('验收') }))
