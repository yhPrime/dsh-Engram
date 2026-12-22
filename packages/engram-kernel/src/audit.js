// plan: a generic append-only in-memory audit log used by kernel-level registries.
// K0 does not persist audit; the SQLite audit store is a later system plugin.

export class AuditLog {
  #entries = [];
  #sequence = 0;

  append(type, detail = {}) {
    if (typeof type !== 'string' || type.length === 0) {
      throw new TypeError('audit type must be a non-empty string');
    }
    const entry = Object.freeze({
      ...detail,
      seq: ++this.#sequence,
      type,
      at: new Date().toISOString(),
    });
    this.#entries.push(entry);
    return entry;
  }

  list() {
    return this.#entries.map((entry) => ({ ...entry }));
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
