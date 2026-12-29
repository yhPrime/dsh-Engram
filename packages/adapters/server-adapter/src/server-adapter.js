// plan: K8a server adapter operation core. All disclosure/sleep ownership stays in the existing services;
// this is the only host-facing operation port and stays free of DSH imports until the thin host wiring.
export class ServerAdapterError extends Error {
  constructor(code, message, details) { super(message ?? code); this.name = 'ServerAdapterError'; this.code = code; if (details !== undefined) this.details = details; }
}
const ACTION_LABELS = new Map([
  ['engram_find', 'Find candidate memory, experience or skill metadata. Does not return bodies.'],
  ['engram_open', 'Open a signed reference for tiers-2 metadata only.'],
  ['engram_read', 'Explicitly read a signed reference body, sections or a listed resource file.'],
  ['engram_feedback', 'Record usage feedback for a signed reference; experience lessons route through ExperiencePack.recordOutcome as an explicit supplement, never a growth prerequisite.'],
  ['engram_sleep', 'Run a sleep pass over completed batches; defaults to manual; only candidates and drafts are produced.'],
  ['engram_remember', 'Remember an explicit durable user preference through the graph-organize pipeline.'],
  ['engram_correct', 'Correct an existing memory preference through the graph-organize pipeline; a shared explicit canonicalKey replaces the old value.'],
  ['engram_forget', 'Forget a memory preference through the graph-organize pipeline; matching active targets are retired.'],
]);
export const SERVER_TOOL_NAMES = Object.freeze(['engram_find', 'engram_open', 'engram_read', 'engram_feedback', 'engram_sleep', 'engram_remember', 'engram_correct', 'engram_forget']);
const MAINTENANCE_TOOLS = new Map([['engram_remember', 'remember'], ['engram_correct', 'correct'], ['engram_forget', 'forget']]);
const LEGACY_SHIM_NAMES = new Set(['engram_find', 'engram_open', 'engram_read', 'engram_feedback', 'engram_sleep']);
const TOOL_SPECS = Object.freeze([
  Object.freeze({ name: 'engram_find', description: ACTION_LABELS.get('engram_find'), parameters: Object.freeze({ intent: Object.freeze({ type: 'string', required: true, description: 'What to look for, in your own words.' }) }) }),
  Object.freeze({ name: 'engram_open', description: ACTION_LABELS.get('engram_open'), parameters: Object.freeze({ ref: Object.freeze({ type: 'string', required: true, description: 'A short-lived reference from an injected source message.' }) }) }),
  Object.freeze({ name: 'engram_read', description: ACTION_LABELS.get('engram_read'), parameters: Object.freeze({ ref: Object.freeze({ type: 'string', required: true, description: 'A signed reference.' }), full: Object.freeze({ type: 'boolean', description: 'Read the full body.' }), sections: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }), description: 'Section ids to read; required sections are always included for skills.' }), file: Object.freeze({ type: 'string', description: 'A manifest-listed resource file path.' }) }) }),
  Object.freeze({ name: 'engram_feedback', description: ACTION_LABELS.get('engram_feedback'), parameters: Object.freeze({ ref: Object.freeze({ type: 'string', required: true, description: 'A signed reference.' }), outcome: Object.freeze({ type: 'string', required: true, description: 'The observed usage outcome.' }), note: Object.freeze({ type: 'string', description: 'Optional short note.' }), actor: Object.freeze({ type: 'string', description: 'Optional actor id.' }) }) }),
  Object.freeze({ name: 'engram_sleep', description: ACTION_LABELS.get('engram_sleep'), parameters: Object.freeze({ trigger: Object.freeze({ type: 'string', description: 'Optional sleep trigger; defaults to manual.' }) }) }),
  Object.freeze({ name: 'engram_remember', description: ACTION_LABELS.get('engram_remember'), parameters: Object.freeze({ text: Object.freeze({ type: 'string', required: true, description: 'The explicit durable preference to remember.' }), canonicalKey: Object.freeze({ type: 'string', description: 'Optional stable canonical key for later correct/forget calls.' }) }) }),
  Object.freeze({ name: 'engram_correct', description: ACTION_LABELS.get('engram_correct'), parameters: Object.freeze({ text: Object.freeze({ type: 'string', required: true, description: 'The corrected preference value.' }), canonicalKey: Object.freeze({ type: 'string', description: 'Explicit canonical key of the memory to replace; without it the correction stays dormant.' }) }) }),
  Object.freeze({ name: 'engram_forget', description: ACTION_LABELS.get('engram_forget'), parameters: Object.freeze({ text: Object.freeze({ type: 'string', required: true, description: 'The preference target to forget.' }), canonicalKey: Object.freeze({ type: 'string', description: 'Optional stable canonical key shared with the remembered memory.' }) }) }),
]);
function isPlainObject(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) return false; const p = Object.getPrototypeOf(value); return p === Object.prototype || p === null; }
function specCopy(spec) { return { name: spec.name, description: spec.description, parameters: Object.fromEntries(Object.entries(spec.parameters).map(([key, value]) => [key, { ...value, ...(value.items ? { items: { ...value.items } } : {}) }])) }; }

