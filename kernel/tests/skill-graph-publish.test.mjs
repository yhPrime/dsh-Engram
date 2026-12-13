/** 0.56.0 技能入图：技能落盘即挂主题节点，意图召回给一张 ≤240 字技能卡（I1/I2/I3/I4）。
 * Run: node kernel/tests/skill-graph-publish.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createSkill, publishSkillToGraph } from '../skills.js'
import { openGraphStore } from '../graph/graph-store.js'
import { buildTools } from '../tools.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-skill-graph-'))
const dataDir = path.join(base, '.exp')
const store = openGraphStore({ root: path.join(dataDir, 'gam') })
const theme = store.putNode({
  granularity: 'theme',
  kind: 'type',
  title: '课件改版',
  attributes: { themeKey: 'type:PPT 改版' },
  idempotencyKey: 'type:PPT 改版',
  actor: 'test',
})
store.close()

const made = createSkill(dataDir, {
  name: '课件插页',
  typeName: 'PPT 改版',
  description: '给课件插页时先克隆相邻页再改字。',
  triggers: ['课件插页', '改版式'],
  derivedFrom: ['ex_1', 'ex_2', 'ex_3'],
  body: '## 适用场景\n\n课件需要插一页时。\n\n## 步骤\n\n1. 克隆相邻页，保持版式。\n\n## 边界\n\n不要重排页码。\n',
})

// 落盘即发布：不需要先跑迁移脚本。
const view = openGraphStore({ root: path.join(dataDir, 'gam') })
const node = view.getNode(theme.nodeId)
view.close()
assert.equal(node.attributes.procedural.length, 1, '技能应挂到主题节点')
assert.equal(node.attributes.procedural[0].slug, made.slug)

// 存量技能重发一次也幂等（同 slug 不重复）。
const again = publishSkillToGraph(dataDir, { slug: made.slug, id: made.slug, description: '给课件插页时先克隆相邻页再改字。', meta: { typeName: 'PPT 改版', triggers: ['课件插页'], derivedFrom: ['ex_1'] } })
assert.equal(again.published, 1)
const view2 = openGraphStore({ root: path.join(dataDir, 'gam') })
assert.equal(view2.getNode(theme.nodeId).attributes.procedural.length, 1, '同 slug 不重复')
view2.close()

const tools = buildTools((definition) => definition, { dataDir })
const recall = tools.find((item) => item.name === 'engram_recall')
const result = recall.execute({ intent: '课件插页怎么改版式' })
const card = result.skillCard
assert.ok(card, '意图召回应给技能卡')
assert.ok(card.chars <= 240, 'I1：卡片 ≤240 字符')
assert.ok(card.text.includes(made.slug), '卡片应带 slug')
assert.ok(card.text.includes('load:true'), '卡片应带展开入口')
assert.ok(!String(result.hint || '').includes(made.slug), 'I2：提示段不得出现技能名')
const injected = JSON.stringify(result).includes('## 适用场景')
assert.equal(injected, false, 'I3：正文段落不得自动注入（卡片只给 oneLiner）')

console.log('ok skill-graph-publish')