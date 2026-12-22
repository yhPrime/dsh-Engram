// plan: expose SQLiteStore as a kernel plugin service with cleanup bound to the fiber.
import { SqliteStore, StorageError } from './store.js';
import { resolveDataRoot } from 'engram-contracts';

export const SQLITE_STORE_SERVICE = 'sqliteStore';

export const sqliteStorePlugin = {
  name: 'sqlite-store',
  normalizeConfig(raw = {}) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new StorageError('STORAGE_INVALID_OPTIONS', 'sqlite-store config must be an object');
    }
    const dataRoot = resolveDataRoot({ dataRoot: raw.dataRoot });
    return { dataRoot, filename: raw.filename ?? 'engram.db' };
  },
  apply(ctx, config) {
    const store = new SqliteStore(config);
    try {
      ctx.provide(SQLITE_STORE_SERVICE, store);
      ctx.effect(() => () => { store.close(); });
    } catch (error) {
      try { store.close(); } catch { /* opening failed before the service was useful */ }
      throw error;
    }
  },
};
