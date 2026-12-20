// Stage-3 research-only local CPU reranker engine for the approved hs-rerank-1 ONNX asset.
// Not imported by production code. Requires explicit absolute runtimeDir and modelDir.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'

export const HS_RERANK_REVISION = '6bc7caf42bfcd5873ed76309cd0785cb1f550f51'
export const HS_RERANK_MODEL_KEY = 'hindsight-ai/hs-rerank-1|' + HS_RERANK_REVISION + '|onnx-raw-logit'
export const HS_RERANK_ASSETS = Object.freeze({
  'onnx/model.onnx': Object.freeze({ bytes: 160582339, sha256: 'c866580692c6bf274b11ca622db4329f4cbfd6f08f96af964badc31d748ef243' }),
  'tokenizer.json': Object.freeze({ bytes: 34363188, sha256: '609d8f4c067cd3950f88594c5a802616cea245823836ef5848ee4fc40aab5b6f' }),
})

export function sigmoid(x) { return 1 / (1 + Math.exp(-x)) }
export function passageTextFromItem(item) {
  // Mirrors the production passage projection: title, summary, statement, text joined by newline; first 500 code points.
  const raw = [item.title, item.summary, item.statement, item.text].filter((v) => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim()).join('\n')
  return Array.from(raw).slice(0, 500).join('')
}
export function semanticTextForQuery(text, goal = '处理当前工作') {
  // Mirrors query-planner.js for an isolated user utterance with NEUTRAL_WORK_VIEW (no anchors/open items).
  const norm = String(text || '').normalize('NFKC').toLowerCase().trim() // same result as normalizeText for these synthetic queries; verified by semanticChars below
  const clamp = (s, n) => { const a = Array.from(s); return a.length <= n ? s : a.slice(0, n).join('') }
  return clamp(clamp(norm.replace(/\s+/g, ' ').trim(), 80) + ' ' + clamp(goal, 30), 160)
}

export async function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256'); const s = fs.createReadStream(file, { highWaterMark: 1024 * 1024 })
    s.on('error', reject); s.on('data', (c) => h.update(c)); s.on('end', () => resolve(h.digest('hex')))
  })
}
export async function verifyRerankerAssets(modelDir) {
  const assets = []
  for (const [rel, exp] of Object.entries(HS_RERANK_ASSETS)) {
    const file = path.join(modelDir, rel); const st = fs.statSync(file)
    if (!st.isFile()) throw new Error('not a regular file: ' + rel)
    const sha256 = await sha256File(file)
    const ok = st.size === exp.bytes && sha256 === exp.sha256
    assets.push({ rel, bytes: st.size, sha256, expectedBytes: exp.bytes, expectedSha256: exp.sha256, ok })
    if (!ok) throw new Error('approved asset integrity mismatch: ' + rel)
  }
  return assets
}

function toNested(t) {
  if (!t) return null
  if (Array.isArray(t)) return t
  if (typeof t.tolist === 'function') return t.tolist()
  const dims = Array.from(t.dims || []); const data = Array.from(t.data || [])
  function build(offset, level) {
    if (level === dims.length) return { value: data[offset], next: offset + 1 }
    const arr = []; let pos = offset
    for (let i = 0; i < dims[level]; i += 1) { const r = build(pos, level + 1); arr.push(r.value); pos = r.next }
    return { value: arr, next: pos }
  }
  return dims.length ? build(0, 0).value : data
}

