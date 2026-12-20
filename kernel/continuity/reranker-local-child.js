/**
 * Isolated, offline CPU child for the OPTIONAL M3 cross-encoder reranker.
 * Loaded only by reranker-local-provider.js via fork(); never imported by the host.
 * No default paths, no network downloads, no packed weights: the parent passes
 * explicit trusted directories. The model is loaded lazily on the first request.
 * Output is the raw single logit per (query, candidate) pair, query FIRST. It is
 * not a calibrated probability and this module never invents one.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'

const PREFIX = 'M3_RERANK_'
const fail = (code, message, extra = {}) => Object.assign(new Error(String(message || code).slice(0, 500)), { code: code.startsWith(PREFIX) ? code : PREFIX + 'INFER_FAILED', ...extra })
const short = (error) => { try { return String(error && error.message ? error.message : error).slice(0, 400) } catch { return 'unknown error' } }

class RerankChildError extends Error {
  constructor(code, message, details) { super(String(message || code).slice(0, 500)); this.name = 'RerankChildError'; this.code = code; this.details = details }
}
const cerr = (code, message, details) => new RerankChildError(code, message, details)
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const within = (root, child) => { const rel = path.relative(root, child); return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) }

async function digestFile(file) {
  return await new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = fs.createReadStream(file, { highWaterMark: 1024 * 1024 })
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function checkFile(rootInput, relative, expected, label) {
  let root
  try { root = await fsp.realpath(rootInput) } catch { throw cerr(PREFIX + 'MODEL_INTEGRITY', label + ' root is unavailable', { stage: 'verify', asset: label, issue: 'root-unavailable' }) }
  const rootStat = await fsp.stat(root).catch(() => null)
  if (!rootStat || !rootStat.isDirectory()) throw cerr(PREFIX + 'MODEL_INTEGRITY', label + ' root is not a directory', { stage: 'verify', asset: label, issue: 'root-not-directory' })
  const lexical = path.resolve(root, relative)
  if (!within(root, lexical)) throw cerr(PREFIX + 'MODEL_INTEGRITY', label + ' path escapes its configured root', { stage: 'verify', asset: label, issue: 'path-escape' })
  let real
  try { real = await fsp.realpath(lexical) } catch { throw cerr(PREFIX + 'MODEL_INTEGRITY', label + ' file is missing', { stage: 'verify', asset: label, issue: 'missing' }) }
  if (!within(root, real)) throw cerr(PREFIX + 'MODEL_INTEGRITY', label + ' symlink escapes its configured root', { stage: 'verify', asset: label, issue: 'symlink-escape' })
  const stat = await fsp.stat(real).catch(() => null)
  if (!stat || !stat.isFile()) throw cerr(PREFIX + 'MODEL_INTEGRITY', label + ' is not a regular file', { stage: 'verify', asset: label, issue: 'not-file' })
  if (stat.size !== expected.bytes) throw cerr(PREFIX + 'MODEL_INTEGRITY', label + ' size does not match the pinned digest manifest', { stage: 'verify', asset: label, issue: 'size-mismatch', expectedBytes: expected.bytes, actualBytes: stat.size })
  let sha256
  try { sha256 = await digestFile(real) } catch (error) { throw cerr(PREFIX + 'MODEL_INTEGRITY', label + ' could not be read: ' + short(error), { stage: 'verify', asset: label, issue: 'read-failed' }) }
  if (sha256 !== expected.sha256) throw cerr(PREFIX + 'MODEL_INTEGRITY', label + ' SHA-256 does not match the pinned manifest', { stage: 'verify', asset: label, issue: 'sha256-mismatch', expectedSha256: expected.sha256, actualSha256: sha256 })
  return { ok: true, asset: label, bytes: stat.size, sha256, root }
}

function toNested(tensor) {
  if (!tensor) return null
  if (Array.isArray(tensor)) return tensor
  if (typeof tensor.tolist === 'function') return tensor.tolist()
  const dims = Array.from(tensor.dims || [])
  const data = Array.from(tensor.data || [])
  function build(offset, level) {
    if (level === dims.length) return { value: data[offset], next: offset + 1 }
    const arr = []; let pos = offset
    for (let i = 0; i < dims[level]; i += 1) { const r = build(pos, level + 1); arr.push(r.value); pos = r.next }
    return { value: arr, next: pos }
  }
  return dims.length ? build(0, 0).value : data
}

if (typeof process.send === 'function') startChild()

function startChild() {
  const send = (message) => { try { if (process.send && process.connected) process.send(message) } catch { /* parent gone */ } }
  let cfg
  try { cfg = JSON.parse(process.env.M3_RERANK_LOCAL_CHILD_CFG || '') } catch { cfg = null }
  if (!isRecord(cfg) || cfg.schemaVersion !== 1) { send({ type: 'fatal', code: 'M3_RERANK_CONFIG_INVALID', error: 'missing or invalid child configuration' }); process.exitCode = 1; return }

  let mod = null; let tokenizer = null; let model = null; let integrity = null
  let loading = null
  let ready = false
  let loadSnapshot = null

  async function load() {
    const started = performance.now()
    if (!isRecord(cfg.expectedAssets) || !isRecord(cfg.expectedAssets.onnxModel) || !isRecord(cfg.expectedAssets.tokenizer)) throw cerr('M3_RERANK_CONFIG_INVALID', 'expected asset digests are missing', { stage: 'config' })
    const onnx = await checkFile(cfg.modelDir, 'onnx/model.onnx', cfg.expectedAssets.onnxModel, 'onnxModel')
    const tokenizerFile = await checkFile(cfg.tokenizerDir, 'tokenizer.json', cfg.expectedAssets.tokenizer, 'tokenizer')
    const verifyMs = performance.now() - started
    try {
      const req = createRequire(path.join(cfg.runtimeDir, 'package.json'))
      mod = req('@huggingface/transformers')
    } catch (error) { throw cerr('M3_RERANK_LOAD_FAILED', 'cannot load installed @huggingface/transformers runtime: ' + short(error), { stage: 'require' }) }
    if (!mod || !mod.env || typeof mod.AutoTokenizer?.from_pretrained !== 'function' || typeof mod.AutoModelForSequenceClassification?.from_pretrained !== 'function') throw cerr('M3_RERANK_LOAD_FAILED', 'installed runtime lacks the required offline cross-encoder exports', { stage: 'require' })
    mod.env.allowRemoteModels = false
    mod.env.allowLocalModels = true
    mod.env.useFSCache = true
    if (typeof cfg.cacheDir === 'string') mod.env.cacheDir = cfg.cacheDir
    mod.env.localModelPath = path.dirname(cfg.modelDir)
    const tTok = performance.now()
    try { tokenizer = await mod.AutoTokenizer.from_pretrained(cfg.tokenizerDir, { local_files_only: true }) } catch (error) { throw cerr('M3_RERANK_LOAD_FAILED', 'cannot load local tokenizer: ' + short(error), { stage: 'tokenizer' }) }
    const tokenizerMs = performance.now() - tTok
    const tModel = performance.now()
    try {
      model = await mod.AutoModelForSequenceClassification.from_pretrained(cfg.modelDir, { local_files_only: true, subfolder: 'onnx', dtype: 'fp32', device: 'cpu', use_external_data_format: false, session_options: { enableMemPattern: false } })
    } catch (error) { throw cerr('M3_RERANK_LOAD_FAILED', 'cannot load local ONNX reranker: ' + short(error), { stage: 'model' }) }
    const modelMs = performance.now() - tModel
    if (!tokenizer || typeof tokenizer !== 'function' || !model || typeof model !== 'function') throw cerr('M3_RERANK_LOAD_FAILED', 'loaded tokenizer/model is not callable', { stage: 'model' })
    // A tiny query-first warmup exercises tokenization, tensor conversion and logits.
    const warm = await runBatch('warmup probe', ['warmup passage'])
    if (warm.scores.length !== 1 || !Number.isFinite(warm.scores[0])) throw cerr('M3_RERANK_BAD_OUTPUT', 'warmup did not produce one finite raw logit', { stage: 'warmup' })
    integrity = Object.freeze({ onnxModel: Object.freeze({ ...onnx, ok: true }), tokenizer: Object.freeze({ ...tokenizerFile, ok: true }), verifyMs: Math.round(verifyMs), verifiedBeforeLoad: true })
    ready = true
    loadSnapshot = Object.freeze({ loadMs: performance.now() - started, tokenizerMs, modelMs, verifyMs, warmupMs: warm.totalMs })
    return { ...loadSnapshot, integrity, packages: packageVersions(cfg.runtimeDir) }
  }

  function packageVersions(runtimeDir) {
    const out = {}
    try { out.transformers = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'node_modules/@huggingface/transformers/package.json'), 'utf8')).version || null } catch { out.transformers = null }
    try { out.onnxruntime = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'node_modules/onnxruntime-node/package.json'), 'utf8')).version || null } catch { out.onnxruntime = null }
    return out
  }

  async function ensureLoaded() {
    if (ready) return
    if (!loading) loading = load().catch((error) => { loading = null; throw error })
    await loading
  }

  async function runBatch(query, passages) {
    const t0 = performance.now()
    const enc = await tokenizer(passages.map(() => query), { text_pair: passages.slice(), truncation: true, max_length: cfg.maxLength, padding: true, add_special_tokens: true, return_tensor: true })
    const tokenizeMs = performance.now() - t0
    if (!enc) throw cerr('M3_RERANK_BAD_OUTPUT', 'tokenizer returned no encoding', { stage: 'tokenize' })
    let tokenCount = null
    if (enc.input_ids && enc.input_ids.dims) { const dims = Array.from(enc.input_ids.dims); if (dims.length >= 2) tokenCount = dims.reduce((a, b) => a * b, 1) }
    const t1 = performance.now()
    const out = await model(enc)
    const inferMs = performance.now() - t1
    const logits = out && out.logits
    if (!logits) throw cerr('M3_RERANK_BAD_OUTPUT', 'model response has no logits', { stage: 'inference' })
    const dims = logits && logits.dims ? Array.from(logits.dims) : null
    let rows
    if (dims) {
      if (dims.length !== 2 || dims[0] !== passages.length || dims[1] !== 1) throw cerr('M3_RERANK_BAD_OUTPUT', 'unexpected logits dims: ' + JSON.stringify(dims), { stage: 'inference', dims })
      rows = toNested(logits)
    } else if (Array.isArray(logits)) rows = logits.map((row) => Array.isArray(row) ? row : [row])
    else throw cerr('M3_RERANK_BAD_OUTPUT', 'model logits have an unsupported shape', { stage: 'inference' })
    if (!Array.isArray(rows) || rows.length !== passages.length) throw cerr('M3_RERANK_BAD_OUTPUT', 'model returned the wrong number of rows', { stage: 'inference' })
    const scores = rows.map((row, index) => {
      if (!Array.isArray(row) || row.length !== 1) throw cerr('M3_RERANK_BAD_OUTPUT', 'expected exactly one raw logit per pair at row ' + index, { stage: 'inference' })
      const value = row[0]
      if (typeof value !== 'number' || !Number.isFinite(value)) throw cerr('M3_RERANK_BAD_OUTPUT', 'model returned a non-finite raw logit at row ' + index, { stage: 'inference' })
      return value
    })
    return { scores, tokenizeMs, inferMs, totalMs: performance.now() - t0, sequenceLength: dims ? dims[1] : null, tokenCount }
  }

  let busy = false
  const queue = []
  async function handle(msg) {
    if (msg.type === 'shutdown') { setImmediate(() => process.exit(0)); return }
    if (!Number.isInteger(msg.id)) return
    if (msg.type === 'warmup') {
      try {
        await ensureLoaded()
        send({ id: msg.id, ok: true, type: 'ready', ...loadSnapshot, integrity, packages: packageVersions(cfg.runtimeDir), model: { modelId: cfg.modelId, modelVersion: cfg.modelVersion }, output: { type: 'raw-logit', calibrated: false } })
      } catch (error) {
        send({ id: msg.id, ok: false, code: error && error.code || 'M3_RERANK_LOAD_FAILED', error: short(error), stage: error && error.details && error.details.stage || error && error.stage || 'load' })
      }
      return
    }
    if (msg.type === 'scorePairs') {
      try {
        await ensureLoaded()
        const started = performance.now()
        if (typeof msg.query !== 'string' || !Array.isArray(msg.candidates)) throw cerr('M3_RERANK_INVALID_INPUT', 'child received invalid scorePairs payload', { stage: 'input' })
        const r = await runBatch(msg.query, msg.candidates)
        send({ id: msg.id, ok: true, type: 'scored', rawLogits: r.scores, tokenizeMs: r.tokenizeMs, inferMs: r.inferMs, totalMs: r.totalMs, childElapsedMs: performance.now() - started, sequenceLength: r.sequenceLength, tokenCount: r.tokenCount })
      } catch (error) {
        send({ id: msg.id, ok: false, code: error && error.code || 'M3_RERANK_INFER_FAILED', error: short(error), stage: error && error.details && error.details.stage || error && error.stage || 'score' })
      }
    }
  }
  async function pump() {
    if (busy) return
    busy = true
    try {
      while (queue.length) {
        const msg = queue.shift()
        try { await handle(msg) } catch (error) {
          send({ id: msg && msg.id, ok: false, code: error && error.code || 'M3_RERANK_INFER_FAILED', error: short(error), stage: 'child' })
        }
      }
    } finally { busy = false }
  }
  process.on('message', (msg) => { if (!isRecord(msg)) return; if (msg.type === 'shutdown') { setImmediate(() => process.exit(0)); return } queue.push(msg); void pump() })
  process.on('uncaughtException', (error) => { send({ type: 'fatal', code: 'M3_RERANK_CHILD_FATAL', error: short(error) }); setImmediate(() => process.exit(1)) })
  process.on('unhandledRejection', (error) => { send({ type: 'fatal', code: 'M3_RERANK_CHILD_FATAL', error: short(error) }); setImmediate(() => process.exit(1)) })
  process.on('disconnect', () => process.exit(0))
}
