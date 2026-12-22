// plan: K3 feature switch hub. Kernel.switches owns the manifest; this hub persists overrides
// and computes dependency-aware effective values. It does not execute any feature itself.

export class FeatureSwitchError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'FeatureSwitchError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const FEATURE_SWITCH_MIGRATION = Object.freeze({
  version: 3,
  name: 'feature-switch-v0',
  sql: [
    'CREATE TABLE IF NOT EXISTS feature_switch_overrides (',
    '  switch_id TEXT PRIMARY KEY,',
    '  value INTEGER NOT NULL CHECK (value IN (0, 1)),',
    '  updated_at TEXT NOT NULL',
    ')',
  ].join('\n'),
});

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export class FeatureSwitchHub {
  #store;
  #manifest;
  #overrides = new Map();
  #listeners = new Set();

  constructor({ store, manifest }) {
    if (!store || typeof store.get !== 'function' || typeof store.run !== 'function') {
      throw new FeatureSwitchError('SWITCH_HUB_INVALID', 'feature switch hub needs sqliteStore');
    }
    if (!manifest || typeof manifest.register !== 'function' || typeof manifest.get !== 'function' || typeof manifest.list !== 'function') {
      throw new FeatureSwitchError('SWITCH_HUB_INVALID', 'feature switch hub needs kernel.switches manifest');
    }
    this.#store = store;
    this.#manifest = manifest;
    for (const row of store.all('SELECT switch_id, value FROM feature_switch_overrides')) {
      this.#overrides.set(row.switch_id, row.value === 1);
    }
  }

  register(entry) {
    const normalized = this.#manifest.register(entry);
    this.#emit(normalized.id);
    return normalized;
  }

  get(id) {
    if (typeof id !== 'string' || !this.#manifest.has(id)) throw new FeatureSwitchError('SWITCH_UNKNOWN', `unknown feature switch: ${String(id)}`);
    return this.#manifest.get(id);
  }

  #effective(id, seen) {
    const entry = this.#manifest.get(id);
    if (!entry) throw new FeatureSwitchError('SWITCH_UNKNOWN', `unknown feature switch: ${id}`);
    if (seen.has(id)) throw new FeatureSwitchError('SWITCH_CYCLE', `feature switch dependency cycle at ${id}`);
    const own = this.#overrides.has(id) ? this.#overrides.get(id) : entry.default;
    if (!own) return false;
    const next = new Set(seen);
    next.add(id);
    for (const dependency of entry.dependsOn) {
      if (!this.#effective(dependency, next)) return false;
    }
    return true;
  }

  isEnabled(id) {
    if (typeof id !== 'string' || !this.#manifest.has(id)) throw new FeatureSwitchError('SWITCH_UNKNOWN', `unknown feature switch: ${String(id)}`);
    return this.#effective(id, new Set());
  }

  #describe(id) {
    const entry = this.#manifest.get(id);
    const override = this.#overrides.has(id) ? this.#overrides.get(id) : null;
    return {
      id: entry.id,
      title: entry.title,
      owner: entry.owner,
      default: entry.default,
      enabled: this.#effective(id, new Set()),
      override,
      effect: { frontend: entry.effect.frontend, backend: entry.effect.backend },
      dependsOn: [...entry.dependsOn],
    };
  }

  setEnabled(id, value) {
    this.get(id);
    if (typeof value !== 'boolean') throw new FeatureSwitchError('SWITCH_VALUE_INVALID', 'feature switch value must be a boolean');
    if (this.#overrides.get(id) === value) return this.#describe(id);
    this.#store.run(
      'INSERT INTO feature_switch_overrides (switch_id, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(switch_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      id, value ? 1 : 0, new Date().toISOString(),
    );
    this.#overrides.set(id, value);
    this.#emit(id);
    return this.#describe(id);
  }

  clearOverride(id) {
    this.get(id);
    const result = this.#store.run('DELETE FROM feature_switch_overrides WHERE switch_id = ?', id);
    if (result.changes > 0) {
      this.#overrides.delete(id);
      this.#emit(id);
    }
    return this.#describe(id);
  }

  snapshot() {
    return this.#manifest.list().map((entry) => this.#describe(entry.id)).sort((a, b) => a.id.localeCompare(b.id));
  }

  onChange(listener) {
    if (typeof listener !== 'function') throw new FeatureSwitchError('SWITCH_HUB_INVALID', 'onChange listener must be a function');
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  #emit(id) {
    if (this.#listeners.size === 0) return;
    const change = this.#describe(id);
    for (const listener of [...this.#listeners]) {
      try { listener(change); } catch { /* a listener must not break switch persistence or other listeners */ }
    }
  }
}
