// v1.4 host-only bridge: a committed deterministic file-write fact may satisfy an explicit task requirement.
// It never parses assistant prose or command stdout, and never certifies an arbitrary filesystem read.
import { createHash } from 'node:crypto'
import { createVerifiedEvidence } from './task-continuity.js'

export const TASK_TOOL_EVIDENCE_VERSION = 'v14-task-tool-evidence-v1'
const FILE_FACT_KINDS = new Set(['file_created', 'file_written'])
const FILE_TOOLS = new Set(['write', 'edit'])
const SHA256 = /^[0-9a-f]{64}$/
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function normalizedPath(value) {
  if (typeof value !== 'string') return null
  let path = value.trim().replace(/\\/g, '/').replace(/\/+/g, '/')
  if (!path || path.length > 4096 || /[\u0000-\u001f\u007f]/u.test(path)) return null
  if (path.length > 1 && path.endsWith('/') && !/^[A-Za-z]:\/$/.test(path)) path = path.replace(/\/+$/, '')
  return path
}

function pendingArtifactStep(task, path, sha256) {
  for (const step of task.nextSteps || []) {
    const requirement = step && step.requires
    if (!requirement || !['artifact_verified', 'file_exists'].includes(requirement.kind)) continue
    if (normalizedPath(requirement.path) !== path) continue
    if (requirement.sha256 !== undefined && String(requirement.sha256).toLowerCase() !== sha256) continue
    return true
  }
  return false
}

function alreadyApplied(task, evidenceId) {
  const buckets = [task.progress && task.progress.verifiedSteps, task.deliverables, task.verifiedChecks]
  return buckets.some((items) => Array.isArray(items) && items.some((item) => Array.isArray(item && item.evidenceIds) && item.evidenceIds.includes(evidenceId)))
}

/**
 * Trusted host adapter over the existing task runtime. `observe` accepts only a successful M2
 * deterministic file-write observation. Its stable event id supplies both the task evidence id
 * and the replay key, so a duplicate host emission is a no-op or reducer-level idempotent replay.
 * The bridge does not expose the runtime to models or HTTP handlers and does not write storage itself.
 */
export function createTaskToolEvidenceBridge(options = {}) {
  if (!plain(options)) throw new TypeError('task tool evidence bridge options must be a plain object')
  for (const key of Object.keys(options)) if (key !== 'runtime') throw new TypeError('unsupported task tool evidence bridge option: ' + key)
  const { runtime } = options
  if (!runtime || typeof runtime.project !== 'function' || typeof runtime.recordVerifiedEvidence !== 'function') throw new TypeError('runtime must provide project and recordVerifiedEvidence')

  async function observe(observation) {
    if (!plain(observation) || observation.ok !== true || observation.action !== 'verified-fact') return { status: 'ignored', reason: 'not-verified-fact' }
    const event = observation.event; const evidence = observation.evidence; const host = observation.host
    if (!plain(event) || !plain(evidence) || !plain(host) || typeof host.sessionId !== 'string' || !host.sessionId) return { status: 'ignored', reason: 'malformed-observation' }
    if (!FILE_FACT_KINDS.has(event.kind) || event.source !== 'tool-result' || event.authority !== 'deterministic' || evidence.verification !== 'verified' || evidence.sourceEventId !== event.eventId) return { status: 'ignored', reason: 'not-deterministic-file-fact' }
    const payload = event.payload
    if (!plain(payload) || !FILE_TOOLS.has(payload.tool) || payload.tool !== host.tool || payload.hashAlgo !== 'sha256' || !SHA256.test(String(payload.contentHash))) return { status: 'ignored', reason: 'unsupported-file-fact' }
    const path = normalizedPath(payload.path)
    const observedId = typeof evidence.evidenceId === 'string' ? evidence.evidenceId : ''
    if (!path || !observedId || observedId.length > 480 || typeof event.eventId !== 'string' || !event.eventId || event.eventId.length > 160 || typeof event.occurredAt !== 'string' || !Number.isFinite(Date.parse(event.occurredAt))) return { status: 'ignored', reason: 'incomplete-file-fact' }

    const projection = await runtime.project(host.sessionId)
    if (!projection || projection.status !== 'active' || !projection.task) return { status: 'ignored', reason: 'no-active-task' }
    const task = projection.task
    const evidenceId = 'm2-fact:' + observedId
    if (alreadyApplied(task, evidenceId)) return { status: 'idempotent', evidenceId }
    if (!pendingArtifactStep(task, path, String(payload.contentHash))) return { status: 'ignored', reason: 'no-pending-artifact-requirement' }

    const verified = createVerifiedEvidence({ evidenceId, kind: 'artifact_verified', path, sha256: String(payload.contentHash) })
    const result = await runtime.recordVerifiedEvidence({ sessionId: host.sessionId, turnId: 'm2-fact:' + event.eventId, at: event.occurredAt, evidence: verified })
    const replayed = result && (result.idempotent === true || result.status === 'idempotent')
    return { status: replayed ? 'idempotent' : 'applied', evidenceId, taskId: task.taskId, generation: task.generation }
  }

  return Object.freeze({ version: TASK_TOOL_EVIDENCE_VERSION, observe })
}

export default Object.freeze({ createTaskToolEvidenceBridge, TASK_TOOL_EVIDENCE_VERSION })
