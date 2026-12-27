// plan: m8-P2 read-only home overview projection. Pure DTO assembly from already-read inputs;
// it never writes, never returns bodies/files/excerpts and never imports the background-jobs package.

export const HOME_TODO_LIMIT = 8;
export const HOME_RUN_LIMIT = 5;

// Critical capabilities whose default is on. Only entries present in the switch snapshot and not
// effectively enabled are named in switches.criticalOff.
export const CRITICAL_HOME_SWITCH_IDS = Object.freeze([
  'auto.production', 'capture.assistant', 'memory.pack', 'memory.capture', 'memory.review',
  'experience.pack', 'experience.capture', 'experience.verify', 'skill.pack', 'skill.draft', 'skill.activate',
  'rule.pack', 'rule.capture', 'rule.review', 'background.jobs',
]);

const DOMAIN_ORDER = ['memory', 'experience', 'skill', 'rule'];
const DOMAIN_PENDING = new Map([
  ['memory', ['candidate']],
  ['experience', ['candidate', 'verified']],
  ['skill', ['draft']],
  ['rule', ['draft']],
]);
const EXPERIENCE_ACTIONABLE = new Set(['candidate', 'verified']);
const STALE_DRAFT_DAYS = 30;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function increment(object, key) {
  const current = Object.prototype.hasOwnProperty.call(object, key) ? object[key] : 0;
  Object.defineProperty(object, key, { value: current + 1, enumerable: true, writable: true, configurable: true });
}
function nonEmptyText(value) { return typeof value === 'string' && value.trim().length > 0; }
function homeTitleOf(node) {
  const d = node.data ?? {};
  if (node.typeId === 'skill.entry' && nonEmptyText(d.name)) return d.name;
  if (nonEmptyText(d.title)) return d.title;
  // A missing title must never fall back to body text: home() stays free of body/file/excerpt data.
  return node.id;
}
function domainOf(node) {
  if (node.typeId === 'memory.fact') return 'memory';
  if (node.typeId === 'experience.lesson' && node.schemaVersion === 1) return 'experience';
  if (node.typeId === 'skill.entry' && node.schemaVersion === 1) return 'skill';
  if (node.typeId === 'rule.directive') return 'rule';
  return null;
}
function updatedOf(value) { return typeof value === 'string' ? value : ''; }
function compareTodos(a, b) {
  if (a.rank !== b.rank) return a.rank - b.rank;
  const at = a.item.updatedAt; const bt = b.item.updatedAt;
  if (at !== bt) return at < bt ? -1 : 1;
  return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
}
function staleDraftOf(node, now) {
  const parsed = typeof node.updatedAt === 'string' ? Date.parse(node.updatedAt) : NaN;
  if (!Number.isFinite(parsed) || !Number.isFinite(now)) return false;
  const ageDays = Math.floor(Math.max(0, now - parsed) / 86400000);
  return ageDays >= STALE_DRAFT_DAYS;
}
function switchStateOf(entry) {
  const requested = entry.override === true || entry.override === false ? entry.override === true : (typeof entry.default === 'boolean' ? entry.default : entry.enabled === true);
  if (entry.enabled === true) return 'active';
  if (requested) return 'blocked';
  return entry.override === false ? 'offManual' : 'offDefault';
}
function jobsSnapshotOf(backgroundJobs) {
  if (!backgroundJobs || typeof backgroundJobs.status !== 'function') return { status: 'unavailable', failed: [] };
  let raw;
  try { raw = backgroundJobs.status(); } catch { return { status: 'unavailable', failed: [] }; }
  if (!isPlainObject(raw) || (raw.status !== 'ready' && raw.status !== 'paused')) return { status: 'unavailable', failed: [] };
  const rows = Array.isArray(raw.jobs) ? raw.jobs : [];
  const failed = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !nonEmptyText(row.jobId)) continue;
    const dead = row.status === 'dead_letter';
    const hasError = nonEmptyText(row.lastError);
    if (!dead && !hasError) continue;
    failed.push({
      id: row.jobId,
      status: typeof row.status === 'string' ? row.status : 'unknown',
      attempts: Number.isSafeInteger(row.attempts) ? row.attempts : 0,
      maxAttempts: Number.isSafeInteger(row.maxAttempts) ? row.maxAttempts : 0,
      lastError: typeof row.lastError === 'string' ? row.lastError : null,
      nextRunAt: typeof row.nextRunAt === 'string' ? row.nextRunAt : null,
      lastRunAt: typeof row.lastRunAt === 'string' ? row.lastRunAt : null,
      updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : null,
    });
  }
  failed.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { status: raw.status, failed };
}

