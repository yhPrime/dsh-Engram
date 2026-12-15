#!/usr/bin/env node
/**
 * tools/governance-eval.mjs — P3 可信治理离线评测（只读、零第三方依赖）
 *
 * 约束：
 *  - 只读 --data-dir 下的 usage.jsonl / llm-usage.jsonl / 经验分片 / gam 目录；不调用任何会写盘的 store API。
 *  - 只做建议：evaluateSwitchGate 不修改配置、不切换默认，也不写 dataDir。
 *  - B 注入质量只认真实评标签（--feedback-labels 或内置合成基准给出的 gold labels），
 *    不把 usage 里的 scores/similarities/topSimilarity 或治理等级当作相关性真值。
 *
 * 用法：
 *   node tools/governance-eval.mjs --data-dir <dir> [--feedback-labels labels.json]
 *        [--out report.json|report.md] [--json] [--k 3] [--min-labeled-items 30]
 *        [--max-duplicate-rate 0.1] [--now ISO|ms]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHealthReport } from './gam-health.mjs';
import { governanceViewOf } from '../kernel/memory-governance.js';

export const EVAL_TOOL_VERSION = '1.0.0';
export const DEFAULT_K = 3;
export const DEFAULT_MIN_LABELED_ITEMS = 30;
export const DEFAULT_MAX_DUPLICATE_RATE = 0.1;
export const DEFAULT_MAX_GRAPH_LAG_HOURS = 24;
export const GATE_FLAGS = Object.freeze(['trustGovernance', 'scopeIsolation']);
export const LEVELS = Object.freeze(['trusted', 'candidate', 'context', 'legacy']);

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function finite(v) { const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN); return Number.isFinite(n) ? n : null; }
function nonNeg(v) { const n = finite(v); return n !== null && n >= 0 ? n : null; }
function round(v, digits = 6) { if (v === null || v === undefined || !Number.isFinite(v)) return null; const f = 10 ** digits; return Math.round(v * f) / f; }
function ratio(n, d) { return Number.isFinite(d) && d > 0 ? round(n / d) : null; }
function avg(sum, n) { return Number.isFinite(n) && n > 0 ? round(sum / n, 4) : null; }
function emptyLevels() { return { trusted: 0, candidate: 0, context: 0, legacy: 0 }; }
function safeReadText(file) { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } }
function safeExists(file) { try { return fs.existsSync(file); } catch { return false; } }

function parseJsonlTolerant(text) {
  const rows = [];
  let badLines = 0;
  let lines = 0;
  if (typeof text !== 'string' || text === '') return { rows, badLines, lines };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    lines += 1;
    try {
      const value = JSON.parse(line);
      if (isObj(value)) rows.push(value);
      else badLines += 1;
    } catch { badLines += 1; }
  }
  return { rows, badLines, lines };
}

function readJsonlWithRotation(file) {
  const files = [];
  for (const suffix of ['.1', '']) {
    const target = suffix ? file + suffix : file;
    if (!safeExists(target)) continue;
    const parsed = parseJsonlTolerant(safeReadText(target));
    files.push({ path: target, rows: parsed.rows.length, badLines: parsed.badLines });
  }
  // 先读轮转旧文件，再读当前文件，保持时间顺序（分组统计与顺序无关，重复率按时间顺序判断首次出现）。
  const all = [];
  let badLines = 0;
  let exists = false;
  for (const entry of files) {
    const target = entry.path;
    exists = true;
    const parsed = parseJsonlTolerant(safeReadText(target));
    all.push(...parsed.rows);
    badLines += parsed.badLines;
  }
  return { exists, rows: all, badLines, files };
}

export function normalizeDataRoot(dataDir) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') throw new Error('governance-eval 需要 dataDir');
  const resolved = path.resolve(dataDir);
  // 约定 --data-dir 是经验/usage 所在根；若调用方误传了根下的 gam 目录，回退到其父目录。
  if (path.basename(resolved).toLowerCase() === 'gam' && !path.basename(path.dirname(resolved)).toLowerCase().startsWith('gam')) {
    return path.dirname(resolved);
  }
  return resolved;
}

/* ------------------------------------------------------------------ */
/* 只读快照：usage / llm 账本 / 经验分片 / 图节点                        */
/* ------------------------------------------------------------------ */

export function readUsageRows(dataDir) {
  const root = normalizeDataRoot(dataDir);
  const out = readJsonlWithRotation(path.join(root, 'usage.jsonl'));
  out.file = path.join(root, 'usage.jsonl');
  return out;
}

export function readLlmLedgerRows(dataDir) {
  const root = normalizeDataRoot(dataDir);
  const out = readJsonlWithRotation(path.join(root, 'llm-usage.jsonl'));
  out.file = path.join(root, 'llm-usage.jsonl');
  return out;
}

function walkJsonl(dir, depth, sink) {
  if (depth < 0) return;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { walkJsonl(full, depth - 1, sink); continue; }
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.jsonl')) continue;
    const parsed = parseJsonlTolerant(safeReadText(full));
    sink.files.push(full);
    sink.badLines += parsed.badLines;
    sink.rows.push(...parsed.rows);
  }
}

/**
 * 纯 fs 读取经验快照。不调用 store.readStore（它会自愈 rebuildManifest 写盘）。
 * 兼容：manifest.json + buckets/library 分片、library 扫描、旧 exp-lib.json。
 */
export function readExperienceSnapshot(dataDir) {
  const root = normalizeDataRoot(dataDir);
  const out = { exists: false, source: null, rows: [], files: [], badLines: 0, errors: [], duplicateIds: 0 };
  const manifestFile = path.join(root, 'manifest.json');
  let manifest = null;
  let manifestBroken = false;
  if (safeExists(manifestFile)) {
    out.exists = true;
    try {
      const parsed = JSON.parse(safeReadText(manifestFile));
      if (isObj(parsed)) manifest = parsed; else manifestBroken = true;
    } catch { manifestBroken = true; }
    if (manifestBroken) out.errors.push('manifest.json 不可解析，回退扫描分片目录');
  }
  const seenBuckets = new Set();
  const readBucket = (resolved, label) => {
    if (seenBuckets.has(resolved)) return;
    seenBuckets.add(resolved);
    const text = safeReadText(resolved);
    if (text === null) { out.errors.push('分片不可读或缺失：' + label); out.badLines += 1; return; }
    const parsed = parseJsonlTolerant(text);
    out.files.push(resolved);
    out.badLines += parsed.badLines;
    out.rows.push(...parsed.rows);
  };
  let usedManifest = false;
  if (manifest && Array.isArray(manifest.buckets) && manifest.buckets.length > 0) {
    for (const bucket of manifest.buckets) {
      if (!isObj(bucket) || typeof bucket.file !== 'string' || bucket.file.trim() === '') continue;
      const rawFile = bucket.file.trim();
      let rel;
      if (rawFile.includes('/') || rawFile.includes('\\') || path.isAbsolute(rawFile)) rel = rawFile;
      else {
        const typeId = String(bucket.typeId || 'ty_other').replace(/[^A-Za-z0-9_-]/g, '_');
        rel = path.join('library', typeId, rawFile);
      }
      const resolved = path.resolve(root, rel);
      if (resolved !== root && !resolved.startsWith(root + path.sep)) { out.errors.push('分片路径越界：' + rawFile); continue; }
      usedManifest = true;
      readBucket(resolved, rawFile);
    }
  }
  if (usedManifest) out.source = 'manifest';
  if (!usedManifest) {
    const sink = { files: [], rows: [], badLines: 0 };
    for (const dirName of ['buckets', 'cold', 'library']) {
      const dir = path.join(root, dirName);
      let stat = null;
      try { stat = fs.statSync(dir); } catch { /* 不存在 */ }
      if (!stat || !stat.isDirectory()) continue;
      const priorFiles = sink.files.length;
      const priorRows = sink.rows.length;
      const priorBad = sink.badLines;
      walkJsonl(dir, dirName === 'library' ? 2 : 0, sink);
      if (sink.files.length > priorFiles) {
        out.source = out.source || dirName;
        out.exists = true;
        out.files.push(...sink.files.slice(priorFiles));
        out.rows.push(...sink.rows.slice(priorRows));
        out.badLines += sink.badLines - priorBad;
      }
    }
    if (!out.source) {
      const legacyFile = path.join(root, 'exp-lib.json');
      if (safeExists(legacyFile)) {
        out.exists = true;
        out.source = 'legacy-exp-lib';
        try {
          const parsed = JSON.parse(safeReadText(legacyFile));
          const rows = isObj(parsed) && Array.isArray(parsed.experiences) ? parsed.experiences : (Array.isArray(parsed) ? parsed : null);
          if (rows === null) out.errors.push('exp-lib.json 缺少 experiences 数组');
          else out.rows.push(...rows.filter(isObj));
        } catch { out.errors.push('exp-lib.json 不可解析'); }
      }
    }
  }
  // 按 id 去重（后出现覆盖先出现）；无 id 行保留。
  const byId = new Map();
  const noId = [];
  for (const row of out.rows) {
    const id = row.id === undefined || row.id === null ? '' : String(row.id);
    if (id === '') { noId.push(row); continue; }
    if (byId.has(id)) out.duplicateIds += 1;
    byId.set(id, row);
  }
  out.rows = [...byId.values(), ...noId];
  if (!out.exists) out.source = 'absent';
  return out;
}

function readGamNodes(gamRoot) {
  const file = path.join(gamRoot, 'graph', 'nodes.jsonl');
  if (!safeExists(file)) return { exists: false, nodes: [], records: 0, badLines: 0, file };
  const parsed = parseJsonlTolerant(safeReadText(file));
  const byId = new Map();
  let puts = 0;
  for (const record of parsed.rows) {
    if (record.op !== 'put' || typeof record.nodeId !== 'string' || !isObj(record.node)) continue;
    puts += 1;
    byId.set(record.nodeId, {
      nodeId: record.nodeId,
      ts: record.ts || null,
      version: record.version ?? null,
      granularity: record.node.granularity || 'atomic',
      kind: record.node.kind || null,
      statement: record.node.statement || null,
      attributes: isObj(record.node.attributes) ? record.node.attributes : {},
    });
  }
  return { exists: true, nodes: [...byId.values()], records: puts, versions: parsed.rows.length, badLines: parsed.badLines, file };
}

export function readGraphSnapshot(dataDir) {
  const root = normalizeDataRoot(dataDir);
  return readGamNodes(path.join(root, 'gam'));
}

/* ------------------------------------------------------------------ */
/* usage 行分类与条目生命周期                                            */
/* ------------------------------------------------------------------ */

function hasSkipped(row) {
  const v = row.skipped;
  if (v === undefined || v === null || v === false || v === '') return false;
  if (typeof v === 'string') return v.trim().toLowerCase() !== 'none' && v.trim().toLowerCase() !== 'null';
  return Boolean(v);
}

