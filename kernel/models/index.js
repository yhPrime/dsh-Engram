/**
 * Local dual-model runtime for Engram (P0 lane).
 *
 * Models (CPU, ONNX):
 * - bi-encoder:  all-MiniLM-L6-v2            -> 384-dim sentence embedding
 * - cross-encoder: ms-marco-MiniLM-L-6-v2    -> relevance logit (rerank)
 *
 * Optional dependencies: `onnxruntime-node` and `@huggingface/tokenizers`.
 * Both are loaded lazily; if either is missing, `createLocalModels()` resolves
 * to an `available: false` object carrying a `reason` instead of throwing.
 * In that state `embed()` and `rerank()` return `null`, so callers fall back
 * (BM25 for anchoring, pure beta for rerank) and memory writes never block.
 *
 * Model files are expected under ENGRAM_MODELS_DIR (default
 * ~/.dsh/engram/models) with the fixed names in ARTIFACT_NAMES. The P0
 * benchmark workspace is self-contained and is not shipped.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const EMBED_DIM = 384

export const ARTIFACT_NAMES = Object.freeze({
  embedModel: 'model-minilm.onnx',
  embedTokenizer: 'tokenizer-minilm.json',
  embedConfig: 'tokenizer-config-minilm.json',
  rerankModel: 'model-rerank.onnx',
  rerankTokenizer: 'tokenizer-rerank.json',
  rerankConfig: 'tokenizer-config-rerank.json',
})

/** Default artifact directory; override with ENGRAM_MODELS_DIR or options.modelDir. */
export function defaultModelDir() {
  return process.env.ENGRAM_MODELS_DIR || path.join(homedir(), '.dsh', 'engram', 'models')
}

function unavailable(reason) {
  return Object.freeze({
    available: false,
    reason,
    info: null,
    async embed() { return null },
    async rerank() { return null },
    async warmup() {},
    async dispose() {},
  })
}

