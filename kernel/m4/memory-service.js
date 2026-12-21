import { randomUUID } from 'node:crypto';
import { normalizeWorkspaceKey } from '../continuity/bind.js';

/**
 * Trusted user-facing memory service (ordinary M4 memories only).
 *
 * This module is a narrow, fail-closed adapter. It holds no database handle and
 * never opens SQLite: reads and writes all go through an injected M4 runtime's
 * actor facade, under the single-writer queue and the repository transactions.
 *
 * The HTTP layer must create one service per authenticated principal. The
 * principal is fixed here; a caller-supplied userId is only an equality
 * assertion, never an authority. trustedUserAdapter:true is an in-process trust
 * assertion, not an authentication mechanism and not a request field.
 */
export const MEMORY_SERVICE_VERSION = 'm4-memory-service-v1';
export const MEMORY_SERVICE_MAX_TEXT = 10000;
export const MEMORY_SERVICE_DEFAULT_LIMIT = 20;
export const MEMORY_SERVICE_MAX_LIMIT = 100;
export const MEMORY_SERVICE_BATCH_SIZE = 100;
export const MEMORY_SERVICE_MAX_ROWS_SCANNED = 10000;
export const MEMORY_SERVICE_ORDINARY_KINDS = Object.freeze(['preference', 'commitment', 'fact', 'event', 'experience']);
// Internal provenance stamp written by the trusted M4 repository only on a real
// model_auto pin in the private user scope. It is never a user confirmation.
const TRUSTED_AUTO_PIN_OWNER_SOURCE = 'trusted_runtime_auto_pin_owner_v1';
export const MEMORY_SERVICE_CODES = Object.freeze({
  UNTRUSTED_ADAPTER: 'M4_MEMORY_UNTRUSTED_ADAPTER',
  INVALID_INPUT: 'M4_MEMORY_INVALID_INPUT',
  FORBIDDEN: 'M4_MEMORY_FORBIDDEN',
  NOT_FOUND: 'M4_MEMORY_NOT_FOUND',
  NOT_EDITABLE: 'M4_MEMORY_NOT_EDITABLE',
  KIND_UNSUPPORTED: 'M4_MEMORY_KIND_UNSUPPORTED',
  SCOPE_UNSUPPORTED: 'M4_MEMORY_SCOPE_UNSUPPORTED',
  SCOPE_FORBIDDEN: 'M4_MEMORY_SCOPE_FORBIDDEN',
  CONFIRMATION_REQUIRED: 'M4_MEMORY_CONFIRMATION_REQUIRED',
  VERSION_CONFLICT: 'M4_MEMORY_VERSION_CONFLICT',
  BACKEND_UNAVAILABLE: 'M4_MEMORY_BACKEND_UNAVAILABLE',
  BACKEND_ERROR: 'M4_MEMORY_BACKEND_ERROR',
});

export class MemoryServiceError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = 'MemoryServiceError';
    this.code = code;
    this.expose = true;
    if (options.backendCode !== undefined) this.backendCode = options.backendCode;
    if (options.field !== undefined) this.field = options.field;
  }
}

