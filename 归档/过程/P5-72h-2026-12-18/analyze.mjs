
import fs from 'node:fs';
import path from 'node:path';
const EXP = 'C:/Users/yh/WorkDeepSeek/.exp';
const GAM = path.join(EXP, 'gam');
const now = new Date();
const iso = (d) => new Date(d).toISOString();

const logLines = fs.readFileSync(path.join(EXP, 'plugin-apply.log'), 'utf8').split(/\r?\n/).filter(Boolean);
const logEntries = [];
for (const line of logLines) {
  const m = line.match(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\s+(.*)$/);
  if (m) logEntries.push({ t: new Date(m[1]).getTime(), ts: m[1], msg: m[2] });
  else logEntries.push({ t: NaN, ts: null, msg: line });
}

// ---- version timeline ----
const versionLines = [];
for (const e of logEntries) {
  const m = e.msg.match(/^apply: version (\S+) running \/ (\S+) installed \/ file:(\S+) · tools=(\d+)/);
  if (m) versionLines.push({ t: e.t, ts: e.ts, running: m[1], installed: m[2], file: m[3], tools: +m[4] });
  const mm = e.msg.match(/^apply: version mismatch running=(\S+) installed=(\S+)/);
  if (mm) versionLines.push({ t: e.t, ts: e.ts, mismatch: true, running: mm[1], installed: mm[2], file: null });
}
const segments = [];
for (const v of versionLines) {
  if (v.mismatch) { if (segments.length) segments[segments.length-1].mismatchAt = v.ts; continue; }
  const cur = segments[segments.length-1];
  if (cur && cur.file === v.file && cur.running === v.running) { cur.reapplyCount++; cur.lastReapply = v.ts; continue; }
  if (cur) cur.end = v.ts;
  segments.push({ running: v.running, file: v.file, start: v.ts, startMs: v.t, end: null, reapplyCount: 1, lastReapply: v.ts });
}
if (segments.length) segments[segments.length-1].end = iso(now);
for (let i=0;i<segments.length;i++) {
  const s = segments[i];
  s.endMs = i+1 < segments.length ? segments[i+1].startMs : now.getTime();
  s.hours = +((s.endMs - s.startMs)/3600000).toFixed(2);
}

// ---- parse pipeline lines ----
function parsePipeline(msg) {
  if (!msg.startsWith('gam pipeline')) return null;
  const out = { failedLine: msg.includes('failed:'), raw: msg };
  for (const key of ['fresh','previousPending','attempted','completed','failed','retried','quarantined','pendingAfter','processed','pending']) {
    const m = msg.match(new RegExp('\\b' + key + '=(\\d+)'));
    if (m) out[key] = +m[1];
  }
  const em = msg.match(/errors=(\S+)/);
  if (em) out.errors = em[1];
  const sm = msg.match(/session=(\S+)/);
  if (sm) out.session = sm[1];
  return out;
}
const pipeline = [];
for (const e of logEntries) { const p = parsePipeline(e.msg); if (p) pipeline.push({ t: e.t, ts: e.ts, ...p }); }

// ---- quarantine ----
const qdir = path.join(GAM, 'graph', 'quarantine');
const quarantines = [];
if (fs.existsSync(qdir)) {
  for (const f of fs.readdirSync(qdir)) {
    const full = path.join(qdir, f);
    let j = {}; try { j = JSON.parse(fs.readFileSync(full,'utf8')); } catch {}
    const st = fs.statSync(full);
    quarantines.push({ file: f, createdAt: j.createdAt || null, createdAtMs: j.createdAt ? new Date(j.createdAt).getTime() : NaN, mtime: st.mtime.toISOString(), mtimeMs: st.mtimeMs, code: j.code || null, error: (j.error||'').slice(0,160), pageId: j.pageId, jobKey: j.jobKey });
  }
}
quarantines.sort((a,b)=> (a.createdAtMs-a.createdAtMs));

// ---- graph lines ----
function readTsLines(file) {
  const out = [];
  const text = fs.readFileSync(file, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    try { const j = JSON.parse(line); out.push({ ts: new Date(j.ts).getTime(), op: j.op || j.type || null }); } catch { out.push({ ts: NaN, op: null }); }
  }
  return out;
}
const nodes = readTsLines(path.join(GAM, 'graph', 'nodes.jsonl'));
const pointers = readTsLines(path.join(GAM, 'graph', 'pointers.jsonl'));