export class ServerAdapter {
  #disclosure; #sleep; #graphOrganize; #memoryPack; #autoProduction;
  constructor({ disclosureGate, sleepRuntime, graphOrganize, memoryPack, autoProduction }) {
    if (!disclosureGate || typeof disclosureGate.status !== 'function' || typeof disclosureGate.propose !== 'function' || typeof disclosureGate.open !== 'function' || typeof disclosureGate.find !== 'function' || typeof disclosureGate.read !== 'function' || typeof disclosureGate.feedback !== 'function') throw new ServerAdapterError('SERVER_INVALID', 'ServerAdapter needs disclosureGate');
    if (sleepRuntime !== undefined && sleepRuntime !== null && (typeof sleepRuntime.status !== 'function' || typeof sleepRuntime.run !== 'function')) throw new ServerAdapterError('SERVER_INVALID', 'ServerAdapter sleepRuntime must expose status() and run()');
    this.#disclosure = disclosureGate; this.#sleep = sleepRuntime ?? null;
    this.#graphOrganize = graphOrganize ?? null; this.#memoryPack = memoryPack ?? null; this.#autoProduction = autoProduction ?? null;
  }
  #organizeAvailable() {
    return Boolean(this.#autoProduction && typeof this.#autoProduction.enqueueCandidate === 'function'
      && this.#graphOrganize && typeof this.#graphOrganize.organizeCandidate === 'function'
      && this.#memoryPack && typeof this.#memoryPack.assessGate === 'function');
  }
  status() {
    return {
      disclosure: this.#disclosure.status(),
      sleep: this.#sleep === null ? { status: 'paused', enabled: false, code: 'SERVER_SLEEP_UNAVAILABLE', reason: 'sleepRuntime is unavailable' } : this.#sleep.status(),
      organize: this.#organizeAvailable()
        ? { status: 'ready', enabled: true, available: true }
        : { status: 'paused', enabled: false, available: false, code: 'SERVER_ORGANIZE_UNAVAILABLE', reason: 'autoProduction, graphOrganize and memoryPack are required' },
    };
  }
  propose(input) { return this.#disclosure.propose(input); }
  open(input) { return this.#disclosure.open(input); }
  find(input) { return this.#disclosure.find(input); }
  read(input, auditContext = undefined) { return auditContext === undefined ? this.#disclosure.read(input) : this.#disclosure.read(input, auditContext); }
  feedback(input) { return this.#disclosure.feedback(input); }
  #maintenance(operation, input) {
    if (!this.#organizeAvailable()) throw new ServerAdapterError('SERVER_ORGANIZE_UNAVAILABLE', 'the organize pipeline is unavailable');
    if (!isPlainObject(input)) throw new ServerAdapterError('SERVER_INVALID', operation + ' input must be an object');
    for (const key of Object.keys(input)) if (!['text', 'canonicalKey'].includes(key)) throw new ServerAdapterError('SERVER_INVALID', 'unknown ' + operation + ' field');
    if (typeof input.text !== 'string' || input.text.trim().length === 0 || [...input.text.trim()].length > 4000) throw new ServerAdapterError('SERVER_INVALID', operation + ' text must be a non-empty string up to 4000 characters');
    const candidate = { kind: 'memory', operation, data: { text: input.text.trim(), kind: 'preference' } };
    if (input.canonicalKey !== undefined) {
      if (typeof input.canonicalKey !== 'string' || input.canonicalKey.trim().length === 0 || input.canonicalKey.length > 512 || /[\u0000-\u001F\u007F]/.test(input.canonicalKey)) {
        throw new ServerAdapterError('SERVER_INVALID', operation + ' canonicalKey must be a non-empty control-free string up to 512 characters');
      }
      candidate.canonicalKey = input.canonicalKey.trim();
    }
    const candidateId = this.#autoProduction.enqueueCandidate(candidate);
    if (typeof candidateId !== 'string' || candidateId.length === 0) throw new ServerAdapterError('SERVER_ORGANIZE_UNAVAILABLE', 'the organize pipeline is paused');
    return this.#graphOrganize.organizeCandidate(candidateId);
  }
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
  // constructed (host wiring registers tools synchronously). Such an unbranded receiver keeps the
  // legacy five-descriptor surface until host wiring is updated; concrete instances expose the
  // four recall tools, optional engram_sleep, and the three maintenance tools only when all of
  // autoProduction/graphOrganize/memoryPack capabilities are available.
  listTools() {
    const specs = !(#sleep in this) ? TOOL_SPECS.filter((spec) => LEGACY_SHIM_NAMES.has(spec.name)) : TOOL_SPECS.filter((spec) => {
      if (spec.name === 'engram_sleep') return this.#sleep !== null;
      if (MAINTENANCE_TOOLS.has(spec.name)) return this.#organizeAvailable();
      return true;
    });
    return specs.map(specCopy);
  }
  buildToolDefinitions(defineTool, lazyCapabilities = null) {
    if (typeof defineTool !== 'function') throw new ServerAdapterError('SERVER_INVALID', 'buildToolDefinitions needs the host defineTool function');
    // A prototype-only receiver cannot inspect private runtime capabilities. Sync host wiring may
    // declare the capabilities of its composition explicitly; without that hint, retain the legacy
    // five-tool shim rather than advertising maintenance tools optimistically.
    const specs = !(#sleep in this) ? TOOL_SPECS.filter((spec) => {
      if (spec.name === 'engram_sleep') return lazyCapabilities?.sleep !== false;
      if (MAINTENANCE_TOOLS.has(spec.name)) return lazyCapabilities?.organize === true;
      return LEGACY_SHIM_NAMES.has(spec.name);
    }) : TOOL_SPECS.filter((spec) => {
      if (spec.name === 'engram_sleep') return this.#sleep !== null;
      if (MAINTENANCE_TOOLS.has(spec.name)) return this.#organizeAvailable();
      return true;
    });
    return specs.map((spec) => defineTool({
      name: spec.name,
      description: spec.description,
      parameters: specCopy(spec).parameters,
      output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: (args, exec) => exec === undefined ? this.callTool(spec.name, args) : this.callTool(spec.name, args, exec),
    }));
  }
  callTool(name, args = {}, auditContext = undefined) {
    if (typeof name !== 'string' || !ACTION_LABELS.has(name)) { let shown; try { shown = String(name); } catch { shown = '[unprintable]'; } throw new ServerAdapterError('SERVER_TOOL_UNKNOWN', 'unknown tool: ' + shown); }
    if (name === 'engram_find') return this.find(args);
    if (name === 'engram_open') return this.open(args);
    if (name === 'engram_read') return auditContext === undefined ? this.read(args) : this.read(args, auditContext);
    if (name === 'engram_feedback') return this.feedback(args);
    if (MAINTENANCE_TOOLS.has(name)) return this.#maintenance(MAINTENANCE_TOOLS.get(name), args);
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
