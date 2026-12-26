#!/usr/bin/env node
// M7 S4t: demote auto-governed active rule nodes to review drafts through application APIs.
// A rule cannot transition active -> draft. Each demotion therefore creates a new draft with the
// exact same data (rulePack.capture, initial state draft) plus governance provenance pointing at
// the predecessor active node id, then retires the predecessor (rulePack.retire, reason
// demoted-for-review). Writes only to a marked isolated copy below _tmp/m7/impl/s4t/work.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createEngramRuntime } from '../packages/adapters/dsh-engram/src/index.js';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const S4T_ROOT = path.join(REPO_ROOT, '_tmp', 'm7', 'impl', 's4t');
export const SNAPSHOT_DIR = path.join(S4T_ROOT, 'snapshot');
export const WORK_ROOT = path.join(S4T_ROOT, 'work');
export const DEFAULT_WORK_DIR = path.join(WORK_ROOT, 'trial');
export const REAL_DIR = path.resolve(os.homedir(), '.dsh', 'engram');
export const DEMOTE_VERSION = 'm7-s4t-demote-v1';
export const DEMOTE_ACTOR = 'm7-rule-demote';
export const DEMOTE_REASON = 'demoted-for-review';
export const DEMOTE_SOURCE_KIND = 'm7-rule-demotion';
export const DEMOTE_EVIDENCE_STANCE = 'context';
const TRIO = Object.freeze(['engram.db', 'engram.db-wal', 'engram.db-shm']);
const WORK_MARKER = '.s4t-work.json';
const RULE_TYPE_ID = 'rule.directive';
const RULE_SCHEMA_VERSION = 1;
// Reduced manifest: no background-jobs and no presentation adapters. The S4r probe showed the
// default worker attaches enabled status rows at boot; this composition only writes our explicit
// demotion commands. The result compares the full logical digest before/after boot to prove it.
export const DEMOTE_MANIFEST = Object.freeze([
  'sqlite-store', 'content-fs', 'schema-registry', 'gam-graph', 'write-gate', 'governance',
  'feature-switch-hub', 'memory-pack', 'experience-pack', 'skill-pack', 'rule-pack',
  'embedding-local', 'index-engine', 'disclosure-gate', 'auto-production', 'graph-organize',
]);

export class DemoteError extends Error {
  constructor(code, message) { super(message); this.name = 'DemoteError'; this.code = code; }
}
function fail(code, message) { throw new DemoteError(code, message); }
function isPlainObject(value) { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function canonical(value, seen = new Set()) {
  if (value === null) return 'null';
  if (value === undefined) return '"__undefined__"';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value));
  if (typeof value === 'bigint') return JSON.stringify(value.toString() + 'n');
  if (value instanceof Uint8Array) return JSON.stringify({ $blobBase64: Buffer.from(value).toString('base64') });
  if (typeof value !== 'object') return JSON.stringify(String(value));
  if (seen.has(value)) throw new Error('canonical value contains a cycle');
  seen.add(value);
  let text;
  if (Array.isArray(value)) text = '[' + value.map((item) => canonical(item, seen)).join(',') + ']';
  else text = '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonical(value[key], seen)).join(',') + '}';
  seen.delete(value);
  return text;
}
function posixRelative(target) { return path.relative(REPO_ROOT, target).split(path.sep).join('/'); }
function errorInfo(error) {
  const code = error && typeof error.code === 'string' && /^[A-Z0-9_.:-]{1,100}$/.test(error.code) ? error.code : 'S4T_DEMOTE_FAILED';
  return { code, message: String(error?.message ?? error).replace(/[\u0000-\u001f\u007f]+/gu, ' ').slice(0, 1000) };
}
function headCommit() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true });
  return result.status === 0 ? result.stdout.trim() : null;
}
function fileHashes(dir) {
  return Object.fromEntries(TRIO.map((name) => {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) return [name, null];
    const bytes = fs.readFileSync(file);
    return [name, { bytes: bytes.length, sha256: sha256(bytes) }];
  }));
}

// ---------------------------------------------------------------------------
// Path confinement. The real profile is never opened by this script.
// ---------------------------------------------------------------------------
function isSameOrInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function assertNotReal(target, label) {
  const candidates = [path.resolve(target)];
  let existing = path.resolve(target);
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  candidates.push(fs.realpathSync.native(existing));
  for (const form of candidates) {
    const a = path.resolve(form).toLowerCase();
    const b = REAL_DIR.toLowerCase();
    if (a === b || isSameOrInside(b, a)) fail('S4T_REAL_PATH_FORBIDDEN', label + ' must never be the real Engram directory or inside it: ' + target);
  }
}
function confineTo(root, target, label, { allowRoot = false } = {}) {
  const rootAbs = path.resolve(root);
  const abs = path.resolve(target);
  if (!isSameOrInside(rootAbs, abs) || (!allowRoot && abs === rootAbs)) fail('S4T_PATH_OUTSIDE_AUTHORIZED_ROOT', label + ' is outside the authorized S4T root: ' + target);
  assertNotReal(abs, label);
  fs.mkdirSync(rootAbs, { recursive: true });
  const rootReal = fs.realpathSync.native(rootAbs);
  let probe = abs;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  if (!isSameOrInside(rootReal, fs.realpathSync.native(probe))) fail('S4T_PATH_SYMLINK_ESCAPE', label + ' resolves outside the authorized S4T root: ' + target);
  if (fs.existsSync(abs) && !isSameOrInside(rootReal, fs.realpathSync.native(abs))) fail('S4T_PATH_SYMLINK_ESCAPE', label + ' resolves outside the authorized S4T root: ' + target);
  return abs;
}
export function validateOutPath(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) fail('S4T_INVALID_ARGUMENT', '--out must be a non-empty path under _tmp/m7/impl/s4t');
  const abs = confineTo(S4T_ROOT, path.resolve(REPO_ROOT, raw), '--out');
  if (fs.existsSync(abs)) fail('S4T_OUT_EXISTS', 'refusing to overwrite existing evidence output: ' + raw);
  return abs;
}
function validateWorkPath(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) fail('S4T_INVALID_ARGUMENT', '--work must be a non-empty path under _tmp/m7/impl/s4t/work');
  const workRoot = confineTo(S4T_ROOT, WORK_ROOT, 'work root');
  const abs = confineTo(WORK_ROOT, path.resolve(REPO_ROOT, raw), '--work');
  if (abs === workRoot) fail('S4T_WORK_PATH_INVALID', '--work must name a child directory below work/, not work/ itself');
  if (isSameOrInside(abs, SNAPSHOT_DIR) || isSameOrInside(path.resolve(SNAPSHOT_DIR), abs)) fail('S4T_SNAPSHOT_PROTECTED', '--work may not be the snapshot or one of its ancestors');
  assertNotReal(abs, '--work');
  return abs;
}