function fail(code, message, options) { throw new MemoryServiceError(code, message, options); }
function isRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function assertRecord(value, what) {
  if (!isRecord(value)) fail(MEMORY_SERVICE_CODES.INVALID_INPUT, what + ' must be a plain object', { field: what });
}
function onlyKeys(value, allowed, what) {
  assertRecord(value, what);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'unsupported field in ' + what, { field: key });
  }
}
function nonEmptyString(value, what, maxLength) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail(MEMORY_SERVICE_CODES.INVALID_INPUT, what + ' must be a non-empty string', { field: what });
  }
  if (value.length > maxLength) fail(MEMORY_SERVICE_CODES.INVALID_INPUT, what + ' is too long', { field: what });
  return value;
}
function isOrdinaryKind(kind) { return MEMORY_SERVICE_ORDINARY_KINDS.includes(kind); }
function assertPrincipal(value) {
  let id = nonEmptyString(value, 'principal.userId', 200).trim();
  // The backend canonicalizes a single leading user: tag. Normalize repeated
  // trusted prefixes here so principalTag(principal) always equals the stored
  // created_by reference returned by the backend.
  while (id.startsWith('user:')) id = id.slice(5).trim();
  if (!id || id.startsWith('user:')) fail(MEMORY_SERVICE_CODES.UNTRUSTED_ADAPTER, 'invalid trusted principal');
  if (/[\u0000-\u001f\u007f]/.test(id)) fail(MEMORY_SERVICE_CODES.UNTRUSTED_ADAPTER, 'invalid trusted principal');
  return id;
}
function principalTag(principal) { return 'user:' + principal; }
function assertCaller(input, principal) {
  if (input.userId === undefined) return;
  if (typeof input.userId !== 'string') fail(MEMORY_SERVICE_CODES.FORBIDDEN, 'caller is not this trusted principal');
  const raw = input.userId.trim();
  if (raw !== principal && raw !== principalTag(principal)) fail(MEMORY_SERVICE_CODES.FORBIDDEN, 'caller is not this trusted principal');
}
function requestIdOf(input) {
  if (input.requestId === undefined) return randomUUID();
  return nonEmptyString(input.requestId, 'requestId', 200).trim();
}

function normalizeContext(raw) {
  const record = raw === undefined || raw === null ? {} : raw;
  assertRecord(record, 'trusted context');
  for (const key of Object.keys(record)) {
    if (!['workspaceKey', 'projectKey'].includes(key)) fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'unsupported trusted context field', { field: key });
  }
  let workspaceKey = '';
  let projectKey = '';
  if (record.workspaceKey !== undefined && record.workspaceKey !== null) {
    if (typeof record.workspaceKey !== 'string') fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'trusted workspaceKey must be a string');
    workspaceKey = normalizeWorkspaceKey(record.workspaceKey);
  }
  if (record.projectKey !== undefined && record.projectKey !== null) {
    if (typeof record.projectKey !== 'string') fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'trusted projectKey must be a string');
    projectKey = normalizeWorkspaceKey(record.projectKey);
  }
  if (!projectKey) projectKey = workspaceKey;
  return Object.freeze({ workspaceKey, projectKey });
}

function normalizeScope(raw, context) {
  onlyKeys(raw, ['kind', 'key'], 'scope');
  const kind = raw.kind;
  if (!['user', 'workspace', 'project'].includes(kind)) {
    fail(MEMORY_SERVICE_CODES.SCOPE_UNSUPPORTED, 'only user, workspace and project scopes are supported');
  }
  if (kind === 'user') {
    // User-private records use the fixed scope key. Ownership is the immutable
    // created_by principal tag checked on every read and write.
    if (raw.key !== undefined && raw.key !== null && raw.key !== '' && raw.key !== 'user') {
      fail(MEMORY_SERVICE_CODES.SCOPE_FORBIDDEN, 'user scope cannot name another owner');
    }
    return Object.freeze({ kind: 'user', key: 'user' });
  }
  const trustedKey = kind === 'workspace' ? context.workspaceKey : context.projectKey;
  if (raw.key !== undefined && raw.key !== null) {
    if (typeof raw.key !== 'string' || raw.key.trim().length === 0) fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'scope.key must be a non-empty string');
    if (!trustedKey) fail(MEMORY_SERVICE_CODES.SCOPE_FORBIDDEN, 'trusted context does not include this scope');
    if (normalizeWorkspaceKey(raw.key) !== trustedKey) fail(MEMORY_SERVICE_CODES.SCOPE_FORBIDDEN, 'scope is outside the trusted context');
  }
  if (!trustedKey) fail(MEMORY_SERVICE_CODES.SCOPE_FORBIDDEN, 'trusted context does not include this scope');
  return Object.freeze({ kind, key: trustedKey });
}

