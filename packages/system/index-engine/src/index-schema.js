// plan: M1a derived index schema: docs/FTS tables plus the projection checkpoint migration.
// The checkpoint row is per consumer: engram_projection_checkpoints(consumer, last_outbox_id, updated_at).
export const INDEX_PROJECTION_CONSUMER = 'index-engine';
export const INDEX_PROJECTION_VERSION = 5;
export const INDEX_PROJECTION_MIGRATION = Object.freeze({
  version: INDEX_PROJECTION_VERSION,
  name: 'index-projection-v0',
  sql: [
    'CREATE TABLE IF NOT EXISTS engram_projection_checkpoints (',
    '  consumer TEXT PRIMARY KEY,',
    '  last_outbox_id INTEGER NOT NULL DEFAULT 0 CHECK (last_outbox_id >= 0),',
    '  updated_at TEXT NOT NULL',
    ')',
  ].join('\n'),
});
export const INDEX_DOCS_TABLE_SQL = 'CREATE TABLE IF NOT EXISTS engram_index_docs (node_id TEXT PRIMARY KEY, type_id TEXT NOT NULL, schema_version INTEGER NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL DEFAULT \'\', text TEXT NOT NULL, theme TEXT, tags_json TEXT NOT NULL DEFAULT \'[]\', scope TEXT, environment TEXT, valid_from TEXT, valid_until TEXT, updated_at TEXT, model_id TEXT, dimension INTEGER, vector BLOB, indexed_at TEXT NOT NULL)';
export const INDEX_FTS_TABLE_SQL = 'CREATE VIRTUAL TABLE IF NOT EXISTS engram_index_fts USING fts5(node_id UNINDEXED, tokens)';

export function ensureIndexSchema(store) {
  if (!store || typeof store.exec !== 'function') throw new TypeError('ensureIndexSchema needs a sqliteStore with exec()');
  store.exec(INDEX_DOCS_TABLE_SQL);
  store.exec(INDEX_FTS_TABLE_SQL);
  if (typeof store.migrate === 'function') store.migrate([INDEX_PROJECTION_MIGRATION]);
  else store.exec(INDEX_PROJECTION_MIGRATION.sql);
}