// ---------------------------------------------------------------------------
// Snapshot-derived copies and read-only inspection.
// ---------------------------------------------------------------------------
function copyFromSnapshot(dst) {
  if (fs.existsSync(dst)) fail('S4T_COPY_EXISTS', 'refusing to overwrite an existing copy: ' + dst);
  for (const name of TRIO) if (!fs.existsSync(path.join(SNAPSHOT_DIR, name))) fail('S4T_SNAPSHOT_INCOMPLETE', 'snapshot is missing ' + name);
  fs.mkdirSync(dst, { recursive: true });
  const copied = {};
  for (const name of TRIO) {
    const to = path.join(dst, name);
    fs.copyFileSync(path.join(SNAPSHOT_DIR, name), to, fs.constants.COPYFILE_EXCL);
    copied[name] = { bytes: fs.statSync(to).size, sha256: sha256(fs.readFileSync(to)) };
  }
  return copied;
}
function ensureRunWork(workDir) {
  fs.mkdirSync(WORK_ROOT, { recursive: true });
  if (!fs.existsSync(workDir)) {
    const copied = copyFromSnapshot(workDir);
    fs.writeFileSync(path.join(workDir, WORK_MARKER), JSON.stringify({
      schema: 'engram.m7.s4t.work-copy.v1', createdAt: new Date().toISOString(),
      snapshotDir: posixRelative(SNAPSHOT_DIR), copiedFromSnapshot: copied,
      note: 'Isolated S4t trial copy of the read-once snapshot. NEVER point --work at the real profile.',
    }, null, 2) + '\n', 'utf8');
    return { bootstrapped: true };
  }
  if (!fs.existsSync(path.join(workDir, WORK_MARKER)) || !fs.existsSync(path.join(workDir, 'engram.db'))) fail('S4T_WORK_NOT_A_COPY', 'existing --work is not a script-created S4t work copy (marker missing): ' + workDir);
  return { bootstrapped: false };
}
function withReadOnly(dbPath, fn) {
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
  try { db.exec('PRAGMA query_only = ON'); return fn(db); }
  finally { db.close(); }
}
export function logicalState(dbPath) {
  return withReadOnly(dbPath, (db) => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
    const digest = crypto.createHash('sha256');
    const rowCounts = {};
    for (const name of tables) {
      const rows = db.prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '"').all().map((row) => canonical(row)).sort();
      rowCounts[name] = rows.length;
      digest.update(name + '\0' + rows.length + '\0');
      for (const row of rows) digest.update(row + '\n');
      digest.update('\0');
    }
    return { logicalSha256: digest.digest('hex'), userTableCount: tables.length, rowCounts };
  });
}
function inspectState(dbPath) {
  return withReadOnly(dbPath, (db) => {
    const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => row.integrity_check);
    const rawNodes = db.prepare('SELECT n.id,n.type_id,n.schema_version,n.revision,n.state,n.created_at,n.updated_at,r.data_json,r.actor,r.reason FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id=n.id AND r.revision=n.revision ORDER BY n.id').all();
    const nodes = rawNodes.map((row) => {
      let data; try { data = JSON.parse(row.data_json); } catch { data = null; }
      return { id: row.id, typeId: row.type_id, schemaVersion: row.schema_version, revision: row.revision, state: row.state, createdAt: row.created_at, updatedAt: row.updated_at, actor: row.actor ?? null, reason: row.reason ?? null, dataSha256: sha256(canonical(data)), title: typeof data?.title === 'string' ? data.title : null };
    });
    const byTypeState = {};
    for (const n of nodes) { const k = n.typeId + '|' + n.state; byTypeState[k] = (byTypeState[k] ?? 0) + 1; }
    const count = (table) => db.prepare('SELECT COUNT(*) AS n FROM "' + table + '"').get().n;
    const reviewsBy = db.prepare('SELECT decision,reviewer,count(*) AS n FROM governance_reviews GROUP BY decision,reviewer ORDER BY decision,reviewer').all().map((r) => ({ decision: r.decision, reviewer: r.reviewer, n: r.n }));
    const docsByTypeState = db.prepare('SELECT type_id,state,count(*) AS n FROM engram_index_docs GROUP BY type_id,state ORDER BY type_id,state').all().map((r) => ({ typeId: r.type_id, state: r.state, n: r.n }));
    const nodeDigest = crypto.createHash('sha256').update(nodes.map((n) => canonical(n)).sort().join('\n')).digest('hex');
    return {
      integrity, nodeCount: nodes.length, nodeStateSha256: nodeDigest, byTypeState, nodes,
      governance: { reviews: count('governance_reviews'), reviewsBy, evidence: count('governance_evidence'), sources: count('governance_sources'), feedback: count('governance_feedback'), runs: count('governance_runs') },
      auto: { events: count('engram_auto_events'), candidates: count('engram_auto_candidates'), batches: db.prepare('SELECT status,count(*) AS n FROM engram_auto_batches GROUP BY status ORDER BY status').all().map((r) => ({ status: r.status, n: r.n })) },
      index: { docs: count('engram_index_docs'), fts: count('engram_index_fts'), docsByTypeState, activeRuleDocs: db.prepare("SELECT count(*) AS n FROM engram_index_docs WHERE type_id=? AND state='active'").get(RULE_TYPE_ID).n, draftRuleDocs: db.prepare("SELECT count(*) AS n FROM engram_index_docs WHERE type_id=? AND state='draft'").get(RULE_TYPE_ID).n },
    };
  });
}
function ruleVersionTag(oldId) { return sha256(oldId).slice(0, 32); }
export function demotionSourceId(oldId) { return 'm7-demotion-source:' + ruleVersionTag(oldId); }
export function demotionEvidenceId(oldId) { return 'm7-demotion-evidence:' + ruleVersionTag(oldId); }
function isRule(node) { return Boolean(node) && node.typeId === RULE_TYPE_ID && node.schemaVersion === RULE_SCHEMA_VERSION; }
function dataSha(node) { return sha256(canonical(node.data)); }

