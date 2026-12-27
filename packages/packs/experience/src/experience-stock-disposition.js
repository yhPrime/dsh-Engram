// M7.2c4 pure read-only 337-stock disposition ledger and E-7 signoff report helpers.
// Only retire / needs-rewrite / defer are allowed. Never verify, activate, merge, delete, rewrite body or promote.
import { createHash } from 'node:crypto';
import { stockFamilyOf } from './experience-stock-cluster.js';

export const EXPERIENCE_DISPOSITION_VERSION = 'experience-stock-disposition-v1';
export const EXPERIENCE_E7_SIGNOFF_VERSION = 'experience-stock-e7-signoff-v1';
export const EXPERIENCE_SNAPSHOT_VERSION = 'experience-stock-snapshot-v1';
export const EXPERIENCE_E7_ISOLATED_DISCLAIMER = '本工具输出仅为隔离副本演练回执，不具备用户签收效力；正式 E-7 签收须在真实库停写窗口由用户本人在场完成';
export const EXPERIENCE_STOCK_DISPOSITIONS = Object.freeze(['retire', 'needs-rewrite', 'defer']);
export const EXPERIENCE_STOCK_FORBIDDEN_DISPOSITIONS = Object.freeze(['verify', 'activate', 'merge', 'delete', 'rewrite', 'promote', 'auto-promote', 'bulk-promote']);
const DISPOSITION_SET = new Set(EXPERIENCE_STOCK_DISPOSITIONS);
const FORBIDDEN_SET = new Set(EXPERIENCE_STOCK_FORBIDDEN_DISPOSITIONS);
const FORBIDDEN_TEXT = /\b(verify|activate|merge|delete|promote|auto-promote|bulk-promote|rewrite)\b/iu;
const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}
function sha256(value) { return createHash('sha256').update(value).digest('hex'); }

export function canonicalDispositionJson(value) {
  function normalize(item) {
    if (item === null) return null;
    const type = typeof item;
    if (type === 'string' || type === 'boolean') return item;
    if (type === 'number') return Number.isFinite(item) ? (Object.is(item, -0) ? 0 : item) : null;
    if (type !== 'object') return undefined;
    if (Array.isArray(item)) return item.map((entry) => { const made = normalize(entry); return made === undefined ? null : made; });
    const out = {};
    for (const key of Object.keys(item).sort()) {
      const made = normalize(item[key]);
      if (made !== undefined) out[key] = made;
    }
    return out;
  }
  return JSON.stringify(normalize(value));
}

export function experienceDataDigest(data) { return sha256(canonicalDispositionJson(data)); }
export function experienceClusterDigest(clusterReport) { return sha256(canonicalDispositionJson(clusterReport)); }
export function dispositionLedgerDigest(ledger) {
  const l = isPlainObject(ledger) ? ledger : {};
  const rows = Array.isArray(l.rows) ? [...l.rows].sort((a, b) => (a && a.nodeId < b.nodeId ? -1 : (a && a.nodeId > b.nodeId ? 1 : 0))) : [];
  return sha256(canonicalDispositionJson({ version: l.version ?? null, snapshotDigest: l.snapshotDigest ?? null, clusterDigest: l.clusterDigest ?? null, rows: rows.map((row) => ({ nodeId: row.nodeId ?? null, expectedRevision: row.expectedRevision ?? null, dataHash: row.dataHash ?? null, decision: row.decision ?? null, reasonCode: row.reasonCode ?? null, note: row.note ?? null, decidedBy: row.decidedBy ?? null, decidedAt: row.decidedAt ?? null, decisionSource: row.decisionSource ?? null })) }));
}
export function applyReceiptDigest(receipt) {
  if (!isPlainObject(receipt)) throw new TypeError('receipt must be a plain object');
  const copy = { ...receipt }; delete copy.receiptDigest;
  return sha256(canonicalDispositionJson(copy));
}

