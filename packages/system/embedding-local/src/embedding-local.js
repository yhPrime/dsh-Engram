// plan: local deterministic embedding provider + optional injected provider; no network or model downloads.
export class EmbeddingLocalError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'EmbeddingLocalError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const HASH_EMBEDDING_MODEL_ID = 'engram-hash-ngram-v1';
export const HASH_EMBEDDING_DIMENSION = 256;
const CJK_RUN = /^[\u3400-\u9fff]+$/u;
const CJK_SEARCH = /[\u3400-\u9fff]/u;

function normalized(text) { return String(text).normalize('NFKC').toLowerCase().replace(/[\u0000-\u001f\u007f]+/g, ' '); }

export function lexicalTerms(text) {
  if (typeof text !== 'string') throw new EmbeddingLocalError('EMBEDDING_INVALID', 'text must be a string');
  const terms = new Set();
  for (const match of normalized(text).matchAll(/[\u3400-\u9fff]+|[^\s\p{P}\p{S}]+/gu)) {
    const token = match[0];
    if (CJK_RUN.test(token)) {
      const chars = [...token];
      if (chars.length === 1) terms.add(chars[0]);
      for (let i = 0; i < chars.length - 1; i += 1) terms.add(chars[i] + chars[i + 1]);
    } else if (token.length > 0) terms.add(token);
  }
  return [...terms];
}

function addFeature(map, key, weight) { map.set(key, (map.get(key) ?? 0) + weight); }

export function featureWeights(text) {
  const weights = new Map();
  for (const match of normalized(text).matchAll(/[\u3400-\u9fff]+|[^\s\p{P}\p{S}]+/gu)) {
    const token = match[0];
    if (CJK_RUN.test(token)) {
      const chars = [...token];
      for (const ch of chars) addFeature(weights, 'u:' + ch, 0.25);
      for (let i = 0; i < chars.length - 1; i += 1) addFeature(weights, 'b:' + chars[i] + chars[i + 1], 0.8);
      for (let i = 0; i < chars.length - 2; i += 1) addFeature(weights, 't:' + chars[i] + chars[i + 1] + chars[i + 2], 0.3);
    } else {
      addFeature(weights, 'w:' + token, 1);
      for (let i = 0; i < token.length - 2; i += 1) addFeature(weights, 'g:' + token.slice(i, i + 3), 0.25);
    }
  }
  return weights;
}

function fnv1a(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return hash >>> 0;
}

export function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i += 1) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (na === 0 || nb === 0) return 0;
  return dot / Math.sqrt(na * nb);
}

export function hashEmbedding(text, dimension = HASH_EMBEDDING_DIMENSION) {
  if (typeof text !== 'string') throw new EmbeddingLocalError('EMBEDDING_INVALID', 'text must be a string');
  if (!Number.isSafeInteger(dimension) || dimension < 8 || dimension > 4096) throw new EmbeddingLocalError('EMBEDDING_INVALID', 'dimension must be an integer 8..4096');
  const vector = new Float64Array(dimension);
  for (const [feature, weight] of featureWeights(text)) {
    const hash = fnv1a(feature);
    const index = hash % dimension;
    vector[index] += ((hash >>> 31) === 0 ? -1 : 1) * weight;
  }
  let norm = 0;
  for (let i = 0; i < vector.length; i += 1) norm += vector[i] * vector[i];
  norm = Math.sqrt(norm);
  const result = new Array(dimension);
  for (let i = 0; i < dimension; i += 1) result[i] = norm === 0 ? 0 : vector[i] / norm;
  return Object.freeze(result);
}

export function createHashEmbeddingProvider({ dimension = HASH_EMBEDDING_DIMENSION } = {}) {
  if (!Number.isSafeInteger(dimension) || dimension < 8 || dimension > 4096) throw new EmbeddingLocalError('EMBEDDING_INVALID', 'dimension must be an integer 8..4096');
  return Object.freeze({ id: HASH_EMBEDDING_MODEL_ID, dimension, embed(text) { return hashEmbedding(text, dimension); } });
}
export const HASH_EMBEDDING_PROVIDER = createHashEmbeddingProvider();

