/**
 * Isolated child entry for the OPTIONAL experimental local EmbeddingGemma
 * producer. It is forked by embedding-local-provider.js only; never import
 * this file in the host process. Loading onnxruntime-node/sharp inside the
 * Electron host risks native DLL collisions with the host's libvips.
 *
 * Child reads only the explicitly configured, parent-verified model directory
 * and the third-party @huggingface/transformers runtime. Remote model loading
 * is disabled. No user memory, store, credential or network code lives here.
 */
'use strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'

if (typeof process.send !== 'function') process.exit(0)
const send = (m) => { try { process.send(m) } catch { /* parent gone */ } }
const errText = (e) => { try { return String(e && e.message ? e.message : e).slice(0, 500) } catch { return 'unknown error' } }
let cfg
try { cfg = JSON.parse(process.env.M3_EMBED_LOCAL_CHILD_CFG || '{}') } catch { cfg = {} }
const RUNTIME_DIR = typeof cfg.runtimeDir === 'string' ? cfg.runtimeDir : ''
const MODEL_DIR = typeof cfg.modelDir === 'string' ? cfg.modelDir : ''
const MODEL_ID = 'embeddinggemma-300m'
const DIM = 768
const MAX_CHARS = Number.isInteger(cfg.maxInputChars) && cfg.maxInputChars >= 16 && cfg.maxInputChars <= 480 ? cfg.maxInputChars : 480
const MAX_TOKENS = Number.isInteger(cfg.maxInputTokens) && cfg.maxInputTokens >= 8 && cfg.maxInputTokens <= 1536 ? cfg.maxInputTokens : 1024

let extractor = null
let tokenizer = null
let loadMs = null
function ensureLoaded() {
  if (extractor) return Promise.resolve()
  if (ensureLoaded.promise) return ensureLoaded.promise
  ensureLoaded.promise = (async () => {
    if (!RUNTIME_DIR || !MODEL_DIR || cfg.modelId !== MODEL_ID || cfg.dtype !== 'q8' || cfg.pooling !== 'mean') {
      const e = new Error('invalid child configuration'); e.code = 'M3_EMBEDDING_CHILD_CONFIG'; throw e
    }
    const started = performance.now()
    const req = createRequire(path.join(RUNTIME_DIR, 'package.json'))
    const mod = req('@huggingface/transformers')
    if (!mod || !mod.env) throw new Error('transformers module/env unavailable')
    mod.env.allowRemoteModels = false
    mod.env.allowLocalModels = true
    extractor = await mod.pipeline('feature-extraction', MODEL_DIR, { dtype: 'q8', session_options: { enableMemPattern: false } })
    tokenizer = extractor && extractor.tokenizer ? extractor.tokenizer : null
    if (!tokenizer) throw new Error('tokenizer unavailable from pipeline')
    const probe = await tokenizer('probe', { truncation: true, max_length: MAX_TOKENS })
    if (!probe || !probe.input_ids) throw new Error('tokenizer probe produced no input_ids')
    loadMs = Math.round(performance.now() - started)
  })()
  return ensureLoaded.promise
}

function clipChars(text) {
  const chars = Array.from(text)
  if (chars.length <= MAX_CHARS) return { text, chars: chars.length, clipped: false }
  return { text: chars.slice(0, MAX_CHARS).join(''), chars: MAX_CHARS, clipped: true }
}
function countTokens(enc) {
  const ids = enc && enc.input_ids
  if (!ids) return null
  const dims = ids.dims
  if (Array.isArray(dims) && dims.length >= 2) return Number(dims[dims.length - 1])
  const data = ids.data || ids
  return typeof data.length === 'number' ? data.length : null
}
async function inferOne(text) {
  await ensureLoaded()
  const started = performance.now()
  const cut = clipChars(String(text == null ? '' : text))
  const counted = await tokenizer(cut.text, { truncation: true, max_length: MAX_TOKENS })
  const tokens = countTokens(counted)
  if (!Number.isFinite(tokens) || tokens < 1 || tokens > MAX_TOKENS) {
    const e = new Error('tokenized input is outside the bounded budget'); e.code = 'M3_EMBEDDING_INPUT_TOKEN_LIMIT'; throw e
  }
  const result = await extractor([cut.text], { pooling: 'mean', normalize: true, truncation: true, max_length: MAX_TOKENS })
  const data = result && result[0] && result[0].data
  if (!data || data.length !== DIM) { const e = new Error('unexpected embedding dimension'); e.code = 'M3_EMBEDDING_CHILD_BAD_VECTOR'; throw e }
  const out = new Array(DIM)
  let sum = 0
  for (let i = 0; i < DIM; i += 1) {
    const x = Number(data[i]); if (!Number.isFinite(x)) { const e = new Error('non-finite embedding component'); e.code = 'M3_EMBEDDING_CHILD_BAD_VECTOR'; throw e }
    out[i] = x; sum += x * x
  }
  const norm = Math.sqrt(sum)
  if (!(norm > 0) || !Number.isFinite(norm)) { const e = new Error('embedding norm is not positive'); e.code = 'M3_EMBEDDING_CHILD_BAD_VECTOR'; throw e }
  for (let i = 0; i < DIM; i += 1) out[i] /= norm
  return { vector: out, dim: DIM, tokens, inputChars: cut.chars, clipped: cut.clipped, durationMs: Math.round(performance.now() - started) }
}

// Single worker, strictly serial inference. Parent-side backpressure bounds the
// number of outstanding messages; cancellation skips queued or late work.
const queue = []
const cancelled = new Set()
let pumping = false
async function pump() {
  if (pumping) return
  pumping = true
  try {
    while (queue.length > 0) {
      const job = queue.shift()
      if (cancelled.delete(job.id)) continue
      try {
        const r = await inferOne(job.text)
        if (cancelled.delete(job.id)) continue
        send({ id: job.id, ok: true, type: 'embedded', ...r })
      } catch (e) {
        if (cancelled.delete(job.id)) continue
        send({ id: job.id, ok: false, type: 'embedded', stage: 'infer', code: e && typeof e.code === 'string' ? e.code : 'M3_EMBEDDING_INFER_FAILED', error: errText(e) })
      }
      await new Promise((resolve) => setImmediate(resolve))
    }
  } finally { pumping = false }
}

process.on('message', (msg) => {
  if (!msg || typeof msg.id !== 'number' || typeof msg.type !== 'string') return
  if (msg.type === 'shutdown') { process.exit(0) }
  if (msg.type === 'cancel') {
    cancelled.add(msg.id)
    for (let i = queue.length - 1; i >= 0; i -= 1) if (queue[i].id === msg.id) queue.splice(i, 1)
    return
  }
  if (msg.type === 'warmup') {
    ensureLoaded().then(() => send({ id: msg.id, ok: true, type: 'ready', loadMs, dim: DIM }), (e) => send({ id: msg.id, ok: false, stage: 'load', code: (e && e.code) || 'M3_EMBEDDING_CHILD_LOAD_FAILED', error: errText(e) }))
    return
  }
  if (msg.type === 'embed') {
    queue.push({ id: msg.id, text: typeof msg.text === 'string' ? msg.text : '' })
    void pump()
  }
})
process.on('disconnect', () => process.exit(0))
process.on('uncaughtException', (e) => { send({ type: 'fatal', code: 'M3_EMBEDDING_CHILD_FATAL', error: errText(e) }); setTimeout(() => process.exit(1), 20) })
process.on('unhandledRejection', (e) => { send({ type: 'fatal', code: 'M3_EMBEDDING_CHILD_FATAL', error: errText(e) }); setTimeout(() => process.exit(1), 20) })