// ---------------------------------------------------------------------------
// Dynamic inventory: never assume the count is 24. Existing demotion children are never
// demoted again, even if a human later activates them through rule.review.
// ---------------------------------------------------------------------------
function linkedDemotions(runtime) {
  const { governance, gamGraph: graph } = runtime.services;
  const sources = governance.listSources({ kind: DEMOTE_SOURCE_KIND });
  const rows = [];
  for (const source of sources) {
    const evidence = governance.listEvidence({ sourceId: source.id });
    if (evidence.length !== 1) fail('S4T_PROVENANCE_AMBIGUOUS', 'demotion source ' + source.id + ' has ' + evidence.length + ' evidence rows (want 1)');
    const ev = evidence[0];
    const meta = isPlainObject(source.metadata) ? source.metadata : null;
    if (!meta || meta.relation !== DEMOTE_REASON || typeof meta.oldNodeId !== 'string' || typeof meta.newDraftId !== 'string') fail('S4T_PROVENANCE_SHAPE', 'demotion source has unexpected metadata: ' + source.id);
    if (source.uri !== meta.oldNodeId || ev.nodeId !== meta.newDraftId || ev.sourceId !== source.id || ev.stance !== DEMOTE_EVIDENCE_STANCE || ev.independenceKey !== 'demoted-from:' + meta.oldNodeId) fail('S4T_PROVENANCE_SHAPE', 'demotion provenance does not point at predecessor/child consistently: ' + source.id);
    if (source.id !== demotionSourceId(meta.oldNodeId) || ev.id !== demotionEvidenceId(meta.oldNodeId)) fail('S4T_PROVENANCE_ID', 'demotion provenance id is not the deterministic id for predecessor ' + meta.oldNodeId);
    const oldNode = graph.getNode(meta.oldNodeId);
    const child = graph.getNode(meta.newDraftId);
    if (!isRule(oldNode) || !isRule(child)) fail('S4T_PROVENANCE_NODE', 'demotion provenance endpoints must both be rule.directive@1: ' + source.id);
    if (oldNode.state !== 'retired' || oldNode.actor !== DEMOTE_ACTOR || oldNode.reason !== DEMOTE_REASON) fail('S4T_PREDECESSOR_NOT_RETIRED', 'demotion predecessor is not retired by ' + DEMOTE_ACTOR + '/' + DEMOTE_REASON + ': ' + oldNode.id);
    if (oldNode.revision !== meta.oldRevision + 1 || child.revision !== 1 || child.actor !== DEMOTE_ACTOR || child.reason !== DEMOTE_REASON) fail('S4T_PROVENANCE_REVISION', 'demotion revision/actor/reason shape is unexpected: ' + oldNode.id);
    if (dataSha(oldNode) !== dataSha(child) || dataSha(child) !== meta.dataSha256) fail('S4T_DEMOTED_DATA_CHANGED', 'demoted draft data differs from its predecessor: ' + oldNode.id);
    rows.push({ oldNodeId: oldNode.id, oldRevisionNow: oldNode.revision, oldTitle: oldNode.data.title, newDraftId: child.id, newStateNow: child.state, sourceId: source.id, evidenceId: ev.id, dataSha256: dataSha(child) });
  }
  return rows;
}
export function analyze(runtime) {
  const { gamGraph: graph, governance, rulePack: rules } = runtime.services;
  for (const [name, value] of Object.entries({ gamGraph: graph, governance, rulePack: rules })) if (!value) fail('S4T_RUNTIME_UNAVAILABLE', 'runtime missing service ' + name);
  const all = graph.listNodes({});
  const links = linkedDemotions(runtime);
  const linkedOldIds = new Set(links.map((x) => x.oldNodeId));
  const childIds = new Set(links.map((x) => x.newDraftId));
  const allActiveRules = all.filter((n) => isRule(n) && n.state === 'active').sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || String(a.id).localeCompare(String(b.id)));
  // The user ruling concerns automatically activated rules. An active rule with a human
  // approval (for example a formerly demoted draft the user explicitly approved) is never
  // demoted again. At the S4t baseline all 24 active rules have only auto-governor approvals.
  const autoReviewed = (node) => {
    const approvals = governance.listReviews({ nodeId: node.id }).filter((r) => r.decision === 'approve');
    return approvals.length > 0 && approvals.every((r) => r.reviewer.startsWith('auto-governor:'));
  };
  const autoGovernedActive = allActiveRules.filter(autoReviewed);
  const humanReviewedActive = allActiveRules.filter((n) => !autoReviewed(n));
  const targets = autoGovernedActive.filter((n) => !childIds.has(n.id));
  const knownActiveChildren = allActiveRules.filter((n) => childIds.has(n.id));
  for (const target of targets) {
    if (linkedOldIds.has(target.id)) fail('S4T_TARGET_ALREADY_LINKED', 'target is already the predecessor of a demotion: ' + target.id);
    const data = target.data;
    if (!isPlainObject(data) || typeof data.text !== 'string' || typeof data.title !== 'string') fail('S4T_RULE_DATA_SHAPE', 'active rule has no text/title: ' + target.id);
    if (data.conditional === true) fail('S4T_ACTIVE_RULE_CONDITIONAL', 'active rule unexpectedly carries conditional:true: ' + target.id);
    if (governance.getSource(demotionSourceId(target.id))) fail('S4T_SOURCE_EXISTS_WITHOUT_LINK', 'deterministic demotion source exists for active target without a linked draft: ' + target.id);
  }
  const allDrafts = all.filter((n) => isRule(n) && n.state === 'draft');
  const existingDraftIds = new Set(allDrafts.map((n) => n.id));
  for (const link of links) if (!existingDraftIds.has(link.newDraftId) && !allActiveRules.some((n) => n.id === link.newDraftId)) fail('S4T_CHILD_MISSING', 'demotion child is not a draft or active rule: ' + link.newDraftId);
  const actions = targets.map((node) => ({
    kind: 'demote-rule-to-draft', nodeId: node.id, expectedRevision: node.revision, title: node.data.title,
    sourceState: node.state, dataSha256: dataSha(node), planned: ['rulePack.capture(draft, same data, actor=' + DEMOTE_ACTOR + ', reason=' + DEMOTE_REASON + ')', 'governance.addSource(uri=predecessor id)', 'governance.addEvidence(context, predecessor id)', 'rulePack.retire(predecessor, actor=' + DEMOTE_ACTOR + ', reason=' + DEMOTE_REASON + ')'],
  }));
  return {
    all, links, allActiveRules, targets, knownActiveChildren, actions, allDrafts,
    expected: {
      policy: DEMOTE_VERSION,
      sourceNodes: all.length,
      activeRulesBefore: allActiveRules.length,
      autoGovernedActiveRules: autoGovernedActive.length,
      humanReviewedActiveRules: humanReviewedActive.length,
      alreadyLinkedPredecessors: links.length,
      knownActiveDemotionChildren: knownActiveChildren.length,
      targetActiveRules: targets.length,
      draftRulesBefore: allDrafts.length,
      nonRuleNodes: all.filter((n) => n.typeId !== RULE_TYPE_ID).length,
      plannedActions: { demoteRuleToDraft: targets.length, total: targets.length },
      projected: { nodes: all.length + targets.length, ruleDraft: allDrafts.length + targets.length, ruleActive: allActiveRules.length - targets.length, autoGovernedActiveRemaining: autoGovernedActive.length - targets.length },
    },
  };
}

