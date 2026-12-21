/**
 * Conservative adapter for the official in-process DSH `tools/result` observation.
 *
 * Installed DSH contracts expose `tools/result` as `(exec, result)` where `result` is the final canonical
 * `ToolExecutionSuccess | ToolExecutionFailure`. Only an explicitly successful, known tools' structured `value`
 * becomes a deterministic fact. Model-facing text (`result.content` / stdout / stderr), assistant self-reports,
 * hook success, and unknown tools are never read as truth. This adapter never opens SQLite or writes a revision:
 * a caller passes a trusted journal and the observed official session/workspace identity; `observeToolResult`
 * persists through `journal.observeVerifiedFact` -> actor.m2. `tools/result` is an in-process observation, not a
 * durable host receipt: if the process dies before that M2 transaction commits, no fact exists. Subscriber
 * failures must be reported by the caller; this module never fabricates completion or a done item.
 *
 * Supported official shapes (DSH 0.3.0-rc.4 source):
 * - `pwsh` / `bash`: foreground result with integer exitCode===0, signal===null, timedOut===false, aborted===false,
 *   not stopped, sandbox not denied/failed -> `command_result` (never `test_result`; exit 0 alone proves no test counts).
 * - `write`: structured outcome operation create/update with path and after text -> `file_created` / `file_written`.
 * - `edit`: structured outcome with path, before and after strings -> `file_written`.
 * File facts retain the path, SHA-256 and UTF-8 byte length of the final `after` text. The body itself is never stored.
 * Their evidence locator is the reported file path; the trusted host call identity remains in the idempotency key.
 * Everything else (`apply_patch`, document tools, arbitrary/MCP tools, background/promoted jobs, malformed or failed shapes)
 * is ignored fail-closed. The normalized payload retains only structured status/identity fields, never generic output text.
 */
import crypto from 'node:crypto'

export const FACT_ADAPTER_VERSION = 'm2-tool-facts-v2'
export const FACT_ADAPTER_SUPPORTED_TOOLS = Object.freeze(['pwsh', 'bash', 'write', 'edit'])
export const FACT_ADAPTER_CODES = Object.freeze({
  INVALID_OBSERVATION: 'FACT_ADAPTER_INVALID_OBSERVATION',
  UNSUPPORTED_TOOL: 'FACT_ADAPTER_UNSUPPORTED_TOOL',
  MISSING_CALL_ID: 'FACT_ADAPTER_MISSING_CALL_ID',
  MISSING_SESSION_ID: 'FACT_ADAPTER_MISSING_SESSION_ID',
  SESSION_MISMATCH: 'FACT_ADAPTER_SESSION_MISMATCH',
  TOOL_ERROR: 'FACT_ADAPTER_TOOL_ERROR',
  NON_AFFIRMATIVE: 'FACT_ADAPTER_RESULT_NOT_AFFIRMATIVE',
  STRUCTURED_VALUE_REQUIRED: 'FACT_ADAPTER_STRUCTURED_VALUE_REQUIRED',
  SHELL_NOT_FOREGROUND: 'FACT_ADAPTER_SHELL_NOT_FOREGROUND',
  SHELL_STATUS_NOT_SUCCESS: 'FACT_ADAPTER_SHELL_STATUS_NOT_SUCCESS',
  SHELL_RESULT_MALFORMED: 'FACT_ADAPTER_SHELL_RESULT_MALFORMED',
  FILE_RESULT_MALFORMED: 'FACT_ADAPTER_FILE_RESULT_MALFORMED',
  TARGET_REQUIRED: 'FACT_ADAPTER_TARGET_REQUIRED'
})
const C = FACT_ADAPTER_CODES
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const nonempty = (v) => typeof v === 'string' && v.trim() !== ''
const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')

function rejected(reason, host = null) { return { ok: false, reason, host } }

/**
 * Pure classifier. Input: `{exec, result, sessionId?}` from `tools/result`; `sessionId` is only an observer
 * identity override for hosts where `exec.agent.id` is unavailable, and must agree with it when both exist.
 * Returns `{ok:true, sessionId, host:{tool,callId,sessionId}, fact:{kind,payload,locator,idempotencyKey,source,authority}}`
 * or `{ok:false, reason, host}`. Rejections are ordinary return values and never touch a journal.
 */
