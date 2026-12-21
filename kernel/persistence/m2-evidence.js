/** Deterministic evidence semantics. An event kind is never sufficient: the durable payload must affirm success and carry no failure/contradiction. */
const SHA256 = /^[0-9a-f]{64}$/
export const DETERMINISTIC_EVENT_KINDS = new Set(['file_write','file_created','file_written','artifact_verified','file_hash','test_result','command_result','commit','lifecycle','verification','execution_result'])
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const affirmativeWord = (v) => typeof v === 'string' && new Set(['ok','success','succeeded','passed','verified','valid','completed','complete','accepted','written','created','committed','clean','unchanged','matched']).has(v.trim().toLowerCase())
const present = (v) => v !== undefined && v !== null
function negativeOrUnknown(p) {
  for (const k of ['ok','success','succeeded','passed','verified','valid','matched','written','committed','persisted']) {
    if (has(p, k) && p[k] !== true && k !== 'passed') return 'not-affirmative:' + k
    if (k === 'passed' && has(p, k) && typeof p[k] !== 'number' && p[k] !== true) return 'not-affirmative:passed'
    if (k === 'passed' && p[k] === false) return 'failed:passed'
  }
  for (const k of ['timedOut','timed_out','denied','cancelled','canceled','aborted','killed','crashed','timeout']) if (has(p, k) && p[k] !== false && p[k] !== undefined && p[k] !== null) return 'negative:' + k
  for (const k of ['error','exception','failure']) { if (!has(p, k)) continue; const v=p[k]; if (v === null || v === undefined || v === false || v === '' || (Array.isArray(v) && v.length===0)) continue; return 'negative:' + k }
  for (const k of ['errors','failures']) { if (!has(p,k)) continue; const v=p[k]; if (v === null || v === undefined || v === false || v === 0 || v === '' || (Array.isArray(v) && v.length===0)) continue; return 'negative:' + k }
  if (has(p, 'failed')) { const v=p.failed; if (!(v === false || v === 0 || (Array.isArray(v) && v.length===0))) return 'negative:failed' }
  if (has(p, 'signal')) { const v=p.signal; if (!(v === null || v === undefined || v === '' || (typeof v === 'string' && v.trim().toLowerCase() === 'none'))) return 'negative:signal' }
  for (const k of ['status','state','result','outcome','verification','verificationStatus','verification_status']) {
    if (!has(p,k) || p[k] === undefined || p[k] === null) continue
    if (typeof p[k] !== 'string' || !affirmativeWord(p[k])) return 'negative-or-unknown:' + k
  }
  return null
}
function declaredHashes(p) {
  const out=[]; for (const k of ['sha256','contentHash','content_hash','hash','artifactHash','artifact_hash']) if (typeof p[k] === 'string' && SHA256.test(p[k])) out.push(p[k]); return out
}
export function parseEventPayload(event) {
  try { const raw = typeof event?.payload_json === 'string' ? JSON.parse(event.payload_json) : event?.payload; if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null; return raw } catch { return null }
}
/** Returns null only for an affirmative deterministic fact; every uncertain/malformed/failed shape returns a stable reason. */
export function deterministicFactProblem(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return 'missing-event'
  if (!DETERMINISTIC_EVENT_KINDS.has(event.kind)) return 'non-deterministic-kind'
  if (event.authority !== 'deterministic') return 'non-deterministic-authority'
  const p = parseEventPayload(event)
  if (!p) return 'malformed-payload'
  const neg = negativeOrUnknown(p); if (neg) return neg
  let exitCodes=[]
  for (const k of ['exitCode','exit_code']) if (has(p,k)) { if (!Number.isInteger(p[k]) || p[k] !== 0) return 'nonzero-or-malformed-exit-code'; exitCodes.push(p[k]) }
  if (exitCodes.length > 1 && new Set(exitCodes).size > 1) return 'contradictory-exit-code'
  if (event.kind === 'test_result') {
    if (!has(p,'exitCode') && !has(p,'exit_code')) return 'missing-exit-code'
    for (const k of ['passed','failed']) { if (has(p,k) && (!Number.isInteger(p[k]) || p[k] < 0)) return 'malformed-test-count:' + k }
    if (has(p,'failed') && p.failed !== 0) return 'nonzero-or-malformed-failed-count'
    if (has(p,'passed') && p.passed === 0) return 'no-positive-passing-tests'
    if (has(p,'total') && Number.isInteger(p.total) && has(p,'passed') && Number.isInteger(p.passed) && has(p,'failed') && Number.isInteger(p.failed)) { const skipped = Number.isInteger(p.skipped) ? p.skipped : 0; if (p.total < p.passed + p.failed) return 'inconsistent-test-counts' }
    return null
  }
  if (event.kind === 'command_result') {
    if (!has(p,'exitCode') && !has(p,'exit_code')) return 'missing-exit-code'
    return null
  }
  if (event.kind === 'execution_result') {
    if (has(p,'exitCode') || has(p,'exit_code')) return null
    if (p.ok === true || p.success === true || p.succeeded === true || affirmativeWord(p.status) || affirmativeWord(p.result) || affirmativeWord(p.outcome)) return null
    return 'missing-success-signal'
  }
  if (['file_write','file_created','file_written'].includes(event.kind)) {
    if (!['path','file','filePath','file_path','target','artifact'].some((k) => typeof p[k] === 'string' && p[k].trim() !== '')) return 'missing-file-identity'
    return null
  }
  if (event.kind === 'artifact_verified' || event.kind === 'verification') {
    if (p.verified === true || p.valid === true || p.ok === true || p.success === true || p.matched === true || affirmativeWord(p.status) || affirmativeWord(p.result)) return null
    if (['path','artifact','artifactId','artifact_id','evidenceId','locator','target','sha256','hash','contentHash','content_hash'].some((k) => typeof p[k] === 'string' && p[k].trim() !== '')) return null
    return 'missing-verification-identity'
  }
  if (event.kind === 'file_hash') {
    if (has(p,'matched') && p.matched !== true) return 'hash-not-matched'
    if (present(p.expected) && present(p.actual) && p.expected !== p.actual) return 'hash-contradiction'
    if (!['sha256','hash','actual','contentHash','content_hash','artifactHash'].some((k) => typeof p[k] === 'string' && SHA256.test(p[k]))) return 'missing-hash'
    return null
  }
  if (event.kind === 'commit') {
    if (!['commit','commitHash','commit_hash','sha','oid','hash','revision'].some((k) => typeof p[k] === 'string' && p[k].trim() !== '')) return 'missing-commit-identity'
    return null
  }
  if (event.kind === 'lifecycle') {
    if (!['event','eventId','lifecycle','phase','action','threadId','resource','name'].some((k) => typeof p[k] === 'string' && p[k].trim() !== '')) return 'missing-lifecycle-identity'
    return null
  }
  return 'unknown-deterministic-kind'
}
/** Shared proof validator used both when adding evidence and when committing a revision. */
export function deterministicEvidenceProblem({sourceEvent, verifierEvent, contentHash = null}) {
  if (!sourceEvent) return 'missing-source-event'
  if (!verifierEvent) return 'missing-verifier-event'
  const sp = deterministicFactProblem(sourceEvent); if (sp) return 'source-' + sp
  const vp = deterministicFactProblem(verifierEvent); if (vp) return 'verifier-' + vp
  if (contentHash !== null) {
    if (typeof contentHash !== 'string' || !SHA256.test(contentHash)) return 'malformed-content-hash'
    const declared = new Set()
    for (const ev of [sourceEvent, verifierEvent]) { const p = parseEventPayload(ev); if (!p) continue; for (const h of declaredHashes(p)) declared.add(h) }
    if (!declared.has(contentHash)) return 'content-hash-mismatch'
  }
  return null
}
