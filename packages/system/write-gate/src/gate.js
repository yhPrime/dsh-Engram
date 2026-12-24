// plan: K2 write-gate: validate commands, enforce schema/state/preconditions, write GAM in one transaction,
// and make commandId replay idempotent. It is the only supported application write entry.
import { createHash } from 'node:crypto';

export class WriteGateError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'WriteGateError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const WRITE_GATE_MIGRATION = Object.freeze({
  version: 2,
  name: 'write-gate-v0',
  sql: [
    'CREATE TABLE IF NOT EXISTS write_commands (',
    '  command_id TEXT PRIMARY KEY,',
    '  request_hash TEXT NOT NULL,',
    '  kind TEXT NOT NULL,',
    '  result_json TEXT NOT NULL,',
    '  created_at TEXT NOT NULL,',
    '  actor TEXT,',
    '  reason TEXT',
    ')',
  ].join('\n'),
});

const COMMON_FIELDS = ['kind', 'commandId', 'actor', 'reason'];
const FIELDS_BY_KIND = {
  'node.create': ['typeId', 'schemaVersion', 'data', 'state', 'id'],
  'node.revise': ['nodeId', 'expectedRevision', 'data'],
  'node.transition': ['nodeId', 'expectedRevision', 'toState'],
  'edge.create': ['fromId', 'relation', 'toId'],
};
const MAX_DATA_DEPTH = 256;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function text(value) { return typeof value === 'string' && value.trim().length > 0; }

function optionalText(value, field) {
  if (value !== undefined && value !== null && typeof value !== 'string') {
    throw new WriteGateError('WRITE_COMMAND_INVALID', `${field} must be a string or null`);
  }
  return value ?? null;
}

function assertJsonDepth(value, depth = 0) {
  if (depth > MAX_DATA_DEPTH) throw new WriteGateError('WRITE_DATA_INVALID', `data exceeds the supported depth of ${MAX_DATA_DEPTH}`);
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) assertJsonDepth(value[index], depth + 1);
  } else {
    for (const key of Object.keys(value)) assertJsonDepth(value[key], depth + 1);
  }
}