function clusterInfoFor(clusterReport) {
  const map = new Map();
  if (isPlainObject(clusterReport) && Array.isArray(clusterReport.advice)) {
    for (const advice of clusterReport.advice) {
      if (advice && typeof advice.nodeId === 'string') map.set(advice.nodeId, { family: advice.family ?? 'other', clusterId: advice.clusterId ?? null, canonicalNodeId: advice.canonicalNodeId ?? null, clusterReason: Array.isArray(advice.reasons) ? advice.reasons.find((r) => String(r).endsWith('-cluster')) ?? null : null, adviceDisposition: advice.disposition ?? 'keep-candidate-readonly' });
    }
  }
  return map;
}

export function buildStockSnapshot(nodes, clusterReport, { generatedAt = new Date().toISOString() } = {}) {
  if (!Array.isArray(nodes)) throw new TypeError('nodes must be an array');
  if (!isPlainObject(clusterReport)) throw new TypeError('clusterReport must be an object');
  const info = clusterInfoFor(clusterReport);
  const rows = nodes.map((node) => {
    if (!isPlainObject(node)) throw new TypeError('snapshot node must be an object');
    const data = isPlainObject(node.data) ? node.data : {};
    const id = typeof node.id === 'string' ? node.id : node.nodeId;
    if (!text(id)) throw new TypeError('snapshot node needs id');
    const ci = info.get(id) ?? { family: stockFamilyOf(node), clusterId: null, canonicalNodeId: null, clusterReason: null, adviceDisposition: 'keep-candidate-readonly' };
    return {
      nodeId: id, state: node.state, revision: node.revision, dataHash: experienceDataDigest(data),
      title: typeof data.title === 'string' ? data.title : '', scope: typeof data.scope === 'string' ? data.scope : '',
      family: ci.family, clusterId: ci.clusterId, canonicalNodeId: ci.canonicalNodeId, clusterReason: ci.clusterReason, adviceDisposition: ci.adviceDisposition,
    };
  }).sort((a, b) => a.nodeId < b.nodeId ? -1 : (a.nodeId > b.nodeId ? 1 : 0));
  const clusterDigest = experienceClusterDigest(clusterReport);
  const snapshotDigest = sha256(canonicalDispositionJson({ version: EXPERIENCE_SNAPSHOT_VERSION, clusterDigest, nodes: rows }));
  return deepFreeze({
    version: EXPERIENCE_SNAPSHOT_VERSION, readOnly: true, generatedAt, snapshotDigest, clusterDigest,
    total: rows.length, nodes: rows,
    cluster: { version: clusterReport.version, exactTitleClusters: clusterReport.exactTitleClusters, nearDuplicateClusters: clusterReport.nearDuplicateClusters, familyCounts: clusterReport.familyCounts, families: clusterReport.families, familyTotal: clusterReport.familyTotal, suggestions: clusterReport.suggestions, nearThreshold: clusterReport.nearThreshold },
    stateCounts: rows.reduce((counts, row) => { counts[row.state] = (counts[row.state] ?? 0) + 1; return counts; }, {}),
  });
}

export function buildDispositionTemplate(snapshot, clusterReport) {
  if (!isPlainObject(snapshot) || !Array.isArray(snapshot.nodes)) throw new TypeError('template needs a snapshot object');
  const clusterDigest = clusterReport !== undefined ? experienceClusterDigest(clusterReport) : (snapshot.clusterDigest ?? null);
  const rows = snapshot.nodes.map((node) => ({
    nodeId: node.nodeId, expectedRevision: node.revision, dataHash: node.dataHash, decision: 'defer',
    reasonCode: 'template-untouched', note: '', decidedBy: null, decidedAt: null, decisionSource: 'template',
    family: node.family, clusterId: node.clusterId, canonicalNodeId: node.canonicalNodeId,
  }));
  return deepFreeze({
    version: EXPERIENCE_DISPOSITION_VERSION, snapshotDigest: snapshot.snapshotDigest, clusterDigest,
    template: true, signedByUser: false, signedBy: null, signedAt: null, decisionDigest: null, rows,
  });
}

function scanForbiddenText(value) {
  if (typeof value !== 'string') return false;
  const normalized = value.replace(/needs-rewrite/giu, ' ');
  return FORBIDDEN_TEXT.test(normalized);
}