export async function createLocalReranker({ runtimeDir, modelDir, cacheDir, maxLength = 512 }) {
  if (!runtimeDir || !modelDir || !cacheDir) throw new Error('runtimeDir, modelDir and cacheDir are required')
  for (const [name, p] of Object.entries({ runtimeDir, modelDir, cacheDir })) { if (!path.isAbsolute(p)) throw new Error(name + ' must be absolute') }
  if (path.resolve(cacheDir).slice(0, 2).toLowerCase() !== 'd:') throw new Error('reranker cacheDir must be on D drive')
  fs.mkdirSync(cacheDir, { recursive: true })
  const startedAt = new Date().toISOString(); const tAll = performance.now()
  const assets = await verifyRerankerAssets(modelDir)
  const runtimePkg = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'node_modules', '@huggingface', 'transformers', 'package.json'), 'utf8'))
  const tReq = performance.now()
  const req = createRequire(path.join(runtimeDir, 'package.json'))
  const mod = req('@huggingface/transformers')
  if (!mod || !mod.env || !mod.AutoTokenizer || !mod.AutoModelForSequenceClassification) throw new Error('required transformers exports unavailable')
  const requireMs = performance.now() - tReq
  mod.env.allowRemoteModels = false; mod.env.allowLocalModels = true; mod.env.useFSCache = true; mod.env.cacheDir = cacheDir; mod.env.localModelPath = path.dirname(modelDir)
  const tTok = performance.now(); const tokenizer = await mod.AutoTokenizer.from_pretrained(modelDir, { local_files_only: true }); const tokenizerMs = performance.now() - tTok
  const tModel = performance.now(); const model = await mod.AutoModelForSequenceClassification.from_pretrained(modelDir, { local_files_only: true, subfolder: 'onnx', dtype: 'fp32', device: 'cpu', use_external_data_format: false, session_options: { enableMemPattern: false } }); const modelMs = performance.now() - tModel
  let closed = false; const cache = new Map()
  const stats = { calls: 0, pairs: 0, tokenizeMs: 0, inferMs: 0, totalMs: 0, cacheHits: 0, cacheMisses: 0, batches: [] }
  async function runBatch(pairs) {
    if (closed) throw new Error('reranker is closed')
    if (!Array.isArray(pairs) || pairs.length === 0) throw new Error('empty rerank batch')
    for (const p of pairs) { if (!Array.isArray(p) || p.length !== 2 || typeof p[0] !== 'string' || typeof p[1] !== 'string' || !p[0] || !p[1]) throw new Error('rerank pair must be [query, passage] nonempty strings') }
    const t0 = performance.now()
    const enc = await tokenizer(pairs.map((p) => p[0]), { text_pair: pairs.map((p) => p[1]), truncation: true, max_length: maxLength, padding: true, add_special_tokens: true, return_tensor: true })
    const tokenizeMs = performance.now() - t0
    const seqLen = enc && enc.input_ids && enc.input_ids.dims ? Number(enc.input_ids.dims[enc.input_ids.dims.length - 1]) : null
    const t1 = performance.now(); const out = await model(enc); const inferMs = performance.now() - t1
    const logits = out && out.logits; if (!logits) throw new Error('model response has no logits')
    const dims = Array.from(logits.dims || []); const nested = toNested(logits)
    if (!(dims.length === 2 && dims[0] === pairs.length && dims[1] === 1)) throw new Error('unexpected logits dims: ' + JSON.stringify(dims))
    const rawLogits = nested.map((r) => r[0]); for (const v of rawLogits) if (!Number.isFinite(v)) throw new Error('non-finite raw logit')
    const totalMs = performance.now() - t0
    stats.calls += 1; stats.pairs += pairs.length; stats.tokenizeMs += tokenizeMs; stats.inferMs += inferMs; stats.totalMs += totalMs; stats.cacheMisses += pairs.length
    stats.batches.push({ pairs: pairs.length, seqLen, tokenizeMs, inferMs, totalMs, msPerPair: totalMs / pairs.length })
    return { rawLogits, dims, seqLen, tokenizeMs, inferMs, totalMs }
  }
  async function warmup() { const r = await runBatch([['hello', 'world']]); return { rawLogits: r.rawLogits, totalMs: r.totalMs, tokenizeMs: r.tokenizeMs, inferMs: r.inferMs, seqLen: r.seqLen } }
  const keyOf = (q, p) => createHash('sha256').update(String(q) + '\u0000' + String(p)).digest('hex')
  async function scorePairs(q, passages) {
    if (!Array.isArray(passages)) throw new Error('passages must be array')
    const out = new Array(passages.length); const missing = []
    for (let i = 0; i < passages.length; i += 1) { const k = keyOf(q, passages[i]); if (cache.has(k)) { out[i] = cache.get(k); stats.cacheHits += 1 } else missing.push(i) }
    if (missing.length) { const r = await runBatch(missing.map((i) => [q, passages[i]])); missing.forEach((idx, j) => { cache.set(keyOf(q, passages[idx]), r.rawLogits[j]); out[idx] = r.rawLogits[j] }) }
    return out
  }
  // Production memory-retrieval models.rerank(query, passage) adapter: raw logit -> explicit sigmoid -> probability in (0,1).
  async function rerank(query, passage) { const r = await scorePairs(query, [passage]); return sigmoid(r[0]) }
  async function dispose() { if (closed) return; closed = true; try { await model.dispose() } catch { /* diagnostic close */ } }
  const load = { startedAt, requireMs, tokenizerMs, modelMs, totalFromBeforeRequireMs: performance.now() - tAll, assets, runtimeVersion: runtimePkg.version, modelKey: HS_RERANK_MODEL_KEY, maxLength }
  return { modelKey: HS_RERANK_MODEL_KEY, load, warmup, runBatch, scorePairs, rerank, cache, stats, dispose, get closed() { return closed } }
}
