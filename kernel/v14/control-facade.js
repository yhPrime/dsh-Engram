/** v1.4 narrow, read/edit-only UI control facade. Never exposes a database writer, actor, verified-evidence mint or pin authority. */
import { randomUUID } from 'node:crypto'
import { normalizeWorkspaceKey } from '../continuity/bind.js'
import { createMemoryService, MEMORY_SERVICE_CODES } from '../m4/memory-service.js'
import { describeSoftMemory } from '../m4/soft-memory-service.js'

export const V14_CONTROL_VERSION = 'v14-control-v1'
export const V14_CONTROL_CODES = Object.freeze({ INVALID_INPUT: 'V14_CONTROL_INVALID_INPUT', SCOPE_UNAVAILABLE: 'V14_CONTROL_SCOPE_UNAVAILABLE' })
export const V14_CONTROL_DEFAULTS = Object.freeze({ principalUserId: 'local-desktop-user' })
const CTRL = /[\u0000-\u001f\u007f]/u
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const fail = (code, message) => Object.assign(new Error(message), { code })

function boundedId(value, name) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 200 || CTRL.test(value)) throw fail(V14_CONTROL_CODES.INVALID_INPUT, name + ' must be a bounded non-empty identifier')
  return value
}
function checkKeys(input, allowed, required, label) {
  if (!plain(input)) throw fail(V14_CONTROL_CODES.INVALID_INPUT, label + ' must be a plain object')
  for (const key of Object.keys(input)) if (!allowed.includes(key)) throw fail(V14_CONTROL_CODES.INVALID_INPUT, 'unsupported field in ' + label + ': ' + key)
  for (const key of required) if (!Object.prototype.hasOwnProperty.call(input, key)) throw fail(V14_CONTROL_CODES.INVALID_INPUT, label + ' is missing ' + key)
}
function positiveVersion(value) {
  if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) { const n = Number(value); if (Number.isSafeInteger(n)) return n }
  return value
}

/**
 * @param {{soft:boolean,tasks?:object|null,resolveWorkspaceForSession?:Function,getM4?:Function,principalUserId?:string}} options
 * Workspace comes only from the host resolver shared with background soft extraction. Inputs cannot name a scope or owner.
 */