function checksFor({ expected, before, after, applied, newDraftIds, rebuilt, runStarted }) {
  const checks = [];
  const push = (id, ok, detail) => checks.push({ id, ok: ok === true, detail });
  push('integrity-check-ok', after.integrity.length > 0 && after.integrity.every((x) => x === 'ok'), JSON.stringify(after.integrity));
  const activeAfter = after.nodes.filter((n) => isRuleState(n, 'active'));
  const draftAfter = after.nodes.filter((n) => isRuleState(n, 'draft'));
  push('active-rules-zero-after-demotion', activeAfter.length === expected.projected.ruleActive, 'after=' + activeAfter.length + ' expected=' + expected.projected.ruleActive);
  push('draft-rules-equal-before-plus-created', draftAfter.length === expected.projected.ruleDraft && newDraftIds.length === applied.filter((x) => !x.resumed).length, 'after drafts=' + draftAfter.length + ' expected=' + expected.projected.ruleDraft + ' new=' + newDraftIds.length);
  push('node-count-before-plus-created-drafts', after.nodeCount === expected.sourceNodes + newDraftIds.length, 'before=' + expected.sourceNodes + ' after=' + after.nodeCount + ' new drafts=' + newDraftIds.length);
  const beforeById = new Map(before.nodes.map((n) => [n.id, n])); const afterById = new Map(after.nodes.map((n) => [n.id, n]));
  const nonRuleBefore = before.nodes.filter((n) => n.typeId !== RULE_TYPE_ID).map((n) => canonical(n)).sort();
  const nonRuleAfter = after.nodes.filter((n) => n.typeId !== RULE_TYPE_ID).map((n) => canonical(n)).sort();
  push('non-rule-nodes-fully-unchanged', canonical(nonRuleBefore) === canonical(nonRuleAfter), 'memory+experience+skill: ' + nonRuleBefore.length + ' nodes state/rev/data/timestamps/actor unchanged');
  const activePrefsBefore = before.nodes.filter((n) => n.typeId === 'memory.fact' && n.state === 'active');
  const activePrefsAfter = after.nodes.filter((n) => n.typeId === 'memory.fact' && n.state === 'active');
  push('preference-active-set-unchanged', canonical(activePrefsBefore) === canonical(activePrefsAfter), 'active preferences before=' + activePrefsBefore.length + ' after=' + activePrefsAfter.length);
  const draftBeforeIds = new Set(before.nodes.filter((n) => isRuleState(n, 'draft')).map((n) => n.id));
  push('pre-existing-drafts-unchanged', draftBeforeIds.size === expected.draftRulesBefore && [...draftBeforeIds].every((id) => canonical(beforeById.get(id)) === canonical(afterById.get(id))), 'existing draft count=' + draftBeforeIds.size);
  push('only-new-rule-drafts-added', after.nodes.filter((n) => !beforeById.has(n.id)).every((n) => newDraftIds.includes(n.id) && isRuleState(n, 'draft') && n.revision === 1 && n.actor === DEMOTE_ACTOR && n.reason === DEMOTE_REASON), 'added=' + after.nodes.filter((n) => !beforeById.has(n.id)).length + ' expected=' + newDraftIds.length);
  let originalsOk = true; let dataOk = true;
  for (const row of applied) {
    const b = beforeById.get(row.oldNodeId); const a = afterById.get(row.oldNodeId); const d = afterById.get(row.draftNodeId);
    if (!b || !a || a.state !== 'retired' || a.revision !== b.revision + 1 || a.actor !== DEMOTE_ACTOR || a.reason !== DEMOTE_REASON) originalsOk = false;
    if (!a || !d || b.dataSha256 !== a.dataSha256 || a.dataSha256 !== d.dataSha256 || b.dataSha256 !== row.dataSha256) dataOk = false;
  }
  push('every-demoted-original-retired-rev-plus-one', originalsOk && applied.every((x) => x.toState === 'retired' && x.toRevision === x.fromRevision + 1 && x.actor === DEMOTE_ACTOR && x.reason === DEMOTE_REASON), 'demoted=' + applied.length + ' actor=' + DEMOTE_ACTOR + ' reason=' + DEMOTE_REASON);
  push('same-data-in-predecessor-and-draft', dataOk && applied.every((x) => x.dataUnchanged === true), 'text/title payload hash equal old at rev1/rev2 and new draft rev1 for ' + applied.length + ' rules');
  push('all-demoted-drafts-have-predecessor-provenance', applied.every((x) => x.provenance.sourceUri === x.oldNodeId && x.provenance.sourceKind === DEMOTE_SOURCE_KIND && x.provenance.stance === DEMOTE_EVIDENCE_STANCE), 'one governance source URI=old active id and one context evidence per demotion');
  const created = applied.filter((x) => !x.resumed).length;
  push('governance-additive-only', after.governance.sources === before.governance.sources + created && after.governance.evidence === before.governance.evidence + created && after.governance.reviews === before.governance.reviews && after.governance.feedback === before.governance.feedback && JSON.stringify(after.governance.reviewsBy) === JSON.stringify(before.governance.reviewsBy), 'sources +' + created + ', evidence +' + created + ', reviews/feedback unchanged');
  push('governance-run-succeeded', applied.length === 0 ? runStarted === false && after.governance.runs === before.governance.runs : runStarted === true && after.governance.runs === before.governance.runs + 1, 'before runs=' + before.governance.runs + ' after=' + after.governance.runs);
  push('auto-capture-ledger-unchanged', JSON.stringify(after.auto) === JSON.stringify(before.auto), JSON.stringify(after.auto));
  const derivedDocs = Object.entries(after.byTypeState).map(([key, n]) => { const i = key.indexOf('|'); return { typeId: key.slice(0, i), state: key.slice(i + 1), n }; }).sort((a, b) => String(a.typeId).localeCompare(String(b.typeId)) || String(a.state).localeCompare(String(b.state)));
  const expectedActiveRuleDocs = after.byTypeState['rule.directive|active'] ?? 0;
  const expectedDraftRuleDocs = after.byTypeState['rule.directive|draft'] ?? 0;
  push('index-rebuilt-matches-nodes-after', rebuilt && after.index.docs === after.nodeCount && after.index.fts === after.nodeCount && after.index.activeRuleDocs === expectedActiveRuleDocs && after.index.draftRuleDocs === expectedDraftRuleDocs && canonical(after.index.docsByTypeState) === canonical(derivedDocs), JSON.stringify({ docs: after.index.docs, fts: after.index.fts, activeRuleDocs: after.index.activeRuleDocs, draftRuleDocs: after.index.draftRuleDocs }));
  return checks;
}
function isRuleState(node, state) { return node.typeId === RULE_TYPE_ID && node.schemaVersion === RULE_SCHEMA_VERSION && node.state === state; }

