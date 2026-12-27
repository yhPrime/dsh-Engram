// M7.2c4 minimal isolated rehearsal helpers (no human decisions, no automatic disposition).
// Pure, read-only helpers: every stock candidate stays candidate; apply rehearsal only writes a receipt.
import { createHash } from 'node:crypto';
import { clusterExperienceStock } from './experience-stock-cluster.js';

export const EXPERIENCE_DISPOSITION_VERSION = 'experience-stock-disposition-v2';
export const EXPERIENCE_E7_SIGNOFF_VERSION = 'experience-stock-rehearsal-v2';
export const EXPERIENCE_SNAPSHOT_VERSION = 'experience-stock-snapshot-v1';
export const EXPERIENCE_STOCK_POLICY_VERSION = 'm72c4-rehearsal-v2';
export const EXPERIENCE_REHEARSAL_ACTOR = 'm72c4-rehearsal-system:isolated-v1';
export const EXPERIENCE_E7_ISOLATED_DISCLAIMER = '本工具输出仅为隔离副本演练回执，不具备正式执行效力；正式执行须在真实库停写窗口由 lead/用户安排';
export const EXPERIENCE_STOCK_DISPOSITIONS = Object.freeze(['keep']);
export const EXPERIENCE_STOCK_FORBIDDEN_DISPOSITIONS = Object.freeze(['retire', 'needs-rewrite', 'verify', 'activate', 'merge', 'delete', 'rewrite', 'promote', 'auto-promote', 'bulk-promote', 'auto-stale', 'auto-retire']);
export const EXPERIENCE_PLAN_ROW_FIELDS = Object.freeze(['nodeId', 'expectedRevision', 'dataHash', 'state', 'decision', 'reason', 'title', 'family', 'clusterId', 'canonicalNodeId', 'clusterReason']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}
export function canonicalDispositionJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((item) => canonicalDispositionJson(item)).join(',') + ']';
  return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalDispositionJson(value[key])).join(',') + '}';
}
export function experienceDataDigest(data) { return sha256(canonicalDispositionJson(data ?? {})); }
export function experienceClusterDigest(clusterReport) { return sha256(canonicalDispositionJson(clusterReport ?? {})); }
export function dispositionLedgerDigest(ledger) { return sha256(canonicalDispositionJson(ledger ?? {})); }
export function applyReceiptDigest(receipt) {
  const copy = { ...(receipt ?? {}) };
  delete copy.receiptDigest;
  return sha256(canonicalDispositionJson(copy));
}

function normalizeSnapshotNode(raw, index) {
  if (!isPlainObject(raw)) throw new TypeError('snapshot node must be an object');
  const id = text(raw.id) ? raw.id : (text(raw.nodeId) ? raw.nodeId : null);
  if (id === null) throw new TypeError('snapshot node needs id at index ' + index);
  const data = isPlainObject(raw.data) ? raw.data : {};
  const state = typeof raw.state === 'string' ? raw.state : 'unknown';
  const revision = Number.isSafeInteger(raw.revision) ? raw.revision : 0;
  return { id, state, revision, dataHash: experienceDataDigest(data), title: typeof data.title === 'string' ? data.title.slice(0, 160) : '', scope: typeof data.scope === 'string' ? data.scope.slice(0, 160) : '', data };
}