// Returns {valid, errors, decisionDigest, counts}; never writes and never fills user decisions.
export function validateDispositionLedger(ledger, snapshot, clusterReport = undefined) {
  const errors = [];
  const add = (issue) => { if (errors.length < 200) errors.push(issue); };
  if (!isPlainObject(ledger)) return deepFreeze({ valid: false, errors: ['ledger must be a plain object'], decisionDigest: null, counts: null });
  if (!isPlainObject(snapshot) || !Array.isArray(snapshot.nodes)) return deepFreeze({ valid: false, errors: ['snapshot must expose nodes'], decisionDigest: null, counts: null });
  if (ledger.version !== EXPERIENCE_DISPOSITION_VERSION) add('ledger version must be ' + EXPERIENCE_DISPOSITION_VERSION);
  if (ledger.template !== false) add('template ledger cannot be applied');
  if (ledger.signedByUser !== true) add('signedByUser must be true');
  if (!text(ledger.signedBy) || ledger.signedBy.length > 128) add('signedBy must be a non-empty user identifier');
  if (typeof ledger.signedAt !== 'string' || Number.isNaN(Date.parse(ledger.signedAt))) add('signedAt must be an ISO date-time string');
  const snapshotDigest = typeof snapshot.snapshotDigest === 'string' ? snapshot.snapshotDigest : null;
  if (snapshotDigest === null) add('snapshotDigest is required');
  if (ledger.snapshotDigest !== snapshotDigest) add('snapshotDigest does not match the snapshot');
  const clusterDigest = clusterReport !== undefined ? experienceClusterDigest(clusterReport) : (typeof snapshot.clusterDigest === 'string' ? snapshot.clusterDigest : null);
  if (clusterDigest === null || ledger.clusterDigest !== clusterDigest) add('clusterDigest does not match the cluster report');
  if (!Array.isArray(ledger.rows)) { add('ledger rows must be an array'); return deepFreeze({ valid: false, errors, decisionDigest: null, counts: null }); }
  const snapshotById = new Map();
  for (const node of snapshot.nodes) {
    if (!isPlainObject(node) || !text(node.nodeId)) { add('snapshot node is malformed'); continue; }
    snapshotById.set(node.nodeId, node);
    if (node.state !== 'candidate') add('snapshot-node-not-candidate:' + node.nodeId);
  }
  if (ledger.rows.length !== snapshotById.size) add('ledger must contain exactly one row per snapshot node: expected ' + snapshotById.size + ', got ' + ledger.rows.length);
  const seen = new Set();
  const counts = { total: 0, retire: 0, 'needs-rewrite': 0, defer: 0, needsRewrite: 0 };
  for (const row of ledger.rows) {
    if (!isPlainObject(row)) { add('row must be a plain object'); continue; }
    const nodeId = row.nodeId;
    if (!text(nodeId)) { add('row nodeId is required'); continue; }
    if (seen.has(nodeId)) { add('duplicate-node:' + nodeId); continue; }
    seen.add(nodeId);
    const node = snapshotById.get(nodeId);
    if (!node) { add('unknown-node:' + nodeId); continue; }
    if (typeof row.decision !== 'string') { add('decision-missing:' + nodeId); continue; }
    const lowered = row.decision.toLowerCase();
    if (FORBIDDEN_SET.has(lowered)) add('forbidden-disposition:' + row.decision + ':' + nodeId);
    if (!DISPOSITION_SET.has(row.decision)) { add('disallowed-disposition:' + row.decision + ':' + nodeId); continue; }
    counts.total += 1; counts[row.decision] += 1;
    if (row.decision === 'needs-rewrite') counts.needsRewrite += 1;
    if (row.expectedRevision !== node.revision) add('stale-revision:' + nodeId);
    if (row.dataHash !== node.dataHash) add('stale-data-hash:' + nodeId);
    if (row.decisionSource !== 'user') add('decision-source-not-user:' + nodeId);
    if (!text(row.decidedBy) || row.decidedBy.length > 128) add('decidedBy-missing:' + nodeId);
    if (typeof row.decidedAt !== 'string' || Number.isNaN(Date.parse(row.decidedAt))) add('decidedAt-missing:' + nodeId);
    if (row.reasonCode !== undefined && row.reasonCode !== null && (typeof row.reasonCode !== 'string' || !TOKEN_RE.test(row.reasonCode))) add('invalid-reasonCode:' + nodeId);
    if (row.note !== undefined && row.note !== null && (typeof row.note !== 'string' || row.note.length > 200 || /[\u0000-\u001F\u007F]/u.test(row.note))) add('invalid-note:' + nodeId);
    if (scanForbiddenText(row.reasonCode) || scanForbiddenText(row.note)) add('forbidden-disposition-text:' + nodeId);
    if (row.family !== undefined && row.family !== node.family) add('club-family-mismatch:' + nodeId);
    if (row.clusterId !== undefined && row.clusterId !== node.clusterId) add('cluster-mismatch:' + nodeId);
    if (row.canonicalNodeId !== undefined && row.canonicalNodeId !== node.canonicalNodeId) add('cluster-canonical-mismatch:' + nodeId);
  }
  for (const nodeId of snapshotById.keys()) if (!seen.has(nodeId)) add('missing-node:' + nodeId);
  const sum = counts.retire + counts['needs-rewrite'] + counts.defer;
  if (sum !== snapshotById.size) add('disposition-count-mismatch:' + sum + '!=' + snapshotById.size);
  const valid = errors.length === 0;
  return deepFreeze({ valid, errors, decisionDigest: valid ? dispositionLedgerDigest(ledger) : null, counts });
}