/** 返回 'inject' | 'inject-skipped' | 'shadow' | 'shadow-skipped' | 'other'（'legacy-inject' 已并入 'inject'）。 */
export function classifyUsageRow(row) {
  if (!isObj(row)) return 'other';
  if (row.tool !== undefined && row.tool !== null && row.tool !== 'passive-recall') return 'other';
  const event = typeof row.event === 'string' ? row.event.trim().toLowerCase() : '';
  if (event === 'inject') return hasSkipped(row) ? 'inject-skipped' : 'inject';
  if (event === 'shadow') return 'shadow';
  if (event !== '') return 'other';
  // 旧行：无 event 字段，tool=passive-recall（或只有 ids/memoryIds）且 skipped 为空才算实际注入。
  const passive = row.tool === 'passive-recall' || Array.isArray(row.ids) || Array.isArray(row.memoryIds);
  if (!passive) return 'other';
  return hasSkipped(row) ? 'inject-skipped' : 'inject';
}

export function isEffectiveInjectRow(row) { return classifyUsageRow(row) === 'inject'; }

export function injectedIdsOf(row, options = {}) {
  const includeMemoryIds = options.includeMemoryIds !== false;
  const out = [];
  if (!isObj(row)) return out;
  const push = (list) => {
    if (!Array.isArray(list)) return;
    for (const value of list) {
      if (value === undefined || value === null) continue;
      const id = String(value);
      if (id !== '') out.push(id);
    }
  };
  push(row.ids);
  if (includeMemoryIds) push(row.memoryIds);
  return out;
}

function sessionOf(row) { return row && row.sessionId !== undefined && row.sessionId !== null && String(row.sessionId) !== '' ? String(row.sessionId) : 'unknown'; }

/** 条目的作废/过期状态：deleted > superseded > retired > expired；未作废返回 null。 */
export function lifecycleOfItem(item, nowMs = Date.now()) {
  if (!isObj(item)) return null;
  const lifecycle = isObj(item.lifecycle) ? item.lifecycle : {};
  const gov = isObj(item.governance) ? item.governance : (isObj(item.attributes) && isObj(item.attributes.governance) ? item.attributes.governance : null);
  const pick = (...vals) => vals.find((v) => v !== undefined && v !== null && v !== false && v !== '');
  if (pick(item.deleted_at, item.deletedAt, lifecycle.deleted_at, lifecycle.deletedAt)) return 'deleted';
  if (pick(item.superseded_by, item.supersededBy, lifecycle.superseded_by, lifecycle.supersededBy)) return 'superseded';
  if (pick(item.retired_at, item.retiredAt, lifecycle.retired_at, lifecycle.retiredAt)) return 'retired';
  const state = String(pick(lifecycle.state, lifecycle.status, item.status) || '').toLowerCase();
  if (state === 'retired') return 'retired';
  if (state === 'deleted') return 'deleted';
  if (state === 'superseded') return 'superseded';
  const now = finite(nowMs) ?? Date.now();
  for (const raw of [item.reviewAfter, item.review_after, lifecycle.reviewAfter, lifecycle.review_after]) {
    if (raw === undefined || raw === null || raw === '') continue;
    const ms = typeof raw === 'number' ? raw : Date.parse(String(raw));
    if (Number.isFinite(ms) && ms <= now) return 'expired';
  }
  for (const raw of [item.expiresAt, item.expires_at, item.expiredAt, item.validTo, lifecycle.expiresAt, lifecycle.expires_at]) {
    if (raw === undefined || raw === null || raw === '') continue;
    const ms = typeof raw === 'number' ? raw : Date.parse(String(raw));
    if (Number.isFinite(ms) && ms <= now) return 'expired';
  }
  if (gov) {
    if (gov.evidence && gov.evidence.reviewAfter === 'expired') return 'expired';
    const reason = String(gov.reason || '');
    if (reason === 'review-expired') return 'expired';
    if (reason.startsWith('lifecycle-')) {
      const tail = reason.slice('lifecycle-'.length);
      if (['deleted', 'superseded', 'retired'].includes(tail)) return tail;
    }
  }
  if (['expired', 'obsolete', 'deleted', 'superseded', 'retired'].includes(state)) return state === 'obsolete' ? 'expired' : state;
  return null;
}

/** 从经验行与图节点构建 id → {lifecycle, scope, workspaceKey} 检查条目表（纯查表，不写）。 */
export function buildItemIndex(experiences = [], graphNodes = [], nowMs = Date.now()) {
  const index = new Map();
  const add = (id, row) => {
    if (id === undefined || id === null || String(id) === '') return;
    const key = String(id);
    if (index.has(key)) return;
    const view = governanceViewOf(row);
    index.set(key, { id: key, lifecycle: lifecycleOfItem(row, nowMs), scope: view.scope, workspaceKey: view.workspaceKey || '', level: view.level });
  };
  for (const row of experiences || []) if (isObj(row)) add(row.id, row);
  for (const node of graphNodes || []) {
    if (!isObj(node)) continue;
    const attrs = isObj(node.attributes) ? node.attributes : {};
    const viewInput = { granularity: node.granularity || 'atomic', kind: node.kind || 'fact', statement: node.statement || '', attributes: attrs, ts: node.ts || null, validTo: node.validTo || null };
    if (attrs.experienceId !== undefined && attrs.experienceId !== null) add(attrs.experienceId, rowOrNodeAsItem(viewInput, index));
    add(node.nodeId, viewInput);
    if (attrs.memoryId !== undefined && attrs.memoryId !== null) add(attrs.memoryId, viewInput);
    if (attrs.id !== undefined && attrs.id !== null) add(attrs.id, viewInput);
  }
  return index;
}
function rowOrNodeAsItem(viewInput) { return viewInput; }

/* ------------------------------------------------------------------ */
/* 标签读取与归一化                                                     */
/* ------------------------------------------------------------------ */

/**
 * 支持：
 *  { version, k, obsoleteIds:[], itemVerdicts:{id:'relevant'|'irrelevant'|'obsolete'},
 *    labels:[{ id?, sessionId?, at?, turn?, workspaceKey?, relevantIds:[], obsoleteIds:[], note? }] }
 * 或直接传 labels 数组。标签是按事件的人工/半自动 gold，不是模型自评分。
 */
export function normalizeLabels(input) {
  if (input === null || input === undefined) return null;
  let raw = input;
  if (typeof raw === 'string') {
    const parsed = JSON.parse(raw);
    raw = parsed;
  }
  let entries = null;
  let globalObsolete = [];
  let itemVerdicts = {};
  let k = null;
  let meta = {};
  if (Array.isArray(raw)) entries = raw;
  else if (isObj(raw)) {
    entries = Array.isArray(raw.labels) ? raw.labels : (Array.isArray(raw.events) ? raw.events : null);
    globalObsolete = Array.isArray(raw.obsoleteIds) ? raw.obsoleteIds : [];
    itemVerdicts = isObj(raw.itemVerdicts) ? raw.itemVerdicts : {};
    k = finite(raw.k);
    meta = isObj(raw.meta) ? raw.meta : {};
  }
  if (entries === null) return null;
  const list = [];
  entries.forEach((entry, i) => {
    if (!isObj(entry)) return;
    list.push({
      labelId: entry.id !== undefined ? String(entry.id) : 'label-' + (i + 1),
      sessionId: entry.sessionId !== undefined && entry.sessionId !== null && String(entry.sessionId) !== '' ? String(entry.sessionId) : null,
      at: entry.at !== undefined && entry.at !== null && String(entry.at) !== '' ? String(entry.at) : null,
      turn: finite(entry.turn),
      workspaceKey: entry.workspaceKey !== undefined && entry.workspaceKey !== null && String(entry.workspaceKey) !== '' ? String(entry.workspaceKey) : null,
      relevantIds: Array.isArray(entry.relevantIds) ? entry.relevantIds.map(String) : [],
      obsoleteIds: Array.isArray(entry.obsoleteIds) ? entry.obsoleteIds.map(String) : [],
      note: entry.note !== undefined ? String(entry.note) : '',
    });
  });
  return {
    list,
    k,
    obsoleteIds: new Set(globalObsolete.map(String)),
    itemVerdicts: new Map(Object.entries(itemVerdicts).map(([key, value]) => [String(key), String(value)])),
    meta,
  };
}

export function readLabelsFile(file) {
  const text = safeReadText(file);
  if (text === null) throw new Error('无法读取反馈标注文件：' + file);
  const parsed = JSON.parse(text);
  return normalizeLabels(parsed);
}

/* ------------------------------------------------------------------ */
/* B 注入运营统计 + 带标签质量                                            */
/* ------------------------------------------------------------------ */

function labelMatchesRow(label, row) {
  if (label.sessionId !== null && label.sessionId !== sessionOf(row)) return false;
  if (label.at !== null && String(row.at ?? '') !== label.at) return false;
  if (label.turn !== null && finite(row.turn) !== label.turn) return false;
  return true;
}

/**
 * 运营统计不依赖标签：重复、空注入、生命周期泄漏、治理分布、shadow 泄漏警示。
 * （这里不算相关性 precision；相关性只在带标签评测集上算。）
 */