export function classifyToolResult(input = {}) {
  if (!record(input)) return rejected(C.INVALID_OBSERVATION)
  const { exec, result } = input
  if (!record(exec) || !record(result)) return rejected(C.INVALID_OBSERVATION)
  const tool = nonempty(exec.name) ? exec.name : null
  const callId = nonempty(exec.callId) ? exec.callId : null
  const hostAgentId = record(exec.agent) && nonempty(exec.agent.id) ? exec.agent.id : null
  const override = nonempty(input.sessionId) ? input.sessionId : null
  if (hostAgentId && override && hostAgentId !== override) return rejected(C.SESSION_MISMATCH, { tool, callId, sessionId: hostAgentId })
  const sessionId = hostAgentId ?? override
  const host = { tool, callId, sessionId }
  if (!tool || !FACT_ADAPTER_SUPPORTED_TOOLS.includes(tool)) return rejected(C.UNSUPPORTED_TOOL, host)
  if (!callId) return rejected(C.MISSING_CALL_ID, host)
  if (!sessionId) return rejected(C.MISSING_SESSION_ID, host)
  if (result.isError === true) return rejected(C.TOOL_ERROR, host)
  if (result.isError !== false) return rejected(C.NON_AFFIRMATIVE, host)
  if (!record(result.value)) return rejected(C.STRUCTURED_VALUE_REQUIRED, host)
  const value = result.value
  let kind, payload, fileLocator = null

  if (tool === 'pwsh' || tool === 'bash') {
    if (value.kind !== 'foreground') return rejected(C.SHELL_NOT_FOREGROUND, host)
    if (!Number.isInteger(value.exitCode) || value.exitCode !== 0) return rejected(C.SHELL_STATUS_NOT_SUCCESS, host)
    if (value.timedOut !== false || value.aborted !== false || value.signal !== null) return rejected(C.SHELL_STATUS_NOT_SUCCESS, host)
    if (has(value, 'stopped') && value.stopped !== undefined && value.stopped !== null && value.stopped !== '') return rejected(C.SHELL_STATUS_NOT_SUCCESS, host)
    if (has(value, 'sandbox') && value.sandbox !== undefined) {
      if (!record(value.sandbox) || value.sandbox.denied !== false) return rejected(C.SHELL_STATUS_NOT_SUCCESS, host)
      if (has(value.sandbox, 'runnerFailed') && value.sandbox.runnerFailed !== undefined && value.sandbox.runnerFailed !== false) return rejected(C.SHELL_STATUS_NOT_SUCCESS, host)
    }
    if (!nonempty(value.cwd)) return rejected(C.SHELL_RESULT_MALFORMED, host)
    kind = 'command_result'
    // Deliberately omit content/stdout/stderr: arbitrary text is not machine truth and is never persisted as verified.
    payload = { kind: 'foreground', tool, exitCode: 0, signal: null, timedOut: false, aborted: false, cwd: value.cwd }
  } else {
    if (!nonempty(value.path)) return rejected(C.FILE_RESULT_MALFORMED, host)
    if (tool === 'write') {
      if (value.operation !== 'create' && value.operation !== 'update') return rejected(C.FILE_RESULT_MALFORMED, host)
      if (!(value.before === null || typeof value.before === 'string') || typeof value.after !== 'string') return rejected(C.FILE_RESULT_MALFORMED, host)
      kind = value.operation === 'create' ? 'file_created' : 'file_written'
      const content = Buffer.from(value.after, 'utf8')
      payload = { tool, operation: value.operation, path: value.path, contentHash: crypto.createHash('sha256').update(content).digest('hex'), hashAlgo: 'sha256', bytes: content.length }
      fileLocator = value.path
    } else {
      if (typeof value.before !== 'string' || typeof value.after !== 'string') return rejected(C.FILE_RESULT_MALFORMED, host)
      kind = 'file_written'
      const content = Buffer.from(value.after, 'utf8')
      payload = { tool, path: value.path, contentHash: crypto.createHash('sha256').update(content).digest('hex'), hashAlgo: 'sha256', bytes: content.length }
      fileLocator = value.path
    }
  }

  const id = digest(['m2-tool-fact-v2', sessionId, tool, callId])
  return {
    ok: true,
    sessionId,
    host,
    fact: {
      kind,
      payload,
      // Re-emitting the same official call is a replay; a changed payload under that identity is an idempotency conflict.
      idempotencyKey: 'host:tools/result:' + id,
      locator: fileLocator ?? ('host:tools/result:' + tool + ':' + id),
      source: 'tool-result',
      authority: 'deterministic'
    }
  }
}

/**
 * Persist one official `tools/result` observation through a caller-owned continuity journal.
 * Usage from a trusted host listener:
 *   target.on('tools/result', (exec, result) => observeToolResult(journal, exec, result, { workspaceKey }))
 * or `{ threadId }` when the host already resolved the bound thread. The target is never inferred from tool args/output.
 * Options: `threadId` OR `workspaceKey` (sessionId defaults to official exec.agent.id), optional `sessionId` override, `at`.
 * Returns `{ok:false, action:'ignored', reason, host}` without any DB call for rejected observations.
 * Returns `{ok:true, action:'verified-fact', idempotent, threadId, event, evidence, ruleVersion, host}` after commit.
 * Journal errors (closed, no active binding, idempotency conflict) propagate; this adapter does not swallow or forge success.
 */
export async function observeToolResult(journal, exec, result, options = {}) {
  if (!journal || typeof journal.observeVerifiedFact !== 'function') throw new TypeError('observeToolResult requires a continuity journal')
  if (!record(options)) throw new TypeError('observeToolResult options must be an object')
  const classification = classifyToolResult({ exec, result, ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}) })
  if (!classification.ok) return { action: 'ignored', ...classification }
  const target = {}
  if (options.threadId !== undefined) {
    if (!nonempty(options.threadId)) { const e = new Error('threadId must be a non-empty string'); e.code = C.TARGET_REQUIRED; throw e }
    target.threadId = options.threadId
  } else {
    if (!nonempty(options.workspaceKey)) { const e = new Error('observeToolResult requires options.threadId or options.workspaceKey plus the official session'); e.code = C.TARGET_REQUIRED; throw e }
    target.sessionId = classification.sessionId
    target.workspaceKey = options.workspaceKey
  }
  const observed = await journal.observeVerifiedFact({ ...classification.fact, ...target, ...(options.at !== undefined ? { at: options.at } : {}) })
  return { ok: true, ...observed, host: classification.host }
}