export function buildStockSnapshot(nodes, clusterReport, { generatedAt = new Date().toISOString() } = {}) {
  if (!Array.isArray(nodes)) throw new TypeError('buildStockSnapshot needs an array of nodes');
  if (!clusterReport) clusterReport = clusterExperienceStock(nodes.map((node) => ({ id: node.id, state: node.state, revision: node.revision, data: node.data })));
  const normalized = nodes.map(normalizeSnapshotNode).sort((left, right) => left.id.localeCompare(right.id));
  const stateCounts = {};
  for (const node of normalized) stateCounts[node.state] = (stateCounts[node.state] ?? 0) + 1;
  const byId = new Map();
  if (clusterReport && Array.isArray(clusterReport.advice)) for (const item of clusterReport.advice) if (item && text(item.nodeId)) byId.set(item.nodeId, item);
  const rows = normalized.map((node) => {
    const advice = byId.get(node.id) ?? null;
    return Object.freeze({
      id: node.id, state: node.state, revision: node.revision, dataHash: node.dataHash, title: node.title, scope: node.scope,
      family: advice && typeof advice.family === 'string' ? advice.family : (clusterReport && isPlainObject(clusterReport.familyCounts) ? 'other' : null),
      clusterId: advice && typeof advice.clusterId === 'string' ? advice.clusterId : null,
      canonicalNodeId: advice && typeof advice.canonicalNodeId === 'string' ? advice.canonicalNodeId : null,
      clusterReason: advice && Array.isArray(advice.reasons) && advice.reasons.length > 0 ? advice.reasons[0] : null,
    });
  });
  const clusterDigest = experienceClusterDigest(clusterReport ?? {});
  const snapshotDigest = sha256(canonicalDispositionJson({ version: EXPERIENCE_SNAPSHOT_VERSION, rows: rows.map((row) => ({ id: row.id, state: row.state, revision: row.revision, dataHash: row.dataHash })) }));
  return deepFreeze({ version: EXPERIENCE_SNAPSHOT_VERSION, generatedAt, readOnly: true, total: rows.length, stateCounts: Object.freeze(stateCounts), snapshotDigest, clusterDigest, rows: Object.freeze(rows) });
}

export function buildDispositionPlan(snapshot, clusterReport = undefined) {
  if (!isPlainObject(snapshot) || !Array.isArray(snapshot.rows)) throw new TypeError('buildDispositionPlan needs a stock snapshot');
  const rows = snapshot.rows.map((row) => {
    if (row.state !== 'candidate') throw new Error('c4 rehearsal only accepts candidate stock: ' + row.id);
    return Object.freeze({
      nodeId: row.id, expectedRevision: row.revision, dataHash: row.dataHash, state: row.state,
      decision: 'keep', reason: 'c4-rehearsal-preserves-candidate', title: row.title,
      family: row.family, clusterId: row.clusterId, canonicalNodeId: row.canonicalNodeId, clusterReason: row.clusterReason,
    });
  });
  const counts = { total: rows.length, keep: rows.length };
  const planDigest = sha256(canonicalDispositionJson({
    version: EXPERIENCE_DISPOSITION_VERSION, actor: EXPERIENCE_REHEARSAL_ACTOR, policyVersion: EXPERIENCE_STOCK_POLICY_VERSION,
    snapshotDigest: snapshot.snapshotDigest, clusterDigest: clusterReport === undefined ? snapshot.clusterDigest : experienceClusterDigest(clusterReport),
    counts, rows,
  }));
  return deepFreeze({
    version: EXPERIENCE_DISPOSITION_VERSION, actor: EXPERIENCE_REHEARSAL_ACTOR, policyVersion: EXPERIENCE_STOCK_POLICY_VERSION,
    readOnly: true, mutations: 0, snapshotDigest: snapshot.snapshotDigest,
    clusterDigest: clusterReport === undefined ? snapshot.clusterDigest : experienceClusterDigest(clusterReport),
    counts: Object.freeze(counts), rows: Object.freeze(rows), planDigest,
    disclaimer: EXPERIENCE_E7_ISOLATED_DISCLAIMER, formalSignoff: false,
  });
}

// Legacy name kept as an additive read-only system-plan alias; there is no fillable user sheet.
export function buildDispositionTemplate(snapshot, clusterReport = undefined) { return buildDispositionPlan(snapshot, clusterReport); }

