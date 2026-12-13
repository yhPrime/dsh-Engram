/** 0.27.0 P0：分族存储布局（分类→文件夹 / 族→文件 / 经验→行）。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { readStore, writeStore } from '../store.js'
import { FAMILY_LAYOUT, familyOf, familyRelPath, readFamilyRecords, scanFamilyShards } from '../shard-store.js'
import { createTools } from '../engine.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function seedStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
    experiences: [
      { id: 'ex_push', typeId: 'ty_dev', family: '推送', intent: '推送发布', action: 'git push', context: ['DSH插件', '推送'] },
      { id: 'ex_verify', typeId: 'ty_dev', family: '校验', intent: '跑测试', action: 'npm test', context: ['DSH插件', '校验'] },
      { id: 'ex_unfiled', typeId: 'ty_dev', intent: '无族经验', action: '写文档', context: ['DSH插件'] },
      { id: 'ex_office', typeId: 'ty_office', family: '编写', intent: '改课件', action: '改 a.pptx', context: ['课件', '编写'] },
    ],
  }
}

test('分族布局：分类=文件夹、族=文件、经验=行，读写形状不变', () => {
  const dir = tempDir('engram-0270-family-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(manifest.schema, 3)
    // 分类目录 + 族文件 + 索引
    const devDir = path.join(dir, 'library', 'ty_dev')
    assert.ok(fs.existsSync(path.join(dir, familyRelPath('ty_dev', '推送'))))
    assert.ok(fs.existsSync(path.join(dir, familyRelPath('ty_dev', '校验'))))
    assert.ok(fs.existsSync(path.join(dir, familyRelPath('ty_dev', '未分族'))), '没有族键的行必须落未分族')
    assert.ok(fs.existsSync(path.join(devDir, '_type.json')))
    const index = JSON.parse(fs.readFileSync(path.join(devDir, '_index.json'), 'utf8'))
    assert.equal(index.unfiled, 1)
    assert.ok(Array.isArray(index.families) && index.families.length >= 3)
    // 读回来与写入前一致（experience 内容不变；按 id 对齐）
    const back = readStore(dir)
    assert.equal(back.experiences.length, 4)
    const byId = new Map(back.experiences.map((row) => [row.id, row]))
    for (const row of seedStore().experiences) {
      const found = byId.get(row.id)
      assert.ok(found !== undefined, `读回缺 ${row.id}`)
      assert.equal(found.family, row.family)
      assert.equal(found.intent, row.intent)
      assert.equal(found.action, row.action)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('分族布局：engram_record 局部写只重写被触及类型的族文件', () => {
  const dir = tempDir('engram-0270-family-inc-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const tools = createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
    const record = tools.find((tool) => tool.name === 'engram_record')
    const pushFile = path.join(dir, familyRelPath('ty_dev', '推送'))
    const beforePush = fs.statSync(pushFile).mtimeMs
    record.execute({ intent: '写一条新的校验经验', action: 'npm run test', context: ['DSH插件', '校验'], typeName: '开发' }, { agent: { id: 's1' } })
    assert.equal(fs.statSync(pushFile).mtimeMs, beforePush, '没被触碰的族文件不应重写')
    assert.ok(fs.statSync(path.join(dir, familyRelPath('ty_dev', '校验'))).size > 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('分族布局：engram_record 写入自动落族，并能召回', () => {
  const dir = tempDir('engram-0270-family-record-')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: FAMILY_LAYOUT })
    const tools = createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
    const record = tools.find((tool) => tool.name === 'engram_record')
    const recall = tools.find((tool) => tool.name === 'engram_recall')
    const out = record.execute({ intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], typeName: '开发' }, { agent: { id: 's1' } })
    const store = readStore(dir)
    const row = store.experiences.find((item) => item.id === out.id)
    assert.equal(row.family, '推送', '动作标签应自动成为族键')
    assert.ok(fs.existsSync(path.join(dir, familyRelPath(String(row.typeId), '推送'))))
    const hit = recall.execute({ intent: '推送发布安装', limit: 3, all: true }, { agent: { id: 's1' } })
    const ids = (hit.candidates || []).map((item) => ((item.evidence || [])[0] || {}).id)
    assert.ok(ids.includes(out.id), '刚写的经验应能被召回')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('分族布局：manifest 丢失时能从 library/ 重建（0 丢行）', () => {
  const dir = tempDir('engram-0270-family-rebuild-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    fs.rmSync(path.join(dir, 'manifest.json'))
    const back = readStore(dir)
    assert.equal(back.experiences.length, 4, 'manifest 丢了也要从族文件读回全部行')
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0), 4)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('族键规则：family 优先，空值落未分族', () => {
  assert.equal(familyOf({ family: '推送' }), '推送')
  assert.equal(familyOf({ family: '   ' }), '未分族')
  assert.equal(familyOf({}), '未分族')
  assert.equal(familyOf(null), '未分族')
})

test('分族布局：scan/readFamilyRecords 能独立枚举族文件', () => {
  const dir = tempDir('engram-0270-family-scan-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const entries = scanFamilyShards(dir)
    assert.equal(entries.length, 4, '三个开发族文件 + 一个办公族文件')
    const { records } = readFamilyRecords(dir)
    assert.equal(records.length, 4)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
