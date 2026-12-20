/**
 * P1 record-bridge timing diagnosis (read-only wrt product code).
 * Measures the existing test design, a balanced-order variant, direct GAM
 * append cost and the legacy store lock cost under caller-provided TEMP.
 * Only isolated synthetic data; all temp directories are removed at exit.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'

const argv = process.argv.slice(2)
function arg(name, fallback) { const i = argv.indexOf('--' + name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback }
const ROOT = path.resolve(arg('root', process.cwd()))
const MODS = path.join(ROOT, 'kernel') + path.sep
const load = (rel) => import(pathToFileURL(path.join(MODS, rel)).href)
const { buildTools } = await load('tools.js')
const { openGamStore, closeAllGamStores } = await load('event/record-bridge.js')
const { withStoreLock } = await load('store-lock.js')

const rounds = Number(arg('rounds', '40'))
const replicates = Number(arg('replicates', '5'))
const warmups = Number(arg('warmups', '1'))
const burstWrites = Number(arg('micro-writes', String(rounds)))
const seed = Number(arg('seed', '2654435769')) >>> 0
const mode = arg('mode', 'original')
const outPath = arg('out', '')
const label = arg('label', 'p1-timing-diagnostic')
function mulberry32(a) { return function () { let t = a += 1831565813; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
function sorted(values) { return [...values].sort((a, b) => a - b) }
function nearestRank(values, q) { const s = sorted(values); return s[Math.max(0, Math.ceil(s.length * q) - 1)] }
function linearQuantile(values, q) { const s = sorted(values); if (s.length === 0) return null; const pos = (s.length - 1) * q; const lo = Math.floor(pos), hi = Math.ceil(pos); return s[lo] + (s[hi] - s[lo]) * (pos - lo) }
function stats(values) {
  const s = sorted(values), n = s.length, sum = s.reduce((a, b) => a + b, 0)
  const r4 = (v) => Math.round(v * 10000) / 10000
  return { n, min: r4(s[0]), p50: r4(nearestRank(values, 0.5)), p75: r4(nearestRank(values, 0.75)), p90: r4(nearestRank(values, 0.9)), p95: r4(nearestRank(values, 0.95)), p99: r4(nearestRank(values, 0.99)), max: r4(s[n - 1]), mean: r4(sum / n), trimmedMean90: r4(s.slice(Math.floor(n * 0.05), Math.ceil(n * 0.95)).reduce((a, b) => a + b, 0) / Math.max(1, Math.ceil(n * 0.95) - Math.floor(n * 0.05))), linearP95: r4(linearQuantile(values, 0.95)) }
}
function rss() { return process.memoryUsage().rss }
function tempRoot(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), 'p1-timing-' + tag + '-')) }
function cleanup(dir) { closeAllGamStores(); try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }

// Mirrors kernel/tests/p1-record-bridge.test.mjs:26-47: production tool + real legacy + GAM stores.
function recordToolFor(dataDir, extra = {}) {
  const config = { dataDir, autoBind: false, autoRecord: false, skillAutoDraft: false, usageLog: false, ...extra }
  return buildTools((definition) => definition, config).find((tool) => tool.name === 'engram_record')
}
function recordOnce(tool, turn) {
  return tool.execute({ intent: '验收记录桥第 ' + turn + ' 条：确认事件层同步落盘', action: '为第 ' + turn + ' 条记录追加事件、原文页与原子节点', outcome: 'success', typeName: '测试', force: true }, {})
}
function balancedOrder(rng, n) {
  const half = Math.floor(n / 2)
  const order = [...Array(half).fill('AB'), ...Array(n - half).fill('BA')]
  for (let i = order.length - 1; i > 0; i -= 1) { const j = Math.floor(rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]] }
  return order
}

function runToolReplicate(rng, variant) {
  const dirs = { off: tempRoot('off'), on: tempRoot('on') }
  try {
    const offTool = recordToolFor(dirs.off)
    const onTool = recordToolFor(dirs.on, { gamStore: true })
    const warm = {}
    let t0 = performance.now(); const offWarm = recordOnce(offTool, 0); warm.offMs = performance.now() - t0
    t0 = performance.now(); const onWarm = recordOnce(onTool, 0); warm.onMs = performance.now() - t0
    assert.equal(offWarm.skipped, undefined); assert.equal(onWarm.skipped, undefined); assert.equal(onWarm.gam?.error, undefined); assert.ok(onWarm.gam?.nodeId)
    for (let i = 0; i < warmups - 1; i += 1) { recordOnce(offTool, -1 - i); recordOnce(onTool, -1 - i) }
    const orders = variant === 'balanced' ? balancedOrder(rng, rounds) : Array(rounds).fill('AB')
    const samples = []
    for (let turn = 1; turn <= rounds; turn += 1) {
      const order = orders[turn - 1]
      for (const arm of order) {
        const started = performance.now()
        const receipt = arm === 'A' ? recordOnce(offTool, turn) : recordOnce(onTool, turn)
        const ms = performance.now() - started
        if (arm === 'A') { if (receipt.skipped !== undefined) throw new Error('off skipped: ' + JSON.stringify(receipt)); }
        else { if (receipt.gam?.error || !receipt.gam?.nodeId || !receipt.gam?.pageId) throw new Error('on gam failure: ' + JSON.stringify(receipt.gam)); }
        samples.push({ turn, arm, order, ms })
      }
    }
    closeAllGamStores()
    const check = openGamStore({ root: dirs.on })
    const count = check.readAll().length
    const verification = check.verify()
    check.close()
    assert.equal(count, rounds + warmups, 'event count')
    assert.equal(verification.events.ok, true, 'events verify'); assert.equal(verification.pages.ok, true, 'pages verify'); assert.equal(verification.graph.ok, true, 'graph verify')
    return { ok: true, warm, samples, verification: { events: verification.events.ok, pages: verification.pages.ok, graph: verification.graph.ok, eventCount: count } }
  } finally { cleanup(dirs.off); cleanup(dirs.on) }
}

function runMicroGam() {
  const dir = tempRoot('gam')
  try {
    const store = openGamStore({ root: dir })
    const input = (turn) => ({ args: { intent: '验收记录桥第 ' + turn + ' 条：确认事件层同步落盘', action: '为第 ' + turn + ' 条记录追加事件、原文页与原子节点', outcome: 'success', typeName: '测试', force: true }, experience: { id: 'p1-timing-synthetic-' + turn, intent: '验收记录桥第 ' + turn + ' 条：确认事件层同步落盘', action: '为第 ' + turn + ' 条记录追加事件、原文页与原子节点', outcome: 'success', typeName: '测试' }, sessionId: '', cwd: '', turn })
    store.appendRecord(input(0))
    const samples = []
    for (let turn = 1; turn <= burstWrites; turn += 1) { const started = performance.now(); const receipt = store.appendRecord(input(turn)); const ms = performance.now() - started; if (receipt.warnings.length !== 0 || !receipt.nodeId) throw new Error('GAM direct failure: ' + JSON.stringify(receipt)); samples.push({ turn, ms }) }
    store.close(); closeAllGamStores()
    const reopened = openGamStore({ root: dir }); const count = reopened.readAll().length; const verification = reopened.verify(); reopened.close()
    assert.equal(count, burstWrites + 1); assert.equal(verification.events.ok, true); assert.equal(verification.pages.ok, true); assert.equal(verification.graph.ok, true)
    return { ok: true, samples, verification: { events: true, pages: true, graph: true, eventCount: count } }
  } finally { cleanup(dir) }
}

function runLockOnly(name) {
  const dir = tempRoot('lock-' + name)
  try {
    withStoreLock(dir, () => {})
    const samples = []
    for (let turn = 1; turn <= burstWrites; turn += 1) { const started = performance.now(); let ran = false; withStoreLock(dir, () => { ran = true }); const ms = performance.now() - started; if (!ran) throw new Error('lock callback skipped'); samples.push({ turn, ms }) }
    return { ok: true, samples, leftoverLockEntries: fs.readdirSync(dir).filter((x) => x.includes('.lock')).length }
  } finally { cleanup(dir) }
}

function pairedSummary(replicate) {
  const off = replicate.samples.filter((s) => s.arm === 'A').map((s) => s.ms)
  const on = replicate.samples.filter((s) => s.arm === 'B').map((s) => s.ms)
  const byTurn = new Map(); for (const s of replicate.samples) { const x = byTurn.get(s.turn) || {}; x[s.arm] = s.ms; x.order = s.order; byTurn.set(s.turn, x) }
  const diffs = [...byTurn.values()].map((x) => x.B - x.A)
  const abDiffs = [...byTurn.values()].filter((x) => x.order === 'AB').map((x) => x.B - x.A)
  const baDiffs = [...byTurn.values()].filter((x) => x.order === 'BA').map((x) => x.B - x.A)
  return { off: stats(off), on: stats(on), deltaNearestP95: Math.round((nearestRank(on, 0.95) - nearestRank(off, 0.95)) * 10000) / 10000, deltaLinearP95: Math.round((linearQuantile(on, 0.95) - linearQuantile(off, 0.95)) * 10000) / 10000, pairedDifference: stats(diffs), orderABDifference: stats(abDiffs), orderBADifference: stats(baDiffs), orders: [...byTurn.values()].reduce((a, x) => ({ ...a, [x.order]: (a[x.order] || 0) + 1 }), {}) }
}

const startedAt = new Date().toISOString()
const rng = mulberry32(seed)
const result = { tool: 'p1-record-timing-probe', version: 1, label, root: ROOT, mode, options: { rounds, replicates, warmups, burstWrites, seed }, startedAt, environment: { node: process.version, platform: process.platform, release: os.release(), cpus: os.cpus().length, cpu: (os.cpus()[0] || {}).model, totalMemory: os.totalmem(), tmpdir: os.tmpdir(), pid: process.pid, rssStart: rss(), uptimeSec: process.uptime() } }
try {
  if (mode === 'original' || mode === 'balanced' || mode === 'all') {
    result.toolRuns = {}
    for (const variant of mode === 'all' ? ['original', 'balanced'] : [mode]) {
      const runs = []
      for (let rep = 1; rep <= replicates; rep += 1) runs.push({ replicate: rep, ...runToolReplicate(rng, variant), rss: rss() })
      result.toolRuns[variant] = { replicates: runs.map((r, i) => ({ replicate: r.replicate, warm: r.warm, rss: r.rss, verification: r.verification, ...pairedSummary(r), samples: r.samples })), summaryAcrossReplicates: { deltaNearestP95: runs.map((r) => pairedSummary(r).deltaNearestP95), deltaLinearP95: runs.map((r) => pairedSummary(r).deltaLinearP95), offP95: runs.map((r) => pairedSummary(r).off.p95), onP95: runs.map((r) => pairedSummary(r).on.p95) } }
    }
  }
  if (mode === 'micro' || mode === 'all') {
    result.micro = {}
    for (const kind of ['gamAppend', 'lockOnly']) {
      const runs = []
      for (let rep = 1; rep <= replicates; rep += 1) { const r = kind === 'gamAppend' ? runMicroGam() : runLockOnly(kind); runs.push({ replicate: rep, ok: r.ok, verification: r.verification, leftoverLockEntries: r.leftoverLockEntries, statsMs: stats(r.samples.map((s) => s.ms)), samples: r.samples }) }
      result.micro[kind] = runs
    }
  }
  result.valid = true
  result.finishedAt = new Date().toISOString()
  if (outPath !== '') { fs.mkdirSync(path.dirname(outPath), { recursive: true }); fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n') }
  if (result.toolRuns) for (const [name, run] of Object.entries(result.toolRuns)) { console.log(name + ' deltaP95(replicates)=' + JSON.stringify(run.summaryAcrossReplicates.deltaNearestP95)); for (const r of run.replicates) console.log(' rep' + r.replicate + ' offP95=' + r.off.p95 + ' onP95=' + r.on.p95 + ' deltaP95=' + r.deltaNearestP95 + ' pairedMedian=' + r.pairedDifference.p50 + ' pairedMean=' + r.pairedDifference.mean + ' pairedP95=' + r.pairedDifference.p95 + ' ABn=' + r.orders.AB + ' BAn=' + r.orders.BA + ' ABmed=' + r.orderABDifference.p50 + ' BAmed=' + r.orderBADifference.p50) }
  if (result.micro) for (const [name, runs] of Object.entries(result.micro)) { console.log(name + ' statsMs(replicates)=' + JSON.stringify(runs.map((r) => r.statsMs))); }
  console.log('JSON=' + outPath)
} catch (error) { result.valid = false; result.error = String(error && error.stack || error); console.error(result.error); process.exitCode = 1 }