export function buildHomeView(input = {}) {
  const safe = isPlainObject(input) ? input : {};
  const nodes = Array.isArray(safe.nodes) ? safe.nodes : [];
  const switchList = Array.isArray(safe.switches) ? safe.switches : [];
  const evidenceRows = Array.isArray(safe.evidence) ? safe.evidence : [];
  const feedbackRows = Array.isArray(safe.feedback) ? safe.feedback : [];
  const failedRunRows = Array.isArray(safe.failedRuns) ? safe.failedRuns : [];
  const now = typeof safe.now === 'number' && Number.isFinite(safe.now) ? safe.now : Date.now();

  const domains = {};
  for (const key of DOMAIN_ORDER) domains[key] = { total: 0, active: 0, pending: 0, byState: {} };
  const counts = { memory: 0, experience: 0, skill: 0, rule: 0, jobs: null };
  const evidenceByNode = new Map();
  for (const row of evidenceRows) if (row && typeof row.nodeId === 'string') evidenceByNode.set(row.nodeId, (evidenceByNode.get(row.nodeId) ?? 0) + 1);
  const feedbackByNode = new Map();
  for (const row of feedbackRows) if (row && typeof row.nodeId === 'string') feedbackByNode.set(row.nodeId, (feedbackByNode.get(row.nodeId) ?? 0) + 1);

  const todoEntries = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const domain = domainOf(node);
    if (domain === null) continue;
    const bucket = domains[domain];
    bucket.total += 1;
    increment(bucket.byState, node.state);
    if (node.state === 'active') bucket.active += 1;
    if ((DOMAIN_PENDING.get(domain) ?? []).includes(node.state)) bucket.pending += 1;
    const updatedAt = updatedOf(node.updatedAt);
    if (domain === 'rule' && node.state === 'draft') {
      counts.rule += 1;
      todoEntries.push({ rank: 0, item: { kind: 'rule', typeId: 'rule.directive', id: node.id, title: homeTitleOf(node), state: 'draft', reason: 'pending-review', updatedAt } });
    } else if (domain === 'skill' && node.state === 'draft') {
      counts.skill += 1;
      const stale = staleDraftOf(node, now);
      todoEntries.push({ rank: stale ? 1 : 2, item: { kind: 'skill', typeId: 'skill.entry', id: node.id, title: homeTitleOf(node), state: 'draft', reason: stale ? 'stale-draft' : 'draft', updatedAt } });
    } else if (domain === 'experience' && EXPERIENCE_ACTIONABLE.has(node.state)) {
      counts.experience += 1;
      const evidenceCount = evidenceByNode.get(node.id) ?? 0;
      const feedbackCount = feedbackByNode.get(node.id) ?? 0;
      if (evidenceCount === 0 || feedbackCount === 0) {
        const missingEvidence = evidenceCount === 0;
        todoEntries.push({ rank: missingEvidence ? 3 : 4, item: { kind: 'experience', typeId: 'experience.lesson', id: node.id, title: homeTitleOf(node), state: node.state, reason: missingEvidence ? 'missing-evidence' : 'missing-outcome', updatedAt } });
      }
    } else if (domain === 'memory' && node.state === 'candidate') {
      counts.memory += 1;
      todoEntries.push({ rank: 5, item: { kind: 'memory', typeId: 'memory.fact', id: node.id, title: homeTitleOf(node), state: 'candidate', reason: 'pending-review', updatedAt } });
    }
  }

  const jobs = jobsSnapshotOf(safe.backgroundJobs);
  if (jobs.status !== 'unavailable') {
    counts.jobs = jobs.failed.length;
    for (const job of jobs.failed) {
      const updatedAt = updatedOf(job.updatedAt ?? job.lastRunAt);
      todoEntries.push({ rank: 6, item: { kind: 'job', id: job.id, title: job.id, state: job.status, reason: job.status === 'dead_letter' ? 'dead-letter' : 'retrying-job', updatedAt, message: job.lastError ?? null } });
    }
  }
  todoEntries.sort(compareTodos);
  const todoItems = todoEntries.slice(0, HOME_TODO_LIMIT).map((entry) => entry.item);
  const todoTotal = counts.memory + counts.experience + counts.skill + counts.rule + (counts.jobs ?? 0);

  let enabled = 0; let overridden = 0;
  for (const entry of switchList) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.enabled === true) enabled += 1;
    if (entry.override !== null && entry.override !== undefined) overridden += 1;
  }
  const criticalSet = new Set(CRITICAL_HOME_SWITCH_IDS);
  const criticalOff = [];
  for (const entry of switchList) {
    if (!entry || typeof entry.id !== 'string' || !criticalSet.has(entry.id) || entry.enabled === true) continue;
    criticalOff.push({ id: entry.id, title: typeof entry.title === 'string' ? entry.title : entry.id, group: typeof entry.group === 'string' ? entry.group : null, state: switchStateOf(entry) });
  }
  criticalOff.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const switchTotal = switchList.length;

  const failedRuns = failedRunRows.filter((run) => run && typeof run === 'object' && typeof run.id === 'string' && run.status === 'failed');
  failedRuns.sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const anomalyRuns = failedRuns.slice(0, HOME_RUN_LIMIT).map((run) => ({
    id: run.id,
    kind: typeof run.kind === 'string' ? run.kind : null,
    status: 'failed',
    startedAt: typeof run.startedAt === 'string' ? run.startedAt : null,
    endedAt: typeof run.endedAt === 'string' ? run.endedAt : null,
    error: typeof run.error === 'string' ? run.error : null,
  }));

  return {
    generatedAt: new Date(now).toISOString(),
    todos: { total: todoTotal, counts, items: todoItems },
    domains,
    switches: { total: switchTotal, enabled, disabled: switchTotal - enabled, overridden, criticalOff },
    anomalies: { total: jobs.failed.length + failedRuns.length, jobs, items: anomalyRuns },
  };
}