function scopeOf(memory) {
  const scope = isRecord(memory.scope) ? memory.scope : null;
  const kind = scope?.kind ?? memory.scopeKind;
  const key = scope?.key ?? memory.scopeKey;
  return { kind, key };
}
function createdByOf(memory) { return memory.createdBy ?? memory.created_by; }
// A model-created private memory has no user author. Only the explicit
// trusted-runtime owner projection, on an otherwise untouched model record,
// makes it the named local user's memory. Raw model arguments cannot set it.
function trustedAutoPinOwnerMatches(memory, principal, createdBy) {
  if (memory.authority !== 'model_recorded' || memory.origin !== 'model_inferred') return false;
  if (typeof createdBy !== 'string' || createdBy.length <= 'model:'.length || !createdBy.startsWith('model:')) return false;
  const metadata = isRecord(memory.metadata) ? memory.metadata : null;
  const projection = metadata && isRecord(metadata.autoPinOwner) ? metadata.autoPinOwner : null;
  if (!projection) return false;
  const keys = Object.keys(projection).sort();
  if (keys.length !== 4 || keys[0] !== 'ref' || keys[1] !== 'source' || keys[2] !== 'userId' || keys[3] !== 'version') return false;
  const tag = principalTag(principal);
  return projection.version === 1 && projection.source === TRUSTED_AUTO_PIN_OWNER_SOURCE && projection.userId === principal && projection.ref === tag;
}
async function isOwnedByUser(memory, principal, read) {
  const scope = scopeOf(memory);
  if (scope.kind !== 'user') return false;
  const owner = memory.ownerUserId ?? memory.owner_user_id;
  if (owner !== undefined && owner !== null) return owner === principal;
  const createdBy = createdByOf(memory);
  if (createdBy !== undefined && createdBy !== null) return createdBy === principalTag(principal) || trustedAutoPinOwnerMatches(memory, principal, createdBy);
  // Older projections without createdBy: the append-only pin history still
  // proves who created the memory via their user_manual pin. A model auto pin
  // released by this user does NOT transfer ownership.
  if (typeof read.listPins !== 'function') return false;
  const pins = await read.listPins({ memoryId: memory.memoryId });
  if (!Array.isArray(pins)) return false;
  return pins.some((pin) => pin && pin.pinnedBy === principalTag(principal));
}
async function mayAccess(memory, principal, context, read) {
  const scope = scopeOf(memory);
  if (scope.kind === 'user') return isOwnedByUser(memory, principal, read);
  if (scope.kind === 'workspace') return Boolean(context.workspaceKey) && normalizeWorkspaceKey(typeof scope.key === 'string' ? scope.key : '') === context.workspaceKey;
  if (scope.kind === 'project') return Boolean(context.projectKey) && normalizeWorkspaceKey(typeof scope.key === 'string' ? scope.key : '') === context.projectKey;
  return false;
}

function normalizePin(pin) {
  const value = isRecord(pin) ? pin : {};
  return {
    pinId: value.pinId ?? value.pin_id ?? null,
    memoryId: value.memoryId ?? value.memory_id ?? null,
    active: value.active === true || value.active === 1,
    pinClass: value.pinClass ?? value.pin_class ?? null,
    pinnedBy: value.pinnedBy ?? value.pinned_by ?? null,
    pinSource: value.pinSource ?? value.pin_source ?? null,
    pinReason: value.pinReason ?? value.pin_reason ?? null,
    pinRevision: value.pinRevision ?? value.pin_revision ?? null,
    pinnedAt: value.pinnedAt ?? value.pinned_at ?? null,
    releasedAt: value.releasedAt ?? value.released_at ?? null,
    releasedBy: value.releasedBy ?? value.released_by ?? null,
    releaseReason: value.releaseReason ?? value.release_reason ?? null,
    releaseVia: value.releaseVia ?? value.release_via ?? null,
  };
}