export function buildDispositionPlan(ledger, snapshot, clusterReport = undefined) {
  const validation = validateDispositionLedger(ledger, snapshot, clusterReport);
  if (!validation.valid) {
    const error = new Error('disposition ledger is invalid: ' + validation.errors.slice(0, 8).join('; '));
    error.code = 'EXPERIENCE_DISPOSITION_INVALID';
    error.errors = validation.errors;
    throw error;
  }
  const decisionDigest = validation.decisionDigest;
  const retireNodes = []; const unchanged = [];
  for (const row of [...ledger.rows].sort((a, b) => a.nodeId < b.nodeId ? -1 : (a.nodeId > b.nodeId ? 1 : 0))) {
    if (row.decision === 'retire') {
      retireNodes.push({
        nodeId: row.nodeId, expectedRevision: row.expectedRevision, dataHash: row.dataHash,
        actor: ledger.signedBy, decidedBy: row.decidedBy,
        reasonCode: row.reasonCode ?? 'retire',
        reason: 'c4-disposition:' + decisionDigest.slice(0, 16) + ':' + (row.reasonCode ?? 'retire'),
      });
    } else {
      unchanged.push({ nodeId: row.nodeId, decision: row.decision, expectedRevision: row.expectedRevision, dataHash: row.dataHash, decidedBy: row.decidedBy });
    }
  }
  return deepFreeze({
    version: EXPERIENCE_DISPOSITION_VERSION, valid: true, readOnly: true, snapshotDigest: snapshot.snapshotDigest,
    clusterDigest: ledger.clusterDigest, decisionDigest, signedBy: ledger.signedBy, signedAt: ledger.signedAt,
    counts: validation.counts, retireNodes, unchanged, expectedAuditRows: retireNodes.length,
    forbiddenActions: EXPERIENCE_STOCK_FORBIDDEN_DISPOSITIONS,
  });
}