export function evaluateInjectionOperational(rows = [], options = {}) {
  const items = options.items instanceof Map ? options.items : new Map();
  const includeMemoryIds = options.includeMemoryIds !== false;
  const nowMs = finite(options.nowMs) ?? Date.now();
  const labels = options.labels || null;
  const counts = { inject: 0, injectSkipped: 0, shadow: 0, shadowSkipped: 0, other: 0 };
  const skippedReasons = {};
  let injectedItems = 0;
  let duplicateOccurrences = 0;
  let rowsWithDuplicates = 0;
  let emptyInjections = 0;
  let obsoleteLeakCount = 0;
  const obsoleteLeakIds = new Set();
  const duplicateExamples = [];
  const seen = new Map();
  const globalObsolete = labels ? labels.obsoleteIds : new Set();
  const shadow = { rows: 0, items: 0, duplicateOccurrences: 0, obsoleteLeakCount: 0, obsoleteLeakIds: [], warnings: [], skipped: 0 };
  let legacyShadowRows = 0;
  const gov = {
    rowsWithGovernance: 0,
    rowsWithoutGovernance: 0,
    experienceDistribution: emptyLevels(),
    memoryDistribution: emptyLevels(),
    eligibleReported: 0,
    wouldFilterReported: 0,
    scopeWouldFilterReported: 0,
    emptyIfEnforcedRows: 0,
    governanceRowsEvaluated: 0,
    rowsWithScope: 0,
  };
  const addDist = (target, raw) => {
    if (!isObj(raw)) return false;
    let any = false;
    for (const level of LEVELS) {
      const n = nonNeg(raw[level]);
      if (n !== null) { target[level] += n; any = true; }
    }
    return any;
  };

  for (const row of rows || []) {
    if (!isObj(row)) { counts.other += 1; continue; }
    const kind = classifyUsageRow(row);
    if (kind === 'inject-skipped') {
      counts.injectSkipped += 1;
      const reason = String(row.skipped);
      skippedReasons[reason] = (skippedReasons[reason] || 0) + 1;
      continue;
    }
    if (kind === 'other') { counts.other += 1; continue; }
    if (kind === 'shadow') {
      counts.shadow += 1;
      shadow.rows += 1;
      if (hasSkipped(row)) { shadow.skipped += 1; continue; }
      if (row.mode === undefined || (row.governance === undefined && row.event === undefined)) legacyShadowRows += 1;
      const ids = injectedIdsOf(row, { includeMemoryIds });
      shadow.items += ids.length;
      const shadowSeen = new Set();
      for (const id of ids) {
        if (shadowSeen.has(id)) shadow.duplicateOccurrences += 1;
        shadowSeen.add(id);
        const life = items.has(id) ? items.get(id).lifecycle : null;
        const verdict = labels ? labels.itemVerdicts.get(id) : null;
        if (life !== null || globalObsolete.has(id) || verdict === 'obsolete') {
          shadow.obsoleteLeakCount += 1;
          shadow.obsoleteLeakIds.push(id);
        }
      }
      // shadow 行的 token/成本成本仍计入 D.shadow；这里只累计警示数据。
      continue;
    }
    // kind === 'inject'（含旧式注入）
    counts.inject += 1;
    const ids = injectedIdsOf(row, { includeMemoryIds });
    injectedItems += ids.length;
    if (ids.length === 0) emptyInjections += 1;
    const session = sessionOf(row);
    const seenThisRow = new Set();
    let rowHasDup = false;
    for (const id of ids) {
      const key = session + '\u0000' + id;
      if (seen.has(key) || seenThisRow.has(id)) {
        duplicateOccurrences += 1;
        rowHasDup = true;
        if (duplicateExamples.length < 10) duplicateExamples.push({ sessionId: session, id, at: row.at || null });
      }
      seen.set(key, true);
      seenThisRow.add(id);
      const life = items.has(id) ? items.get(id).lifecycle : null;
      const verdict = labels ? labels.itemVerdicts.get(id) : null;
      if (life !== null || globalObsolete.has(id) || verdict === 'obsolete') {
        obsoleteLeakCount += 1;
        obsoleteLeakIds.add(id);
      }
    }
    if (rowHasDup) rowsWithDuplicates += 1;

    const g = isObj(row.governance) ? row.governance : null;
    if (g === null) { gov.rowsWithoutGovernance += 1; continue; }
    gov.rowsWithGovernance += 1;
    gov.governanceRowsEvaluated += 1;
    addDist(gov.experienceDistribution, g.experience);
    addDist(gov.memoryDistribution, g.memory);
    const eligible = nonNeg(g.eligible);
    if (eligible !== null) gov.eligibleReported += eligible;
    const wf = nonNeg(g.wouldFilter);
    if (wf !== null) gov.wouldFilterReported += wf;
    const scope = isObj(g.scope) ? g.scope : null;
    if (scope) {
      gov.rowsWithScope += 1;
      const swf = nonNeg(scope.wouldFilter);
      if (swf !== null) gov.scopeWouldFilterReported += swf;
    }
    if (g.emptyIfEnforced === true) gov.emptyIfEnforcedRows += 1;
  }

  const expTotal = LEVELS.reduce((sum, level) => sum + gov.experienceDistribution[level], 0);
  const memTotal = LEVELS.reduce((sum, level) => sum + gov.memoryDistribution[level], 0);
  const candidateCount = gov.experienceDistribution.candidate + gov.memoryDistribution.candidate;
  const wouldFilterEstimated = gov.rowsWithGovernance === 0 ? null : (gov.wouldFilterReported > 0 ? gov.wouldFilterReported : (candidateCount > 0 ? candidateCount : (gov.scopeWouldFilterReported > 0 ? gov.scopeWouldFilterReported : 0)));
  // 注：wouldFilter=0 且 candidateCount>0 时，候选可能在当前模式（off）下未被评估为 wouldFilter；此时回退候选数并标明来源。
  let wouldFilterSource = 'none';
  if (gov.rowsWithGovernance > 0) {
    wouldFilterSource = gov.wouldFilterReported > 0 ? 'usage-governance.wouldFilter' : (candidateCount > 0 ? 'candidate-count-fallback' : (gov.scopeWouldFilterReported > 0 ? 'usage-governance.scope.wouldFilter' : 'usage-governance.wouldFilter=0'));
  }
  if (shadow.obsoleteLeakCount > 0) {
    shadow.warnings.push('shadow-would-leak:' + [...new Set(shadow.obsoleteLeakIds)].join(','));
  }
  if (shadow.duplicateOccurrences > 0) shadow.warnings.push('shadow-duplicate-occurrences:' + shadow.duplicateOccurrences);
  return {
    counts,
    skipped: { total: counts.injectSkipped + shadow.skipped, reasons: skippedReasons },
    effectiveInjections: counts.inject,
    injectedItems,
    emptyInjections,
    emptyRate: ratio(emptyInjections, counts.inject),
    duplicateOccurrences,
    duplicateRate: ratio(duplicateOccurrences, injectedItems),
    rowsWithDuplicates,
    duplicateRowsRate: ratio(rowsWithDuplicates, counts.inject),
    duplicateExamples,
    obsoleteLeakCount,
    obsoleteLeakRate: ratio(obsoleteLeakCount, injectedItems),
    obsoleteLeakIds: [...obsoleteLeakIds],
    shadow,
    governance: {
      rowsWithGovernance: gov.rowsWithGovernance,
      rowsWithoutGovernance: gov.rowsWithoutGovernance,
      experienceEvaluated: expTotal,
      memoryEvaluated: memTotal,
      experience: { ...gov.experienceDistribution, shares: Object.fromEntries(LEVELS.map((l) => [l, ratio(gov.experienceDistribution[l], expTotal)])) },
      memory: { ...gov.memoryDistribution, shares: Object.fromEntries(LEVELS.map((l) => [l, ratio(gov.memoryDistribution[l], memTotal)])) },
      candidateCount,
      eligibleReported: gov.eligibleReported,
      wouldFilterReported: gov.wouldFilterReported,
      wouldFilterEstimated,
      wouldFilterSource,
      emptyIfEnforcedRows: gov.emptyIfEnforcedRows,
    },
  };
}

/**
 * B：仅对带标签的有效注入事件计算相关性。无标签返回 status:'n/a', reason:'no-labels'。
 * precision@k = 前 k 个已注入条目中 gold 相关数 / 前 k 个已注入条目数（按事件汇总 micro，另给 macro）。
 * precision = 全部已标注注入条目中 gold 相关数 / 已标注注入条目数。
 */
export function evaluateInjectionQuality(rows = [], labelsInput = null, options = {}) {
  const labels = labelsInput === null || labelsInput === undefined ? null : (labelsInput.list ? labelsInput : normalizeLabels(labelsInput));
  const kRaw = finite(options.k ?? (labels && labels.k) ?? DEFAULT_K);
  const k = kRaw !== null && kRaw >= 1 ? Math.trunc(kRaw) : DEFAULT_K;
  const items = options.items instanceof Map ? options.items : new Map();
  const includeMemoryIds = options.includeMemoryIds !== false;
  const nowMs = finite(options.nowMs) ?? Date.now();
  const operational = evaluateInjectionOperational(rows, { items, includeMemoryIds, nowMs, labels });

  const result = {
    status: 'n/a',
    reason: null,
    k,
    labelsProvided: labels !== null,
    labelCount: labels ? labels.list.length : 0,
    metrics: null,
    operational,
  };
  if (labels === null) { result.reason = 'no-labels'; return result; }
  if (operational.effectiveInjections === 0) { result.reason = 'no-effective-injections'; return result; }

  let labeledInjections = 0;
  let unlabeledInjections = 0;
  let labeledItems = 0;
  let labeledTopKItems = 0;
  let relevantItems = 0;
  let relevantTopK = 0;
  let obsoleteLeakCount = 0;
  let crossScopeLeakCount = 0;
  const crossScopeLeakIds = [];
  const perEventPrecisions = [];
  const matchedLabels = new Set();
  const labelsUsed = new Set();
  const obsoleteSet = new Set(labels.obsoleteIds);

  for (const row of rows || []) {
    if (classifyUsageRow(row) !== 'inject') continue;
    let matched = null;
    for (const label of labels.list) {
      if (!labelMatchesRow(label, row)) continue;
      if (label.at !== null || label.turn !== null) {
        // 事件级标签只用于一条注入行，避免重复计分。
        if (labelsUsed.has(label.labelId)) continue;
      }
      matched = label;
      break;
    }
    if (matched === null) { unlabeledInjections += 1; continue; }
    labelsUsed.add(matched.labelId);
    matchedLabels.add(matched.labelId);
    labeledInjections += 1;
    const gold = new Set(matched.relevantIds);
    const localObsolete = new Set([...obsoleteSet, ...matched.obsoleteIds]);
    const ids = injectedIdsOf(row, { includeMemoryIds });
    let eventTopK = 0;
    let eventRelevantTopK = 0;
    const idCount = ids.length;
    for (let i = 0; i < idCount; i += 1) {
      const id = ids[i];
      const item = items.get(id) || null;
      const verdict = labels.itemVerdicts.get(id) || null;
      const obsolete = (item && item.lifecycle !== null) || localObsolete.has(id) || verdict === 'obsolete';
      let relevant;
      if (verdict === 'relevant') relevant = true;
      else if (verdict === 'irrelevant') relevant = false;
      else relevant = gold.has(id);
      labeledItems += 1;
      if (obsolete) { obsoleteLeakCount += 1; relevant = false; }
      if (relevant) relevantItems += 1;
      if (i < k) {
        labeledTopKItems += 1;
        eventTopK += 1;
        if (relevant) { relevantTopK += 1; eventRelevantTopK += 1; }
      }
      if (matched.workspaceKey && item && item.scope === 'workspace' && item.workspaceKey && item.workspaceKey !== matched.workspaceKey) {
        crossScopeLeakCount += 1;
        if (crossScopeLeakIds.length < 20) crossScopeLeakIds.push(id);
      }
    }
    if (eventTopK > 0) perEventPrecisions.push(eventRelevantTopK / eventTopK);
  }

  if (labeledInjections === 0) {
    result.reason = 'no-labeled-injections';
    result.metrics = null;
    result.unlabeledInjections = unlabeledInjections;
    result.unmatchedLabels = labels.list.length;
    return result;
  }
  if (labeledItems === 0) {
    result.reason = 'no-injected-items';
    result.metrics = null;
    result.unlabeledInjections = unlabeledInjections;
    result.labeledInjections = labeledInjections;
    return result;
  }
  const precision = ratio(relevantItems, labeledItems);
  const precisionAtK = ratio(relevantTopK, labeledTopKItems);
  const macro = perEventPrecisions.length > 0 ? round(perEventPrecisions.reduce((a, b) => a + b, 0) / perEventPrecisions.length) : null;
  const matchedSpecs = labels.list.filter((l) => matchedLabels.has(l.labelId));
  result.status = 'ok';
  result.reason = null;
  result.labeledInjections = labeledInjections;
  result.unlabeledInjections = unlabeledInjections;
  result.unmatchedLabels = labels.list.filter((l) => !matchedLabels.has(l.labelId)).length;
  result.metrics = {
    precisionAtK,
    precisionAtKMacro: macro,
    precision,
    misInjectionRate: precision === null ? null : round(1 - precision),
    labeledInjections,
    unlabeledInjections,
    matchedLabels: matchedLabels.size,
    unmatchedLabels: result.unmatchedLabels,
    labeledItems,
    labeledTopKItems,
    relevantItems,
    relevantTopK,
    obsoleteLeakCount,
    obsoleteLeakRate: ratio(obsoleteLeakCount, labeledItems),
    crossScopeLeakCount,
    crossScopeLeakIds,
    labeledWorkspaces: matchedSpecs.filter((l) => l.workspaceKey !== null).length,
    duplicateOccurrences: operational.duplicateOccurrences,
    duplicateRate: operational.duplicateRate,
    emptyRate: operational.emptyRate,
  };
  return result;
}