async function defaultRuntimeLoader() {
  const ortModule = await import('onnxruntime-node')
  const tokenizersModule = await import('@huggingface/tokenizers')
  return {
    ort: ortModule.default ?? ortModule,
    Tokenizer: tokenizersModule.Tokenizer,
  }
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function int64Tensor(ort, values, dims) {
  const data = new BigInt64Array(values.length)
  for (let i = 0; i < values.length; i++) data[i] = BigInt(values[i])
  return new ort.Tensor('int64', data, dims)
}

function encodeText(tokenizer, text, textPair, maxLength) {
  const enc = tokenizer.encode(text, {
    ...(textPair ? { text_pair: textPair } : {}),
    return_token_type_ids: true,
  })
  const ids = enc.ids.slice(0, maxLength)
  const mask = (enc.attention_mask || ids.map(() => 1)).slice(0, ids.length)
  const types = (enc.token_type_ids || ids.map(() => 0)).slice(0, ids.length)
  return { ids, mask, types }
}

function buildFeed(ort, inputNames, enc) {
  const shape = [1, enc.ids.length]
  const feed = {}
  if (inputNames.includes('input_ids')) feed.input_ids = int64Tensor(ort, enc.ids, shape)
  if (inputNames.includes('attention_mask')) feed.attention_mask = int64Tensor(ort, enc.mask, shape)
  if (inputNames.includes('token_type_ids')) feed.token_type_ids = int64Tensor(ort, enc.types, shape)
  return feed
}

/** Mean-pool over tokens (attention mask) then L2-normalize. */
function poolAndNormalize(raw, dims, mask, dim) {
  const data = raw.data
  if (!data || !dims || dims.length < 2) throw new Error('unexpected embedding output shape: ' + JSON.stringify(dims))
  if (dims.length === 2) {
    // Already a sentence embedding: [batch, dim].
    return normalize(data.slice(0, dim))
  }
  const seq = dims[1]
  const width = dims[2]
  if (width !== dim || seq !== mask.length) {
    throw new Error('unexpected embedding output dims: ' + JSON.stringify(dims) + ' mask=' + mask.length)
  }
  const sum = new Float32Array(width)
  let count = 0
  for (let t = 0; t < seq; t++) {
    if (!mask[t]) continue
    count++
    const base = t * width
    for (let d = 0; d < width; d++) sum[d] += data[base + d]
  }
  if (!count) throw new Error('empty attention mask')
  for (let d = 0; d < width; d++) sum[d] /= count
  return normalize(sum)
}

function normalize(vector) {
  let norm = 0
  for (let i = 0; i < vector.length; i++) norm += vector[i] * vector[i]
  norm = Math.sqrt(norm)
  if (!norm) return vector
  for (let i = 0; i < vector.length; i++) vector[i] /= norm
  return vector
}

function pickOutput(session, pattern) {
  const names = session.outputNames || []
  return names.find((name) => pattern.test(name)) || names[0]
}

export async function createLocalModels(options = {}) {
  const modelDir = options.modelDir || defaultModelDir()
  const names = ARTIFACT_NAMES
  const files = {}
  for (const [key, name] of Object.entries(names)) files[key] = path.join(modelDir, name)
  const missing = Object.entries(files)
    .filter(([, file]) => !existsSync(file))
    .map(([key, file]) => key + ' (' + file + ')')
  if (missing.length) return unavailable('model artifacts missing under ' + modelDir + ': ' + missing.join(', '))

  let runtime
  try {
    runtime = options.loadRuntime ? await options.loadRuntime() : await defaultRuntimeLoader()
  } catch (error) {
    return unavailable('runtime unavailable: ' + (error && error.message ? error.message : String(error)))
  }
  const ort = runtime && runtime.ort
  const Tokenizer = runtime && runtime.Tokenizer
  if (!ort || !ort.InferenceSession || typeof ort.InferenceSession.create !== 'function') {
    return unavailable('onnxruntime-node unavailable: InferenceSession.create missing')
  }
  if (typeof Tokenizer !== 'function') {
    return unavailable('@huggingface/tokenizers unavailable: Tokenizer export missing')
  }

  const numThreads = Number.isInteger(options.numThreads) ? options.numThreads : 0
  const maxLength = {
    embed: options.embedMaxLength || 256,
    rerank: options.rerankMaxLength || 512,
  }
  const sessionOptions = {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
    ...(numThreads > 0 ? { intraOpNumThreads: numThreads } : {}),
  }

  let embedSession
  let rerankSession
  try {
    const embedTokenizer = new Tokenizer(readJson(files.embedTokenizer), readJson(files.embedConfig))
    const rerankTokenizer = new Tokenizer(readJson(files.rerankTokenizer), readJson(files.rerankConfig))
    embedSession = await ort.InferenceSession.create(files.embedModel, sessionOptions)
    rerankSession = await ort.InferenceSession.create(files.rerankModel, sessionOptions)

    const embedOutput = pickOutput(embedSession, /last_hidden_state|sentence_embedding|token_embeddings|embeddings/i)
    const rerankOutput = pickOutput(rerankSession, /logits|scores|output/i)

    let lastEmbedDims = null
    let lastRerankDims = null

    const info = {
      modelDir,
      embedDim: EMBED_DIM,
      numThreads,
      embedOutput,
      rerankOutput,
      embedInputs: embedSession.inputNames,
      rerankInputs: rerankSession.inputNames,
      runtimeVersion: options.runtimeVersion || null,
    }

    async function embed(text) {
      const enc = encodeText(embedTokenizer, String(text), null, maxLength.embed)
      const feed = buildFeed(ort, embedSession.inputNames, enc)
      const results = await embedSession.run(feed)
      const output = results[embedOutput]
      lastEmbedDims = output.dims
      return poolAndNormalize(output, output.dims, enc.mask, EMBED_DIM)
    }

    async function rerank(query, passage) {
      const enc = encodeText(rerankTokenizer, String(query), String(passage), maxLength.rerank)
      const feed = buildFeed(ort, rerankSession.inputNames, enc)
      const results = await rerankSession.run(feed)
      const output = results[rerankOutput]
      lastRerankDims = output.dims
      const data = output.data
      if (!data || !data.length) throw new Error('empty rerank output')
      return Number(data[0])
    }

    async function warmup() {
      await embed('warmup sentence')
      await rerank('warmup query', 'warmup passage')
      info.embedOutputDims = lastEmbedDims
      info.rerankOutputDims = lastRerankDims
    }

    async function dispose() {
      if (embedSession && typeof embedSession.release === 'function') await embedSession.release()
      if (rerankSession && typeof rerankSession.release === 'function') await rerankSession.release()
      embedSession = null
      rerankSession = null
    }

    return { available: true, reason: null, info, embed, rerank, warmup, dispose }
  } catch (error) {
    if (embedSession && typeof embedSession.release === 'function') await embedSession.release().catch(() => {})
    if (rerankSession && typeof rerankSession.release === 'function') await rerankSession.release().catch(() => {})
    return unavailable('model init failed: ' + (error && error.message ? error.message : String(error)))
  }
}