// ---- queue ----
const queueLines = fs.readFileSync(path.join(GAM, 'ingest', 'queue.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l));
const jobs = new Map(); const completes = [];
for (const q of queueLines) {
  if (q.type === 'job') jobs.set(q.key, q);
  else if (q.type === 'complete') completes.push(q);
}
const jobList = [...jobs.values()];
const completedKeys = new Set(completes.map(c=>c.key));
const unmatchedJobs = jobList.filter(j=>!completedKeys.has(j.key));
const statuses = {}; for (const q of queueLines) statuses[q.type + (q.status ? ':' + q.status : '')] = (statuses[q.type + (q.status ? ':' + q.status : '')]||0)+1;

function stats(startMs, endMs) {
  const inWin = (t) => t >= startMs && t < endMs;
  const l = logEntries.filter(e=>inWin(e.t));
  const pl = pipeline.filter(p=>inWin(p.t));
  const failedPl = pl.filter(p=>p.failed>0 || p.quarantined>0 || p.errors || p.failedLine);
  const errLines = l.filter(e=>/error|exception|failed:|timeout|blocked|quarantined|warn/i.test(e.msg));
  const timeoutBlocked = l.filter(e=>/timeout|blocked/i.test(e.msg));
  const sum = (k)=>pl.reduce((a,p)=>a+(p[k]||0),0);
  const errCodes = {};
  for (const p of failedPl) { const c = p.errors || (p.failedLine ? 'failedLine' : 'unknown'); errCodes[c] = (errCodes[c]||0)+1; }
  const qs = quarantines.filter(q=>inWin(q.createdAtMs));
  // cumulative at end
  const nodesAt = nodes.filter(n=>n.ts < endMs).length;
  const ptrsAt = pointers.filter(n=>n.ts < endMs).length;
  const nodesWin = nodes.filter(n=>inWin(n.ts));
  const ptrsWin = pointers.filter(n=>inWin(n.ts));
  const jobsWin = jobList.filter(j=>inWin(j.createdAt));
  const compWin = completes.filter(c=>inWin(c.ts));
  return {
    start: iso(startMs), end: iso(endMs), hours: +((endMs-startMs)/3600000).toFixed(2),
    logLines: l.length,
    pipelineLines: pl.length,
    pipelineFailedLines: failedPl.length,
    pipelineSessions: new Set(pl.map(p=>p.session).filter(Boolean)).size,
    sum: { fresh: sum('fresh'), attempted: sum('attempted'), completed: sum('completed'), failed: sum('failed'), retried: sum('retried'), quarantined: sum('quarantined'), processed: sum('processed') },
    errCodes,
    errorLikeLines: errLines.length,
    timeoutBlockedLines: timeoutBlocked.length,
    timeoutBlockedSamples: timeoutBlocked.slice(0,5).map(e=>({ts:e.ts, msg:e.msg.slice(0,200)})),
    errorLikeSamples: errLines.slice(0,4).map(e=>({ts:e.ts, msg:e.msg.slice(0,220)})),
    quarantineCreated: qs.length,
    quarantineList: qs.map(q=>({createdAt:q.createdAt, mtime:q.mtime, code:q.code, error:q.error, file:q.file})),
    nodesTotalAtEnd: nodesAt, pointersTotalAtEnd: ptrsAt,
    nodesGrowthInWindow: nodesWin.length, pointersGrowthInWindow: ptrsWin.length,
    queueJobsCreated: jobsWin.length, queueCompletes: compWin.length,
  };
}

const r5Start = new Date('2026-12-12T11:49:52.040Z').getTime();
const v60Start = new Date('2026-12-15T07:56:21.716Z').getTime();
const H = 3600000;
function three(name, start) {
  return { name, start: iso(start), windows: [
    {label:name+'-24h', ...stats(start, start+24*H)},
    {label:name+'-48h', ...stats(start+24*H, start+48*H)},
    {label:name+'-72h', ...stats(start+48*H, start+72*H)},
  ], cumulativeTo72: stats(start, start+72*H), toNow: stats(start, now.getTime()) };
}

const out = {
  now: iso(now),
  logLines: logLines.length,
  pipelineLines: pipeline.length,
  versionSegments: segments,
  quarantinesCount: quarantines.length,
  quarantines,
  queue: { lines: queueLines.length, jobs: jobList.length, completes: completes.length, completedKeys: completedKeys.size, unmatchedJobs: unmatchedJobs.map(j=>({key:j.key, sessionId:j.sessionId, createdAt:j.createdAt, createdAtIso:iso(j.createdAt), status:j.status, attempts:j.attempts, lastError:j.lastError, deadLetter: j.deadLetter})), statuses, jobsMinTs: iso(Math.min(...jobList.map(j=>j.createdAt))), jobsMaxTs: iso(Math.max(...jobList.map(j=>j.createdAt))), completesMaxTs: iso(Math.max(...completes.map(c=>c.ts))), lastErrorNonNull: jobList.filter(j=>j.lastError).map(j=>({key:j.key, lastError:j.lastError, createdAtIso:iso(j.createdAt)})) },
  nodesTotal: nodes.length, pointersTotal: pointers.length,
  nodesMinTs: iso(Math.min(...nodes.map(n=>n.ts))), nodesMaxTs: iso(Math.max(...nodes.map(n=>n.ts))),
  pointersMaxTs: iso(Math.max(...pointers.map(n=>n.ts))),
  r5: three('r5', r5Start),
  v60: three('v0.60.0', v60Start),
  segmentsStats: segments.map(s=>({label: s.version || s.running + (s.file ? ' ' + path.basename(s.file) : ''), ...stats(s.startMs, s.endMs)})),
};
fs.writeFileSync('_tmp/p5-task/analysis.json', JSON.stringify(out, null, 1));
console.log('written _tmp/p5-task/analysis.json');
console.log(JSON.stringify({now: out.now, logLines: out.logLines, pipelineLines: out.pipelineLines, quarantinesCount: out.quarantinesCount, queue: out.queue, nodesTotal: out.nodesTotal, pointersTotal: out.pointersTotal, nodesMin: out.nodesMinTs, nodesMax: out.nodesMaxTs, segments: segments.map(s=>({v:s.running, f:(s.file||'').split('/').pop(), start:s.start, end:s.end, hours:s.hours, reapply:s.reapplyCount, mismatchAt:s.mismatchAt}))}, null, 1));