export function buildSignoffReport(plan, readback) {
  if (!isPlainObject(plan) || plan.valid !== true) throw new TypeError('signoff needs a valid disposition plan');
  if (!isPlainObject(readback)) throw new TypeError('signoff needs a readback object');
  const r = readback;
  const counts = isPlainObject(r.counts) ? r.counts : {};
  const total = Number.isSafeInteger(r.totalNodes) ? r.totalNodes : 0;
  const countSum = (counts.retire ?? 0) + (counts['needs-rewrite'] ?? 0) + (counts.defer ?? 0);
  const clusters = isPlainObject(r.clusters) ? r.clusters : {};
  const familyCounts = isPlainObject(clusters.familyCounts) ? clusters.familyCounts : {};
  const familySum = Object.values(familyCounts).reduce((sum, value) => sum + (Number.isSafeInteger(value) ? value : 0), 0);
  const exactClusters = Array.isArray(clusters.exactTitleClusters) ? clusters.exactTitleClusters : [];
  const nearClusters = Array.isArray(clusters.nearDuplicateClusters) ? clusters.nearDuplicateClusters : [];
  const exactNodeCount = exactClusters.reduce((sum, cluster) => sum + (Number.isSafeInteger(cluster && cluster.count) ? cluster.count : (Array.isArray(cluster && cluster.nodeIds) ? cluster.nodeIds.length : 0)), 0);
  const nearNodeCount = new Set(nearClusters.flatMap((cluster) => Array.isArray(cluster && cluster.nodeIds) ? cluster.nodeIds : [])).size;
  const checks = {
    userSignedLedger: plan.decisionDigest !== null && text(plan.signedBy),
    snapshotBound: r.snapshotDigest === plan.snapshotDigest,
    decisionDigestBound: r.decisionDigest === plan.decisionDigest,
    totalPreserved: total === countSum && total > 0,
    decisionCountsMatchPlan: JSON.stringify({ retire: counts.retire ?? 0, 'needs-rewrite': counts['needs-rewrite'] ?? 0, defer: counts.defer ?? 0 }) === JSON.stringify({ retire: plan.counts.retire, 'needs-rewrite': plan.counts['needs-rewrite'], defer: plan.counts.defer }),
    nodeSetUnchanged: r.nodeSetUnchanged === true,
    bodiesUnchanged: r.allDataHashesUnchanged === true,
    onlyRetireTransitions: r.onlyRetireTransitions === true,
    noBatchPromotion: (r.promotedNodes ?? 0) === 0 && (r.verifyActivateReviewsCreated ?? 0) === 0,
    noEvidenceFeedbackTelemetryWrites: (r.evidenceCreated ?? 0) === 0 && (r.feedbackCreated ?? 0) === 0 && (r.telemetryCreated ?? 0) === 0 && (r.governanceReviewsCreated ?? 0) === 0,
    auditOnlySupervisorRows: r.auditActor === plan.signedBy && r.auditRows === plan.expectedAuditRows,
    clustersReviewed: exactNodeCount >= 2 && nearNodeCount >= 3 && familySum === total,
    noForbiddenDisposition: (counts.verify ?? 0) === 0 && (counts.activate ?? 0) === 0 && (counts.merge ?? 0) === 0 && (counts.delete ?? 0) === 0,
  };
  const failed = Object.entries(checks).filter(([, ok]) => ok !== true).map(([name]) => name);
  return deepFreeze({
    version: EXPERIENCE_E7_SIGNOFF_VERSION, generatedAt: r.generatedAt ?? new Date().toISOString(),
    machineVerified: failed.length === 0, ok: failed.length === 0, failedChecks: failed, checks,
    requiresIndependentReview: true, requiresUserSignoff: true, formalSignoff: false,
    isolatedCopyDisclaimer: EXPERIENCE_E7_ISOLATED_DISCLAIMER,
    signoffStatus: failed.length === 0 ? 'ready-for-e7-independent-user-signoff' : 'not-ready',
    snapshotDigest: plan.snapshotDigest, clusterDigest: plan.clusterDigest, decisionDigest: plan.decisionDigest,
    signedBy: plan.signedBy, signedAt: plan.signedAt, counts: { ...counts }, totalNodes: total,
    clusters: { exactTitleNodeCount: exactNodeCount, nearDuplicateNodeCount: nearNodeCount, exactTitleClusters: exactClusters, nearDuplicateClusters: nearClusters, familyCounts: { ...familyCounts }, familyTotal: familySum, canonicalAdviceOnly: true },
    readback: r, backupPath: r.backupPath ?? null, postSnapshotDigest: r.postSnapshotDigest ?? null,
  });
}
