// plan: K8b host-agnostic Client Adapter core. It delegates to uiShell/commandApi and keeps no cache;
// real DSH slots/locale/theme wiring stays in the later thin client binding.
import { renderLocalPage as renderUiLocalPage } from 'engram-ui-shell';

export class ClientAdapterError extends Error {
  constructor(code, message, details) { super(message ?? code); this.name = 'ClientAdapterError'; this.code = code; if (details !== undefined) this.details = details; }
}
function isPlainObject(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) return false; const p = Object.getPrototypeOf(value); return p === Object.prototype || p === null; }

export class ClientAdapter {
  #uiShell; #commandApi;
  constructor({ uiShell, commandApi }) {
    if (!uiShell || typeof uiShell.listContributions !== 'function' || typeof uiShell.getView !== 'function') throw new ClientAdapterError('CLIENT_INVALID', 'ClientAdapter needs uiShell');
    if (!commandApi || typeof commandApi.execute !== 'function') throw new ClientAdapterError('CLIENT_INVALID', 'ClientAdapter needs commandApi');
    this.#uiShell = uiShell; this.#commandApi = commandApi;
  }
  listContributions() { return this.#uiShell.listContributions().map((c) => ({ ...c })); }
  getView(name, options = {}) { return this.#uiShell.getView(name, options); }
  executeCommand(action, input = {}) { return this.#commandApi.execute(action, input); }
  renderLocalPage(args = {}) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return renderUiLocalPage({ uiShell: this.#uiShell });
    const a = { ...args }; return renderUiLocalPage({ ...a, uiShell: this.#uiShell });
  }
}