export function createV14ControlFacade(options = {}) {
  if (!plain(options)) throw new TypeError('v14 control options must be a plain object')
  for (const key of Object.keys(options)) if (!['soft', 'tasks', 'resolveWorkspaceForSession', 'getM4', 'principalUserId'].includes(key)) throw new TypeError('unsupported v14 control option: ' + key)
  const softEnabled = options.soft === true
  const tasks = options.tasks === undefined || options.tasks === null ? null : options.tasks
  if (tasks !== null && (typeof tasks.project !== 'function' || typeof tasks.recordDirective !== 'function')) throw new TypeError('v14 tasks facade requires a live task continuity runtime')
  if (!softEnabled && !tasks) return null
  const principal = options.principalUserId === undefined ? V14_CONTROL_DEFAULTS.principalUserId : options.principalUserId
  if (typeof principal !== 'string' || principal.trim() === '' || principal.length > 200 || CTRL.test(principal) || principal.startsWith('user:')) throw new TypeError('invalid v14 control principal')
  if (softEnabled) {
    if (typeof options.resolveWorkspaceForSession !== 'function') throw new TypeError('v14 soft control requires a trusted workspace resolver')
    if (typeof options.getM4 !== 'function') throw new TypeError('v14 soft control requires getM4')
  }

  // The same host-side session -> workspace mapping as automatic extraction. No request payload contributes to this map.
  function workspaceFor(sessionId) {
    boundedId(sessionId, 'sessionId')
    let raw = null
    try { raw = options.resolveWorkspaceForSession(Object.freeze({ sessionId })) } catch { raw = null }
    const candidate = typeof raw === 'string' ? raw : (raw && typeof raw.workspaceKey === 'string' ? raw.workspaceKey : '')
    let key = null
    try { key = candidate.trim() ? normalizeWorkspaceKey(candidate) : null } catch { key = null }
    if (!key || key.length > 1024 || CTRL.test(key)) throw fail(V14_CONTROL_CODES.SCOPE_UNAVAILABLE, 'trusted workspace is unavailable for this session')
    return key
  }
  const scopedServices = new Map()
  function serviceFor(workspaceKey) {
    let service = scopedServices.get(workspaceKey)
    if (!service) {
      service = createMemoryService({ trustedUserAdapter: true, principal: { userId: principal }, getM4: options.getM4, context: { workspaceKey } })
      scopedServices.set(workspaceKey, service)
    }
    return service
  }
  const described = (view) => { const soft = describeSoftMemory(view); return soft ? Object.freeze({ ...view, soft }) : null }
  const soft = softEnabled ? Object.freeze({
    async listForSession(input = {}) {
      checkKeys(input, ['sessionId', 'userId', 'limit', 'cursor'], ['sessionId', 'userId'], 'soft list input')
      boundedId(input.sessionId, 'sessionId')
      const service = serviceFor(workspaceFor(input.sessionId))
      let page = await service.list({ userId: input.userId, ...(input.limit !== undefined ? { limit: input.limit } : {}), ...(input.cursor !== undefined ? { cursor: input.cursor } : {}) })
      let items = page.items.map(described).filter(Boolean)
      // The ordinary memory list also contains user/workspace notes. Skip an all-nons soft page so the dedicated view does not appear empty while more rows exist.
      let guard = 0
      while (items.length === 0 && page.nextCursor && guard < 10000) { page = await service.list({ userId: input.userId, ...(input.limit !== undefined ? { limit: input.limit } : {}), cursor: page.nextCursor }); items = page.items.map(described).filter(Boolean); guard += 1 }
      return Object.freeze({ items: Object.freeze(items), nextCursor: page.nextCursor ?? null })
    },
    async getForSession(input = {}) {
      checkKeys(input, ['sessionId', 'id', 'userId'], ['sessionId', 'id', 'userId'], 'soft get input')
      boundedId(input.sessionId, 'sessionId'); boundedId(input.id, 'id')
      const view = await serviceFor(workspaceFor(input.sessionId)).get({ id: input.id, userId: input.userId })
      return view ? described(view) : null
    },
    async updateTextForSession(input = {}) {
      checkKeys(input, ['sessionId', 'id', 'baseVersion', 'text', 'userId', 'requestId'], ['sessionId', 'id', 'baseVersion', 'text', 'userId'], 'soft update input')
      boundedId(input.sessionId, 'sessionId'); boundedId(input.id, 'id')
      const service = serviceFor(workspaceFor(input.sessionId))
      const before = await service.get({ id: input.id, userId: input.userId })
      if (!before || !describeSoftMemory(before)) throw fail(MEMORY_SERVICE_CODES.NOT_FOUND, 'memory not found')
      const updated = await service.update({ id: input.id, baseVersion: positiveVersion(input.baseVersion), patch: { text: input.text }, userId: input.userId, requestId: input.requestId === undefined ? randomUUID() : input.requestId })
      const result = described(updated)
      if (!result) throw fail(MEMORY_SERVICE_CODES.BACKEND_ERROR, 'updated memory is no longer an automatic ordinary memory')
      return result
    },
  }) : undefined
  const taskFacade = tasks ? Object.freeze({
    async projectForSession(input = {}) {
      checkKeys(input, ['sessionId'], ['sessionId'], 'task projection input')
      const sessionId = boundedId(input.sessionId, 'sessionId')
      return tasks.project(sessionId)
    },
    async recordDirectiveForSession(input = {}) {
      checkKeys(input, ['sessionId', 'directive', 'requestId'], ['sessionId', 'directive'], 'task directive input')
      const sessionId = boundedId(input.sessionId, 'sessionId')
      if (!plain(input.directive)) throw fail(V14_CONTROL_CODES.INVALID_INPUT, 'directive must be a plain structured object')
      // requestId is an opaque host transport key, never model/user content. The runtime (which owns the durable receipt) validates it.
      return tasks.recordDirective({ sessionId, directive: input.directive, requestId: input.requestId === undefined ? randomUUID() : input.requestId })
    },
  }) : undefined
  return Object.freeze({ version: V14_CONTROL_VERSION, flags: Object.freeze({ softMemories: softEnabled, taskContinuity: Boolean(taskFacade) }), ...(soft ? { soft } : {}), ...(taskFacade ? { tasks: taskFacade } : {}) })
}

export default Object.freeze({ createV14ControlFacade, V14_CONTROL_VERSION, V14_CONTROL_CODES, V14_CONTROL_DEFAULTS })