export const EMBEDDING_SWITCHES = Object.freeze([
  Object.freeze({ id: 'retrieval.embedding', title: '本地向量嵌入', owner: 'embedding-local', group: '检索与披露/检索', default: true, effect: Object.freeze({ frontend: 'controls.retrieval.embedding', backend: 'embedding-local.enabled' }) }),
]);

function vectorArray(value, dimension) {
  if (!value || (typeof value !== 'object') || typeof value.length !== 'number' || value.length !== dimension) throw new EmbeddingLocalError('EMBEDDING_UNAVAILABLE', 'provider returned a vector with the wrong dimension');
  const array = Array.from(value);
  if (array.some((item) => typeof item !== 'number' || !Number.isFinite(item))) throw new EmbeddingLocalError('EMBEDDING_UNAVAILABLE', 'provider returned a non-finite vector');
  return array;
}

export class EmbeddingLocal {
  #provider;
  #switches;

  constructor({ switches, provider } = {}) {
    if (switches === undefined ? false : !switches || typeof switches.isEnabled !== 'function') throw new EmbeddingLocalError('EMBEDDING_INVALID', 'EmbeddingLocal needs featureSwitches');
    this.#switches = switches;
    this.#provider = provider === undefined ? HASH_EMBEDDING_PROVIDER : provider;
  }

  status() {
    const provider = this.#provider;
    const modelId = provider && typeof provider.id === 'string' && provider.id.trim().length > 0 ? provider.id : null;
    const dimension = provider && Number.isSafeInteger(provider.dimension) && provider.dimension >= 8 && provider.dimension <= 4096 ? provider.dimension : null;
    if (this.#switches && !this.#switches.isEnabled('retrieval.embedding')) return { available: false, code: 'EMBEDDING_DISABLED', reason: 'retrieval.embedding is disabled', modelId, dimension };
    if (!provider || typeof provider.embed !== 'function' || modelId === null || dimension === null) return { available: false, code: 'EMBEDDING_UNAVAILABLE', reason: 'no local embedding provider is configured', modelId, dimension };
    if (provider.available === false) return { available: false, code: 'EMBEDDING_UNAVAILABLE', reason: provider.reason ?? 'local embedding provider is unavailable', modelId, dimension };
    return { available: true, code: null, reason: null, modelId, dimension };
  }

  embed(text) {
    const state = this.status();
    if (!state.available) throw new EmbeddingLocalError('EMBEDDING_UNAVAILABLE', state.reason, { status: state });
    if (typeof text !== 'string') throw new EmbeddingLocalError('EMBEDDING_INVALID', 'text must be a string');
    let raw;
    try { raw = this.#provider.embed(text); } catch (error) { throw new EmbeddingLocalError('EMBEDDING_UNAVAILABLE', 'embedding provider failed: ' + (error && error.message ? error.message : String(error)), { cause: error }); }
    const dimension = state.dimension;
    const vector = vectorArray(raw, dimension);
    let norm = 0;
    for (const value of vector) norm += value * value;
    norm = Math.sqrt(norm);
    const normalizedVector = Object.freeze(vector.map((value) => (norm === 0 ? 0 : value / norm)));
    return Object.freeze({ modelId: state.modelId, dimension, vector: normalizedVector });
  }

  embedMany(texts) {
    if (!Array.isArray(texts)) throw new EmbeddingLocalError('EMBEDDING_INVALID', 'texts must be an array');
    return texts.map((text) => this.embed(text));
  }

  similarity(a, b) {
    const left = this.embed(a); const right = this.embed(b);
    if (left.dimension !== right.dimension) throw new EmbeddingLocalError('EMBEDDING_UNAVAILABLE', 'embeddings use different dimensions');
    return cosineSimilarity(left.vector, right.vector);
  }
}