/* ------------------------------------------------------------------ */
/* C 可信供给                                                          */
/* ------------------------------------------------------------------ */

function rawGovOfRecord(rec) {
  if (isObj(rec.governance)) return rec.governance;
  if (isObj(rec.attributes) && isObj(rec.attributes.governance)) return rec.attributes.governance;
  return null;
}

function summarizeSupplySet(records, options = {}) {
  const nowMs = finite(options.nowMs) ?? Date.now();
  const levels = emptyLevels();
  const byReason = {};
  const byScope = { workspace: 0, global: 0, session: 0, unknown: 0 };
  let total = 0;
  let withGovernance = 0;
  let explicitLegacyLevel = 0;
  let missingGovernance = 0;
  const promotable = { total: 0, feedbackQualified: 0, evidenceIncomplete: 0, blockedByLifecycle: 0, missingFields: {}, candidatesByReason: {} };
  for (const rec of records || []) {
    if (!isObj(rec)) continue;
    total += 1;
    const rawGov = rawGovOfRecord(rec);
    const isNode = options.node === true;
    const viewInput = isNode
      ? { granularity: rec.granularity || 'atomic', kind: rec.kind || 'fact', statement: rec.statement || '', attributes: isObj(rec.attributes) ? rec.attributes : {}, ts: rec.ts || null }
      : rec;
    const view = governanceViewOf(viewInput, { now: nowMs });
    if (rawGov === null) {
      levels.legacy += 1;
      missingGovernance += 1;
      byScope.unknown += 1;
      byReason['legacy-unverified'] = (byReason['legacy-unverified'] || 0) + 1;
      continue;
    }
    withGovernance += 1;
    const level = LEVELS.includes(view.level) ? view.level : 'candidate';
    levels[level] += 1;
    if (view.legacy) explicitLegacyLevel += 1;
    byReason[view.reason || 'unknown'] = (byReason[view.reason || 'unknown'] || 0) + 1;
    const scope = ['workspace', 'global', 'session'].includes(view.scope) ? view.scope : 'unknown';
    byScope[scope] += 1;
    if (level !== 'candidate') continue;
    const reason = view.reason || 'unknown';
    promotable.candidatesByReason[reason] = (promotable.candidatesByReason[reason] || 0) + 1;
    for (const field of Array.isArray(view.missing) ? view.missing : []) {
      promotable.missingFields[field] = (promotable.missingFields[field] || 0) + 1;
    }
    const blocked = reason.startsWith('lifecycle-') || reason === 'review-expired' || reason === 'negative-feedback';
    if (blocked) { promotable.blockedByLifecycle += 1; continue; }
    const rawFb = (rawGov && isObj(rawGov.evidence) && isObj(rawGov.evidence.feedback)) ? rawGov.evidence.feedback : (isObj(rec.feedback) ? rec.feedback : null);
    const helped = nonNeg(rawFb && rawFb.helped) ?? 0;
    const hurt = nonNeg(rawFb && rawFb.hurt) ?? 0;
    const denom = helped + hurt;
    const feedbackQualified = helped >= 3 && denom > 0 && helped / denom >= 0.8;
    const evidenceIncomplete = reason === 'evidence-incomplete';
    if (feedbackQualified) promotable.feedbackQualified += 1;
    if (evidenceIncomplete) promotable.evidenceIncomplete += 1;
    if (feedbackQualified || evidenceIncomplete) promotable.total += 1;
  }
  const share = (n) => ratio(n, total);
  return {
    total,
    withGovernance,
    missingGovernance,
    explicitLegacyLevel,
    levels,
    trustedShare: share(levels.trusted),
    candidateShare: share(levels.candidate),
    contextShare: share(levels.context),
    legacyShare: share(levels.legacy),
    byReason,
    byScope,
    candidate: { total: levels.candidate, promotable },
  };
}

export function evaluateSupply(input = {}, options = {}) {
  const experiences = Array.isArray(input.experiences) ? input.experiences : [];
  const graphNodes = Array.isArray(input.graphNodes) ? input.graphNodes : [];
  const nowMs = finite(options.nowMs) ?? Date.now();
  const experienceNodes = graphNodes.filter((n) => isObj(n) && isObj(n.attributes) && n.attributes.experienceId !== undefined && n.attributes.experienceId !== null);
  const memoryNodes = graphNodes.filter((n) => !(isObj(n) && isObj(n.attributes) && n.attributes.experienceId !== undefined && n.attributes.experienceId !== null));
  const exp = summarizeSupplySet(experiences, { nowMs });
  const mem = summarizeSupplySet(memoryNodes, { nowMs, node: true });
  const proj = summarizeSupplySet(experienceNodes, { nowMs, node: true });
  const overallLevels = emptyLevels();
  for (const level of LEVELS) overallLevels[level] = exp.levels[level] + mem.levels[level];
  const overallTotal = exp.total + mem.total;
  return {
    status: 'ok',
    overall: {
      total: overallTotal,
      levels: overallLevels,
      trustedShare: ratio(overallLevels.trusted, overallTotal),
      candidateShare: ratio(overallLevels.candidate, overallTotal),
      contextShare: ratio(overallLevels.context, overallTotal),
      legacyShare: ratio(overallLevels.legacy, overallTotal),
      note: '经验行 + 非经验图节点（原子/主题）；图里的经验节点是经验行的治理投影，单列在 experienceNodeProjections，不重复计入。',
    },
    experiences: exp,
    memoryNodes: mem,
    experienceNodeProjections: proj,
    promotion: {
      observedPromotionRate: null,
      observedPromotionReason: 'no-history-in-snapshot',
      potentialCandidates: exp.candidate.promotable.total + mem.candidate.promotable.total,
      potentialShareOfCandidates: ratio(exp.candidate.promotable.total + mem.candidate.promotable.total, exp.candidate.total + mem.candidate.total),
      note: '按纯规则估计的潜在可提升候选（feedback-qualified: helped>=3 且 helped/(helped+hurt)>=0.8；evidence-incomplete: 缺证据可补）；真实候选→可信提升率需要时间序列/历史版本，快照无法观测，返回 n/a。',
    },
  };
}

/* ------------------------------------------------------------------ */
/* D 成本汇总                                                          */
/* ------------------------------------------------------------------ */

function summarizeUsageBucket(rows) {
  let rowsWithChars = 0;
  let charsTotal = 0;
  let estimatedRows = 0;
  let estimatedTotal = 0;
  const methods = {};
  let costRows = 0;
  let estimatedCostRows = 0;
  let costTotal = 0;
  const currencies = new Set();
  let invalidChars = 0;
  for (const row of rows || []) {
    if (!isObj(row)) continue;
    const chars = nonNeg(row.chars);
    if (chars !== null) { rowsWithChars += 1; charsTotal += chars; } else invalidChars += 1;
    const tokens = nonNeg(row.estimatedTokens);
    if (tokens !== null) {
      estimatedRows += 1;
      estimatedTotal += tokens;
      const method = typeof row.tokenEstimateMethod === 'string' && row.tokenEstimateMethod ? row.tokenEstimateMethod : 'unknown';
      methods[method] = (methods[method] || 0) + 1;
    }
    const ce = isObj(row.costEstimate) ? row.costEstimate : null;
    const totalUSD = ce ? nonNeg(ce.totalUSD) : null;
    if (ce && totalUSD !== null) {
      costRows += 1;
      costTotal += totalUSD;
      if (ce.estimated === true) estimatedCostRows += 1;
      if (typeof ce.currency === 'string' && ce.currency) currencies.add(ce.currency);
    }
  }
  const count = (rows || []).length;
  return {
    rows: count,
    charsRows: rowsWithChars,
    charsTotal: rowsWithChars > 0 ? round(charsTotal, 4) : null,
    charsAvg: avg(charsTotal, rowsWithChars),
    estimatedTokensStatus: estimatedRows > 0 ? 'ok' : 'n/a',
    estimatedTokensReason: estimatedRows > 0 ? null : 'no-estimated-tokens',
    estimatedTokensTotal: estimatedRows > 0 ? estimatedTotal : null,
    estimatedTokensAvg: avg(estimatedTotal, estimatedRows),
    estimatedTokensRows: estimatedRows,
    missingEstimatedTokensRows: count - estimatedRows,
    tokenEstimateMethods: methods,
    costStatus: costRows > 0 ? 'ok' : 'n/a',
    costReason: costRows > 0 ? null : 'no-cost-estimate',
    costEstimateTotalUSD: costRows > 0 ? round(costTotal, 8) : null,
    costEstimateRows: costRows,
    costEstimatedRows: estimatedCostRows,
    missingRateRows: count - costRows,
    currencies: [...currencies],
  };
}

function llmGroupSkeleton() {
  return { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, unknownTokenCalls: 0, durationMsTotal: 0, durationRows: 0, degradedCalls: 0, budgetHitCalls: 0 };
}

function llmAdd(group, row) {
  group.calls += 1;
  const input = nonNeg(row.inputTokens);
  const output = nonNeg(row.outputTokens);
  const total = nonNeg(row.totalTokens);
  if (input !== null) group.inputTokens += input;
  if (output !== null) group.outputTokens += output;
  if (total !== null) group.totalTokens += total;
  if (total === null) group.unknownTokenCalls += 1;
  const duration = nonNeg(row.durationMs);
  if (duration !== null) { group.durationMsTotal += duration; group.durationRows += 1; }
  if (row.degraded === true) group.degradedCalls += 1;
  if (row.budgetHit === true) group.budgetHitCalls += 1;
}