function memoryIdOfBackendResult(result, fallbackId) {
  const id = (isRecord(result) && (result.memoryId ?? result.memory_id ?? (isRecord(result.memory) ? result.memory.memoryId : undefined))) || fallbackId;
  if (typeof id !== 'string' || !id) fail(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'memory operation returned no identifier');
  return id;
}
function backendCodeOf(error) {
  const code = error && typeof error === 'object' ? error.code : undefined;
  return typeof code === 'string' && /^M4_[A-Z0-9_]+$/.test(code) ? code : undefined;
}
function translateBackendError(error) {
  if (error instanceof MemoryServiceError) return error;
  const code = backendCodeOf(error);
  if (code === 'M4_VERSION_CONFLICT') return new MemoryServiceError(MEMORY_SERVICE_CODES.VERSION_CONFLICT, 'memory changed since the base version; reload before retrying', { backendCode: code });
  if (code === 'M4_NOT_FOUND') return new MemoryServiceError(MEMORY_SERVICE_CODES.NOT_FOUND, 'memory not found', { backendCode: code });
  if (code === 'M4_CONFIRMATION_REQUIRED') return new MemoryServiceError(MEMORY_SERVICE_CODES.CONFIRMATION_REQUIRED, 'explicit confirmation is required', { backendCode: code });
  if (code === 'M4_ACTOR_FORBIDDEN') return new MemoryServiceError(MEMORY_SERVICE_CODES.FORBIDDEN, 'operation is not permitted for this principal', { backendCode: code });
  if (code === 'M4_MEMORY_NOT_EDITABLE' || code === 'M4_RULE_CONFIRM_REQUIRED' || code === 'M4_INVALID_TRANSITION') return new MemoryServiceError(MEMORY_SERVICE_CODES.NOT_EDITABLE, 'this memory cannot be changed here', { backendCode: code });
  return new MemoryServiceError(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'memory operation failed', { backendCode: code });
}

function assertRead(read) {
  for (const name of ['getMemory', 'listMemories', 'getDerived']) {
    if (!read || typeof read[name] !== 'function') fail(MEMORY_SERVICE_CODES.BACKEND_UNAVAILABLE, 'M4 read facade is unavailable');
  }
}
async function readMemoryRaw(read, memoryId) {
  try {
    const memory = await read.getMemory(memoryId);
    if (!isRecord(memory)) fail(MEMORY_SERVICE_CODES.NOT_FOUND, 'memory not found');
    return memory;
  } catch (error) { throw translateBackendError(error); }
}

async function buildMemoryView(memory, read) {
  const memoryId = memory.memoryId;
  if (typeof memoryId !== 'string' || !memoryId) fail(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'M4 returned an invalid memory');
  const scope = scopeOf(memory);
  let derived;
  try { derived = await read.getDerived(memoryId); } catch (error) { throw translateBackendError(error); }
  // Schema default (no derived row yet) is cold/visible. A present row is
  // always reported verbatim: governance may have hidden the released memory.
  const visibility = typeof derived?.visibility === 'string' ? derived.visibility : 'visible';
  const temperature = typeof derived?.temperature === 'string' ? derived.temperature : 'cold';
  const rawPins = Array.isArray(memory.pins) ? memory.pins : [];
  const pins = rawPins.map(normalizePin).filter((pin) => pin.active);
  const pinned = memory.pinned === true || pins.some((pin) => pin.active);
  return {
    id: memoryId,
    memoryId,
    kind: memory.kind,
    type: memory.kind,
    text: memory.text ?? null,
    scope: { kind: scope.kind, key: scope.key },
    revision: memory.currentVersionNo,
    version: memory.currentVersionNo,
    versionId: memory.currentVersionId ?? null,
    currentVersionNo: memory.currentVersionNo,
    currentVersionId: memory.currentVersionId ?? null,
    contentHash: memory.contentHash ?? null,
    state: memory.state,
    presence: memory.presence,
    activationState: memory.activationState ?? null,
    pinned,
    pins,
    pin: pins[0] ?? null,
    authority: memory.authority,
    origin: memory.origin,
    source: memory.origin ?? null,
    createdBy: createdByOf(memory) ?? null,
    createdVia: memory.createdVia ?? memory.created_via ?? null,
    metadata: isRecord(memory.metadata) ? memory.metadata : null,
    derived: {
      visibility,
      temperature,
      hidden: visibility !== 'visible',
      reason: derived?.reason ?? null,
      computedAt: derived?.computedAt ?? null,
      materialized: derived !== null && derived !== undefined,
    },
    visible: visibility === 'visible' && memory.state === 'live',
    createdAt: memory.createdAt ?? null,
    updatedAt: memory.updatedAt ?? null,
  };
}

