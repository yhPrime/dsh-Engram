// plan: M1a outbox projector. It consumes gam_outbox in ascending id order, dedupes one batch
// to the node ids touched and projects each node's CURRENT final GAM state (never an old revision),
// then persists the consumer checkpoint inside the same sqliteStore transaction as the index writes.
import { INDEX_PROJECTION_CONSUMER } from './index-schema.js';

const NODE_EVENTS = new Set(['node.created', 'node.revised', 'node.transitioned']);

export class IndexProjector {
  #store; #graph; #consumer; #projectNode; #backfillVectors;

  constructor({ store, graph, consumer = INDEX_PROJECTION_CONSUMER, projectNode, backfillVectors }) {
    if (!store || typeof store.get !== 'function' || typeof store.run !== 'function' || typeof store.all !== 'function' || typeof store.transaction !== 'function') {
      throw new TypeError('IndexProjector needs a transaction-capable sqliteStore');
    }
    if (!graph || typeof graph.listOutbox !== 'function') throw new TypeError('IndexProjector needs gamGraph');
    if (typeof projectNode !== 'function') throw new TypeError('IndexProjector needs a projectNode callback');
    if (typeof backfillVectors !== 'function') throw new TypeError('IndexProjector needs a backfillVectors callback');
    if (typeof consumer !== 'string' || consumer.trim().length === 0) throw new TypeError('IndexProjector needs a consumer name');
    this.#store = store; this.#graph = graph; this.#consumer = consumer;
    this.#projectNode = projectNode; this.#backfillVectors = backfillVectors;
  }

  get consumer() { return this.#consumer; }

  checkpoint() {
    const row = this.#store.get('SELECT last_outbox_id, updated_at FROM engram_projection_checkpoints WHERE consumer = ?', this.#consumer);
    if (!row) return { lastOutboxId: 0, updatedAt: null };
    return { lastOutboxId: row.last_outbox_id, updatedAt: row.updated_at };
  }

  latestOutboxId() {
    const row = this.#store.get('SELECT COALESCE(MAX(id), 0) AS latest FROM gam_outbox');
    return row ? row.latest : 0;
  }

  pendingCount() {
    const row = this.#store.get('SELECT COUNT(*) AS n FROM gam_outbox WHERE id > ?', this.checkpoint().lastOutboxId);
    return row ? row.n : 0;
  }

  snapshot() {
    const cp = this.checkpoint();
    return { consumer: this.#consumer, checkpoint: cp.lastOutboxId, updatedAt: cp.updatedAt, latestOutboxId: this.latestOutboxId(), pending: this.pendingCount() };
  }

  writeCheckpoint(lastOutboxId, updatedAt = new Date().toISOString()) {
    if (!Number.isSafeInteger(lastOutboxId) || lastOutboxId < 0) throw new TypeError('checkpoint id must be a non-negative safe integer');
    this.#store.run(
      'INSERT INTO engram_projection_checkpoints (consumer, last_outbox_id, updated_at) VALUES (?, ?, ?) ON CONFLICT(consumer) DO UPDATE SET last_outbox_id = excluded.last_outbox_id, updated_at = excluded.updated_at',
      this.#consumer, lastOutboxId, updatedAt,
    );
    return { lastOutboxId, updatedAt };
  }

  syncPending({ limit } = {}) {
    return this.#store.transaction(() => {
      const cp = this.checkpoint();
      const events = this.#graph.listOutbox({ afterId: cp.lastOutboxId });
      const batch = limit === undefined ? events : events.slice(0, limit);
      const nodeIds = new Map();
      let ignoredEvents = 0;
      for (const event of batch) {
        if (NODE_EVENTS.has(event.eventType)) {
          if (!nodeIds.has(event.subjectId)) nodeIds.set(event.subjectId, event.id);
        } else {
          ignoredEvents += 1;
        }
      }
      let indexed = 0; let removed = 0; let skipped = 0; let vectors = 0;
      for (const nodeId of nodeIds.keys()) {
        const outcome = this.#projectNode(nodeId);
        const action = outcome && outcome.action;
        if (action === 'indexed') { indexed += 1; if (outcome.vector === true) vectors += 1; }
        else if (action === 'removed') removed += 1;
        else skipped += 1;
      }
      const consumed = batch.length;
      const lastId = consumed > 0 ? batch[consumed - 1].id : cp.lastOutboxId;
      const updatedAt = consumed > 0 ? new Date().toISOString() : cp.updatedAt;
      if (consumed > 0) this.writeCheckpoint(lastId, updatedAt);
      const vectorsResult = this.#backfillVectors();
      return {
        consumer: this.#consumer,
        consumed,
        from: consumed > 0 ? batch[0].id : null,
        to: consumed > 0 ? lastId : null,
        nodes: nodeIds.size,
        indexed, removed, skipped, ignoredEvents, vectors,
        vectorsRebuilt: vectorsResult.rebuilt,
        vectorsPending: vectorsResult.pending,
        vectorStatus: vectorsResult.status,
        vectorCode: vectorsResult.code,
        vectorReason: vectorsResult.reason,
        checkpoint: lastId,
        updatedAt,
        pendingOutbox: this.pendingCount(),
      };
    });
  }

  syncNode(nodeId) {
    return this.#store.transaction(() => {
      const outcome = this.#projectNode(nodeId);
      const vectorsResult = this.#backfillVectors();
      return {
        consumer: this.#consumer,
        nodeId,
        action: outcome && outcome.action ? outcome.action : 'skipped',
        vector: outcome && outcome.vector === true,
        vectorsRebuilt: vectorsResult.rebuilt,
        vectorsPending: vectorsResult.pending,
        vectorStatus: vectorsResult.status,
        vectorCode: vectorsResult.code,
        vectorReason: vectorsResult.reason,
        checkpoint: this.checkpoint().lastOutboxId,
      };
    });
  }
}