function llmFinish(group) {
  return {
    calls: group.calls,
    inputTokens: group.inputTokens,
    outputTokens: group.outputTokens,
    totalTokens: group.totalTokens,
    unknownTokenCalls: group.unknownTokenCalls,
    durationMsTotal: round(group.durationMsTotal, 3),
    durationMsAvg: avg(group.durationMsTotal, group.durationRows),
    durationRows: group.durationRows,
    degradedCalls: group.degradedCalls,
    degradedRate: ratio(group.degradedCalls, group.calls),
    budgetHitCalls: group.budgetHitCalls,
    budgetHitRate: ratio(group.budgetHitCalls, group.calls),
  };
}

/** LLM 账本：rows 为 null/undefined 表示文件不存在 → n/a；空数组合法表示文件存在但 0 条调用。 */
export function summarizeLlmLedger(rows, options = {}) {
  if (rows === null || rows === undefined) {
    return { status: 'n/a', reason: options.exists === false ? 'no-llm-ledger' : 'no-llm-ledger', calls: null, inputTokens: null, outputTokens: null, totalTokens: null, unknownTokenCalls: null, durationMsTotal: null, durationMsAvg: null, degradedCalls: null, degradedRate: null, budgetHitCalls: null, budgetHitRate: null, byUsage: {}, byProvider: {}, byModel: {}, byProviderModel: {} };
  }
  const total = llmGroupSkeleton();
  const groups = { byUsage: new Map(), byProvider: new Map(), byModel: new Map(), byProviderModel: new Map() };
  const keyOf = (v, fallback) => (v === undefined || v === null || String(v).trim() === '' ? fallback : String(v));
  for (const row of rows) {
    if (!isObj(row)) continue;
    llmAdd(total, row);
    const usage = keyOf(row.usage ?? row.purpose, 'unknown');
    const provider = keyOf(row.provider, 'unknown');
    const model = keyOf(row.model, 'unknown');
    const pm = provider + '/' + model;
    if (!groups.byUsage.has(usage)) groups.byUsage.set(usage, llmGroupSkeleton());
    llmAdd(groups.byUsage.get(usage), row);
    if (!groups.byProvider.has(provider)) groups.byProvider.set(provider, llmGroupSkeleton());
    llmAdd(groups.byProvider.get(provider), row);
    if (!groups.byModel.has(model)) groups.byModel.set(model, llmGroupSkeleton());
    llmAdd(groups.byModel.get(model), row);
    if (!groups.byProviderModel.has(pm)) groups.byProviderModel.set(pm, llmGroupSkeleton());
    llmAdd(groups.byProviderModel.get(pm), row);
  }
  const finished = llmFinish(total);
  const finishGroups = (map) => Object.fromEntries([...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, g]) => [key, llmFinish(g)]));
  return {
    status: 'ok',
    reason: null,
    ...finished,
    byUsage: finishGroups(groups.byUsage),
    byProvider: finishGroups(groups.byProvider),
    byModel: finishGroups(groups.byModel),
    byProviderModel: finishGroups(groups.byProviderModel),
  };
}

export function summarizeUsageCosts(rows = [], options = {}) {
  const shadowRows = (rows || []).filter((r) => isObj(r) && classifyUsageRow(r).startsWith('shadow'));
  const injectRows = (rows || []).filter((r) => classifyUsageRow(r) === 'inject');
  const skippedReasons = {};
  let skippedTotal = 0;
  for (const r of rows || []) {
    if (!isObj(r)) continue;
    const kind = classifyUsageRow(r);
    if (kind === 'inject-skipped' || kind === 'shadow-skipped') {
      skippedTotal += 1;
      const reason = String(r.skipped);
      skippedReasons[reason] = (skippedReasons[reason] || 0) + 1;
    }
  }
  const llm = summariseLedgerOption(options);
  return {
    status: (rows || []).length > 0 ? 'ok' : 'empty',
    usage: {
      totalRows: (rows || []).length,
      inject: summarizeUsageBucket(injectRows),
      shadow: summarizeUsageBucket(shadowRows),
      all: summarizeUsageBucket(rows || []),
      skipped: { total: skippedTotal, reasons: skippedReasons },
    },
    tokenNote: 'characters 与 estimatedTokens 分账：estimatedTokens 只取 usage 行里已有的估算字段，不由 chars 换算，也不宣称精确 token；旧行缺失 estimatedTokens 计为 missingEstimatedTokensRows。',
    llm,
  };
}
function summariseLedgerOption(options) {
  if (options.llmRows === undefined) return summarizeLlmLedger(null, { exists: false });
  return summarizeLlmLedger(options.llmRows, { exists: options.llmExists !== false });
}

/* ------------------------------------------------------------------ */
/* A 记录完整性（复用 gam-health 只读 buildHealthReport）                 */
/* ------------------------------------------------------------------ */

export async function evaluateRecordIntegrity(dataDir, options = {}) {
  const root = normalizeDataRoot(dataDir);
  const nowMs = finite(options.nowMs) ?? Date.now();
  const maxLag = nonNeg(options.maxGraphLagHours) ?? DEFAULT_MAX_GRAPH_LAG_HOURS;
  const unavailable = (reason, extra = {}) => ({
    status: 'unavailable',
    integrity: 'unavailable',
    reason,
    failReasons: [],
    warnReasons: [reason],
    captureCompleteness: { status: 'n/a', reason: 'requires-session-source-probe-not-part-of-offline-eval' },
    ...extra,
  });
  let h = null;
  try {
    h = await buildHealthReport({ dataDir: root, now: nowMs, probeSessions: false });
  } catch (error) {
    return unavailable('health-report-error', { message: String((error && error.message) || error) });
  }
  if (!h || h.exists !== true) {
    return unavailable('no-gam-directory', { gamRoot: h && h.gamRoot ? h.gamRoot : path.join(root, 'gam') });
  }
  const latestPageMs = finite(h.pages && h.pages.latestCreatedAt);
  const latestGraphMs = finite(h.graph && h.graph.nodes && h.graph.nodes.latestTs);
  const lagHours = latestPageMs !== null && latestGraphMs !== null ? Math.max(0, (latestPageMs - latestGraphMs) / 3600000) : null;
  const corruptPages = finite(h.pages && h.pages.corruptPages) ?? 0;
  const buffers = {
    totalEntries: finite(h.buffers && h.buffers.totalEntries) ?? 0,
    totalBytes: finite(h.buffers && h.buffers.totalBytes) ?? 0,
    totalTokens: finite(h.buffers && h.buffers.totalTokens) ?? 0,
    corruptFiles: finite(h.buffers && h.buffers.corruptFiles) ?? 0,
  };
  const counts = {
    complete: finite(h.queue && h.queue.counts && h.queue.counts.complete) ?? 0,
    pending: finite(h.queue && h.queue.counts && h.queue.counts.pending) ?? 0,
    retry: finite(h.queue && h.queue.counts && h.queue.counts.retry) ?? 0,
    quarantine: finite(h.queue && h.queue.counts && h.queue.counts.quarantine) ?? 0,
  };
  const activeBacklog = finite(h.queue && h.queue.activeBacklog) ?? 0;
  const oldest = h.queue && h.queue.oldestActiveJob ? h.queue.oldestActiveJob : null;
  const oldestAgeMs = oldest ? (finite(oldest.ageMs) ?? (finite(oldest.createdAt) !== null ? Math.max(0, nowMs - finite(oldest.createdAt)) : null)) : null;
  const queueBadLines = finite(h.queue && h.queue.queueFile && h.queue.queueFile.badLines) ?? 0;
  const queueTailCorrupt = Boolean(h.queue && h.queue.queueFile && h.queue.queueFile.tailCorrupt);
  const chainVerify = h.graph && h.graph.chainVerify ? h.graph.chainVerify : null;
  const chainOk = chainVerify !== null && chainVerify.ok === true;
  const graphNodeBad = finite(h.graph && h.graph.nodes && h.graph.nodes.badLines) ?? 0;
  const graphPointerBad = finite(h.graph && h.graph.pointers && h.graph.pointers.badLines) ?? 0;

  const failReasons = [];
  if (corruptPages > 0) failReasons.push('corrupt-pages:' + corruptPages);
  if (buffers.corruptFiles > 0) failReasons.push('corrupt-buffer-files:' + buffers.corruptFiles);
  if (!chainOk) failReasons.push('graph-chain-invalid');
  if (graphNodeBad > 0 || graphPointerBad > 0) failReasons.push('graph-bad-lines:' + (graphNodeBad + graphPointerBad));
  if (queueBadLines > 0 || queueTailCorrupt) failReasons.push('queue-bad-lines:' + queueBadLines);
  const warnReasons = [];
  if (activeBacklog > 0) warnReasons.push('active-backlog:' + activeBacklog);
  if (counts.quarantine > 0) warnReasons.push('quarantined-jobs:' + counts.quarantine);
  if (lagHours !== null && lagHours > maxLag) warnReasons.push('graph-lag-hours:' + round(lagHours, 2) + '>' + maxLag);
  if (buffers.totalEntries > 0) warnReasons.push('buffers-pending:' + buffers.totalEntries);
  const integrity = failReasons.length > 0 ? 'fail' : (warnReasons.length > 0 ? 'warn' : 'ok');
  return {
    status: 'ok',
    integrity,
    reason: integrity === 'ok' ? null : (failReasons[0] || warnReasons[0]),
    failReasons,
    warnReasons,
    gamRoot: h.gamRoot || path.join(root, 'gam'),
    pages: {
      totalPages: finite(h.pages && h.pages.totalPages) ?? 0,
      corruptPages,
      latestCreatedAt: latestPageMs,
      latestCreatedAtIso: (h.pages && h.pages.latestCreatedAtIso) || null,
    },
    buffers,
    queue: {
      counts,
      pending: counts.pending,
      retry: counts.retry,
      quarantine: counts.quarantine,
      complete: counts.complete,
      activeBacklog,
      totalJobs: finite(h.queue && h.queue.totalJobs) ?? 0,
      oldestActiveAgeMs: oldestAgeMs,
      oldestActiveAgeHours: oldestAgeMs === null ? null : round(oldAgeHours(oldestAgeMs), 3),
      queueFile: { badLines: queueBadLines, tailCorrupt: queueTailCorrupt },
    },
    graph: {
      nodes: finite(h.graph && h.graph.nodes && h.graph.nodes.records) ?? 0,
      uniqueNodes: finite(h.graph && h.graph.nodes && h.graph.nodes.unique) ?? 0,
      latestWriteAt: latestGraphMs,
      latestWriteAtIso: (h.graph && h.graph.nodes && h.graph.nodes.latestTsIso) || null,
      chainOk,
      chainErrors: chainVerify ? (finite(chainVerify.errors) ?? null) : null,
      nodesBadLines: graphNodeBad,
      pointersBadLines: graphPointerBad,
      lagSecondsBehindLatestPage: lagHours === null ? null : round(lagHours * 3600, 3),
      lagHoursBehindLatestPage: lagHours === null ? null : round(lagHours, 4),
      lagMaxHours: maxLag,
    },
    checks: {
      gamExists: true,
      pagesClean: corruptPages === 0,
      buffersClean: buffers.corruptFiles === 0,
      queueClean: queueBadLines === 0 && !queueTailCorrupt,
      chainOk,
      noBacklog: activeBacklog === 0,
      noQuarantine: counts.quarantine === 0,
      graphLagWithinThreshold: lagHours === null ? null : lagHours <= maxLag,
    },
    captureCompleteness: { status: 'n/a', reason: 'requires-session-source-probe-not-part-of-offline-eval' },
    alerts: Array.isArray(h.alerts) ? h.alerts : [],
  };
}
function oldAgeHours(ms) { return ms / 3600000; }

