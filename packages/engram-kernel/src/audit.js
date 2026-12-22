// plan: a generic append-only in-memory audit log used by kernel-level registries.
// K0 does not persist audit; the SQLite audit store is a later system plugin.

export class AuditLog {
  #entries = [];
  #sequence = 0;

  append(type, detail = {}) {
    if (typeof type !== 'string' || type.trim().length === 0) {
      throw new TypeError('audit type must be a non-empty string');
    }
    if (detail === null || typeof detail !== 'object' || Array.isArray(detail)) {
      throw new TypeError('audit detail must be a plain object');
    }
    const payload = structuredClone(detail);
    const entry = deepFreeze({
      ...payload,
      seq: ++this.#sequence,
      type,
      at: new Date().toISOString(),
    });
    this.#entries.push(entry);
    return entry;
  }

  list() {
    return this.#entries.map((entry) => structuredClone(entry));
  }

  get size() {
    return this.#entries.length;
  }

  clear() {
    const count = this.#entries.length;
    this.#entries = [];
    return count;
  }
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}