export function validateDispositionLedger(plan, snapshot, clusterReport = undefined) {
  const errors = [];
  if (!isPlainObject(plan)) return deepFreeze({ valid: false, errors: ['plan must be an object'], counts: { total: 0, keep: 0 } });
  if (plan.version !== EXPERIENCE_DISPOSITION_VERSION) errors.push('plan version mismatch');
  if (plan.actor !== EXPERIENCE_REHEARSAL_ACTOR) errors.push('plan actor must be the rehearsal system actor');
  if (plan.policyVersion !== EXPERIENCE_STOCK_POLICY_VERSION) errors.push('plan policy version mismatch');
  if (plan.mutations !== 0) errors.push('plan must be mutation-free');
  if (plan.formalSignoff !== false) errors.push('plan formalSignoff must stay false');
  if (plan.disclaimer !== EXPERIENCE_E7_ISOLATED_DISCLAIMER) errors.push('plan disclaimer mismatch');
  if (!isPlainObject(snapshot) || !Array.isArray(snapshot.rows) || !Array.isArray(plan.rows)) { errors.push('plan and snapshot rows are required'); return deepFreeze({ valid: false, errors, counts: { total: 0, keep: 0 } }); }
  if (plan.snapshotDigest !== snapshot.snapshotDigest) errors.push('plan snapshotDigest mismatch');
  if (plan.clusterDigest !== (clusterReport === undefined ? snapshot.clusterDigest : experienceClusterDigest(clusterReport))) errors.push('plan clusterDigest mismatch');
  const snapById = new Map(snapshot.rows.map((row) => [row.id, row]));
  const seen = new Set();
  for (const row of plan.rows) {
    if (!isPlainObject(row)) { errors.push('plan row invalid'); continue; }
    for (const key of Object.keys(row)) if (!EXPERIENCE_PLAN_ROW_FIELDS.includes(key)) errors.push('unexpected plan row field: ' + key);
    if (!text(row.nodeId)) { errors.push('plan row missing nodeId'); continue; }
    if (seen.has(row.nodeId)) errors.push('duplicate plan row: ' + row.nodeId);
    seen.add(row.nodeId);
    const snapRow = snapById.get(row.nodeId);
    if (!snapRow) { errors.push('unknown plan node: ' + row.nodeId); continue; }
    if (row.expectedRevision !== snapRow.revision || row.dataHash !== snapRow.dataHash || row.state !== snapRow.state) errors.push('snapshot binding mismatch: ' + row.nodeId);
    if (row.decision !== 'keep') errors.push('forbidden rehearsal decision: ' + String(row.decision));
    if (row.reason !== 'c4-rehearsal-preserves-candidate') errors.push('plan reason mismatch: ' + row.nodeId);
  }
  for (const row of snapshot.rows) if (!seen.has(row.id)) errors.push('missing plan row: ' + row.id);
  if (snapshot.stateCounts && Object.keys(snapshot.stateCounts).some((state) => state !== 'candidate')) errors.push('snapshot must contain candidate stock only');
  const candidateOnly = Array.isArray(snapshot.rows) && snapshot.rows.every((row) => row && row.state === 'candidate');
  if (!candidateOnly) errors.push('snapshot must contain candidate stock only');
  else {
    const expectedPlan = buildDispositionPlan(snapshot, clusterReport);
    if (plan.planDigest !== expectedPlan.planDigest) errors.push('planDigest mismatch');
  }
  return deepFreeze({ valid: errors.length === 0, errors: Object.freeze(errors), counts: Object.freeze({ total: plan.rows.length, keep: plan.rows.filter((row) => row.decision === 'keep').length }) });
}

export function buildSignoffReport(plan, readback = {}, receipt = undefined) {
  const checks = {
    planValid: readback.planValid === true,
    snapshotBound: readback.snapshotDigest === plan.snapshotDigest,
    isolatedBound: readback.isolatedDigest === undefined || readback.isolatedDigest === plan.snapshotDigest,
    nodeSetUnchanged: readback.nodeSetUnchanged === true,
    bodiesUnchanged: readback.bodiesUnchanged === true,
    candidatesPreserved: readback.candidatesPreserved === true,
    sourceUnchanged: readback.sourceUnchanged === true,
    isolatedUnchanged: readback.isolatedUnchanged === true,
    mutationsZero: readback.mutations === 0,
  };
  const failedChecks = Object.keys(checks).filter((key) => !checks[key]);
  const report = {
    version: EXPERIENCE_E7_SIGNOFF_VERSION, generatedAt: new Date().toISOString(), readOnly: true,
    actor: EXPERIENCE_REHEARSAL_ACTOR, policyVersion: EXPERIENCE_STOCK_POLICY_VERSION,
    snapshotDigest: plan.snapshotDigest, planDigest: plan.planDigest, formalSignoff: false,
    signoffStatus: failedChecks.length === 0 ? 'rehearsal-ready' : 'not-ready',
    rehearsalOnly: true, mutations: 0, counts: plan.counts, checks: Object.freeze(checks), failedChecks: Object.freeze(failedChecks),
    disclaimer: EXPERIENCE_E7_ISOLATED_DISCLAIMER,
    readback: Object.freeze({ ...(isPlainObject(readback) ? readback : {}), ...(isPlainObject(receipt) ? receipt : {}) }),
    receiptDigest: null,
  };
  report.receiptDigest = applyReceiptDigest(report);
  return deepFreeze(report);
}