function normalizeItemId(value) { return nonEmptyString(value, 'id', 200); }
function normalizeBaseVersion(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'baseVersion must be a positive integer', { field: 'baseVersion' });
  return value;
}
function encodeCursor(offset) {
  return Buffer.from(JSON.stringify({ v: 1, o: offset }), 'utf8').toString('base64url');
}
function decodeCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return 0;
  if (typeof cursor !== 'string' || cursor.length > 128 || !/^[A-Za-z0-9_-]+$/.test(cursor)) fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'invalid cursor', { field: 'cursor' });
  let decoded;
  try { decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'invalid cursor', { field: 'cursor' }); }
  if (!isRecord(decoded) || Object.keys(decoded).sort().join(',') !== 'o,v' || decoded.v !== 1 || !Number.isSafeInteger(decoded.o) || decoded.o < 0) {
    fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'invalid cursor', { field: 'cursor' });
  }
  return decoded.o;
}

/**
 * Create a user-principal-bound memory service.
 * Required: trustedUserAdapter === true and a fixed principal.userId.
 * Inject either getM4()/m4/actor/runtime (the SAME shared writer used by the
 * host runtime; this module never opens a second one). context, or trusted
 * resolveContext({principal}), supplies the normalized workspace/project
 * identity; request scope keys can only select within that trusted context.
 * Optional caller requestId values are idempotency keys, never authority.
 */
