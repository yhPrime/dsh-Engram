// plan: K8a server adapter operation core. All disclosure/sleep ownership stays in the existing services;
// this is the only host-facing operation port and stays free of DSH imports until the thin host wiring.
export class ServerAdapterError extends Error {
  constructor(code, message, details) { super(message ?? code); this.name = 'ServerAdapterError'; this.code = code; if (details !== undefined) this.details = details; }
}
const ACTION_LABELS = new Map([
  ['engram_find', 'Find candidate memory, experience or skill metadata. Does not return bodies.'],
  ['engram_open', 'Open a signed reference for tiers-2 metadata only.'],
  ['engram_read', 'Explicitly read a signed reference body, sections or a listed resource file.'],
  ['engram_feedback', 'Record usage feedback for a signed reference.'],
  ['engram_sleep', 'Run a sleep pass over completed batches; defaults to manual; only candidates and drafts are produced.'],
]);
export const SERVER_TOOL_NAMES = Object.freeze(['engram_find', 'engram_open', 'engram_read', 'engram_feedback', 'engram_sleep']);
const TOOL_SPECS = Object.freeze([
  Object.freeze({ name: 'engram_find', description: ACTION_LABELS.get('engram_find'), parameters: Object.freeze({ intent: Object.freeze({ type: 'string', required: true, description: 'What to look for, in your own words.' }) }) }),
  Object.freeze({ name: 'engram_open', description: ACTION_LABELS.get('engram_open'), parameters: Object.freeze({ ref: Object.freeze({ type: 'string', required: true, description: 'A short-lived reference from an injected source message.' }) }) }),
  Object.freeze({ name: 'engram_read', description: ACTION_LABELS.get('engram_read'), parameters: Object.freeze({ ref: Object.freeze({ type: 'string', required: true, description: 'A signed reference.' }), full: Object.freeze({ type: 'boolean', description: 'Read the full body.' }), sections: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }), description: 'Section ids to read; required sections are always included for skills.' }), file: Object.freeze({ type: 'string', description: 'A manifest-listed resource file path.' }) }) }),
  Object.freeze({ name: 'engram_feedback', description: ACTION_LABELS.get('engram_feedback'), parameters: Object.freeze({ ref: Object.freeze({ type: 'string', required: true, description: 'A signed reference.' }), outcome: Object.freeze({ type: 'string', required: true, description: 'The observed usage outcome.' }), note: Object.freeze({ type: 'string', description: 'Optional short note.' }), actor: Object.freeze({ type: 'string', description: 'Optional actor id.' }) }) }),
  Object.freeze({ name: 'engram_sleep', description: ACTION_LABELS.get('engram_sleep'), parameters: Object.freeze({ trigger: Object.freeze({ type: 'string', description: 'Optional sleep trigger; defaults to manual.' }) }) }),
]);
function isPlainObject(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) return false; const p = Object.getPrototypeOf(value); return p === Object.prototype || p === null; }
function specCopy(spec) { return { name: spec.name, description: spec.description, parameters: Object.fromEntries(Object.entries(spec.parameters).map(([key, value]) => [key, { ...value, ...(value.items ? { items: { ...value.items } } : {}) }])) }; }

export class ServerAdapter {
  #disclosure; #sleep;
  constructor({ disclosureGate, sleepRuntime }) {
    if (!disclosureGate || typeof disclosureGate.status !== 'function' || typeof disclosureGate.propose !== 'function' || typeof disclosureGate.open !== 'function' || typeof disclosureGate.find !== 'function' || typeof disclosureGate.read !== 'function' || typeof disclosureGate.feedback !== 'function') throw new ServerAdapterError('SERVER_INVALID', 'ServerAdapter needs disclosureGate');
    if (sleepRuntime !== undefined && sleepRuntime !== null && (typeof sleepRuntime.status !== 'function' || typeof sleepRuntime.run !== 'function')) throw new ServerAdapterError('SERVER_INVALID', 'ServerAdapter sleepRuntime must expose status() and run()');
    this.#disclosure = disclosureGate; this.#sleep = sleepRuntime ?? null;
  }
  status() { return { disclosure: this.#disclosure.status(), sleep: this.#sleep === null ? { status: 'paused', enabled: false, code: 'SERVER_SLEEP_UNAVAILABLE', reason: 'sleepRuntime is unavailable' } : this.#sleep.status() }; }
  propose(input) { return this.#disclosure.propose(input); }
  open(input) { return this.#disclosure.open(input); }
  find(input) { return this.#disclosure.find(input); }
  read(input) { return this.#disclosure.read(input); }
  feedback(input) { return this.#disclosure.feedback(input); }
  #requireSleep() {
    if (this.#sleep === null) throw new ServerAdapterError('SERVER_SLEEP_UNAVAILABLE', 'sleepRuntime is unavailable');
    return this.#sleep;
  }
  runSleep(input = {}) {
    const sleep = this.#requireSleep();
    if (isPlainObject(input)) { const c = { ...input }; if (c.trigger === undefined) c.trigger = 'manual'; return sleep.run(c); }
    return sleep.run(input);
  }
  sessionEnded(input = {}) {
    if (!isPlainObject(input)) throw new ServerAdapterError('SERVER_INVALID', 'sessionEnded input must be an object');
    const c = { ...input }; c.trigger = 'session-end'; return this.#requireSleep().run(c);
  }
  // A host may call this prototype method on a prototype-only lazy shim before a real adapter is
  // constructed (host wiring registers tools synchronously). Such an unbranded receiver has no
  // sleep snapshot, so it keeps the full descriptor surface; concrete instances expose four tools
  // when sleepRuntime is absent and five when it is present.
  listTools() {
    const specs = !(#sleep in this) || this.#sleep !== null ? TOOL_SPECS : TOOL_SPECS.filter((spec) => spec.name !== 'engram_sleep');
    return specs.map(specCopy);
  }
  buildToolDefinitions(defineTool) {
    if (typeof defineTool !== 'function') throw new ServerAdapterError('SERVER_INVALID', 'buildToolDefinitions needs the host defineTool function');
    const specs = !(#sleep in this) || this.#sleep !== null ? TOOL_SPECS : TOOL_SPECS.filter((spec) => spec.name !== 'engram_sleep');
    return specs.map((spec) => defineTool({
      name: spec.name,
      description: spec.description,
      parameters: specCopy(spec).parameters,
      output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: (args) => this.callTool(spec.name, args),
    }));
  }
  callTool(name, args = {}) {
    if (typeof name !== 'string' || !ACTION_LABELS.has(name)) { let shown; try { shown = String(name); } catch { shown = '[unprintable]'; } throw new ServerAdapterError('SERVER_TOOL_UNKNOWN', 'unknown tool: ' + shown); }
    if (name === 'engram_find') return this.find(args);
    if (name === 'engram_open') return this.open(args);
    if (name === 'engram_read') return this.read(args);
    if (name === 'engram_feedback') return this.feedback(args);
    if (name === 'engram_sleep') {
      if (!isPlainObject(args)) return this.runSleep(args);
      const c = { ...args };
      if (c.trigger === undefined) return this.runSleep(c);
      if (c.trigger === 'session-end') return this.sessionEnded(c);
      return this.runSleep(c);
    }
    throw new ServerAdapterError('SERVER_TOOL_UNKNOWN', 'unknown tool: ' + name);
  }
}