/* ------------------------------------------------------------------ */
/* E 默认切换准入门（纯建议）                                            */
/* ------------------------------------------------------------------ */

function normalizeGateConfig(options = {}) {
  const minLabeledItems = finite(options.minLabeledItems);
  const maxDuplicateRate = finite(options.maxDuplicateRate);
  const maxGraphLagHours = finite(options.maxGraphLagHours);
  return {
    minLabeledItems: minLabeledItems !== null && minLabeledItems >= 1 ? Math.trunc(minLabeledItems) : DEFAULT_MIN_LABELED_ITEMS,
    maxDuplicateRate: maxDuplicateRate !== null && maxDuplicateRate >= 0 ? maxDuplicateRate : DEFAULT_MAX_DUPLICATE_RATE,
    maxLeakCount: nonNeg(options.maxLeakCount) ?? 0,
    maxGraphLagHours: maxGraphLagHours !== null && maxGraphLagHours >= 0 ? maxGraphLagHours : DEFAULT_MAX_GRAPH_LAG_HOURS,
  };
}

export function evaluateSwitchGate(report, options = {}) {
  const config = normalizeGateConfig(options);
  const A = isObj(report && report.A) ? report.A : {};
  const B = isObj(report && report.B) ? report.B : {};
  const C = isObj(report && report.C) ? report.C : {};
  const op = isObj(B.operational) ? B.operational : null;
  const metrics = isObj(B.metrics) ? B.metrics : null;
  const integrity = typeof A.integrity === 'string' ? A.integrity : 'unavailable';
  const effectiveInjections = op ? (finite(op.effectiveInjections) ?? 0) : 0;
  const shadowInjections = op && isObj(op.shadow) ? (finite(op.shadow.rows) ?? 0) : 0;
  const labeledItems = metrics ? (finite(metrics.labeledItems) ?? 0) : 0;
  const labeledInjections = metrics ? (finite(metrics.labeledInjections) ?? 0) : 0;
  const duplicateRate = op ? finite(op.duplicateRate) : null;
  const leakCount = op ? (finite(op.obsoleteLeakCount) ?? 0) : 0;
  const shadowLeak = op && isObj(op.shadow) ? (finite(op.shadow.obsoleteLeakCount) ?? 0) : 0;
  const crossScopeLeakCount = metrics ? (finite(metrics.crossScopeLeakCount) ?? 0) : 0;
  const labelsOk = B.status === 'ok' && metrics !== null;
  const sampleSufficient = labelsOk && labeledItems >= config.minLabeledItems;
  const governance = op && isObj(op.governance) ? op.governance : null;

  const shadowWarnings = [];
  if (shadowLeak > 0) shadowWarnings.push('shadow-obsolete-leak:' + shadowLeak + '（仅警示，不计入实注泄漏硬门）');
  if (op && isObj(op.shadow) && Array.isArray(op.shadow.warnings)) for (const w of op.shadow.warnings) if (!shadowWarnings.includes(w)) shadowWarnings.push(w.substring ? w.substring(0, 200) : String(w));

  const integrityBlockers = [];
  if (integrity !== 'ok') {
    const reasons = [];
    for (const r of (Array.isArray(A.failReasons) ? A.failReasons : [])) reasons.push(r);
    for (const r of (Array.isArray(A.warnReasons) ? A.warnReasons : [])) reasons.push(r);
    if (reasons.length === 0 && A.reason) reasons.push(String(A.reason));
    integrityBlockers.push('record-integrity-' + integrity + (reasons.length > 0 ? ':' + reasons.join(',') : ''));
  }
  const dataBlockers = [...integrityBlockers];
  if (effectiveInjections === 0) dataBlockers.push('no-effective-injections');
  if (labelsOk) {
    if ((op && (finite(op.injectedItems) ?? 0) === 0) && effectiveInjections > 0) dataBlockers.push('no-injected-items');
    if (leakCount > config.maxLeakCount) dataBlockers.push('obsolete-leak:' + leakCount + '>' + config.maxLeakCount);
    if (duplicateRate !== null && duplicateRate > config.maxDuplicateRate) dataBlockers.push('duplicate-rate:' + duplicateRate + '>' + config.maxDuplicateRate);
  }

  // 证据不足类（不是数据质量硬阻断；有健康记录+有注入时给 shadow 建议继续采样）
  const evidenceBlockers = [];
  if (!labelsOk) {
    if (B.status === 'n/a' && B.reason === 'no-labels') evidenceBlockers.push('no-labels');
    else evidenceBlockers.push('labels-unavailable:' + String(B.reason || 'unknown'));
  } else if (!sampleSufficient) {
    evidenceBlockers.push('insufficient-labeled-items:' + labeledItems + '<' + config.minLabeledItems);
  }

  let evidenceLevel;
  if (!sampleSufficient) evidenceLevel = 'insufficient';
  else if (integrity !== 'ok' || leakCount > config.maxLeakCount || (duplicateRate !== null && duplicateRate > config.maxDuplicateRate) || crossScopeLeakCount > 0 || (op && (finite(op.injectedItems) ?? 0) === 0)) evidenceLevel = 'pilot';
  else evidenceLevel = 'sufficient';

  const precisionAtK = metrics ? (metrics.precisionAtK ?? null) : null;
  const precision = metrics ? (metrics.precision ?? null) : null;
  const misInjectionRate = metrics ? (metrics.misInjectionRate ?? null) : null;
  const wouldFilterEstimated = governance ? (governance.wouldFilterEstimated ?? null) : null;
  const emptyRate = op ? (op.emptyRate ?? null) : null;
  const supplyOverall = C && isObj(C.overall) ? C.overall : null;
  const baseEvidence = {
    integrity,
    effectiveInjections,
    shadowInjections,
    labeledItems,
    labeledInjections,
    minLabeledItems: config.minLabeledItems,
    precisionAtK,
    precision,
    misInjectionRate,
    duplicateRate,
    maxDuplicateRate: config.maxDuplicateRate,
    obsoleteLeakCount: leakCount,
    maxLeakCount: config.maxLeakCount,
    crossScopeLeakCount,
    shadowObsoleteLeakCount: shadowLeak,
    emptyRate,
    candidateShare: governance && governance.experience ? (governance.experience.shares ? governance.experience.shares.candidate : null) : null,
    trustedShare: governance && governance.experience ? (governance.experience.shares ? governance.experience.shares.trusted : null) : null,
    legacyShare: governance && governance.experience ? (governance.experience.shares ? governance.experience.shares.legacy : null) : null,
    wouldFilterEstimated,
    governanceRowsWithGovernance: governance ? governance.rowsWithGovernance : null,
    supplyTotal: supplyOverall ? supplyOverall.total : null,
    supplyLevels: supplyOverall ? supplyOverall.levels : null,
    labelsProvided: B.labelsProvided === true,
  };
  const flagNames = Array.isArray(options.flags) && options.flags.length > 0 ? options.flags.map(String) : [...GATE_FLAGS];
  const flags = {};
  for (const name of flagNames) {
    const blockers = [...dataBlockers, ...evidenceBlockers];
    let evidence;
    if (name === 'scopeIsolation') {
      if (crossScopeLeakCount > config.maxLeakCount) blockers.push('cross-scope-leak:' + crossScopeLeakCount + '>' + config.maxLeakCount);
      evidence = {
        ...baseEvidence,
        crossScopeLeakCount,
        labeledWorkspaces: metrics ? (metrics.labeledWorkspaces ?? 0) : 0,
        workspaceScopedSupply: C && C.experiences && C.experiences.byScope ? (C.experiences.byScope.workspace ?? 0) : null,
      };
    } else {
      evidence = { ...baseEvidence, supplyOverall: supplyOverall ? { ...supplyOverall } : null };
    }
    // dataBlockers 已经不含 evidenceBlockers；若只是证据不足，给出 shadow 采样建议。
    const hard = blockers.filter((b) => !evidenceBlockers.includes(b));
    let suggested;
    if (hard.length > 0) suggested = 'keep';
    else if (evidenceBlockers.length > 0) suggested = 'shadow';
    else if (evidenceLevel === 'sufficient') suggested = 'on';
    else suggested = 'shadow';
    if (suggested !== 'on' && !blockers.includes('evidence-level:' + evidenceLevel) && evidenceLevel !== 'sufficient') blockers.push('evidence-level:' + evidenceLevel);
    flags[name] = {
      suggested,
      advisoryOnly: true,
      blockers: [...new Set(blockers)],
      warnings: shadowWarnings,
      evidence,
    };
  }
  return {
    advisoryOnly: true,
    mutatesConfig: false,
    autoSwitch: false,
    evidenceLevel,
    rules: { ...config, integrityRequiredForOn: 'ok', note: '只有建议；不修改 settings、不切换默认、不写盘。' },
    flags,
    warnings: shadowWarnings,
    disclaimer: '建议仅基于本报告；on 也必须由用户在后续显式确认后手动开启。无标签/样本<minLabeledItems 永不建议 on；作废泄漏>maxLeakCount、重复率>maxDuplicateRate、记录完整性非 ok 永不建议 on。shadow 泄漏仅警示。',
  };
}
/* ------------------------------------------------------------------ */
/* 报告组装                                                            */
/* ------------------------------------------------------------------ */