export function createMemoryService(options = {}) {
  if (!isRecord(options) || options.trustedUserAdapter !== true) {
    fail(MEMORY_SERVICE_CODES.UNTRUSTED_ADAPTER, 'memory service requires a trusted server-side user adapter');
  }
  onlyKeys(options, ['trustedUserAdapter', 'principal', 'getM4', 'm4', 'actor', 'runtime', 'context', 'resolveContext'], 'memory service options');
  if (!isRecord(options.principal)) fail(MEMORY_SERVICE_CODES.UNTRUSTED_ADAPTER, 'a fixed principal is required');
  onlyKeys(options.principal, ['userId'], 'principal');
  const principal = assertPrincipal(options.principal.userId);
  const staticContext = options.context === undefined ? Object.freeze({ workspaceKey: '', projectKey: '' }) : normalizeContext(options.context);
  if (options.resolveContext !== undefined && typeof options.resolveContext !== 'function') fail(MEMORY_SERVICE_CODES.UNTRUSTED_ADAPTER, 'resolveContext must be trusted server code');
  if (options.getM4 !== undefined && typeof options.getM4 !== 'function') fail(MEMORY_SERVICE_CODES.UNTRUSTED_ADAPTER, 'getM4 must be a function');

  function resolveContext() {
    const raw = typeof options.resolveContext === 'function' ? options.resolveContext(Object.freeze({ principal })) : staticContext;
    return normalizeContext(raw);
  }
  async function readFacade() {
    let m4 = null;
    try {
      if (typeof options.getM4 === 'function') m4 = await options.getM4();
      else if (options.m4 !== undefined) m4 = options.m4;
      else if (options.actor?.m4 !== undefined) m4 = options.actor.m4;
      else if (typeof options.runtime?.getM4 === 'function') m4 = await options.runtime.getM4();
      else if (options.runtime?.actor?.m4 !== undefined) m4 = options.runtime.actor.m4;
    } catch { m4 = null; }
    const read = m4?.read;
    if (!read) fail(MEMORY_SERVICE_CODES.BACKEND_UNAVAILABLE, 'M4 memory service is not available');
    assertRead(read);
    return { m4, read };
  }
  async function writeFacade() {
    const facade = await readFacade();
    const memory = facade.m4?.memory;
    if (!memory || typeof memory.createUser !== 'function' || typeof memory.updateUser !== 'function' || typeof memory.releasePin !== 'function') {
      fail(MEMORY_SERVICE_CODES.BACKEND_UNAVAILABLE, 'authorized memory writes are not available in this runtime');
    }
    return { ...facade, memory };
  }

  async function list(input = {}) {
    onlyKeys(input, ['userId', 'limit', 'cursor'], 'list input');
    assertCaller(input, principal);
    const limit = input.limit === undefined ? MEMORY_SERVICE_DEFAULT_LIMIT : input.limit;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MEMORY_SERVICE_MAX_LIMIT) fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'limit must be an integer from 1 to ' + MEMORY_SERVICE_MAX_LIMIT, { field: 'limit' });
    let rawOffset = decodeCursor(input.cursor);
    const context = resolveContext();
    const { read } = await readFacade();
    const page = [];
    let scanned = 0;
    let exhausted = false;
    while (page.length < limit && scanned < MEMORY_SERVICE_MAX_ROWS_SCANNED && !exhausted) {
      const batchSize = Math.min(MEMORY_SERVICE_BATCH_SIZE, MEMORY_SERVICE_MAX_ROWS_SCANNED - scanned);
      let batch;
      try { batch = await read.listMemories({ limit: batchSize, offset: rawOffset }); } catch (error) { throw translateBackendError(error); }
      if (!Array.isArray(batch)) fail(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'M4 memory list is invalid');
      if (batch.length === 0) { exhausted = true; break; }
      let filledWhileBatchRemained = false;
      for (const memory of batch) {
        rawOffset += 1;
        scanned += 1;
        if (!isRecord(memory) || typeof memory.memoryId !== 'string') continue;
        if (memory.kind === 'rule' || !isOrdinaryKind(memory.kind)) continue;
        let accessible = false;
        try { accessible = await mayAccess(memory, principal, context, read); } catch (error) { throw translateBackendError(error); }
        if (accessible) page.push(memory);
        if (page.length === limit) {
          // The rest of this fetched batch has not been counted in rawOffset;
          // resume from rawOffset. A short batch is not proof of exhaustion
          // when the page filled before reaching its end.
          filledWhileBatchRemained = true;
          break;
        }
      }
      if (!filledWhileBatchRemained && batch.length < batchSize) exhausted = true;
    }
    const items = [];
    for (const memory of page) items.push(await buildMemoryView(memory, read));
    const nextCursor = exhausted ? null : encodeCursor(rawOffset);
    return { items, nextCursor, scanned };
  }

  async function get(input = {}) {
    onlyKeys(input, ['id', 'userId'], 'get input');
    assertCaller(input, principal);
    const id = normalizeItemId(input.id);
    const context = resolveContext();
    const { read } = await readFacade();
    let memory;
    try { memory = await readMemoryRaw(read, id); } catch (error) {
      if (error.code === MEMORY_SERVICE_CODES.NOT_FOUND) return null;
      throw error;
    }
    if (!(await mayAccess(memory, principal, context, read))) return null;
    // Rule review/activation is a separate governed workflow, never exposed as
    // an ordinary editable memory by this service.
    if (memory.kind === 'rule' || !isOrdinaryKind(memory.kind)) return null;
    return buildMemoryView(memory, read);
  }

  async function create(input = {}) {
    onlyKeys(input, ['type', 'kind', 'scope', 'text', 'userId', 'source', 'requestId'], 'create input');
    assertCaller(input, principal);
    if (input.kind !== undefined && input.type !== undefined && input.kind !== input.type) fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'type and kind disagree');
    const type = input.type ?? input.kind;
    if (typeof type !== 'string') fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'type must be a non-empty string', { field: 'type' });
    if (!isOrdinaryKind(type)) fail(MEMORY_SERVICE_CODES.KIND_UNSUPPORTED, 'this kind is not supported by the ordinary memory service');
    if (input.source !== undefined && input.source !== 'user_manual') fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'only explicit user_manual creation is accepted here', { field: 'source' });
    const context = resolveContext();
    const scope = normalizeScope(input.scope, context);
    const text = nonEmptyString(input.text, 'text', MEMORY_SERVICE_MAX_TEXT);
    const requestId = requestIdOf(input);
    const { memory, read } = await writeFacade();
    let backendResult;
    try {
      backendResult = await memory.createUser({ userId: principal, kind: type, scope, text, source: 'user_manual', requestId });
    } catch (error) { throw translateBackendError(error); }
    const id = memoryIdOfBackendResult(backendResult);
    let row;
    try { row = await readMemoryRaw(read, id); } catch (error) {
      if (error.code === MEMORY_SERVICE_CODES.NOT_FOUND) fail(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'created memory could not be read back');
      throw error;
    }
    if (!(await mayAccess(row, principal, context, read))) fail(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'created memory is not readable by its principal');
    return buildMemoryView(row, read);
  }

  async function update(input = {}) {
    onlyKeys(input, ['id', 'baseVersion', 'patch', 'userId', 'requestId'], 'update input');
    assertCaller(input, principal);
    const id = normalizeItemId(input.id);
    const baseVersion = normalizeBaseVersion(input.baseVersion);
    onlyKeys(input.patch, ['text', 'type', 'scope'], 'patch');
    const patchKeys = Object.keys(input.patch);
    if (patchKeys.length === 0) fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'patch must change at least one field', { field: 'patch' });
    const context = resolveContext();
    const requestId = requestIdOf(input);
    const patch = {};
    if (Object.hasOwn(input.patch, 'text')) patch.text = nonEmptyString(input.patch.text, 'patch.text', MEMORY_SERVICE_MAX_TEXT);
    if (Object.hasOwn(input.patch, 'type')) {
      if (!isOrdinaryKind(input.patch.type)) fail(MEMORY_SERVICE_CODES.KIND_UNSUPPORTED, 'this kind is not supported by the ordinary memory service');
      patch.type = input.patch.type;
    }
    if (Object.hasOwn(input.patch, 'scope')) patch.scope = normalizeScope(input.patch.scope, context);

    const { memory, read } = await writeFacade();
    let current;
    try { current = await readMemoryRaw(read, id); } catch (error) {
      if (error.code === MEMORY_SERVICE_CODES.NOT_FOUND) fail(MEMORY_SERVICE_CODES.NOT_FOUND, 'memory not found');
      throw error;
    }
    if (!(await mayAccess(current, principal, context, read))) fail(MEMORY_SERVICE_CODES.NOT_FOUND, 'memory not found');
    if (current.kind === 'rule' || !isOrdinaryKind(current.kind)) fail(MEMORY_SERVICE_CODES.NOT_EDITABLE, 'rules and non-ordinary memories cannot be edited here');
    if (current.state !== 'live') fail(MEMORY_SERVICE_CODES.NOT_EDITABLE, 'only the current live memory can be edited');
    // Lead ruling m03841: a user may correct a live ordinary memory that is
    // user-authored or model-recorded. The backend creates a new immutable
    // version stamped user/user_manual (never a forged model origin) and keeps
    // every pin and derived state unchanged.
    // User authority can arrive through manual entry or confirmed dialogue;
    // the backend additionally checks the allowed origin for this transition.
    if (current.authority !== 'user' && current.authority !== 'model_recorded') {
      fail(MEMORY_SERVICE_CODES.NOT_EDITABLE, 'only user-authored or model-recorded ordinary memories can be edited here');
    }
    // Do not reject a retried requestId here: the backend resolves idempotent
    // replays before its atomic CAS. A genuinely stale baseVersion is rejected
    // by updateUser with M4_VERSION_CONFLICT and zero writes. Do not attach a
    // fresh baseContentHash here: it is part of the backend request fingerprint,
    // so deriving it from the current (already updated) row would turn a valid
    // retry into M4_IDEMPOTENCY_CONFLICT. baseVersion is the caller's base.
    let backendResult;
    try {
      backendResult = await memory.updateUser({ memoryId: id, baseVersion, userId: principal, patch, source: 'user_manual_edit', requestId });
    } catch (error) { throw translateBackendError(error); }
    const returnedId = memoryIdOfBackendResult(backendResult, id);
    if (returnedId !== id) fail(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'memory update returned a different identifier');
    let row;
    try { row = await readMemoryRaw(read, id); } catch (error) {
      if (error.code === MEMORY_SERVICE_CODES.NOT_FOUND) fail(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'updated memory could not be read back');
      throw error;
    }
    if (!(await mayAccess(row, principal, context, read))) fail(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'updated memory is not readable by its principal');
    return buildMemoryView(row, read);
  }

  async function releasePin(input = {}) {
    onlyKeys(input, ['id', 'baseVersion', 'userId', 'confirm', 'reason', 'requestId'], 'releasePin input');
    assertCaller(input, principal);
    const id = normalizeItemId(input.id);
    if (input.confirm !== true) fail(MEMORY_SERVICE_CODES.CONFIRMATION_REQUIRED, 'releasing protection requires explicit confirm:true');
    const baseVersion = normalizeBaseVersion(input.baseVersion);
    let reason;
    if (input.reason !== undefined) {
      if (typeof input.reason !== 'string' || input.reason.length > 500) fail(MEMORY_SERVICE_CODES.INVALID_INPUT, 'reason must be a string of at most 500 characters', { field: 'reason' });
      const trimmed = input.reason.trim();
      if (trimmed) reason = trimmed;
    }
    const context = resolveContext();
    const requestId = requestIdOf(input);
    const { memory, read } = await writeFacade();
    let current;
    try { current = await readMemoryRaw(read, id); } catch (error) {
      if (error.code === MEMORY_SERVICE_CODES.NOT_FOUND) fail(MEMORY_SERVICE_CODES.NOT_FOUND, 'memory not found');
      throw error;
    }
    if (!(await mayAccess(current, principal, context, read))) fail(MEMORY_SERVICE_CODES.NOT_FOUND, 'memory not found');
    if (current.kind === 'rule' || !isOrdinaryKind(current.kind)) fail(MEMORY_SERVICE_CODES.NOT_EDITABLE, 'rule pins are released through the rule workflow, not this service');
    // Explicit release also applies to an ordinary memory that is no longer
    // live/retrievable; the backend decides whether a pin is present to release.
    let backendResult;
    try {
      const request = { memoryId: id, baseVersion, userId: principal, confirm: true, requestId };
      if (reason !== undefined) request.reason = reason;
      backendResult = await memory.releasePin(request);
    } catch (error) { throw translateBackendError(error); }
    let row;
    try { row = await readMemoryRaw(read, id); } catch (error) {
      if (error.code === MEMORY_SERVICE_CODES.NOT_FOUND) fail(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'released memory could not be read back');
      throw error;
    }
    if (!(await mayAccess(row, principal, context, read))) fail(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'released memory is not readable by its principal');
    const view = await buildMemoryView(row, read);
    if (view.pinned) fail(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'memory is still reported as pinned after release');
    return view;
  }

  return Object.freeze({ version: MEMORY_SERVICE_VERSION, list, get, create, update, releasePin });
}

export default createMemoryService;