function cloneJson(value) {
  let json;
  try { json = JSON.stringify(value); } catch (error) {
    throw new WriteGateError('WRITE_DATA_INVALID', `data must be JSON-serializable: ${error.message}`);
  }
  if (typeof json !== 'string') throw new WriteGateError('WRITE_DATA_INVALID', 'data must be JSON-serializable');
  const parsed = JSON.parse(json);
  assertJsonDepth(parsed);
  return parsed;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function requestHash(command) {
  return createHash('sha256').update(stableStringify(command), 'utf8').digest('hex');
}

function requireField(command, field) {
  if (!Object.prototype.hasOwnProperty.call(command, field)) {
    throw new WriteGateError('WRITE_COMMAND_INVALID', `${field} is required`);
  }
  return command[field];
}

function requireTextField(command, field) {
  const value = requireField(command, field);
  if (!text(value)) throw new WriteGateError('WRITE_COMMAND_INVALID', `${field} must be a non-empty string`);
  return value;
}

function requireRevision(command) {
  const value = requireField(command, 'expectedRevision');
  if (!Number.isSafeInteger(value) || value < 1) throw new WriteGateError('WRITE_COMMAND_INVALID', 'expectedRevision must be a positive integer');
  return value;
}

function normalizeCommand(input) {
  if (!isPlainObject(input)) throw new WriteGateError('WRITE_COMMAND_INVALID', 'command must be an object');
  if (!Object.prototype.hasOwnProperty.call(input, 'kind') || typeof input.kind !== 'string'
    || !Object.prototype.hasOwnProperty.call(FIELDS_BY_KIND, input.kind)) {
    throw new WriteGateError('WRITE_COMMAND_INVALID', 'unknown write command kind');
  }
  const kind = input.kind;
  const allowed = new Set([...COMMON_FIELDS, ...FIELDS_BY_KIND[kind]]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw new WriteGateError('WRITE_COMMAND_INVALID', `unknown field for ${kind}: ${key}`);
  }
  if (input.commandId !== undefined && !text(input.commandId)) {
    throw new WriteGateError('WRITE_COMMAND_INVALID', 'commandId must be a non-empty string');
  }
  const command = {
    kind,
    commandId: input.commandId ?? null,
    actor: optionalText(input.actor, 'actor'),
    reason: optionalText(input.reason, 'reason'),
  };
  if (kind === 'node.create') {
    command.typeId = requireTextField(input, 'typeId');
    command.schemaVersion = requireField(input, 'schemaVersion');
    if (!Number.isSafeInteger(command.schemaVersion) || command.schemaVersion < 1) {
      throw new WriteGateError('WRITE_COMMAND_INVALID', 'schemaVersion must be a positive integer');
    }
    command.data = cloneJson(requireField(input, 'data'));
    if (input.id !== undefined) {
      if (!text(input.id)) throw new WriteGateError('WRITE_COMMAND_INVALID', 'id must be a non-empty string');
      command.id = input.id;
    }
    if (input.state !== undefined) {
      if (!text(input.state)) throw new WriteGateError('WRITE_COMMAND_INVALID', 'state must be a non-empty string');
      command.state = input.state;
    }
  } else if (kind === 'node.revise') {
    command.nodeId = requireTextField(input, 'nodeId');
    command.expectedRevision = requireRevision(input);
    command.data = cloneJson(requireField(input, 'data'));
  } else if (kind === 'node.transition') {
    command.nodeId = requireTextField(input, 'nodeId');
    command.expectedRevision = requireRevision(input);
    command.toState = requireTextField(input, 'toState');
  } else {
    command.fromId = requireTextField(input, 'fromId');
    command.relation = requireTextField(input, 'relation');
    command.toId = requireTextField(input, 'toId');
  }
  return command;
}

export class WriteGate {
  #store;
  #schemas;
  #graph;
  #hooks = [];

  constructor({ store, schemas, graph }) {
    if (!store || typeof store.transaction !== 'function') throw new WriteGateError('WRITE_GATE_INVALID', 'write gate needs sqliteStore');
    if (!schemas || typeof schemas.require !== 'function') throw new WriteGateError('WRITE_GATE_INVALID', 'write gate needs schemaRegistry');
    if (!graph || typeof graph.getNode !== 'function') throw new WriteGateError('WRITE_GATE_INVALID', 'write gate needs gamGraph');
    this.#store = store;
    this.#schemas = schemas;
    this.#graph = graph;
    // Frozen-period transition shape (M1a): generic optional hooks are exposed on the instance
    // as a non-enumerable own property so the K2 prototype/export snapshots stay untouched until
    // the contracts package is unfrozen and WRITE_GATE_METHODS can list it.
    Object.defineProperty(this, 'registerMutationHook', {
      value: (hook) => this.#registerMutationHook(hook),
      enumerable: false,
      writable: false,
      configurable: false,
    });
  }

  #registerMutationHook(hook) {
    if (typeof hook !== 'function') throw new WriteGateError('WRITE_HOOK_INVALID', 'mutation hook must be a function');
    const entry = { hook };
    this.#hooks.push(entry);
    let active = true;
    return () => {
      if (!active) return false;
      active = false;
      const index = this.#hooks.indexOf(entry);
      if (index < 0) return false;
      this.#hooks.splice(index, 1);
      return true;
    };
  }

  // Hooks run synchronously inside submit's transaction after the GAM write and the command log
  // insert, before commit. A throwing hook therefore rolls back the domain write, the outbox
  // event, the command row and any derived-table/checkpoint changes made by the hook together.
  #invokeMutationHooks(command, result) {
    if (this.#hooks.length === 0) return;
    for (const entry of [...this.#hooks]) {
      // Each hook gets its own detached, frozen context snapshot so one hook cannot observe or
      // corrupt another hook's view (or the stored result) by mutating nested objects.
      const context = Object.freeze({
        kind: command.kind,
        commandId: command.commandId,
        command: cloneJson(command),
        result: cloneJson(result),
      });
      const outcome = entry.hook(context);
      if (outcome !== null && (typeof outcome === 'object' || typeof outcome === 'function') && typeof outcome.then === 'function') {
        Promise.resolve(outcome).catch(() => {});
        throw new WriteGateError('WRITE_HOOK_ASYNC', 'mutation hooks must be synchronous');
      }
    }
  }

  #nodeOrThrow(nodeId) {
    const node = this.#graph.getNode(nodeId);
    if (!node) throw new WriteGateError('WRITE_UNKNOWN_NODE', `node not found: ${nodeId}`, { nodeId });
    return node;
  }

  #checkData(typeId, schemaVersion, data) {
    const issues = this.#schemas.validate(data, typeId, schemaVersion);
    if (issues.length > 0) {
      throw new WriteGateError('WRITE_VALIDATION_FAILED', `data does not satisfy ${typeId}@${schemaVersion}`, { issues });
    }
  }

  submit(rawCommand) {
    const command = normalizeCommand(rawCommand);
    const hash = command.commandId === null ? null : requestHash(command);
    return this.#store.transaction(() => {
      if (command.commandId !== null) {
        const prior = this.#store.get('SELECT request_hash, result_json FROM write_commands WHERE command_id = ?', command.commandId);
        if (prior) {
          if (prior.request_hash !== hash) {
            throw new WriteGateError('WRITE_COMMAND_ID_CONFLICT', `commandId already used with another request: ${command.commandId}`, { commandId: command.commandId });
          }
          return JSON.parse(prior.result_json);
        }
      }

      let result;
      if (command.kind === 'node.create') {
        const definition = this.#schemas.require(command.typeId, command.schemaVersion);
        const state = command.state ?? definition.initialState;
        if (state !== definition.initialState) {
          throw new WriteGateError('WRITE_STATE_INVALID', `initial state must be ${definition.initialState}`, { expected: definition.initialState, actual: state });
        }
        this.#checkData(command.typeId, command.schemaVersion, command.data);
        result = this.#graph.createNode({
          id: command.id, typeId: command.typeId, schemaVersion: command.schemaVersion, state, data: command.data,
          actor: command.actor, reason: command.reason,
        });
      } else if (command.kind === 'node.revise') {
        const node = this.#nodeOrThrow(command.nodeId);
        if (node.revision !== command.expectedRevision) {
          throw new WriteGateError('WRITE_REVISION_CONFLICT', `node ${node.id} is at revision ${node.revision}`, { current: node.revision, expected: command.expectedRevision });
        }
        this.#schemas.require(node.typeId, node.schemaVersion);
        this.#checkData(node.typeId, node.schemaVersion, command.data);
        result = this.#graph.reviseNode({
          nodeId: node.id, expectedRevision: command.expectedRevision, data: command.data,
          actor: command.actor, reason: command.reason,
        });
      } else if (command.kind === 'node.transition') {
        const node = this.#nodeOrThrow(command.nodeId);
        if (node.revision !== command.expectedRevision) {
          throw new WriteGateError('WRITE_REVISION_CONFLICT', `node ${node.id} is at revision ${node.revision}`, { current: node.revision, expected: command.expectedRevision });
        }
        const definition = this.#schemas.require(node.typeId, node.schemaVersion);
        const allowed = Object.prototype.hasOwnProperty.call(definition.transitions, node.state)
          ? definition.transitions[node.state] : [];
        if (!allowed.includes(command.toState)) {
          throw new WriteGateError('WRITE_TRANSITION_DENIED', `${node.state} -> ${command.toState} is not allowed`, { from: node.state, to: command.toState });
        }
        result = this.#graph.transitionNode({
          nodeId: node.id, expectedRevision: command.expectedRevision, toState: command.toState,
          actor: command.actor, reason: command.reason,
        });
      } else {
        this.#nodeOrThrow(command.fromId);
        this.#nodeOrThrow(command.toId);
        result = this.#graph.addEdge({
          fromId: command.fromId, relation: command.relation, toId: command.toId, actor: command.actor,
        });
      }

      if (command.commandId !== null) {
        this.#store.run(
          'INSERT INTO write_commands (command_id, request_hash, kind, result_json, created_at, actor, reason) VALUES (?, ?, ?, ?, ?, ?, ?)',
          command.commandId, hash, command.kind, JSON.stringify(result), new Date().toISOString(), command.actor, command.reason,
        );
      }
      this.#invokeMutationHooks(command, result);
      return result;
    });
  }

  getCommand(commandId) {
    if (!text(commandId)) throw new WriteGateError('WRITE_COMMAND_INVALID', 'commandId must be a non-empty string');
    const row = this.#store.get('SELECT command_id, request_hash, kind, result_json, created_at, actor, reason FROM write_commands WHERE command_id = ?', commandId);
    if (!row) return undefined;
    return {
      commandId: row.command_id, requestHash: row.request_hash, kind: row.kind, result: JSON.parse(row.result_json),
      createdAt: row.created_at, actor: row.actor, reason: row.reason,
    };
  }

  listCommands() {
    return this.#store.all('SELECT command_id, request_hash, kind, created_at, actor, reason FROM write_commands ORDER BY created_at, command_id').map((row) => ({
      commandId: row.command_id, requestHash: row.request_hash, kind: row.kind,
      createdAt: row.created_at, actor: row.actor, reason: row.reason,
    }));
  }
}