async function operate({ mode, workDir }) {
  let scratch = null; let targetDir; let bootstrap;
  if (mode === 'dry-run') {
    scratch = path.join(WORK_ROOT, '.dry-run-preview-' + process.pid + '-' + Date.now());
    scratch = confineTo(WORK_ROOT, scratch, 'dry-run scratch');
    copyFromSnapshot(scratch); targetDir = scratch; bootstrap = { kind: 'ephemeral-preview-copy', removedBeforeReturn: true };
  } else {
    bootstrap = ensureRunWork(workDir); targetDir = workDir;
  }
  const dbPath = path.join(targetDir, 'engram.db');
  const beforeRaw = fileHashes(targetDir);
  const result = {
    schema: 'engram.m7.s4t.demote-result.v1', demoteVersion: DEMOTE_VERSION, mode, status: 'running', startedAt: new Date().toISOString(), head: headCommit(),
    policy: {
      ruling: 'user ruling A: all active auto-governed rule.directive nodes become draft for review',
      actor: DEMOTE_ACTOR, reason: DEMOTE_REASON, sourceKind: DEMOTE_SOURCE_KIND, evidenceStance: DEMOTE_EVIDENCE_STANCE,
      mechanism: 'rulePack.capture(same data, actor/reason) -> initial draft revision 1; governance.addSource(uri=old active id) + governance.addEvidence(context on new draft); rulePack.retire(old active, actor/reason) -> retired revision 2',
      dynamicInventory: 'targets = every currently active rule.directive whose approvals are auto-governor-only and which is not already a known demotion child; human-approved rules are never re-demoted; no fixed count',
      backgroundJobsAndUiMounted: false,
    },
    target: { kind: mode === 'dry-run' ? 'throwaway preview copy' : 'isolated work copy', path: posixRelative(targetDir), workMarker: mode === 'run' ? WORK_MARKER : null, bootstrap },
    snapshot: { dir: posixRelative(SNAPSHOT_DIR), files: fileHashes(SNAPSHOT_DIR) },
    manifest: [...DEMOTE_MANIFEST], before: { rawFiles: beforeRaw },
  };
  let runtime = null; let runId = null; let runStarted = false; let runFinished = false; let rebuilt = false; let rebuildResult = null;
  try {
    result.before.logical = logicalState(dbPath);
    result.before.state = inspectState(dbPath);
    if (result.before.state.integrity.length === 0 || !result.before.state.integrity.some((x) => x === 'ok')) fail('S4T_INTEGRITY_BAD', 'isolated copy integrity_check is not ok');
    runtime = await createEngramRuntime({ dataRoot: targetDir, manifest: [...DEMOTE_MANIFEST] });
    const { sqliteStore: store, rulePack: rules, governance, gamGraph: graph, indexEngine: index } = runtime.services;
    for (const [name, value] of Object.entries({ sqliteStore: store, rulePack: rules, governance, gamGraph: graph, indexEngine: index })) if (!value) fail('S4T_RUNTIME_UNAVAILABLE', 'runtime is missing required service ' + name);
    if (path.resolve(store.location) !== path.resolve(dbPath)) fail('S4T_RUNTIME_TARGET_MISMATCH', 'runtime store does not point at the authorized isolated copy: ' + String(store.location));
    result.runtime = { manifest: [...DEMOTE_MANIFEST], mountedServices: Object.keys(runtime.services).filter((name) => runtime.services[name] !== undefined).sort(), storeLocation: posixRelative(path.resolve(store.location)), bootedOn: posixRelative(targetDir) };
    const bootLogical = logicalState(dbPath);
    result.bootUnchanged = { logical: bootLogical.logicalSha256 === result.before.logical.logicalSha256, bootLogicalSha256: bootLogical.logicalSha256 };
    if (!result.bootUnchanged.logical) fail('S4T_BOOT_WRITE', 'reduced runtime boot changed logical state; refusing to attribute later changes to demotion');
    const analysis = analyze(runtime);
    result.expected = analysis.expected;
    result.existingDemotions = analysis.links.map(({ oldTitle, ...rest }) => rest);
    result.actions = analysis.actions;
    result.applied = [];
    result.index = { rebuilt: false, rebuild: null };
    result.governanceRun = null;
    result.writes = 0;
    result.apiMutationCalls = 0;
    if (mode === 'dry-run') {
      result.status = 'ok';
      result.note = 'dry-run booted the reduced runtime on a throwaway copy, dynamically inventoried targets and planned captures/retires; no capture, source, evidence, retire, run or index rebuild was performed';
    } else if (analysis.targets.length === 0) {
      result.status = 'ok';
      result.note = 'no active rule needed demotion: every active rule is absent or is a previously created demotion child. No capture, retire, review, run or rebuild performed.';
    } else {
      const now = new Date().toISOString().replace(/[:.]/g, '-');
      runId = 'm7.s4t.demote:' + now + ':' + process.pid;
      const cursorBefore = { demoteVersion: DEMOTE_VERSION, expected: analysis.expected, beforeLogicalSha256: result.before.logical.logicalSha256, beforeNodeStateSha256: result.before.state.nodeStateSha256 };
      governance.startRun({ id: runId, kind: 'm7.s4t.demote-rules', cursorBefore });
      runStarted = true;
      result.governanceRun = { id: runId, kind: 'm7.s4t.demote-rules', status: 'running' };
      const newDraftIds = [];
      let mutationCalls = 0;
      store.transaction(() => {
        for (const action of analysis.actions) {
          const oldNode = graph.getNode(action.nodeId);
          if (!isRule(oldNode) || oldNode.state !== 'active' || oldNode.revision !== action.expectedRevision || dataSha(oldNode) !== action.dataSha256) fail('S4T_SOURCE_CHANGED', 'active rule changed while demoting: ' + action.nodeId);
          const beforeOld = { id: oldNode.id, title: oldNode.data.title, state: oldNode.state, revision: oldNode.revision, dataSha256: dataSha(oldNode), originalEvidenceIds: governance.listEvidence({ nodeId: oldNode.id }).map((e) => e.id).sort(), originalReviewIds: governance.listReviews({ nodeId: oldNode.id }).map((r) => r.id).sort() };
          // Capture a fresh draft with exact same rule data; reason makes its purpose auditable.
          const draft = rules.capture({ ...oldNode.data, actor: DEMOTE_ACTOR, reason: DEMOTE_REASON });
          mutationCalls += 1;
          if (!isRule(draft) || draft.state !== 'draft' || draft.revision !== 1 || draft.actor !== DEMOTE_ACTOR || draft.reason !== DEMOTE_REASON) fail('S4T_CAPTURE_READBACK', 'capture did not yield a revision-1 draft with demotion actor/reason for ' + oldNode.id);
          if (dataSha(draft) !== beforeOld.dataSha256) fail('S4T_CAPTURE_DATA_CHANGED', 'captured draft data differs from active predecessor: ' + oldNode.id);
          const sourceId = demotionSourceId(oldNode.id); const evidenceId = demotionEvidenceId(oldNode.id);
          const source = governance.addSource({
            id: sourceId, kind: DEMOTE_SOURCE_KIND, uri: oldNode.id, title: 'demoted-for-review predecessor: ' + oldNode.data.title,
            occurredAt: oldNode.createdAt ?? undefined,
            metadata: { sourceRef: oldNode.id, relation: DEMOTE_REASON, oldNodeId: oldNode.id, oldRevision: oldNode.revision, oldDraftState: oldNode.state, newDraftId: draft.id, dataSha256: beforeOld.dataSha256, demoteVersion: DEMOTE_VERSION },
          });
          mutationCalls += 1;
          if (!source || source.id !== sourceId || source.kind !== DEMOTE_SOURCE_KIND || source.uri !== oldNode.id) fail('S4T_SOURCE_READBACK', 'provenance source readback mismatch for ' + oldNode.id);
          const evidence = governance.addEvidence({ id: evidenceId, nodeId: draft.id, sourceId, stance: DEMOTE_EVIDENCE_STANCE, independenceKey: 'demoted-from:' + oldNode.id, excerpt: 'Demoted from active rule ' + oldNode.id + ' for review (' + DEMOTE_REASON + ').', actor: DEMOTE_ACTOR });
          mutationCalls += 1;
          if (!evidence || evidence.id !== evidenceId || evidence.nodeId !== draft.id || evidence.sourceId !== sourceId || evidence.stance !== DEMOTE_EVIDENCE_STANCE) fail('S4T_EVIDENCE_READBACK', 'provenance evidence readback mismatch for ' + oldNode.id);
          const newDraftEvidence = governance.listEvidence({ nodeId: draft.id });
          if (newDraftEvidence.length !== 1 || newDraftEvidence[0].id !== evidenceId) fail('S4T_EVIDENCE_COUNT', 'new draft must have exactly one predecessor-provenance evidence row: ' + draft.id);
          const retired = rules.retire({ nodeId: oldNode.id, expectedRevision: oldNode.revision, actor: DEMOTE_ACTOR, reason: DEMOTE_REASON });
          mutationCalls += 1;
          const afterOld = graph.getNode(oldNode.id); const afterDraft = graph.getNode(draft.id);
          if (!retired || !afterOld || afterOld.state !== 'retired' || afterOld.revision !== oldNode.revision + 1 || afterOld.actor !== DEMOTE_ACTOR || afterOld.reason !== DEMOTE_REASON) fail('S4T_RETIRE_READBACK', 'predecessor did not retire at revision+1 for ' + oldNode.id);
          if (!afterDraft || afterDraft.state !== 'draft' || afterDraft.revision !== 1) fail('S4T_DRAFT_READBACK', 'demoted draft disappeared or changed for ' + oldNode.id);
          if (dataSha(afterOld) !== beforeOld.dataSha256 || dataSha(afterDraft) !== beforeOld.dataSha256) fail('S4T_DATA_READBACK_CHANGED', 'rule data changed across demotion for ' + oldNode.id);
          if (JSON.stringify(governance.listEvidence({ nodeId: oldNode.id }).map((e) => e.id).sort()) !== JSON.stringify(beforeOld.originalEvidenceIds) || JSON.stringify(governance.listReviews({ nodeId: oldNode.id }).map((r) => r.id).sort()) !== JSON.stringify(beforeOld.originalReviewIds)) fail('S4T_ORIGINAL_PROVENANCE_CHANGED', 'original predecessor provenance/reviews changed for ' + oldNode.id);
          newDraftIds.push(draft.id);
          result.applied.push({
            kind: 'demote-rule-to-draft', sourceNodeId: oldNode.id, oldNodeId: oldNode.id, oldTitle: beforeOld.title, draftNodeId: draft.id, draftTitle: draft.data.title,
            fromState: 'active', toState: 'retired', fromRevision: beforeOld.revision, toRevision: afterOld.revision, draftState: 'draft', draftRevision: afterDraft.revision,
            actor: afterOld.actor, reason: afterOld.reason,
            dataUnchanged: true, dataSha256: beforeOld.dataSha256,
            capture: { returnedState: draft.state, returnedRevision: draft.revision, actor: draft.actor, reason: draft.reason },
            predecessor: { id: oldNode.id, originalEvidenceIds: beforeOld.originalEvidenceIds, originalReviewIds: beforeOld.originalReviewIds, evidencePreserved: true, reviewsPreserved: true },
            provenance: { sourceId, evidenceId, sourceKind: DEMOTE_SOURCE_KIND, sourceUri: oldNode.id, stance: DEMOTE_EVIDENCE_STANCE, independenceKey: 'demoted-from:' + oldNode.id, newDraftId: draft.id, relation: DEMOTE_REASON },
            resumed: false,
            apiMutationCalls: 4,
          });
        }
      });
      const rebuild = index.rebuild();
      if (!rebuild || !Number.isFinite(rebuild.indexed)) fail('S4T_INDEX_REBUILD_FAILED', 'indexEngine.rebuild did not return indexed count');
      rebuilt = true; rebuildResult = { indexed: rebuild.indexed, vectors: rebuild.vectors ?? null }; result.index = { rebuilt: true, rebuild: rebuildResult };
      result.writes = result.applied.length; result.apiMutationCalls = mutationCalls;
      const finished = governance.finishRun({
        id: runId, status: 'succeeded',
        cursorAfter: { demoted: result.applied.length, activeRulesBefore: analysis.expected.activeRulesBefore, targets: analysis.expected.targetActiveRules, draftRulesAfter: rebuild.indexed === undefined ? null : analysis.expected.draftRulesBefore + newDraftIds.length, nodesAfter: rebuild.indexed, rebuiltDocs: rebuild.indexed, actor: DEMOTE_ACTOR, reason: DEMOTE_REASON },
        stats: { demoteVersion: DEMOTE_VERSION, expected: analysis.expected, index: rebuildResult },
      });
      runFinished = true;
      result.governanceRun = { id: finished.id, kind: finished.kind, status: finished.status, cursorAfter: finished.cursorAfter ?? null };
      result.status = rebuildResult.indexed === result.before.state.nodeCount + newDraftIds.length ? 'ok' : 'failed';
      result.newDraftIds = newDraftIds;
      if (result.status !== 'ok') fail('S4T_REBUILD_COUNT', 'rebuilt document count != before nodes + new drafts');
    }
  } catch (error) {
    result.status = 'failed'; result.error = errorInfo(error);
    if (runtime && runId && runStarted && !runFinished) {
      try { runtime.services.governance.finishRun({ id: runId, status: 'failed', cursorAfter: { applied: result.applied?.length ?? 0 }, stats: { demoteVersion: DEMOTE_VERSION, error: result.error.message } }); runFinished = true; } catch { /* preserve primary error */ }
    }
    error.result = result; error.pendingRuntime = runtime; error.applyScratch = scratch;
    throw error;
  } finally {
    if (runtime) { try { await runtime.dispose(); } catch (error) { result.disposeError = errorInfo(error); } runtime = null; }
  }
  if (result.disposeError) result.status = 'failed';
  result.completedAt = new Date().toISOString();
  result.after = { rawFiles: fileHashes(targetDir), logical: logicalState(dbPath), state: inspectState(dbPath) };
  result.unchanged = { logical: result.before.logical.logicalSha256 === result.after.logical.logicalSha256, nodeState: result.before.state.nodeStateSha256 === result.after.state.nodeStateSha256, nodes: result.before.state.nodeCount === result.after.state.nodeCount, rawDb: beforeRaw['engram.db']?.sha256 === result.after.rawFiles['engram.db']?.sha256, rawWal: beforeRaw['engram.db-wal']?.sha256 === result.after.rawFiles['engram.db-wal']?.sha256 };
  result.changed = !result.unchanged.logical;
  if (result.status !== 'failed') {
    const checks = [];
    const push = (id, ok, detail) => checks.push({ id, ok: ok === true, detail });
    push('boot-did-not-change-logical-state', result.bootUnchanged.logical, 'before=' + result.before.logical.logicalSha256 + ' afterBoot=' + result.bootUnchanged.bootLogicalSha256);
    if (mode === 'dry-run') {
      push('dry-run-logical-state-unchanged', result.unchanged.logical && result.unchanged.nodeState && result.unchanged.nodes, 'logical/node-state/nodes unchanged; planned=' + result.expected.targetActiveRules);
      push('dry-run-no-index-rebuild', result.index.rebuilt === false && !rebuilt, 'rebuild=false');
      push('dry-run-planned-dynamic-count', result.actions.length === result.expected.targetActiveRules && result.expected.projected.nodes === result.expected.sourceNodes + result.expected.targetActiveRules, 'planned=' + result.actions.length + ' projectedNodes=' + result.expected.projected.nodes);
    } else if (result.applied.length === 0) {
      push('second-pass-zero-writes', result.writes === 0 && result.changed === false && result.unchanged.nodeState && result.unchanged.nodes && result.unchanged.logical, 'writes=0; logical/node-state/nodes unchanged');
      push('second-pass-no-rebuild', rebuilt === false && result.index.rebuilt === false, 'no index rebuild');
      push('second-pass-no-run', runStarted === false && result.governanceRun === null, 'no governance run started');
      push('second-pass-no-new-drafts-or-retires', result.applied.length === 0 && result.after.state.nodeCount === result.before.state.nodeCount && JSON.stringify(result.after.state.byTypeState) === JSON.stringify(result.before.state.byTypeState), JSON.stringify(result.after.state.byTypeState));
    } else {
      checks.push(...checksFor({ expected: result.expected, before: result.before.state, after: result.after.state, applied: result.applied, newDraftIds: result.newDraftIds ?? [], rebuilt, runStarted }));
      push('first-pass-changed-logical-state', result.changed === true && result.after.state.nodeCount === result.before.state.nodeCount + result.writes, 'before=' + result.before.state.nodeCount + ' after=' + result.after.state.nodeCount + ' writes=' + result.writes + ' apiMutationCalls=' + result.apiMutationCalls);
    }
    result.verification = { ok: checks.every((c) => c.ok), checks };
    if (!result.verification.ok) result.status = 'failed';
  }
  if (scratch) {
    try { fs.rmSync(scratch, { recursive: true, force: true }); result.target.removed = !fs.existsSync(scratch); } catch (error) { result.target.removed = false; result.target.removeError = errorInfo(error); }
  }
  return result;
}

