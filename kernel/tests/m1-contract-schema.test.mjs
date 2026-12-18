/**
 * M1 public-contract black-box tests: schema / migrations / DB constraints.
 * Black-box here means: only public migration APIs and the database file/schema
 * contract are inspected. No private persistence module is imported.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { makeTempDataRoot } from './helpers/m1-contract-fixture.mjs'
import { migrateFreshDb, setupSqliteDir, assertSchema, openActor, closeActor, actorPutNode, openRead, closeRead } from './helpers/m1-contract-api.mjs'

const CORE_TABLES = {
  schema_migrations: ['version', 'name', 'checksum', 'applied_at', 'applied_by'],
  store_clock: ['name', 'value', 'updated_at'],
  change_feed: ['seq', 'tx_id', 'entity_kind', 'entity_id', 'revision', 'op', 'actor_kind', 'actor_id', 'occurred_at', 'payload_hash', 'prev_hash', 'entry_hash'],
  audit_log: ['id', 'ts', 'change_seq', 'actor_kind', 'actor_id', 'action', 'target_kind', 'target_id', 'reason', 'request_id', 'tx_id', 'before_hash', 'after_hash', 'detail_json'],
  idempotency_keys: ['scope', 'idem_key', 'request_hash', 'entity_kind', 'entity_id', 'response_json', 'created_at'],
  jobs: ['id', 'kind', 'priority', 'status', 'idempotency_key', 'payload_json', 'progress_json', 'attempts', 'max_attempts', 'available_at', 'lease_owner', 'lease_until', 'last_error', 'created_at', 'started_at', 'finished_at', 'updated_at'],
  gam_log: ['stream', 'seq', 'ts', 'op', 'entity_id', 'entity_version', 'record_json', 'prev_hash', 'record_hash', 'imported_from'],
  gam_node_versions: ['node_id', 'version', 'log_seq', 'ts', 'op', 'idempotency_key', 'actor', 'source_event_ids_json', 'granularity', 'kind', 'title', 'statement', 'c_sum_json', 'attributes_json', 'pinned', 'valid_from', 'valid_to', 'node_json', 'node_hash', 'record_hash'],
  gam_nodes: ['node_id', 'version', 'granularity', 'kind', 'title', 'statement', 'c_sum_json', 'attributes_json', 'pinned', 'theme_key', 'valid_from', 'valid_to', 'actor', 'idempotency_key', 'source_event_ids_json', 'ts', 'node_hash', 'record_hash'],
  gam_edges: ['edge_id', 'from_node_id', 'to_kind', 'to_id', 'role', 'confidence', 'evidence_json', 'resolved', 'actor', 'ts', 'log_seq', 'record_hash'],
  topics: ['topic_key', 'node_id', 'title', 'node_kind', 'summary', 'status', 'updated_at', 'source_hash'],
  aliases: ['namespace', 'normalized_alias', 'canonical_id', 'display_alias', 'target_kind', 'authority', 'status', 'source', 'source_hash', 'created_at', 'updated_at'],
  protections: ['target_kind', 'target_id', 'revision', 'active', 'pinned_by', 'pin_reason', 'pin_source', 'pinned_at', 'released_at', 'released_by', 'release_reason', 'request_id', 'created_at'],
  experience_index: ['id', 'type_id', 'type_name', 'family', 'kind', 'task_id', 'step_index', 'step_total', 'failed_step', 'intent', 'action', 'outcome', 'quality_g', 'expected_g', 'prediction_error', 'hits', 'retrievals', 'state_json', 'labels_json', 'context_json', 'artifacts_json', 'deleted_at', 'superseded_by', 'volatility', 'last_seen_at', 'source_file', 'source_line', 'source_row_hash', 'indexed_at'],
  skill_index: ['skill_dir', 'skill_id', 'name', 'type_name', 'description', 'manifest_path', 'manifest_hash', 'skill_md_path', 'skill_md_hash', 'confidence_json', 'graph_json', 'pending_commit', 'source_dir', 'indexed_at'],
  l0_objects: ['id', 'kind', 'hash_algo', 'content_hash', 'storage_tier', 'rel_path', 'offset', 'length', 'encoding', 'object_hash', 'raw_bytes', 'stored_bytes', 'mime_type', 'source_ref_json', 'status', 'created_at', 'verified_at'],
  search_index_state: ['name', 'indexed_seq', 'doc_count', 'tokenizer_version', 'built_at', 'last_error'],
  search_fts_trigram: ['doc_kind', 'doc_id', 'title', 'body'],
  search_fts_unicode: ['doc_kind', 'doc_id', 'title', 'body'],
}

const PRIMARY_KEYS = {
  schema_migrations: ['version'], store_clock: ['name'], change_feed: ['seq'], idempotency_keys: ['scope', 'idem_key'],
  gam_log: ['stream', 'seq'], gam_node_versions: ['node_id', 'version'], gam_nodes: ['node_id'], gam_edges: ['edge_id'],
  topics: ['topic_key'], protections: ['target_kind', 'target_id', 'revision'], l0_objects: ['id'],
  search_index_state: ['name'], experience_index: ['id'], skill_index: ['skill_dir'],
}

// Plan v1.3 §11 M1: M1 freezes only the verified persistence core. M2/M3/M4 own
// the work ledger/continuation, delivery, rules and deliverables domains. Those
// domains must be introduced/extended by their own inspected migrations, not by
// pre-creating empty tables here. In particular, multi-open-thread semantics are
// an M2 contract on the future work_threads schema, and separated rule review /
// presence state is an M4 contract on the future rules schema.
const FUTURE_DOMAIN_TABLES = [
  'work_threads', 'work_sessions', 'work_events', 'work_revisions',
  'continuation_cards', 'continuation_deliveries', 'rules', 'deliverables',
]

async function expectFailure(fn, pattern) {
  let failure = null
  try { await fn() } catch (error) { failure = error }
  assert.ok(failure, `expected failure matching ${pattern}, but call succeeded`)
  assert.match(String(`${failure.code || ''} ${failure.message || failure}`), pattern)
  return failure
}

function dbInfo(db, table) {
  return db.prepare(`PRAGMA table_info("${table}")`).all()
}

test('M1-C-SCHEMA-01 fresh migration: version/checksum/core tables/columns/PKs are present and re-run is idempotent', async (t) => {
  const dataDir = makeTempDataRoot(t, 'schema')
  const db = await migrateFreshDb(dataDir)
  try {
    const migrations = db.prepare('SELECT version,name,checksum,applied_at,applied_by FROM schema_migrations ORDER BY version').all()
    assert.ok(migrations.length >= 1, 'fresh migration must record at least version 1')
    assert.equal(Number(migrations[0].version), 1)
    assert.match(String(migrations[0].name), /\S/)
    assert.match(String(migrations[0].checksum), /^[a-f0-9]{64}$/u, 'migration checksum must be sha256 hex')
    assert.match(String(migrations[0].applied_at), /^\d{4}-\d{2}-\d{2}T/u)
    await assertSchema(db)
    const objects = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') ORDER BY name").all().map((row) => row.name))
    const problems = []
    for (const table of FUTURE_DOMAIN_TABLES) {
      if (objects.has(table)) problems.push(`future M2-M4 domain table must not be pre-frozen by M1: ${table}`)
    }
    for (const [table, requiredColumns] of Object.entries(CORE_TABLES)) {
      if (!objects.has(table)) { problems.push(`missing table ${table}`); continue }
      const info = dbInfo(db, table)
      const names = new Set(info.map((col) => col.name))
      for (const col of requiredColumns) if (!names.has(col)) problems.push(`missing column ${table}.${col}`)
      if (PRIMARY_KEYS[table]) {
        const actualPk = info.filter((col) => col.pk > 0).sort((a, b) => a.pk - b.pk).map((col) => col.name)
        if (JSON.stringify(actualPk) !== JSON.stringify(PRIMARY_KEYS[table])) problems.push(`PK ${table}: expected ${PRIMARY_KEYS[table].join(',')} got ${actualPk.join(',')}`)
      }
    }
    assert.deepEqual(problems, [], `schema contract mismatches:\n${problems.join('\n')}`)
    // Called again on the already-migrated database: no duplicate rows / checksum rewrite.
    const migrateDatabase = (await import('../persistence/migrations.js')).migrateDatabase
    migrateDatabase(db, { appliedBy: 'm1-contract-test-second-run' })
    const after = db.prepare('SELECT version,name,checksum,applied_at,applied_by FROM schema_migrations ORDER BY version').all()
    assert.deepEqual(after, migrations, 'migrateDatabase must be idempotent on an up-to-date database')
  } finally { db.close() }
})

test('M1-C-SCHEMA-02 applied migration checksum tamper and newer schema are rejected closed', async (t) => {
  // Tamper checksum on an otherwise valid database.
  const tamperedDir = makeTempDataRoot(t, 'schema-tamper')
  const tampered = await migrateFreshDb(tamperedDir)
  try {
    const originalChecksum = tampered.prepare('SELECT checksum FROM schema_migrations WHERE version=1').get().checksum
    assert.match(originalChecksum, /^[a-f0-9]{64}$/u)
    tampered.prepare('UPDATE schema_migrations SET checksum=? WHERE version=1').run('0'.repeat(64))
    const mismatch = await expectFailure(() => assertSchema(tampered), /checksum|mismatch|STORE_SCHEMA|schema/i)
    assert.equal(mismatch.code, 'STORE_SCHEMA_MISMATCH', mismatch.message)
    const migrateDatabase = (await import('../persistence/migrations.js')).migrateDatabase
    const refused = await expectFailure(() => migrateDatabase(tampered, { appliedBy: 'tamper-check' }), /checksum|mismatch|STORE_SCHEMA/i)
    assert.equal(refused.code, 'STORE_SCHEMA_MISMATCH', refused.message)
    assert.equal(tampered.prepare('SELECT checksum FROM schema_migrations WHERE version=1').get().checksum, '0'.repeat(64), 'tampered ledger must not be silently repaired')
    void originalChecksum
  } finally { tampered.close() }
  // Simulate a database migrated by a newer program version.
  const newerDir = makeTempDataRoot(t, 'schema-newer')
  const newer = await migrateFreshDb(newerDir)
  try {
    const expectedChecksum = newer.prepare('SELECT checksum FROM schema_migrations WHERE version=1').get().checksum
    // A real newer database contains the normal contiguous applied prefix plus an unknown later migration.
    newer.prepare('INSERT INTO schema_migrations(version,name,checksum,applied_at,applied_by) VALUES(?,?,?,?,?)').run(2, 'future-migration', 'a'.repeat(64), '2026-12-18T00:00:00.000Z', 'future-program')
    const failure = await expectFailure(() => assertSchema(newer), /STORE_SCHEMA_TOO_NEW|too new|newer|unsupported|version/i)
    assert.equal(failure.code, 'STORE_SCHEMA_TOO_NEW', `newer schema should be identified explicitly: ${failure.message}`)
    const migrateDatabase = (await import('../persistence/migrations.js')).migrateDatabase
    const migrateFailure = await expectFailure(() => migrateDatabase(newer, { appliedBy: 'old-program' }), /STORE_SCHEMA_TOO_NEW|too new|newer|unsupported/i)
    assert.equal(migrateFailure.code, 'STORE_SCHEMA_TOO_NEW')
    const still = newer.prepare('SELECT version,checksum FROM schema_migrations ORDER BY version').all()
    assert.deepEqual(still.map((row) => ({ version: row.version, checksum: row.checksum })), [{ version: 1, checksum: expectedChecksum }, { version: 2, checksum: 'a'.repeat(64) }], 'opening/migrating a newer db must not rewrite its migration ledger')
  } finally { newer.close() }
})

test('M1-C-SCHEMA-03 core SQL CHECK/UNIQUE constraints reject malformed rows', async (t) => {
  const dataDir = makeTempDataRoot(t, 'schema-checks')
  const db = await migrateFreshDb(dataDir)
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name))
    for (const table of ['gam_nodes', 'gam_edges', 'protections', 'l0_objects', 'search_index_state']) assert.ok(tables.has(table), `missing ${table}`)
    for (const table of FUTURE_DOMAIN_TABLES) assert.equal(tables.has(table), false, `M1 must not pre-create future domain table ${table}`)
    // Valid node for FK parents.
    db.prepare(`INSERT INTO gam_nodes(node_id,version,granularity,kind,title,statement,attributes_json,pinned,ts,node_hash,record_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run('node_ck', 1, 'atomic', 'fact', null, 'ok', '{}', 0, '2026-12-18T00:00:00.000Z', 'h', 'r')
    await expectFailure(() => db.prepare(`INSERT INTO gam_nodes(node_id,version,granularity,kind,attributes_json,pinned,ts,node_hash,record_hash) VALUES('node_bad_gran',1,'blob','fact','{}',0,'t','h','r')`).run(), /CHECK|constraint/i)
    await expectFailure(() => db.prepare(`INSERT INTO gam_nodes(node_id,version,granularity,kind,attributes_json,pinned,ts,node_hash,record_hash) VALUES('node_bad_pin',1,'atomic','fact','{}',2,'t','h','r')`).run(), /CHECK|constraint/i)
    const insertEdge = db.prepare(`INSERT INTO gam_edges(edge_id,from_node_id,to_kind,to_id,role,confidence,evidence_json,resolved,ts,log_seq,record_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    await expectFailure(() => insertEdge.run('edge_bad_role', 'node_ck', 'node', 'node_ck', 'bogus', null, '[]', 1, 't', 900, 'h'), /CHECK|constraint/i)
    await expectFailure(() => insertEdge.run('edge_bad_resolved', 'node_ck', 'node', 'node_ck', 'theme', null, '[]', 2, 't', 901, 'h'), /CHECK|constraint/i)
    await expectFailure(() => insertEdge.run('edge_bad_conf', 'node_ck', 'node', 'node_ck', 'theme', 1.5, '[]', 1, 't', 902, 'h'), /CHECK|constraint/i)
    await expectFailure(() => insertEdge.run('edge_bad_json', 'node_ck', 'node', 'node_ck', 'theme', null, '{oops', 1, 't', 903, 'h'), /CHECK|constraint|malformed/i)
    // Protection requires complete pin attribution when active; only one active revision per target.
    const insertProt = db.prepare(`INSERT INTO protections(target_kind,target_id,revision,active,pinned_by,pin_reason,pin_source,pinned_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)`)
    await expectFailure(() => insertProt.run('gam_node', 'node_ck', 1, 1, null, null, null, null, 't'), /CHECK|constraint/i)
    insertProt.run('gam_node', 'node_ck', 2, 1, 'user', 'must keep', 'manual', '2026-12-18T00:00:00.000Z', 't')
    await expectFailure(() => insertProt.run('gam_node', 'node_ck', 3, 1, 'user', 'again', 'manual', '2026-12-18T00:00:01.000Z', 't'), /UNIQUE|constraint/i)
    // No work_threads/rules table exists in M1, so there is no single-open-thread
    // unique constraint and no mixed rule review/presence state to mis-encode.
    // Those future-domain constraints move to M2 (threads) and M4 (rules).
  } finally { db.close() }
})

test('M1-C-SCHEMA-04 append-only GAM/change/audit logs reject row UPDATE and DELETE at storage level', async (t) => {
  // Use the same full public fixture as actor/read tests: migrate v1, close the
  // writer, and write the engram-store.json sqlite marker through public paths.
  // The actor itself must never create the marker; the switch/migration entry owns it.
  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'schema-immutable'))
  const actor = await openActor(dataDir)
  let read = null
  try {
    const made = await actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: '用于不可变日志测试', idempotencyKey: 'immutable-fixture' })
    assert.ok(made && made.nodeId)
    read = await openRead(dataDir)
    // WAL allows an independent connection to see committed rows; inspect/attack only.
    const raw = new DatabaseSync(path.join(dataDir, 'engram.sqlite3'))
    try {
      raw.exec('PRAGMA busy_timeout=5000;')
      const gamRow = raw.prepare('SELECT record_json,record_hash FROM gam_log WHERE stream=? LIMIT 1').get('nodes')
      assert.ok(gamRow, 'actor putNode must append gam_log(nodes)')
      const feedRow = raw.prepare('SELECT seq,entry_hash FROM change_feed LIMIT 1').get()
      assert.ok(feedRow, 'actor putNode must append change_feed')
      const auditRow = raw.prepare('SELECT id FROM audit_log LIMIT 1').get()
      assert.ok(auditRow, 'actor putNode must append audit_log')
      const attacks = [
        ['gam_log UPDATE', () => raw.prepare('UPDATE gam_log SET record_json=? WHERE stream=? AND seq=(SELECT MIN(seq) FROM gam_log WHERE stream=?)').run('{}', 'nodes', 'nodes')],
        ['gam_log DELETE', () => raw.prepare('DELETE FROM gam_log WHERE stream=? AND seq=(SELECT MIN(seq) FROM gam_log WHERE stream=?)').run('nodes', 'nodes')],
        ['change_feed UPDATE', () => raw.prepare('UPDATE change_feed SET payload_hash=? WHERE seq=?').run('0'.repeat(64), feedRow.seq)],
        ['change_feed DELETE', () => raw.prepare('DELETE FROM change_feed WHERE seq=?').run(feedRow.seq)],
        ['audit_log UPDATE', () => raw.prepare('UPDATE audit_log SET action=? WHERE id=?').run('tampered', auditRow.id)],
        ['audit_log DELETE', () => raw.prepare('DELETE FROM audit_log WHERE id=?').run(auditRow.id)],
      ]
      for (const [label, attack] of attacks) {
        await expectFailure(attack, /append|immutable|read.?only|constraint|trigger|STORE_/i)
      }
      assert.equal(raw.prepare('SELECT record_json,record_hash FROM gam_log WHERE stream=? LIMIT 1').get('nodes').record_hash, gamRow.record_hash)
      assert.ok(raw.prepare('SELECT seq,entry_hash FROM change_feed WHERE seq=?').get(feedRow.seq))
      assert.ok(raw.prepare('SELECT id FROM audit_log WHERE id=?').get(auditRow.id))
    } finally { raw.close() }
  } finally { await closeRead(read); await closeActor(actor) }
})
