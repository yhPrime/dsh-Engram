/** P1 write-path microprofile: instrument public GAM store seams on a synthetic TEMP DB. Never imports or writes user stores. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
const argv = process.argv.slice(2)
const arg = (name, fallback) => { const i = argv.indexOf('--' + name); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback }
const ROOT = path.resolve(arg('root', process.cwd()))
const load = (rel) => import(pathToFileURL(path.join(ROOT, 'kernel', rel)).href)
const { openGamStore, closeAllGamStores } = await load('event/record-bridge.js')
const { canonicalJson, sha256Hex } = await load('event/event-log.js')
const rounds = Number(arg('rounds', '16'))
const replicates = Number(arg('replicates', '2'))
const warmups = Number(arg('warmups', '2'))
const outPath = arg('out', '')
const label = arg('label', 'p1-write-path-microprofile')
const r4 = (v) => Math.round(v * 10000) / 10000
function sorted(a) { return [...a].sort((x, y) => x - y) }
function q(a, p) { const s = sorted(a); if (!s.length) return null; const pos = (s.length - 1) * p; const lo = Math.floor(pos); const hi = Math.ceil(pos); return s[lo] + (s[hi] - s[lo]) * (pos - lo) }
function stats(a) { const s = sorted(a); return { n: s.length, minMs: r4(s[0]), p50Ms: r4(q(a, 0.5)), p95Ms: r4(q(a, 0.95)), maxMs: r4(s[s.length - 1]), meanMs: r4(s.reduce((x, y) => x + y, 0) / s.length) } }
function tempRoot(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), 'p1-write-path-' + tag + '-')) }
function cleanup(dir) { closeAllGamStores(); try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
function inputFor(turn, mode = 'unique') { const marker = mode === 'hit' ? 0 : turn; return { args: { intent: '合成微剖析记录 ' + marker + '：定位同步持久路径热点', action: '为第 ' + marker + ' 条合成记录追加页、事件、节点与两条来源指针', outcome: 'success', typeName: '测试', force: true, note: '仅用于隔离临时库，不含用户数据。'.repeat(4) }, experience: { id: 'p1-write-synthetic-' + marker, intent: '合成微剖析记录 ' + marker + '：定位同步持久路径热点', action: '为第 ' + marker + ' 条合成记录追加页、事件、节点与两条来源指针', outcome: 'success', typeName: '测试', G: 1, context: ['性能'], governance: { version: marker + 1 } }, sessionId: 'synthetic-session', cwd: dirDummy(), turn } }
function dirDummy() { return path.join(os.tmpdir(), 'synthetic-cwd-marker') }
function runDirect(rep) {
  const dir = tempRoot('gam')
  const okFlags = []
  try {
    const store = openGamStore({ root: dir })
    const okReceipt = (receipt) => { assert.equal(receipt.warnings.length, 0, JSON.stringify(receipt.warnings)); assert.ok(receipt.nodeId && receipt.pageId && receipt.eventId); assert.equal(receipt.pageCreated, true); assert.equal(receipt.eventSeq, receipt.eventSeq | 0) }
    for (let i = 0; i < warmups; i += 1) okReceipt(store.appendRecord(inputFor(1000 + i)))
    const trace = { pagesPut: [], eventAppend: [], graphPutNode: [], linkEvent: [], linkPage: [] }
    let slot = null
    let fsSlot = null
    const watchedFs = ['readFileSync', 'mkdirSync', 'writeFileSync', 'renameSync', 'rmSync']
    const originalFs = Object.fromEntries(watchedFs.map((name) => [name, fs[name]]))
    const origPagesPut = store.pages.put, origEventAppend = store.events.append, origPutNode = store.graph.putNode, origLink = store.graph.linkPointer
    store.pages.put = function (...a) {
      let fsOps = []; let result; let failure = null
      try {
        for (const name of watchedFs) { originalFs[name] && (fs[name] = function (...b) { const t = performance.now(); try { return originalFs[name].apply(fs, b) } finally { if (fsSlot !== null) fsSlot.push({ op: name, ms: r4(performance.now() - t) }) } }) }
        fsSlot = fsOps; const t = performance.now()
        try { result = origPagesPut.apply(this, a) } catch (e) { failure = e }
        var pageMs = performance.now() - t
      } finally { fsSlot = null; for (const name of watchedFs) fs[name] = originalFs[name] }
      if (failure !== null) { slot.push({ ms: pageMs, error: true, fsOps }); throw failure }
      slot.push({ ms: pageMs, created: result.created, pageBytes: result.bytes, fsOps }); return result
    }
    store.events.append = function (...a) { const t = performance.now(); try { const r = origEventAppend.apply(this, a); slot.push({ ms: performance.now() - t, seq: r.seq, bytes: r.bytes }); return r } catch (e) { slot.push({ ms: performance.now() - t, error: true }); throw e } }
    store.graph.putNode = function (...a) { const t = performance.now(); try { const r = origPutNode.apply(this, a); slot.push({ ms: performance.now() - t, created: r.created, version: r.version }); return r } catch (e) { slot.push({ ms: performance.now() - t, error: true }); throw e } }
    store.graph.linkPointer = function (...a) { const t = performance.now(); try { const r = origLink.apply(this, a); slot.push({ ms: performance.now() - t, created: r.created, resolved: r.resolved, toKind: a[0]?.to?.kind }); return r } catch (e) { slot.push({ ms: performance.now() - t, error: true }); throw e } }
    for (let i = 0; i < rounds; i += 1) {
      const turn = i + 1
      slot = []
      const t = performance.now()
      const receipt = store.appendRecord(inputFor(turn))
      const totalMs = performance.now() - t
      okReceipt(receipt)
      assert.equal(slot.length, 5, 'five public store operations per appendRecord'); assert.equal(slot.filter((x) => x.error === true).length, 0)
      const [page, event, node, firstPointer, secondPointer] = slot
      trace.pagesPut.push({ ...page, totalTurn: turn }); trace.eventAppend.push({ ...event, totalTurn: turn }); trace.graphPutNode.push({ ...node, totalTurn: turn }); trace.linkEvent.push({ ...firstPointer, totalTurn: turn }); trace.linkPage.push({ ...secondPointer, totalTurn: turn })
      okFlags.push({ turn, totalMs, eventId: receipt.eventId, pageId: receipt.pageId, resolvedKinds: [firstPointer.toKind, secondPointer.toKind], resolved: [firstPointer.resolved, secondPointer.resolved] })
    }
    const lookups = []
    for (let i = 0; i < okFlags.length; i += 1) {
      const x = okFlags[i]
      let t = performance.now(); const foundEvent = store.events.get(x.eventId); const getEventMs = performance.now() - t
      t = performance.now(); const foundPage = store.pages.has(x.pageId); const pageHasMs = performance.now() - t
      assert.ok(foundEvent); assert.equal(foundPage, true)
      lookups.push({ turn: x.turn, eventCount: warmups + i + 1, getEventMs: r4(getEventMs), pageHasMs: r4(pageHasMs) })
    }
    const hitCounts = { pageReadyAfterWrites: warmups + rounds }
    const pageHits = []
    for (let i = 0; i < 12; i += 1) { const t = performance.now(); const hit = store.pages.put({ text: canonicalJson(inputFor(1).args), actor: 'agent' }); pageHits.push(performance.now() - t); assert.equal(hit.created, false); assert.equal(hit.pageId, okFlags[0].pageId) }
    const missingId = '0'.repeat(64); const missingPage = 'page_' + missingId
    const missingGet = [], missingHas = []
    for (let i = 0; i < 12; i += 1) { const t = performance.now(); assert.equal(store.events.get(missingId), null); missingGet.push(performance.now() - t); const t2 = performance.now(); assert.equal(store.pages.has(missingPage), false); missingHas.push(performance.now() - t2) }
    store.pages.put = origPagesPut; store.events.append = origEventAppend; store.graph.putNode = origPutNode; store.graph.linkPointer = origLink
    const countBefore = store.readAll().length
    const statsSnapshot = store.stats()
    store.close()
    const reopened = openGamStore({ root: dir }); const count = reopened.readAll().length; const verification = reopened.verify(); reopened.close()
    assert.equal(countBefore, warmups + rounds); assert.equal(count, warmups + rounds); assert.equal(verification.events.ok, true); assert.equal(verification.pages.ok, true); assert.equal(verification.graph.ok, true)
    const pageFsOps = {}
    for (const name of watchedFs) pageFsOps[name] = stats(trace.pagesPut.flatMap((x) => x.fsOps.filter((op) => op.op === name).map((op) => op.ms)))
    return { replicate: rep, ok: true, totalMs: stats(okFlags.map((x) => x.totalMs)), phasesMs: { pagesPut: stats(trace.pagesPut.map((x) => x.ms)), pagesPutFsOps: pageFsOps, eventAppend: stats(trace.eventAppend.map((x) => x.ms)), graphPutNode: stats(trace.graphPutNode.map((x) => x.ms)), linkPointerEventTarget: stats(trace.linkEvent.map((x) => x.ms)), linkPointerPageTarget: stats(trace.linkPage.map((x) => x.ms)) }, lookupAfterWriteMs: { eventsGetNewest: stats(lookups.map((x) => x.getEventMs)), pagesHasNewest: stats(lookups.map((x) => x.pageHasMs)), eventsGetMissing: stats(missingGet), pagesHasMissing: stats(missingHas), pagePutExistingText: stats(pageHits) }, growth: { perTurn: lookups, pageBytes: trace.pagesPut[0]?.pageBytes, eventBytes: trace.eventAppend[0]?.bytes, linkResolved: okFlags.map((x) => x.resolved) }, verification: { events: verification.events.ok, pages: verification.pages.ok, graph: verification.graph.ok, eventCount: count, stats: statsSnapshot }, totalsByTurn: okFlags.map((x) => ({ turn: x.turn, ms: r4(x.totalMs) })), samples: { trace, sumsCheck: okFlags.map((x, i) => ({ turn: x.turn, totalMs: r4(x.totalMs), tracedSumMs: r4(trace.pagesPut[i].ms + trace.eventAppend[i].ms + trace.graphPutNode[i].ms + trace.linkEvent[i].ms + trace.linkPage[i].ms) })) } }
  } finally { cleanup(dir) }
}
function cpuMicro() {
  const input = inputFor(77); const text = canonicalJson(input.args); const inputs = []
  for (let i = 0; i < 120; i += 1) { const t = performance.now(); const s = canonicalJson(input.args); if (s !== text) throw new Error('canonical mismatch'); inputs.push(performance.now() - t) }
  const hashes = []
  for (let i = 0; i < 120; i += 1) { const t = performance.now(); const s = sha256Hex(text); if (s.length !== 64) throw new Error('sha mismatch'); hashes.push(performance.now() - t) }
  return { argsBytes: Buffer.byteLength(text, 'utf8'), canonicalJsonArgsMs: stats(inputs), sha256ArgsMs: stats(hashes) }
}
const startedAt = new Date().toISOString()
const dirs = []
const result = { tool: 'p1-write-path-microprobe', version: 1, label, startedAt, options: { rounds, replicates, warmups }, environment: { node: process.version, platform: process.platform, release: os.release(), cpu: os.cpus()[0]?.model, cpus: os.cpus().length, totalMemory: os.totalmem(), tmpdir: os.tmpdir(), pid: process.pid }, method: 'Actual openGamStore.appendRecord on isolated TEMP synthetic DB, with timing wrappers around its five exposed synchronous store calls; lookups measured separately after each append outside timed append. All wrappers observe only, no I/O behavior changed.' }
try {
  result.replicates = []; for (let rep = 1; rep <= replicates; rep += 1) result.replicates.push(runDirect(rep))
  result.cpuMicro = cpuMicro()
  result.valid = result.replicates.every((x) => x.ok)
  result.finishedAt = new Date().toISOString()
  if (outPath !== '') { fs.mkdirSync(path.dirname(outPath), { recursive: true }); fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n') }
  for (const r of result.replicates) { console.log('rep ' + r.replicate + ' n=' + r.totalMs.n + ' total=' + JSON.stringify(r.totalMs)); for (const [k, v] of Object.entries(r.phasesMs)) console.log(' ' + k + '=' + JSON.stringify(v)); console.log(' lookups=' + JSON.stringify(r.lookupAfterWriteMs)); const g = r.growth.perTurn; console.log(' newest event get p50 first/mid/last = ' + q(g.slice(0, 4).map((x) => x.getEventMs), .5) + '/' + q(g.slice(Math.floor(g.length / 2) - 2, Math.floor(g.length / 2) + 2).map((x) => x.getEventMs), .5) + '/' + q(g.slice(-4).map((x) => x.getEventMs), .5) + ' ms') }
  console.log('cpuMicro=' + JSON.stringify(result.cpuMicro)); console.log('valid=' + result.valid + ' JSON=' + outPath)
} catch (error) { result.valid = false; result.error = String(error && error.stack || error); console.error(result.error); process.exitCode = 1 }