export async function evaluateGovernance(options = {}) {
  const root = normalizeDataRoot(options.dataDir);
  const nowInput = options.now;
  const nowMs = finite(nowInput) ?? (typeof nowInput === 'string' && Number.isFinite(Date.parse(nowInput)) ? Date.parse(nowInput) : Date.now());
  const k = finite(options.k) !== null && finite(options.k) >= 1 ? Math.trunc(finite(options.k)) : DEFAULT_K;
  const includeMemoryIds = options.includeMemoryIds !== false;
  const maxGraphLagHours = nonNeg(options.maxGraphLagHours) ?? DEFAULT_MAX_GRAPH_LAG_HOURS;
  const usage = readUsageRows(root);
  const graph = readGamNodes(path.join(root, 'gam'));
  const experiences = readExperienceSnapshot(root);
  const llmLedger = readLlmLedgerRows(root);
  let labels = options.labels !== undefined ? options.labels : null;
  if (labels === null && typeof options.feedbackLabels === 'string' && options.feedbackLabels !== '') labels = readLabelsFile(options.feedbackLabels);
  if (labels !== null && labels !== undefined && !labels.list) labels = normalizeLabels(labels);
  const items = buildItemIndex(experiences.rows, graph.nodes, nowMs);
  const A = await evaluateRecordIntegrity(root, { nowMs, maxGraphLagHours });
  if (graph.badLines > 0) {
    A.graph.nodesBadLines = graph.badLines;
    A.failReasons = [...new Set([...(A.failReasons || []), 'graph-nodes-bad-lines:' + graph.badLines])];
    A.integrity = 'fail';
  }
  const B = evaluateInjectionQuality(usage.rows, labels, { items, k, nowMs, includeMemoryIds });
  const C = evaluateSupply({ experiences: experiences.rows, graphNodes: graph.nodes }, { nowMs });
  const D = summarizeUsageCosts(usage.rows, { llmRows: llmLedger.exists ? llmLedger.rows : null, llmExists: llmLedger.exists });
  const report = {
    tool: 'governance-eval',
    version: EVAL_TOOL_VERSION,
    readOnly: true,
    generatedAt: new Date(nowMs).toISOString(),
    generatedAtMs: nowMs,
    dataDir: root,
    evidenceLevel: null,
    inputs: {
      usageFile: usage.file,
      usageRows: usage.rows.length,
      usageBadLines: usage.badLines,
      usageFiles: usage.files,
      llmFile: llmLedger.file,
      llmExists: llmLedger.exists,
      llmBadLines: llmLedger.badLines,
      experienceSource: experiences.source,
      experienceRows: experiences.rows.length,
      experienceBadLines: experiences.badLines,
      experienceErrors: experiences.errors,
      graphExists: graph.exists,
      graphNodes: graph.nodes.length,
      graphBadLines: graph.badLines,
      labelsProvided: labels !== null,
      labelsSource: labels ? (typeof options.feedbackLabels === 'string' && options.feedbackLabels ? options.feedbackLabels : 'inline') : null,
      k,
      includeMemoryIds,
    },
    A,
    B,
    C,
    D,
  };
  const gate = evaluateSwitchGate(report, { minLabeledItems: options.minLabeledItems, maxDuplicateRate: options.maxDuplicateRate, maxLeakCount: options.maxLeakCount, maxGraphLagHours });
  report.evidenceLevel = gate.evidenceLevel;
  report.gate = gate;
  return report;
}

/* ------------------------------------------------------------------ */
/* Markdown 渲染                                                       */
/* ------------------------------------------------------------------ */

function fmtNum(v, digits = 4) { if (v === null || v === undefined || Number.isNaN(Number(v))) return 'n/a'; const n = Number(v); return Number.isInteger(n) ? String(n) : String(round(n, digits)); }
function pct(v) { return v === null || v === undefined ? 'n/a' : (round(v * 100, 2) + '%'); }