export async function runDemote(options = {}) {
  if (options.mode !== 'dry-run' && options.mode !== 'run') fail('S4T_INVALID_ARGUMENT', 'mode must be dry-run or run');
  const out = validateOutPath(options.out);
  const work = options.mode === 'run' ? validateWorkPath(options.work ?? DEFAULT_WORK_DIR) : null;
  try {
    const result = await operate({ mode: options.mode, workDir: work });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n', 'utf8');
    if (result.status !== 'ok' || !result.verification?.ok) {
      const error = new DemoteError('S4T_VERIFICATION_FAILED', 'verification did not pass; inspect ' + posixRelative(out)); error.written = true; throw error;
    }
    return result;
  } catch (error) {
    if (error && error.result && !error.written) {
      const partial = error.result;
      if (error.pendingRuntime) { try { await error.pendingRuntime.dispose(); } catch {} partial.disposeError ??= 'disposed after failure'; }
      partial.status = 'failed'; partial.error ??= errorInfo(error);
      if (!fs.existsSync(out)) { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(partial, null, 2) + '\n', 'utf8'); error.written = true; }
      if (error.applyScratch && fs.existsSync(error.applyScratch)) { try { fs.rmSync(error.applyScratch, { recursive: true, force: true }); } catch {} }
    }
    throw error;
  }
}
function usage() {
  return [
    'Usage: node scripts/m7-rule-demote.mjs --mode dry-run --out <s4t path>',
    '       node scripts/m7-rule-demote.mjs --mode run [--work <s4t/work child>] --out <s4t path>',
    'Only a marked copy under _tmp/m7/impl/s4t/work is ever written. The real ~/.dsh/engram path is hard-rejected.',
    'run bootstraps work/trial from the read-once snapshot only when absent, then reuses that same copy for idempotence.',
  ].join('\n');
}
export function parseCliArgs(argv) {
  let mode = null; let out = null; let work = null; let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--dry-run' || arg === '--run') { const m = arg === '--run' ? 'run' : 'dry-run'; if (mode && mode !== m) fail('S4T_INVALID_ARGUMENT', 'choose exactly one mode'); mode = m; }
    else if (arg === '--mode') { if (index + 1 >= argv.length) fail('S4T_INVALID_ARGUMENT', '--mode needs a value'); const m = argv[++index]; if (m !== 'dry-run' && m !== 'run') fail('S4T_INVALID_ARGUMENT', '--mode must be dry-run or run'); if (mode && mode !== m) fail('S4T_INVALID_ARGUMENT', 'choose exactly one mode'); mode = m; }
    else if (arg === '--out') { if (index + 1 >= argv.length) fail('S4T_INVALID_ARGUMENT', '--out needs a value'); out = argv[++index]; }
    else if (arg === '--work') { if (index + 1 >= argv.length) fail('S4T_INVALID_ARGUMENT', '--work needs a value'); work = argv[++index]; }
    else fail('S4T_INVALID_ARGUMENT', 'unknown argument: ' + arg);
  }
  if (help) return { help: true };
  if (!mode) fail('S4T_INVALID_ARGUMENT', '--mode dry-run|run is required');
  if (!out) fail('S4T_INVALID_ARGUMENT', '--out is required (must be a new file under _tmp/m7/impl/s4t)');
  return { help: false, mode, out, work };
}
async function main() {
  let args;
  try { args = parseCliArgs(process.argv.slice(2)); }
  catch (error) { process.stderr.write(errorInfo(error).message + '\n' + usage() + '\n'); process.exitCode = 2; return; }
  if (args.help) { process.stdout.write(usage() + '\n'); return; }
  try {
    const result = await runDemote(args);
    process.stdout.write(JSON.stringify({
      mode: result.mode, status: result.status, target: result.target.path, changed: result.changed, writes: result.writes, apiMutationCalls: result.apiMutationCalls,
      expected: result.expected, unchanged: result.unchanged, index: result.index?.rebuild ?? null,
      verification: { ok: result.verification.ok, checks: result.verification.checks.length }, out: posixRelative(path.resolve(REPO_ROOT, args.out)),
    }, null, 2) + '\n');
    if (!result.verification.ok) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(JSON.stringify({ error: errorInfo(error), out: error.written ? posixRelative(path.resolve(REPO_ROOT, args.out)) : null }) + '\n');
    process.exitCode = 1;
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
