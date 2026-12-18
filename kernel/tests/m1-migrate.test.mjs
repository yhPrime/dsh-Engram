import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { buildLegacyGraphFixture, makeTempDataRoot } from './helpers/m1-contract-fixture.mjs'
import { openGraphStore } from '../graph/graph-store.js'
import { openWriteActor } from '../persistence/write-actor.js'
import { readStoreState } from '../persistence/paths.js'
import { openReadOnly } from '../persistence/driver.js'
import { verifyBackup, listBackups } from '../persistence/backup.js'
import { runM1Migration } from '../persistence/migrate-m1.js'
import { writeStore } from '../store.js'
import { exportM1Rollback, applyM1Rollback } from '../persistence/rollback-m1.js'
import { openReadIndex } from '../persistence/read-index.js'
import { openPageStore } from '../event/page-store.js'
import { M1_QUARANTINED_PAGE_STATUS } from '../persistence/legacy-text-adapter.js'

function sha256Buffer(value) { return crypto.createHash('sha256').update(value).digest('hex') }

function sha256File(file) { return import('node:crypto').then(({ default: crypto }) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')) }
function removeOutside(file) {
  const resolved = path.resolve(file)
  const temp = path.resolve(os.tmpdir())
  const rel = path.relative(temp, resolved)
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('refusing to remove outside os.tmpdir(): ' + resolved)
  fs.rmSync(resolved, { recursive: true, force: true })
}
function addMetadata(root) {
  const ts = '2026-12-18T12:00:00.000Z'
  const lib = {
    version: 1,
    types: [{ id: 'ty_a', name: '代码 / 插件', description: '迁移测试类型', system: false }],
    experiences: [
      { id: 'ex_migrate_task', taskId: 'ex_migrate_task', kind: 'task', typeId: 'ty_a', typeName: '代码 / 插件', family: 'fm_x', intent: '迁移经验', action: '核对索引', outcome: 'success', G: 0.8, GOutcome: 0.8, hits: 3, lastSeenAt: ts, ts, labels: ['l1', 'l2'], context: ['ctx'], artifacts: ['kernel/a.js'], volatility: 'stable' },
      { id: 'ex_migrate_step', taskId: 'ex_migrate_task', kind: 'step', stepIndex: 1, stepTotal: 2, typeId: 'ty_missing', intent: '迁移步骤', action: '执行校验', outcome: 'partial', G: 0.25, GOutcome: 0.25, hits: 1, lastSeenAt: ts },
    ],
  }
  fs.writeFileSync(path.join(root, 'exp-lib.json'), JSON.stringify(lib, null, 2), 'utf8')
  const alpha = path.join(root, 'skills', 'suite', 'alpha')
  fs.mkdirSync(alpha, { recursive: true })
  fs.writeFileSync(path.join(alpha, 'SKILL.md'), '---\nname: alpha-skill\ndescription: Alpha 迁移描述\n---\n# Alpha\nbody\n', 'utf8')
  fs.writeFileSync(path.join(alpha, 'skill.json'), JSON.stringify({ typeName: '研究', typeNames: ['研究'], triggers: ['alpha'], confidence: { uses: 4, helped: 2, hurt: 1, inferredUses: 0, lastUsedAt: ts }, revisions: 2, pendingCommit: false, volatility: 'perishable' }, null, 2), 'utf8')
  const beta = path.join(root, 'skills', 'beta')
  fs.mkdirSync(beta, { recursive: true })
  fs.writeFileSync(path.join(beta, 'SKILL.md'), '---\nname: beta-skill\ndescription: 虚拟 manifest 技能\n---\n# Beta\n', 'utf8')
  fs.writeFileSync(path.join(root, 'families.json'), JSON.stringify({ families: [{ id: 'fm_x', name: '代码族', aliases: ['fm_alias'], retired: ['旧代码族'] }] }), 'utf8')
  fs.writeFileSync(path.join(root, 'tag-registry.json'), JSON.stringify([{ name: '持久层', aliases: ['storage'] }]), 'utf8')
}

test('M1-MIGRATE-OWN-01 imports experiences/skills/aliases/pages + durable outbox; export and offline rollback preserve new GAM writes', async (t) => {
  const root = makeTempDataRoot(t, 'own-rollback')
  const fixture = buildLegacyGraphFixture(root)
  addMetadata(root)
  const oldNodesBefore = await sha256File(fixture.files.nodes), oldPointersBefore = await sha256File(fixture.files.pointers)
  const report = await runM1Migration({ dataDir: root, runId: 'ownmeta01', now: '2026-12-18T12:30:00.000Z' })
  assert.equal(report.ok, true)
  assert.equal(report.marker.backend, 'sqlite')
  assert.equal(report.experiences.rawRows, 2)
  assert.equal(report.experiences.normalizedRows, 2)
  assert.equal(report.experiences.duplicatesCollapsed, 0)
  assert.equal(report.skills.indexed, 2)
  assert.deepEqual(report.skills.virtualManifests, ['beta'])
  assert.deepEqual(report.skills.corruptManifests, [])
  assert.equal(report.aliases.rows, 6)
  assert.equal(report.aliases.skipped.length, 0)
  assert.equal(report.l0.pages, 2)
  assert.deepEqual(report.l0.ids.sort(), fixture.pages.map((id) => 'l0_page_' + id.slice(5)).sort())
  assert.equal(report.reconciliation.searchOutbox, 4)
  assert.equal(await sha256File(fixture.files.nodes), oldNodesBefore)
  assert.equal(await sha256File(fixture.files.pointers), oldPointersBefore)
  const db = openReadOnly(path.join(root, 'engram.sqlite3'))
  try {
    const exp = db.prepare('SELECT * FROM experience_index ORDER BY id').all()
    assert.deepEqual(exp.map((row) => row.id), ['ex_migrate_step', 'ex_migrate_task'])
    const task = exp[1]
    assert.equal(task.type_id, 'ty_a')
    assert.equal(task.family, 'fm_x')
    assert.equal(task.kind, 'task')
    assert.equal(task.intent, '迁移经验')
    assert.equal(task.action, '核对索引')
    assert.equal(task.outcome, 'success')
    assert.equal(task.quality_g, 0.8)
    assert.deepEqual(JSON.parse(task.labels_json), ['l1', 'l2'])
    assert.deepEqual(JSON.parse(task.context_json), ['ctx'])
    assert.deepEqual(JSON.parse(task.artifacts_json), ['kernel/a.js'])
    assert.equal(task.volatility, 'stable')
    assert.equal(task.last_seen_at, '2026-12-18T12:00:00.000Z')
    const step = exp[0]
    assert.equal(step.kind, 'step')
    assert.equal(step.task_id, 'ex_migrate_task')
    assert.equal(step.step_index, 1)
    assert.equal(step.step_total, 2)
    assert.equal(step.type_name, '未分类')
    const skills = db.prepare('SELECT * FROM skill_index ORDER BY skill_dir').all()
    assert.deepEqual(skills.map((row) => row.skill_dir), ['beta', 'suite/alpha'])
    const alpha = skills[1]
    assert.equal(alpha.skill_id, 'suite/alpha')
    assert.equal(alpha.name, 'alpha-skill')
    assert.equal(alpha.type_name, '研究')
    assert.equal(alpha.description, 'Alpha 迁移描述')
    assert.deepEqual(JSON.parse(alpha.confidence_json), { uses: 4, helped: 2, hurt: 1, inferredUses: 0, lastUsedAt: '2026-12-18T12:00:00.000Z' })
    assert.equal(JSON.parse(alpha.graph_json).typeName, '研究')
    assert.equal(JSON.parse(alpha.graph_json).confidence, undefined)
    assert.equal(alpha.pending_commit, 0)
    assert.equal(alpha.source_dir, 'skills/suite/alpha')
    const beta = skills[0]
    assert.equal(beta.name, 'beta-skill')
    assert.ok(beta.manifest_hash && beta.skill_md_hash)
    const alias = db.prepare('SELECT namespace, normalized_alias, canonical_id FROM aliases ORDER BY namespace, normalized_alias').all()
    const map = Object.fromEntries(alias.map((row) => [row.namespace + ':' + row.normalized_alias, row.canonical_id]))
    assert.equal(map['family:旧代码族'], 'fm_x')
    assert.equal(map['family:代码族'], 'fm_x')
    assert.equal(map['family:fm_alias'], 'fm_x')
    assert.equal(map['tag:持久层'], '持久层')
    assert.equal(map['tag:storage'], '持久层')
    const jobs = db.prepare('SELECT kind, status, idempotency_key FROM jobs ORDER BY idempotency_key').all()
    assert.equal(jobs.length, 4)
    assert.ok(jobs.every((row) => row.kind === 'search.index' && row.status === 'queued'))
    assert.deepEqual(jobs.map((row) => row.idempotency_key), ['search.index:experience:ex_migrate_step', 'search.index:experience:ex_migrate_task', 'search.index:skill:beta', 'search.index:skill:suite/alpha'])
    const audit = db.prepare("SELECT detail_json FROM audit_log WHERE action='migrate.import'").get()
    const detail = JSON.parse(audit.detail_json)
    assert.ok(Object.keys(detail.baselineDigests).includes('experience_index'))
    assert.ok(Object.keys(detail.baselineDigests).includes('l0_objects'))
    assert.ok(!Object.keys(detail.baselineDigests).includes('jobs'))
    assert.equal(detail.searchOutbox.queued, 4)
  } finally { db.close() }

  // Export while the writer lock is held must refuse and leave no bundle.
  const locked = await openWriteActor({ dataDir: root, actor: 'own-rollback-lock' })
  const lockedOut = path.join(os.tmpdir(), 'engram-m1-own-locked-' + process.pid + '-' + Date.now())
  try { await assert.rejects(exportM1Rollback({ dataDir: root, outDir: lockedOut }), (error) => error.code === 'STORE_WRITER_LOCKED' || /writer lock/i.test(error.message)) } finally { await locked.close() }
  assert.equal(fs.existsSync(lockedOut), false)

  const out1 = path.join(os.tmpdir(), 'engram-m1-own-export1-' + process.pid + '-' + Date.now())
  t.after(() => removeOutside(out1))
  const exp1 = await exportM1Rollback({ dataDir: root, outDir: out1, runId: 'ownrb01' })
  assert.equal(exp1.ok, true)
  assert.equal(exp1.counts.nodes, 8)
  assert.equal(exp1.counts.pointers, 21)
  assert.equal(exp1.counts.exportedNewNodes, 0)
  assert.equal(exp1.counts.exportedNewPointers, 0)
  // Export is canonical JSONL: records and their hash chain are unchanged, while whitespace/key ordering may be canonicalized.
  const parseLines = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(parseLines(path.join(out1, 'gam/graph/nodes.jsonl')), parseLines(fixture.files.nodes))
  assert.deepEqual(parseLines(path.join(out1, 'gam/graph/pointers.jsonl')), parseLines(fixture.files.pointers))
  assert.equal(await sha256File(path.join(out1, 'gam/graph/nodes.jsonl')), exp1.manifest.streams.nodes.sha256)
  assert.equal(await sha256File(path.join(out1, 'gam/graph/pointers.jsonl')), exp1.manifest.streams.pointers.sha256)
  assert.equal(await sha256File(fixture.files.nodes), oldNodesBefore, 'export is read-only for legacy')
  assert.equal(await sha256File(fixture.files.pointers), oldPointersBefore, 'export is read-only for legacy')
  await assert.rejects(exportM1Rollback({ dataDir: root, outDir: out1 }), (error) => error.code === 'M1_ROLLBACK_EXPORT_EXISTS')

  // Independent oracle: the real old graph-store opens only the exported logs in a synthetic legacy copy.
  const oracleCopy = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m1-own-oracle-'))
  t.after(() => removeOutside(oracleCopy))
  fs.cpSync(path.join(out1, 'gam'), path.join(oracleCopy, 'gam'), { recursive: true })
  let oldGraph = openGraphStore({ root: path.join(oracleCopy, 'gam') })
  try {
    assert.equal(oldGraph.verify().ok, true)
    assert.equal(oldGraph.stats().nodeSeq, 8)
    assert.equal(oldGraph.stats().pointerSeq, 21)
    assert.equal(oldGraph.unresolved().length, 5)
    assert.deepEqual(oldGraph.listEdges(), fixture.snapshot.allEdges)
    for (const expected of fixture.snapshot.nodes) assert.deepEqual(oldGraph.getNode(expected.nodeId), expected)
  } finally { oldGraph.close() }

  // New sqlite writes: one fact + one supporting pointer. Old tree must not be dual-written.
  const actor = await openWriteActor({ dataDir: root, actor: 'agent:own-postimport' })
  let newFact, newLink
  try {
    newFact = await actor.putNode({ granularity: 'atomic', kind: 'fact', statement: '回退前的新事实（只在 SQLite）', attributes: { tag: 'rollback-own' }, idempotencyKey: 'own-post-fact', actor: 'agent:own-postimport' })
    newLink = await actor.linkPointer({ from: newFact.nodeId, to: { kind: 'node', id: fixture.nodeIds.fact }, role: 'supports', actor: 'agent:own-postimport' })
    assert.equal(newFact.version, 1)
    assert.equal(newLink.created, true)
  } finally { await actor.close() }
  assert.equal(await sha256File(fixture.files.nodes), oldNodesBefore, 'post-import writes do not touch old nodes')
  assert.equal(await sha256File(fixture.files.pointers), oldPointersBefore, 'post-import writes do not touch old pointers')
  const staleOut = path.join(root, 'forbidden-export-inside-data')
  await assert.rejects(exportM1Rollback({ dataDir: root, outDir: staleOut, runId: 'x' }), (error) => error.code === 'M1_ROLLBACK_INVALID_REQUEST')
  assert.equal(fs.existsSync(staleOut), false)

  const out2 = path.join(os.tmpdir(), 'engram-m1-own-export2-' + process.pid + '-' + Date.now() + '-b')
  t.after(() => removeOutside(out2))
  const exp2 = await exportM1Rollback({ dataDir: root, outDir: out2, runId: 'ownrb02' })
  assert.equal(exp2.counts.nodes, 9)
  assert.equal(exp2.counts.pointers, 22)
  assert.equal(exp2.counts.exportedNewNodes, 1)
  assert.equal(exp2.counts.exportedNewPointers, 1)
  assert.equal(exp2.droppedOnRollback.changeFeedRows, 2)
  assert.equal(exp2.droppedOnRollback.gamAuditRows, 2)
  assert.equal(await sha256File(path.join(out2, 'gam/graph/nodes.jsonl')), exp2.manifest.streams.nodes.sha256)
  assert.equal(await sha256File(path.join(out2, 'gam/graph/pointers.jsonl')), exp2.manifest.streams.pointers.sha256)
  assert.equal(await sha256File(fixture.files.nodes), oldNodesBefore)
  assert.equal(await sha256File(fixture.files.pointers), oldPointersBefore)

  // Exporting is a frozen proof: newer SQLite writes make the first bundle stale.
  await assert.rejects(applyM1Rollback({ dataDir: root, exportDir: out1, runId: 'stale001' }), (error) => error.code === 'M1_ROLLBACK_STALE_EXPORT')
  assert.equal(readStoreState(root).backend, 'sqlite')
  assert.ok(fs.existsSync(path.join(root, 'engram.sqlite3')))

  const applied = await applyM1Rollback({ dataDir: root, exportDir: out2, runId: 'ownback1' })
  assert.equal(applied.ok, true)
  assert.equal(applied.status, 'rolled-back')
  assert.equal(readStoreState(root).backend, 'legacy')
  assert.equal(fs.existsSync(path.join(root, 'engram.sqlite3')), false, 'SQLite main file is quarantined after legacy switch')
  assert.equal(fs.existsSync(applied.recordPath), true)
  const forensicDb = path.join(applied.forensicDir, 'engram.sqlite3')
  assert.ok(fs.statSync(forensicDb).size > 0, 'SQLite including post-migration writes is retained under forensics')
  const forensic = openReadOnly(forensicDb)
  try { assert.ok(forensic.prepare('SELECT node_id FROM gam_nodes WHERE node_id=?').get(newFact.nodeId), 'forensic database still contains the post-import fact') } finally { forensic.close() }
  assert.equal(await sha256File(path.join(root, 'gam/graph/nodes.jsonl')), exp2.manifest.streams.nodes.sha256)
  assert.equal(await sha256File(path.join(root, 'gam/graph/pointers.jsonl')), exp2.manifest.streams.pointers.sha256)
  assert.equal(applied.counts.nodes, 9)
  assert.equal(applied.counts.pointers, 22)
  assert.equal(verifyBackup(applied.backup.backupDir).kind, 'legacy-tree')
  assert.ok(listBackups(root).some((item) => item.backupDir === applied.backup.backupDir && item.reason === 'rollback'))
  // Old GraphStore is the final oracle for the rolled-back tree, including post-migration writes.
  oldGraph = openGraphStore({ root: path.join(root, 'gam') })
  try {
    assert.equal(oldGraph.verify().ok, true)
    assert.equal(oldGraph.stats().nodes, 8)
    assert.equal(oldGraph.stats().edges, 22)
    assert.equal(oldGraph.stats().nodeSeq, 9)
    assert.equal(oldGraph.stats().pointerSeq, 22)
    assert.equal(oldGraph.unresolved().length, 5, 'legacy false unresolved records survive round trip without recomputation')
    assert.equal(oldGraph.getNode(newFact.nodeId).statement, '回退前的新事实（只在 SQLite）')
    assert.deepEqual(oldGraph.getNode(fixture.nodeIds.fact), fixture.snapshot.nodes.find((node) => node.nodeId === fixture.nodeIds.fact))
    assert.equal(oldGraph.getEdge(newLink.edgeId).from, newFact.nodeId)
    assert.equal(oldGraph.getEdge(newLink.edgeId).resolved, true)
  } finally { oldGraph.close() }
  await assert.rejects(applyM1Rollback({ dataDir: root, exportDir: out2 }), (error) => error.code === 'M1_ROLLBACK_NOT_SQLITE')
  // The rolled-back tree can be re-imported losslessly.
  const again = await runM1Migration({ dataDir: root, runId: 'remig001' })
  assert.equal(again.ok, true)
  assert.equal(again.graph.raw.nodesRaw, 9)
  assert.equal(again.graph.raw.pointersRaw, 22)
  assert.equal(again.graph.projected.pins, 1, 're-import of rolled-back graph keeps currently pinned legacy nodes')
  assert.equal(again.reconciliation.searchOutbox, 4, 'metadata and outbox restored on re-import')
})

test('M1-MIGRATE-OWN-02 rollback export refuses a non-GAM write instead of silently dropping it', async (t) => {
  const root = makeTempDataRoot(t, 'own-nongam')
  buildLegacyGraphFixture(root)
  const report = await runM1Migration({ dataDir: root, runId: 'nongam01' })
  assert.equal(report.ok, true)
  const raw = openReadOnly(path.join(root, 'engram.sqlite3'))
  raw.close()
  // A rogue writer adds a business row outside GAM; this is the loss-guard scenario.
  const writer = await import('../persistence/driver.js').then((module) => module.openWriterConnection(path.join(root, 'engram.sqlite3')))
  try { writer.prepare("INSERT INTO experience_index(id,type_id,type_name,kind,intent,action,last_seen_at,source_file,source_line,source_row_hash,indexed_at) VALUES ('ex_rogue','ty_x','X','task','rogue','rogue','2026-12-18T12:00:00.000Z','test',1,'deadbeef','2026-12-18T12:00:00.000Z')").run() } finally { writer.close() }
  const out = path.join(os.tmpdir(), 'engram-m1-own-nongam-out-' + process.pid + '-' + Date.now())
  t.after(() => removeOutside(out))
  await assert.rejects(exportM1Rollback({ dataDir: root, outDir: out }), (error) => error.code === 'M1_ROLLBACK_NON_GAM_CHANGES' && Array.isArray(error.details?.tables) && error.details.tables.includes('experience_index'))
  assert.equal(fs.existsSync(out), false, 'no partial rollback bundle on refused export')
  assert.equal(readStoreState(root).backend, 'sqlite')
})

test('M1-MIGRATE-OWN-03 staging failure keeps legacy marker, source bytes and aborted staging for forensics', async (t) => {
  const root = makeTempDataRoot(t, 'own-fail')
  const gamRoot = path.join(root, 'gam')
  fs.mkdirSync(gamRoot, { recursive: true })
  const graph = openGraphStore({ root: gamRoot })
  try {
    const input = (title) => ({ granularity: 'theme', kind: 'theme', title, cSum: '同主题键摘要', attributes: { themeKey: 'duplicate_theme_key' }, idempotencyKey: 'own-' + title })
    graph.putNode(input('主题甲'))
    graph.putNode(input('主题乙'))
    assert.equal(graph.verify().ok, true)
  } finally { graph.close() }
  const files = { nodes: path.join(gamRoot, 'graph', 'nodes.jsonl'), pointers: path.join(gamRoot, 'graph', 'pointers.jsonl') }
  const before = { nodes: await sha256File(files.nodes), pointers: fs.existsSync(files.pointers) ? await sha256File(files.pointers) : null }
  let failure = null
  try { await runM1Migration({ dataDir: root, runId: 'ownfail1', now: '2026-12-18T12:30:00.000Z' }) } catch (error) { failure = error }
  assert.ok(failure, 'duplicate legacy themeKey must fail import explicitly')
  assert.equal(failure.migration.runId, 'ownfail1')
  assert.equal(failure.migration.stagingCreated, true)
  assert.equal(failure.migration.promoted, false)
  assert.equal(failure.migration.markerWritten, false)
  assert.equal(failure.migration.legacyMarkerPreserved, 'legacy')
  assert.equal(readStoreState(root).backend, 'legacy')
  assert.equal(fs.existsSync(path.join(root, 'engram.sqlite3')), false)
  assert.equal(fs.existsSync(path.join(root, 'engram.sqlite3.building')), true, 'aborted staging is retained, never overwritten')
  assert.ok(fs.existsSync(failure.migration.backup.backupDir))
  assert.equal(await sha256File(files.nodes), before.nodes)
  if (before.pointers === null) assert.equal(fs.existsSync(files.pointers), false)
  else assert.equal(await sha256File(files.pointers), before.pointers)
  await assert.rejects(runM1Migration({ dataDir: root, runId: 'ownfail2' }), (error) => error.code === 'M1_STAGING_EXISTS')
  assert.equal(readStoreState(root).backend, 'legacy')
})
function shardedLegacyPayload() {
  const ts = '2026-12-18T12:00:00.000Z'
  return { version: 1, types: [{ id: 'ty_a', name: '代码 / 插件', description: '迁移测试类型' }], experiences: [
    { id: 'ex_migrate_task', taskId: 'ex_migrate_task', kind: 'task', typeId: 'ty_a', typeName: '代码 / 插件', family: 'fm_x', intent: '迁移经验', action: '核对索引', outcome: 'success', G: 0.8, GOutcome: 0.8, hits: 3, lastSeenAt: ts, ts, labels: ['l1', 'l2'], context: ['ctx'], artifacts: ['kernel/a.js'], volatility: 'stable' },
    { id: 'ex_migrate_step', taskId: 'ex_migrate_task', kind: 'step', stepIndex: 1, stepTotal: 2, typeId: 'ty_missing', intent: '迁移步骤', action: '执行校验', outcome: 'partial', G: 0.25, GOutcome: 0.25, hits: 1, lastSeenAt: ts },
  ] }
}
function payloadTree(root, rel = '', out = new Map()) {
  for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const next = rel ? rel + '/' + entry.name : entry.name
    if (entry.isDirectory()) payloadTree(root, next, out); else out.set(next, fs.readFileSync(path.join(root, next)))
  }
  return out
}

// Regression with a genuine sharded legacy store written by the existing writeStore oracle, not a hand-built backup payload.
test('M1-MIGRATE-OWN-04 real sharded legacy libraries survive backup/import with original manifest bytes and indexed provenance', async (t) => {
  for (const variant of ['flat', 'family']) {
    await t.test(variant, async (t) => {
      const root = makeTempDataRoot(t, 'own-shard-' + variant)
      const fixture = buildLegacyGraphFixture(root)
      const ts = '2026-12-18T12:00:00.000Z'
      writeStore(root, shardedLegacyPayload(), variant === 'family' ? { layout: 'family' } : {})
      const payloadDir = variant === 'family' ? 'library' : 'buckets'
      const original = payloadTree(root, payloadDir)
      const manifestBytes = fs.readFileSync(path.join(root, 'manifest.json'))
      const originalManifest = JSON.parse(manifestBytes.toString('utf8'))
      assert.equal(originalManifest.schema, variant === 'family' ? 3 : 2)
      assert.equal(originalManifest.buckets.length, 2)
      if (variant === 'family') assert.equal(originalManifest.layout, 'family')
      for (const bucket of originalManifest.buckets) assert.ok(original.has(bucket.file), 'manifest references a real legacy shard: ' + bucket.file)
      assert.ok([...original.keys()].some((rel) => rel.endsWith('.jsonl')))
      const nodesBefore = await sha256File(fixture.files.nodes), pointersBefore = await sha256File(fixture.files.pointers)
      const report = await runM1Migration({ dataDir: root, runId: 'ownshard' + variant, now: '2026-12-18T12:30:00.000Z' })
      assert.equal(report.ok, true)
      assert.equal(report.experiences.layout, 'shards')
      assert.equal(report.experiences.rawRows, 2)
      assert.equal(report.experiences.normalizedRows, 2)
      assert.equal(report.experiences.duplicatesCollapsed, 0)
      assert.equal(report.experiences.types, 2, 'legacy readStore normalization adds the built-in system type')
      assert.equal(report.reconciliation.searchOutbox, 2)
      assert.equal(report.skills.indexed, 0)
      assert.equal(report.l0.pages, fixture.pages.length)
      // Migration never rewrites legacy bytes. The backup keeps payload manifest.json byte-identical and stores its own metadata separately.
      assert.equal(fs.readFileSync(path.join(root, 'manifest.json')).equals(manifestBytes), true)
      for (const [rel, bytes] of original) assert.equal(fs.readFileSync(path.join(root, rel)).equals(bytes), true, 'legacy shard unchanged on disk: ' + rel)
      assert.equal(report.backup.manifestPath, path.join(report.backup.backupDir, 'backup-manifest.json'))
      const ownManifest = JSON.parse(fs.readFileSync(report.backup.manifestPath, 'utf8'))
      assert.equal(ownManifest.kind, 'legacy-tree')
      const payloadManifestEntry = ownManifest.files.find((entry) => entry.relPath === 'manifest.json' || entry.path === 'manifest.json')
      assert.ok(payloadManifestEntry, 'payload manifest is listed as preserved data, not replaced by backup metadata')
      assert.equal(fs.readFileSync(path.join(report.backup.backupDir, 'manifest.json')).equals(manifestBytes), true)
      for (const [rel, bytes] of original) assert.equal(fs.readFileSync(path.join(report.backup.backupDir, rel)).equals(bytes), true, 'backup preserves original shard bytes: ' + rel)
      const verified = verifyBackup(report.backup.backupDir)
      assert.equal(verified.ok, true)
      assert.equal(verified.kind, 'legacy-tree')
      assert.equal(await sha256File(fixture.files.nodes), nodesBefore)
      assert.equal(await sha256File(fixture.files.pointers), pointersBefore)
      const db = openReadOnly(path.join(root, 'engram.sqlite3'))
      try {
        const rows = db.prepare('SELECT * FROM experience_index ORDER BY id').all()
        assert.deepEqual(rows.map((row) => row.id), ['ex_migrate_step', 'ex_migrate_task'])
        const [step, task] = rows
        assert.equal(task.type_id, 'ty_a'); assert.equal(task.type_name, '代码 / 插件'); assert.equal(task.family, 'fm_x')
        assert.equal(task.kind, 'task'); assert.equal(task.task_id, 'ex_migrate_task'); assert.equal(task.outcome, 'success'); assert.equal(task.quality_g, 0.8); assert.equal(task.hits, 3)
        assert.equal(task.intent, '迁移经验'); assert.equal(task.action, '核对索引'); assert.equal(task.volatility, 'stable'); assert.equal(task.last_seen_at, ts)
        assert.deepEqual(JSON.parse(task.labels_json), ['l1', 'l2']); assert.deepEqual(JSON.parse(task.context_json), ['ctx']); assert.deepEqual(JSON.parse(task.artifacts_json), ['kernel/a.js'])
        assert.equal(step.type_id, 'ty_other'); assert.equal(step.type_name, '未分类'); assert.equal(step.kind, 'step'); assert.equal(step.task_id, 'ex_migrate_task')
        assert.equal(step.step_index, 1); assert.equal(step.step_total, 2); assert.equal(step.outcome, 'partial'); assert.equal(step.quality_g, 0.25); assert.equal(step.hits, 1)
        const byId = new Map(report.experiences.sourceSummary.map((entry) => [entry.id, entry]))
        const expectedFiles = variant === 'flat'
          ? { ex_migrate_task: /^buckets\/ty_a\.1\.jsonl$/, ex_migrate_step: /^buckets\/ty_other\.1\.jsonl$/ }
          : { ex_migrate_task: /^library\/ty_a\/fm_x~[0-9a-f]+\.jsonl$/, ex_migrate_step: /^library\/ty_other\/[^/]+~[0-9a-f]+\.jsonl$/ }
        for (const row of rows) {
          const source = byId.get(row.id)
          assert.ok(source); assert.match(source.file, expectedFiles[row.id]); assert.equal(source.line, 1)
          const sourceBytes = original.get(source.file); assert.ok(sourceBytes, 'provenance points at a real shard file')
          const rawLine = sourceBytes.toString('utf8').split('\n')[source.line - 1].replace(/\r$/, '')
          const rawHash = (await import('node:crypto')).createHash('sha256').update(Buffer.from(rawLine, 'utf8')).digest('hex')
          assert.equal(source.rowHash, rawHash); assert.equal(row.source_file, source.file); assert.equal(row.source_line, 1); assert.equal(row.source_row_hash, rawHash)
          assert.equal(row.indexed_at, '2026-12-18T12:30:00.000Z')
        }
        assert.equal(byId.get('ex_migrate_step').bucketTypeId, 'ty_other')
        const jobs = db.prepare('SELECT kind, status, idempotency_key FROM jobs ORDER BY idempotency_key').all()
        assert.deepEqual(jobs.map((row) => row.idempotency_key), ['search.index:experience:ex_migrate_step', 'search.index:experience:ex_migrate_task'])
        assert.ok(jobs.every((row) => row.kind === 'search.index' && row.status === 'queued'))
        const audit = JSON.parse(db.prepare("SELECT detail_json FROM audit_log WHERE action='migrate.import'").get().detail_json)
        assert.ok(Object.keys(audit.baselineDigests).includes('experience_index'))
      } finally { db.close() }
      assert.equal(readStoreState(root).backend, 'sqlite')
    })
  }
})

test('M1-MIGRATE-OWN-05 corrupt legacy pages: strict refuses; explicit quarantine never repairs and survives export/rollback', async (t) => {
  const root = makeTempDataRoot(t, 'own-corrupt-pages')
  const fixture = buildLegacyGraphFixture(root)
  const pagePath = (pageId) => { const hash = pageId.slice(5); return path.join(root, 'gam', 'pages', hash.slice(0, 2), hash + '.json') }
  const goodId = fixture.pages[0], badId = fixture.pages[1]
  const goodHash = goodId.slice(5), badHash = badId.slice(5)
  const goodPath = pagePath(goodId), badPath = pagePath(badId)
  const goodBytes = fs.readFileSync(goodPath)
  // Simulate pre-existing corruption: the envelope still names the original page, but its text no longer hashes to it.
  const secretText = 'SYNTHETIC_CORRUPT_TEXT_MUST_NOT_APPEAR_IN_DIAGNOSTICS_7e91'
  const tampered = JSON.parse(fs.readFileSync(badPath, 'utf8'))
  tampered.text = secretText
  const badEnvelope = Buffer.from(JSON.stringify(tampered), 'utf8')
  fs.writeFileSync(badPath, badEnvelope)
  const actualBadTextHash = sha256Buffer(Buffer.from(secretText, 'utf8'))
  const badFileSha = sha256Buffer(badEnvelope)
  assert.notEqual(actualBadTextHash, badHash)
  const nodesBefore = await sha256File(fixture.files.nodes), pointersBefore = await sha256File(fixture.files.pointers)
  const assertOriginalsIntact = async () => {
    assert.equal(fs.readFileSync(badPath).equals(badEnvelope), true, 'corrupt original bytes must remain verbatim')
    assert.equal(fs.readFileSync(goodPath).equals(goodBytes), true, 'valid original bytes must remain verbatim')
    assert.equal(await sha256File(fixture.files.nodes), nodesBefore)
    assert.equal(await sha256File(fixture.files.pointers), pointersBefore)
  }

  // Invalid policy names are rejected before any backup or staging work.
  await assert.rejects(runM1Migration({ dataDir: root, corruptPagePolicy: 'repair' }), (error) => error.code === 'STORE_BAD_REQUEST')
  assert.equal(readStoreState(root).backend, 'legacy')
  // Default policy remains strict fail-closed. The error is aggregate, sanitized, and mentions the first expected vs actual hash.
  let strictError
  await assert.rejects(runM1Migration({ dataDir: root, runId: 'qrstrict1', now: '2026-12-19T00:20:00.000Z' }), (error) => { strictError = error; return true })
  assert.equal(strictError.code, 'LEGACY_PAGE_HASH_MISMATCH')
  assert.equal(strictError.details.policy, 'strict')
  assert.equal(strictError.details.corruptPages, 1)
  assert.equal(strictError.details.first.expectedHash, badHash)
  assert.equal(strictError.details.first.actualHash, actualBadTextHash)
  assert.equal(strictError.details.first.relPath, 'gam/pages/' + badHash.slice(0, 2) + '/' + badHash + '.json')
  assert.match(strictError.message, /first expected [0-9a-f]{64} actual [0-9a-f]{64}/)
  assert.ok(strictError.message.includes(badHash) && strictError.message.includes(actualBadTextHash))
  assert.ok(!strictError.message.includes(secretText) && !JSON.stringify(strictError.details).includes(secretText), 'no page body may leak')
  assert.equal(readStoreState(root).backend, 'legacy')
  assert.equal(fs.existsSync(path.join(root, 'engram.sqlite3')), false)
  assert.equal(fs.existsSync(path.join(root, 'engram.sqlite3.building')), false)
  await assertOriginalsIntact()

  // Explicit operator opt-in quarantines only the unreadable original; valid pages import normally.
  const report = await runM1Migration({ dataDir: root, corruptPagePolicy: 'quarantine', runId: 'qrquar01', now: '2026-12-19T00:21:00.000Z' })
  assert.equal(report.ok, true)
  assert.equal(report.marker.backend, 'sqlite')
  assert.equal(M1_QUARANTINED_PAGE_STATUS, 'quarantined, not imported as valid')
  assert.deepEqual(report.corruptPages, {
    policy: 'quarantine', status: M1_QUARANTINED_PAGE_STATUS, scannedFiles: 2, validPages: 1, quarantined: 1,
    importedAsValid: 0, repaired: false, sourceModified: false,
    items: [{ status: M1_QUARANTINED_PAGE_STATUS, importedAsValid: false, reason: 'content-hash-mismatch', relPath: 'gam/pages/' + badHash.slice(0, 2) + '/' + badHash + '.json', expectedHash: badHash, actualHash: actualBadTextHash, fileBytes: badEnvelope.length, fileSha256: badFileSha, envelopeBytes: tampered.bytes, rawTextBytes: Buffer.byteLength(secretText, 'utf8') }],
  })
  assert.equal(report.l0.pages, 1)
  assert.equal(report.l0.scannedFiles, 2)
  assert.equal(report.l0.quarantined, 1)
  assert.deepEqual(report.l0.ids, ['l0_page_' + goodHash])
  assert.equal(report.backupCounts.pages, 1)
  assert.equal(report.reconciliation.l0, 1)
  assert.equal(report.reconciliation.quarantinedPages, 1)
  assert.equal(report.reconciliation.ok, true)
  assert.equal(report.reconciliation.gam.ok, true)
  assert.equal(report.graph.projected.pins, 1)
  assert.ok(!JSON.stringify(report.corruptPages).includes(secretText), 'inventory is text-free')
  await assertOriginalsIntact()
  assert.equal(verifyBackup(report.backup.backupDir).ok, true)
  assert.equal(fs.readFileSync(path.join(report.backup.backupDir, 'gam', 'pages', badHash.slice(0, 2), badHash + '.json')).equals(badEnvelope), true)
  assert.equal(fs.readFileSync(path.join(report.backup.backupDir, 'gam', 'pages', goodHash.slice(0, 2), goodHash + '.json')).equals(goodBytes), true)

  // Persistent audit carries the complete sanitized quarantine disposition. No corrupt page is stored as a valid L0 object.
  const db = openReadOnly(path.join(root, 'engram.sqlite3'))
  let persistedInventory
  try {
    const rows = db.prepare('SELECT id, kind, content_hash, rel_path, status FROM l0_objects').all().map((row) => ({ ...row }))
    assert.deepEqual(rows, [{ id: 'l0_page_' + goodHash, kind: 'page', content_hash: goodHash, rel_path: 'gam/pages/' + goodHash.slice(0, 2) + '/' + goodHash + '.json', status: 'present' }])
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM l0_objects WHERE content_hash=? OR content_hash=?').get(badHash, actualBadTextHash).n, 0)
    persistedInventory = JSON.parse(db.prepare("SELECT detail_json FROM audit_log WHERE action='migrate.import'").get().detail_json).corruptPages
    assert.deepEqual(persistedInventory, report.corruptPages)
    assert.equal(JSON.stringify(persistedInventory).includes(secretText), false)
  } finally { db.close() }
  const reader = openReadIndex(root)
  let snapResult
  try {
    snapResult = reader.withSnapshot((snap) => ({
      asOfSeq: snap.asOfSeq, verified: snap.gam.verify().ok, nodes: snap.gam.stats().nodes, edges: snap.gam.stats().edges, unresolved: snap.gam.unresolved().length,
      valid: snap.l0.getObject('l0_page_' + goodHash), quarantined: snap.l0.getObject('l0_page_' + badHash), actualHashObject: snap.l0.getObject('l0_page_' + actualBadTextHash),
    }))
  } finally { reader.close() }
  assert.equal(snapResult.asOfSeq, 0); assert.equal(snapResult.verified, true)
  assert.equal(snapResult.nodes, 7, 'stats.nodes counts the materialized current nodes (8 raw records include an older version)' ); assert.equal(snapResult.edges, 21); assert.equal(snapResult.unresolved, 5)
  assert.equal(snapResult.valid.content_hash, goodHash)
  assert.equal(snapResult.quarantined, null, 'corrupt page id is unavailable in the new valid L0 view')
  assert.equal(snapResult.actualHashObject, null, 'corrupt text is not silently re-addressed and imported as another valid page')

  // Old oracle on a synthetic copy of the readonly backup: unreachable/corrupt semantics match, without touching originals.
  const oracle = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m1-quarantine-oracle-'))
  t.after(() => removeOutside(oracle))
  fs.cpSync(path.join(report.backup.backupDir, 'gam'), path.join(oracle, 'gam'), { recursive: true })
  const oldPages = openPageStore({ root: path.join(oracle, 'gam') })
  assert.equal(oldPages.has(badId), false)
  assert.throws(() => oldPages.get(badId), (error) => error.code === 'PAGE_CORRUPT')
  assert.equal(oldPages.get(goodId).pageId, goodId)

  // Post-migration SQLite-only writes are exportable, but export never re-addresses or rewrites the corrupt original.
  const actor = await openWriteActor({ dataDir: root, actor: 'agent:own-quarantine-post' })
  let newFact, newLink
  try {
    newFact = await actor.putNode({ granularity: 'atomic', kind: 'fact', statement: '隔离损坏页后的新事实（只在 SQLite）', idempotencyKey: 'own-quarantine-new-fact', actor: 'agent:own-quarantine-post' })
    newLink = await actor.linkPointer({ from: newFact.nodeId, to: { kind: 'node', id: fixture.nodeIds.fact }, role: 'supports', actor: 'agent:own-quarantine-post' })
  } finally { await actor.close() }
  await assertOriginalsIntact()
  const out = path.join(os.tmpdir(), 'engram-m1-own-quarantine-export-' + process.pid + '-' + Date.now())
  t.after(() => removeOutside(out))
  const exported = await exportM1Rollback({ dataDir: root, outDir: out, runId: 'qrroll01', now: '2026-12-19T00:22:00.000Z' })
  assert.equal(exported.ok, true)
  assert.equal(exported.counts.nodes, 9); assert.equal(exported.counts.pointers, 22)
  assert.deepEqual(exported.legacyQuarantine, report.corruptPages)
  assert.deepEqual(exported.manifest.migration.legacyQuarantine, report.corruptPages)
  assert.deepEqual(exported.quarantinedOriginalsPreserved, { count: 1, status: M1_QUARANTINED_PAGE_STATUS, bytesIntact: true })
  assert.equal(fs.existsSync(path.join(out, 'gam', 'pages')), false, 'bundle contains GAM logs, never a forged valid copy of corrupt pages')
  await assertOriginalsIntact()
  // Any change to the quarantined original refuses rollback instead of overwriting or claiming preservation.
  fs.appendFileSync(badPath, ' ')
  let tamperError
  await assert.rejects(applyM1Rollback({ dataDir: root, exportDir: out, runId: 'qrtamper1' }), (error) => { tamperError = error; return true })
  assert.equal(tamperError.code, 'M1_ROLLBACK_LEGACY_DIVERGED')
  assert.match(tamperError.message, /quarantined legacy page bytes changed/)
  assert.equal(readStoreState(root).backend, 'sqlite')
  assert.equal(fs.existsSync(path.join(root, 'engram.sqlite3')), true)
  fs.writeFileSync(badPath, badEnvelope)
  await assertOriginalsIntact()

  const applied = await applyM1Rollback({ dataDir: root, exportDir: out, runId: 'qrback01', now: '2026-12-19T00:23:00.000Z' })
  assert.equal(applied.ok, true); assert.equal(applied.status, 'rolled-back')
  assert.equal(readStoreState(root).backend, 'legacy')
  assert.deepEqual(applied.legacyQuarantine, report.corruptPages)
  assert.deepEqual(applied.quarantinedOriginalsPreserved, { count: 1, status: M1_QUARANTINED_PAGE_STATUS, bytesIntact: true })
  assert.deepEqual(JSON.parse(fs.readFileSync(applied.recordPath, 'utf8')).report.legacyQuarantine, report.corruptPages)
  assert.equal(applied.counts.nodes, 9); assert.equal(applied.counts.pointers, 22)
  // The rollback intentionally installs canonical exported GAM logs; legacy pages remain byte-for-byte untouched.
  assert.equal(fs.readFileSync(badPath).equals(badEnvelope), true)
  assert.equal(fs.readFileSync(goodPath).equals(goodBytes), true)
  assert.equal(await sha256File(path.join(root, 'gam/graph/nodes.jsonl')), exported.manifest.streams.nodes.sha256)
  assert.equal(await sha256File(path.join(root, 'gam/graph/pointers.jsonl')), exported.manifest.streams.pointers.sha256)
  assert.equal(verifyBackup(applied.backup.backupDir).ok, true)
  assert.equal(fs.readFileSync(path.join(applied.backup.backupDir, 'gam', 'pages', badHash.slice(0, 2), badHash + '.json')).equals(badEnvelope), true, 'rollback backup retains original corrupt bytes')
  const forensic = openReadOnly(path.join(applied.forensicDir, 'engram.sqlite3'))
  try {
    assert.deepEqual(JSON.parse(forensic.prepare("SELECT detail_json FROM audit_log WHERE action='migrate.import'").get().detail_json).corruptPages, persistedInventory)
  } finally { forensic.close() }
  // Old store remains honest: still corrupt, not repaired; old graph oracle sees the newly exported GAM writes.
  const afterPages = openPageStore({ root: path.join(root, 'gam') })
  assert.equal(afterPages.has(badId), false)
  assert.throws(() => afterPages.get(badId), (error) => error.code === 'PAGE_CORRUPT')
  assert.equal(afterPages.get(goodId).sha256, goodHash)
  const oldGraph = openGraphStore({ root: path.join(root, 'gam') })
  try {
    assert.equal(oldGraph.verify().ok, true)
    assert.equal(oldGraph.stats().nodes, 8, '7 legacy current nodes plus the new SQLite fact'); assert.equal(oldGraph.stats().edges, 22)
    assert.equal(oldGraph.stats().nodeSeq, 9); assert.equal(oldGraph.stats().pointerSeq, 22)
    assert.equal(oldGraph.unresolved().length, 5)
    assert.equal(oldGraph.getNode(newFact.nodeId).statement, '隔离损坏页后的新事实（只在 SQLite）')
    assert.equal(oldGraph.getNode(fixture.counts.pinnedCurrent[0]).pinned, true)
    assert.equal(oldGraph.getEdge(newLink.edgeId).from, newFact.nodeId)
  } finally { oldGraph.close() }
  assert.equal(fs.readFileSync(badPath).equals(badEnvelope), true)
  assert.equal(fs.readFileSync(goodPath).equals(goodBytes), true)
})
