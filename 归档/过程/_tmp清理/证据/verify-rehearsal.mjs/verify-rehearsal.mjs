import { listSkills, buildSkillTree } from '../kernel/skills.js'
const dataDir = 'C:/Users/yh/WorkDeepSeek/插件/_tmp/real-suite-rehearsal'
const rows = listSkills(dataDir)
const tree = buildSkillTree(rows)
console.log('skills', rows.length)
for (const node of tree) console.log(node.kind, node.path, 'skills=' + node.skillCount, 'children=' + node.children.length)
console.log('ai-base-tools ids', rows.filter(r => r.id.startsWith('ai-base-tools/')).length)
console.log('动画 ids', rows.filter(r => r.id.startsWith('动画/')).length)
console.log('top ids', rows.filter(r => !r.id.includes('/')).map(r => r.id).sort())