export function renderMarkdown(report) {
  const A = report.A || {};
  const B = report.B || {};
  const C = report.C || {};
  const D = report.D || {};
  const op = B.operational || {};
  const m = B.metrics;
  const g = op.governance || {};
  const gate = report.gate || null;
  const L = [];
  L.push('# 可信治理评测报告（governance-eval ' + report.version + '）');
  L.push('');
  L.push('- 只读：' + (report.readOnly === true ? '是' : '未知') + '；生成时间：' + report.generatedAt);
  L.push('- 数据目录：' + report.dataDir);
  L.push('- 标签来源：' + (report.inputs && report.inputs.labelsProvided ? (report.inputs.labelsSource || 'inline') : '未提供（相关性 n/a，不以自评分代替）') + '；k=' + B.k);
  L.push('- 证据等级（evidenceLevel）：**' + report.evidenceLevel + '**');
  L.push('- 说明：本工具只输出指标与建议，不修改任何配置，不自动切换默认；合成基线不代表真实效果。');
  L.push('');
  if (gate) {
    L.push('## E 默认切换准入门（只建议）');
    L.push('');
    L.push('门限：标注注入条数 ≥ ' + gate.rules.minLabeledItems + '，最大重复率 ' + gate.rules.maxDuplicateRate + '，最大泄漏条数 ' + gate.rules.maxLeakCount + '，完整性必须为 ok。');
    L.push('');
    L.push('| flag | 建议 | blockers |');
    L.push('|---|---|---|');
    for (const [name, info] of Object.entries(gate.flags || {})) {
      L.push('| ' + name + ' | ' + info.suggested + ' | ' + (info.blockers.length ? info.blockers.join('; ') : '—') + ' |');
    }
    L.push('');
    if (gate.warnings && gate.warnings.length) {
      L.push('警示（不阻断，仅提示 shadow 统计）：' + gate.warnings.join('；'));
      L.push('');
    }
  }
  L.push('## A 记录完整性');
  L.push('');
  L.push('| 项 | 值 |');
  L.push('|---|---|');
  L.push('| 状态 / integrity | ' + A.status + ' / ' + A.integrity + (A.reason ? '（' + A.reason + '）' : '') + ' |');
  if (A.status === 'unavailable') {
    L.push('| gam 目录 | 不可用：' + (A.reason || 'unavailable') + '；不伪造 0 |');
  } else {
    L.push('| 页面 pages | ' + A.pages.totalPages + ' 页，损坏 ' + A.pages.corruptPages + '；最新页 ' + (A.pages.latestCreatedAtIso || 'n/a') + ' |');
    L.push('| 缓冲 buffers | ' + A.buffers.totalEntries + ' 条待刷，' + A.buffers.totalBytes + ' bytes，损坏文件 ' + A.buffers.corruptFiles + ' |');
    L.push('| 队列 queue | active backlog ' + A.queue.activeBacklog + '；pending=' + A.queue.pending + ' retry=' + A.queue.retry + ' complete=' + A.queue.complete + ' quarantine=' + A.queue.quarantine + '；最老活跃 job ' + (A.queue.oldestActiveAgeHours === null ? 'n/a' : fmtNum(A.queue.oldestActiveAgeHours) + ' 小时') + ' |');
    L.push('| 图 graph | 节点记录 ' + A.graph.nodes + '（唯一 ' + A.graph.uniqueNodes + '）；链校验 ' + (A.graph.chainOk ? 'ok' : 'FAIL') + '（errors=' + fmtNum(A.graph.chainErrors) + '）；最新写入 ' + (A.graph.latestWriteAtIso || 'n/a') + '；落后最新页 ' + (A.graph.lagHoursBehindLatestPage === null ? 'n/a' : fmtNum(A.graph.lagHoursBehindLatestPage) + ' 小时') + ' |');
    if (A.failReasons && A.failReasons.length) L.push('| fail 原因 | ' + A.failReasons.join('; ') + ' |');
    if (A.warnReasons && A.warnReasons.length) L.push('| warn 原因 | ' + A.warnReasons.join('; ') + ' |');
  }
  L.push('| 捕获完整性（应采/实采、末条答复落盘、捕获延迟） | n/a：离线评测不探测会话源，需单独跑会话探针 |');
  L.push('');
  L.push('## B 注入质量');
  L.push('');
  if (B.status !== 'ok' || !m) {
    L.push('相关性质量：**n/a**（reason: ' + (B.reason || 'n/a') + '）。未用 scores/similarity 或治理等级冒充相关性真值。');
  } else {
    L.push('标签：' + (m.matchedLabels ?? 0) + ' 条事件级标注命中（共 ' + B.labelCount + ' 条、未命中 ' + (B.unmatchedLabels ?? 0) + '）；已标注注入事件 ' + m.labeledInjections + '，未标注有效注入事件 ' + m.unlabeledInjections + '；已标注注入条目 ' + m.labeledItems + '（前 k=' + B.k + ' 内 ' + m.labeledTopKItems + '）。');
    L.push('');
    L.push('| 指标 | 值 |');
    L.push('|---|---|');
    L.push('| precision@' + B.k + '（micro，相关已注入/已注入） | ' + fmtNum(m.precisionAtK) + ' |');
    L.push('| precision@' + B.k + '（macro 按事件均值） | ' + fmtNum(m.precisionAtKMacro) + ' |');
    L.push('| precision（全部已标注注入条目） | ' + fmtNum(m.precision) + ' |');
    L.push('| 误注入率（1 - precision） | ' + pct(m.misInjectionRate) + ' |');
    L.push('| 已标注注入中的作废/过期泄漏 | ' + m.obsoleteLeakCount + '（' + pct(m.obsoleteLeakRate) + '） |');
    L.push('| 跨工作区泄漏（有 workspaceKey 标签的事件） | ' + m.crossScopeLeakCount + ' |');
    L.push('');
  }
  L.push('运营统计（不依赖标签）：');
  L.push('');
  L.push('| 指标 | 值 |');
  L.push('|---|---|');
  L.push('| 有效注入事件 / shadow 行 / skipped | ' + (op.effectiveInjections ?? 'n/a') + ' / ' + (op.counts ? op.counts.shadow : 'n/a') + ' / ' + (op.counts ? op.counts.injectSkipped : 'n/a') + ' |');
  L.push('| 已注入条目 | ' + (op.injectedItems ?? 'n/a') + ' |');
  L.push('| 重复注入次数（同 session 同 id 再次出现） | ' + (op.duplicateOccurrences ?? 'n/a') + '；重复注入率 ' + pct(op.duplicateRate) + '；含重复的行 ' + (op.rowsWithDuplicates ?? 'n/a') + ' |');
  L.push('| 实际注入作废/过期泄漏 | ' + (op.obsoleteLeakCount ?? 'n/a') + '（' + pct(op.obsoleteLeakRate) + '）' + (op.obsoleteLeakIds && op.obsoleteLeakIds.length ? '：' + op.obsoleteLeakIds.join(', ') : '') + ' |');
  L.push('| 空注入 | ' + (op.emptyInjections ?? 'n/a') + ' / ' + (op.effectiveInjections ?? 'n/a') + '（' + pct(op.emptyRate) + '） |');
  L.push('| shadow 作废泄漏（仅警示） | ' + (op.shadow ? op.shadow.obsoleteLeakCount : 'n/a') + (op.shadow && op.shadow.obsoleteLeakIds && op.shadow.obsoleteLeakIds.length ? '：' + op.shadow.obsoleteLeakIds.join(', ') : '') + ' |');
  L.push('| 带 governance 的注入行 / 无 governance 旧行 | ' + (g.rowsWithGovernance ?? 'n/a') + ' / ' + (g.rowsWithoutGovernance ?? 'n/a') + ' |');
  L.push('| 经验候选分布 trusted / candidate / context / legacy | ' + (g.experience ? [g.experience.trusted, g.experience.candidate, g.experience.context, g.experience.legacy].join(' / ') : 'n/a') + (g.experience && g.experience.candidate !== undefined ? '（candidate ' + pct(g.experience.shares.candidate) + '，trusted ' + pct(g.experience.shares.trusted) + '，legacy ' + pct(g.experience.shares.legacy) + '）' : '') + ' |');
  L.push('| 记忆候选分布 trusted / candidate / context / legacy | ' + (g.memory ? [g.memory.trusted, g.memory.candidate, g.memory.context, g.memory.legacy].join(' / ') : 'n/a') + ' |');
  L.push('| wouldFilter 估计 | ' + fmtNum(g.wouldFilterEstimated) + '（来源：' + (g.wouldFilterSource || 'n/a') + '） |');
  L.push('| shadow skipped（空注入等） | ' + (op.shadow ? (op.shadow.skipped ?? 0) : 'n/a') + (op.skipped ? '；skipped 原因：' + JSON.stringify(op.skipped.reasons) : '') + ' |');
  L.push('');
  L.push('## C 可信供给');
  L.push('');
  const supplyRows = [['经验行', C.experiences], ['图记忆节点（非经验投影）', C.memoryNodes], ['图经验节点投影（仅参考，不重复计入）', C.experienceNodeProjections]];
  L.push('| 来源 | 总数 | trusted | candidate | context | legacy | candidate 占比 | 缺 governance（计入 legacy） |');
  L.push('|---|---|---|---|---|---|---|---|');
  for (const [label, data] of supplyRows) {
    if (!data) { L.push('| ' + label + ' | n/a | n/a | n/a | n/a | n/a | n/a | n/a |'); continue; }
    L.push('| ' + label + ' | ' + data.total + ' | ' + data.levels.trusted + ' | ' + data.levels.candidate + ' | ' + data.levels.context + ' | ' + data.levels.legacy + ' | ' + pct(data.candidateShare) + ' | ' + data.missingGovernance + ' |');
  }
  L.push('');
  if (C.experiences) {
    const p = C.experiences.candidate.promotable;
    L.push('- 经验候选原因码：' + (p.candidatesByReason && Object.keys(p.candidatesByReason).length ? JSON.stringify(p.candidatesByReason) : '无') + '。');
    L.push('- 经验潜在可提升候选：' + p.total + '（feedback-qualified=' + p.feedbackQualified + '，evidence-incomplete=' + p.evidenceIncomplete + '，被生命周期/负反馈阻断=' + p.blockedByLifecycle + '）；缺失证据字段计数：' + (Object.keys(p.missingFields).length ? JSON.stringify(p.missingFields) : '无') + '。');
  }
  if (C.promotion) {
    L.push('- 潜在可提升候选合计：' + C.promotion.potentialCandidates + '（占候选 ' + pct(C.promotion.potentialShareOfCandidates) + '）；真实候选→可信提升率：n/a（原因：' + C.promotion.observedPromotionReason + '；快照没有历史版本/时间序列，不能观测真实提升率）。');
  }
  L.push('');
  L.push('## D 成本');
  L.push('');
  const U = D.usage || {};
  L.push('usage.jsonl（分账：字符不是精确 token；estimatedTokens 只取账本已有字段）：');
  L.push('');
  L.push('| 范围 | 行数 | chars 合计 | chars 均值 | estimatedTokens 合计 | estimatedTokens 均值 | costEstimate 合计（USD） | 缺 estimatedTokens 行 | 缺费率行 |');
  L.push('|---|---|---|---|---|---|---|---|---|');
  const scopeRows = [['实际注入（有效 inject）', U.inject], ['shadow', U.shadow], ['全部行', U.all]];
  for (const [label, data] of scopeRows) {
    if (!data) { L.push('| ' + label + ' | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a |'); continue; }
    L.push('| ' + label + ' | ' + data.rows + ' | ' + fmtNum(data.charsTotal) + ' | ' + fmtNum(data.charsAvg) + ' | ' + (data.estimatedTokensTotal === null ? 'n/a' : fmtNum(data.estimatedTokensTotal)) + ' | ' + (data.estimatedTokensAvg === null ? 'n/a' : fmtNum(data.estimatedTokensAvg)) + ' | ' + (data.costEstimateTotalUSD === null ? 'n/a' : fmtNum(data.costEstimateTotalUSD, 6)) + ' | ' + data.missingEstimatedTokensRows + ' | ' + data.missingRateRows + ' |');
  }
  L.push('');
  L.push('说明：costEstimate 合计只汇总带费率的行；缺费率行数 = 该范围总行数 - 带 costEstimate 的行数。tokenEstimateMethod 分布（实际注入）：' + (U.inject ? JSON.stringify(U.inject.tokenEstimateMethods) : 'n/a') + '。');
  L.push('');
  const LLM = D.llm || {};
  L.push('LLM 账本（llm-usage.jsonl）：');
  L.push('');
  if (!LLM || LLM.status === 'n/a') {
    L.push('**n/a**（' + ((LLM && LLM.reason) || 'no-llm-ledger') + '）：账本文件不存在，不伪造 0 调用。');
  } else {
    L.push('调用 ' + LLM.calls + ' 次；inputTokens=' + LLM.inputTokens + '，outputTokens=' + LLM.outputTokens + '，totalTokens=' + LLM.totalTokens + '（token 缺失调用 ' + LLM.unknownTokenCalls + '）；耗时合计 ' + fmtNum(LLM.durationMsTotal, 2) + ' ms，均值 ' + fmtNum(LLM.durationMsAvg, 2) + ' ms；降级 ' + LLM.degradedCalls + '（' + pct(LLM.degradedRate) + '）；预算命中 ' + LLM.budgetHitCalls + '（' + pct(LLM.budgetHitRate) + '）。');
    L.push('');
    L.push('| 分组维度 | key | 调用 | inputTokens | outputTokens | totalTokens | token 缺失调用 | 耗时合计 ms | 耗时均值 ms | 降级率 | 预算命中率 |');
    L.push('|---|---|---|---|---|---|---|---|---|---|---|');
    const groups = [['用途 usage', LLM.byUsage], ['provider', LLM.byProvider], ['model', LLM.byModel], ['provider/model', LLM.byProviderModel]];
    for (const [dim, map] of groups) {
      for (const [key, s] of Object.entries(map || {})) {
        L.push('| ' + dim + ' | ' + key + ' | ' + s.calls + ' | ' + s.inputTokens + ' | ' + s.outputTokens + ' | ' + s.totalTokens + ' | ' + s.unknownTokenCalls + ' | ' + fmtNum(s.durationMsTotal, 2) + ' | ' + fmtNum(s.durationMsAvg, 2) + ' | ' + pct(s.degradedRate) + ' | ' + pct(s.budgetHitRate) + ' |');
      }
    }
  }
  L.push('');
  L.push('## 口径与边界');
  L.push('');
  L.push('- A 复用 gam-health 的只读 buildHealthReport（probeSessions:false）；无 gam 目录返回 unavailable；integrity=warn 表示可用但有积压/隔离/图落后/缓冲待刷，仍不满足建议 on 的保守条件。');
  L.push('- B 有效注入 = event=inject 且 skipped 为空，或无 event 的旧式 passive-recall/inject 行且 skipped 为空；event=shadow 不是实际注入，其泄漏只作警示。');
  L.push('- B 相关性只来自人工/半自动 gold labels（事件级 relevantIds/obsoleteIds 或全局 itemVerdicts）；无标签或无命中事件时 status=n/a，不输出 precision。');
  L.push('- C 中图经验节点是经验行的治理投影，单列不计入 overall；潜在可提升候选是纯规则估计，不等于已发生提升。');
  L.push('- 报告不含会话应采/实采、末条助手答复落盘、捕获延迟等需要会话源对照的指标；这些需另跑会话探针，不能由离线 health 推断。');
  L.push('');
  return L.join('\n');
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

export function parseCliArgs(argv = []) {
  const out = { dataDir: null, out: null, json: false, feedbackLabels: null, k: null, minLabeledItems: null, maxDuplicateRate: null, maxLeakCount: null, now: null, maxGraphLagHours: null, help: false, includeMemoryIds: true };
  const takes = new Map([
    ['--data-dir', 'dataDir'], ['--out', 'out'], ['--feedback-labels', 'feedbackLabels'], ['--k', 'k'],
    ['--min-labeled-items', 'minLabeledItems'], ['--max-duplicate-rate', 'maxDuplicateRate'], ['--max-leak-count', 'maxLeakCount'],
    ['--now', 'now'], ['--max-graph-lag-hours', 'maxGraphLagHours'],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') { out.json = true; continue; }
    if (arg === '--help' || arg === '-h') { out.help = true; continue; }
    if (arg === '--no-memory-ids') { out.includeMemoryIds = false; continue; }
    if (takes.has(arg)) {
      const value = argv[i + 1];
      if (value === undefined || String(value).startsWith('--')) throw new Error('参数缺少值：' + arg);
      out[takes.get(arg)] = value;
      i += 1;
      continue;
    }
    throw new Error('未知参数：' + arg);
  }
  return out;
}

function cliUsage() {
  return '用法: node tools/governance-eval.mjs --data-dir <dir> [--feedback-labels labels.json] [--out report.json|report.md] [--json] [--k 3] [--min-labeled-items 30] [--max-duplicate-rate 0.1] [--now ISO|ms]';
}

export async function main(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  let args;
  try { args = parseCliArgs(argv); } catch (error) { stderr.write(String(error.message || error) + '\n' + cliUsage() + '\n'); return 2; }
  if (args.help) { stdout.write(cliUsage() + '\n'); return 0; }
  if (!args.dataDir) { stderr.write('缺少 --data-dir\n' + cliUsage() + '\n'); return 2; }
  try {
    const report = await evaluateGovernance({
      dataDir: args.dataDir,
      feedbackLabels: args.feedbackLabels || undefined,
      k: args.k !== null ? Number(args.k) : undefined,
      minLabeledItems: args.minLabeledItems !== null ? Number(args.minLabeledItems) : undefined,
      maxDuplicateRate: args.maxDuplicateRate !== null ? Number(args.maxDuplicateRate) : undefined,
      maxLeakCount: args.maxLeakCount !== null ? Number(args.maxLeakCount) : undefined,
      now: args.now !== null ? args.now : undefined,
      maxGraphLagHours: args.maxGraphLagHours !== null ? Number(args.maxGraphLagHours) : undefined,
      includeMemoryIds: args.includeMemoryIds,
    });
    let outExtension = '';
    if (args.out) {
      outExtension = path.extname(args.out).toLowerCase();
      const text = outExtension === '.md' ? renderMarkdown(report) : JSON.stringify(report, null, 2) + '\n';
      const resolved = path.resolve(args.out);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, text, 'utf8');
    }
    if (args.json) stdout.write(JSON.stringify(report, null, 2) + '\n');
    else stdout.write((outExtension === '.md' ? '' : renderMarkdown(report)) + '\n');
    return 0;
  } catch (error) {
    stderr.write('governance-eval 失败：' + String((error && error.stack) || error) + '\n');
    return 1;
  }
}

const isMainFile = (() => {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();
if (isMainFile) {
  main().then((code) => { process.exitCode = code; }).catch((error) => { process.stderr.write(String(error && error.stack || error) + '\n'); process.exitCode = 1; });
}
