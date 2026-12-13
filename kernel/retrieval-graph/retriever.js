/**
 * 图检索（P4，计划书 §5）：锚定 → 一阶扩展 → E_cross 下钻 → k=10 → β 三因子。
 *
 * 设计约束：
 *  - 纯函数，不读写经验库；调用方给 openGraphStore 句柄；
 *  - 同步路径只用词面锚定（BM25 近似），模型不可用时也能跑；
 *  - 模型路径额外算 bi-encoder 余弦与 cross-encoder 重排，失败自动退回同步路径；
 *  - β 三因子：时间衰减、关系角色、边置信度；参数集中在本文件，标 inferred。
 *
 * 参数来源：计划书 §3.1 / §5；论文附录未取到具体指数，β=1.4/1.4/1.2 为计划书定值。
 */

export const GRAPH_RETRIEVAL_DEFAULTS = Object.freeze({
  betaTime: 1.4,
  betaRole: 1.4,
  betaConf: 1.2,
  halfLifeDays: 30,
  expansionDecay: 0.85,
  crossDecay: 0.5,
  causalDecay: 0.7,
  k: 10,
  anchorThemes: 5,
  anchorAtomics: 10,
  shortlist: 40,
  rerankTopN: 10,
})

export const ROLE_WEIGHT = Object.freeze({
  source: 1,
  theme: 1,
  supports: 1,
  causal: 0.9,
  mention: 0.8,
  cross: 0.7,
  contradicts: 0.6,
})

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000
}

function clamp01(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.max(0, Math.min(1, number))
}

function roleWeight(role) {
  return Object.prototype.hasOwnProperty.call(ROLE_WEIGHT, role) ? ROLE_WEIGHT[role] : 0.5
}

/** 词面 token：英文/数字词 + 中文二元组。 */
export function tokenizeGraphText(text) {
  const source = String(text === undefined || text === null ? '' : text).toLowerCase()
  const set = new Set()
  const latin = source.match(/[a-z0-9_]{2,}/g) || []
  for (const word of latin) set.add(word)
  for (const run of source.split(/[^\u4e00-\u9fff]+/u)) {
    if (run.length < 2) continue
    for (let index = 0; index < run.length - 1; index += 1) set.add(run.slice(index, index + 2))
  }
  return set
}

function nodeText(node) {
  if (!node || typeof node !== 'object') return ''
  const attributes = node.attributes && typeof node.attributes === 'object' ? node.attributes : {}
  const entities = Array.isArray(attributes.entities) ? attributes.entities.join(' ') : ''
  const pieces = [
    node.title,
    node.statement,
    node.cSum,
    attributes.intent,
    attributes.action,
    entities,
  ]
  return pieces.filter((item) => item !== undefined && item !== null && String(item) !== '').join(' ')
}

/** 查询覆盖度：查询 token 在节点文本中出现的比例；标题命中加权。 */
export function lexicalScore(queryTokens, node) {
  if (!(queryTokens instanceof Set) || queryTokens.size === 0) return 0
  const body = tokenizeGraphText(nodeText(node))
  const title = tokenizeGraphText(node && node.title ? node.title : '')
  let hits = 0
  let titleHits = 0
  for (const token of queryTokens) {
    if (body.has(token)) hits += 1
    if (title.has(token)) titleHits += 1
  }
  const score = (hits + titleHits * 0.5) / queryTokens.size
  return clamp01(score)
}

function cosine(left, right) {
  if (!left || !right || left.length !== right.length) return 0
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index]
    leftNorm += left[index] * left[index]
    rightNorm += right[index] * right[index]
  }
  if (leftNorm === 0 || rightNorm === 0) return 0
  return dot / Math.sqrt(leftNorm * rightNorm)
}

function recencyFactor(node, now, halfLifeDays) {
  const raw = node && (node.updatedAt || node.validFrom)
  const timestamp = raw ? Date.parse(String(raw)) : NaN
  if (!Number.isFinite(timestamp)) return 0.5
  const ageDays = Math.max(0, (now - timestamp) / 86400000)
  return Math.pow(0.5, ageDays / halfLifeDays)
}

function baseScoreOf(node, lexical, embeddingScores) {
  const embedding = embeddingScores instanceof Map ? embeddingScores.get(node.nodeId) : undefined
  if (Number.isFinite(embedding)) return clamp01(lexical * 0.6 + Math.max(0, embedding) * 0.4)
  return clamp01(lexical)
}

function improvedScore(candidate, nextRaw, decay, depth) {
  const next = nextRaw * Math.pow(decay, depth)
  const current = candidate.rawScore * Math.pow(decay, candidate.depth)
  return next > current
}

function addCandidate(map, node, base, depth, roleFactor, confFactor, path, via, decay) {
  if (!node || !node.nodeId) return
  const raw = clamp01(base) * roleFactor * confFactor
  const existing = map.get(node.nodeId)
  if (existing && !improvedScore(existing, clamp01(base), decay, depth)) return
  map.set(node.nodeId, {
    nodeId: node.nodeId,
    node,
    base: clamp01(base),
    rawScore: raw,
    depth,
    roleFactor: clamp01(roleFactor),
    confFactor: clamp01(confFactor),
    path: Array.isArray(path) ? path : [],
    via,
  })
}

/** 读全图索引（节点 + 边）；图大时由调用方限制 listNodes。 */
export function buildGraphIndex(graph, options = {}) {
  const limit = Math.max(1, Math.min(10000, Math.trunc(Number(options.limit) || 10000)))
  const themes = graph.listNodes({ granularity: 'theme', limit }).items || []
  const atomics = graph.listNodes({ granularity: 'atomic', limit }).items || []
  const edgeResult = typeof graph.listEdges === 'function'
    ? graph.listEdges({ limit: 10000 })
    : { items: [] }
  const edges = Array.isArray(edgeResult.items) ? edgeResult.items : []
  const byId = new Map()
  for (const node of [...themes, ...atomics]) byId.set(node.nodeId, node)
  const edgesFrom = new Map()
  const edgesTo = new Map()
  for (const edge of edges) {
    const from = String(edge.from || '')
    const to = edge.to && edge.to.id ? String(edge.to.id) : ''
    if (from !== '') {
      if (!edgesFrom.has(from)) edgesFrom.set(from, [])
      edgesFrom.get(from).push(edge)
    }
    if (to !== '') {
      if (!edgesTo.has(to)) edgesTo.set(to, [])
      edgesTo.get(to).push(edge)
    }
  }
  return { themes, atomics, edges, byId, edgesFrom, edgesTo }
}

function edgeConfidence(edge) {
  return edge && Number.isFinite(Number(edge.confidence)) ? clamp01(edge.confidence) : 0.7
}

function candidateScore(candidate, options) {
  const recency = recencyFactor(candidate.node, options.now, options.halfLifeDays)
  const score = candidate.rawScore
    * Math.pow(0.5 + 0.5 * recency, options.betaTime)
    * Math.pow(Math.max(0.01, candidate.roleFactor), options.betaRole)
    * Math.pow(Math.max(0.01, candidate.confFactor), options.betaConf)
  return {
    ...candidate,
    recency,
    score: round4(score),
    base: round4(candidate.base),
    roleFactor: round4(candidate.roleFactor),
    confFactor: round4(candidate.confFactor),
  }
}

/**
 * 同步图检索。
 * @returns {{candidates: Array, stats: object}}
 */
export function retrieveGraph(options = {}) {
  const graph = options.graph
  if (!graph) throw new Error('retrieveGraph needs graph')
  const query = String(options.query || '')
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now()
  const defaults = GRAPH_RETRIEVAL_DEFAULTS
  const settings = {
    betaTime: Number.isFinite(Number(options.betaTime)) ? Number(options.betaTime) : defaults.betaTime,
    betaRole: Number.isFinite(Number(options.betaRole)) ? Number(options.betaRole) : defaults.betaRole,
    betaConf: Number.isFinite(Number(options.betaConf)) ? Number(options.betaConf) : defaults.betaConf,
    halfLifeDays: Number.isFinite(Number(options.halfLifeDays)) ? Number(options.halfLifeDays) : defaults.halfLifeDays,
    expansionDecay: Number(options.expansionDecay) || defaults.expansionDecay,
    crossDecay: Number(options.crossDecay) || defaults.crossDecay,
    causalDecay: Number(options.causalDecay) || defaults.causalDecay,
    now,
  }
  const queryTokens = tokenizeGraphText(query)
  if (queryTokens.size === 0) return { candidates: [], themes: [], stats: { themes: 0, atomics: 0, edges: 0, anchors: 0 } }

  const index = buildGraphIndex(graph, { limit: options.nodeLimit })
  const embeddingScores = options.embeddingScores instanceof Map ? options.embeddingScores : null
  const precomputed = options.precomputedScores instanceof Map ? options.precomputedScores : null

  const themeScores = []
  for (const node of index.themes) {
    const lexical = precomputed && precomputed.has(node.nodeId) ? precomputed.get(node.nodeId) : lexicalScore(queryTokens, node)
    if (lexical <= 0) continue
    themeScores.push({ node, base: baseScoreOf(node, lexical, embeddingScores) })
  }
  themeScores.sort((left, right) => right.base - left.base)

  const atomicScores = []
  for (const node of index.atomics) {
    const lexical = precomputed && precomputed.has(node.nodeId) ? precomputed.get(node.nodeId) : lexicalScore(queryTokens, node)
    if (lexical <= 0) continue
    atomicScores.push({ node, base: baseScoreOf(node, lexical, embeddingScores) })
  }
  atomicScores.sort((left, right) => right.base - left.base)

  const candidates = new Map()
  const topThemes = themeScores.slice(0, defaults.anchorThemes)
  const topAtomics = atomicScores.slice(0, defaults.anchorAtomics)

  for (const item of topAtomics) {
    addCandidate(candidates, item.node, item.base, 0, 1, 1, [], 'atomic', settings.expansionDecay)
  }

  const addChildAtomics = (theme, base, depth, roleFactor, confFactor, path, via, decay) => {
    const outgoing = index.edgesFrom.get(theme.nodeId) || []
    for (const edge of outgoing) {
      if (edge.role !== 'theme' && edge.role !== 'source' && edge.role !== 'mention') continue
      const target = index.byId.get(edge.to && edge.to.id)
      if (!target || target.granularity !== 'atomic') continue
      const role = roleFactor * roleWeight(edge.role)
      const conf = confFactor * edgeConfidence(edge)
      addCandidate(candidates, target, base, depth, role, conf, [...path, edge.edgeId], via, decay)
    }
  }

  for (const theme of topThemes) {
    addChildAtomics(theme.node, theme.base * 0.9, 1, roleWeight('theme'), 1, [], 'theme', settings.expansionDecay)
    const outgoing = index.edgesFrom.get(theme.node.nodeId) || []
    for (const edge of outgoing) {
      if (edge.role !== 'cross') continue
      const neighbour = index.byId.get(edge.to && edge.to.id)
      if (!neighbour || neighbour.granularity !== 'theme') continue
      const crossRole = roleWeight('cross') * edgeConfidence(edge)
      addChildAtomics(neighbour, theme.base * settings.crossDecay, 2, crossRole, 1, [edge.edgeId], 'cross', settings.expansionDecay)
    }
  }

  if (candidates.size === 0 && index.themes.length > 0) {
    for (const theme of topThemes) {
      addCandidate(candidates, theme.node, theme.base * 0.8, 0, 1, 1, [], 'theme', settings.expansionDecay)
    }
  }

  for (const item of topAtomics) {
    const outgoing = index.edgesFrom.get(item.node.nodeId) || []
    for (const edge of outgoing) {
      if (!['causal', 'supports', 'contradicts', 'mention'].includes(edge.role)) continue
      const target = index.byId.get(edge.to && edge.to.id)
      if (!target || target.granularity !== 'atomic') continue
      addCandidate(candidates, target, item.base, 1, roleWeight(edge.role), edgeConfidence(edge), [edge.edgeId], 'causal', settings.causalDecay)
    }
  }

  const ranked = [...candidates.values()]
    .map((candidate) => candidateScore(candidate, settings))
    .sort((left, right) => right.score - left.score || left.nodeId.localeCompare(right.nodeId))
    .slice(0, defaults.k)

  return {
    candidates: ranked,
    themes: topThemes.map((item) => ({ nodeId: item.node.nodeId, title: item.node.title, kind: item.node.kind, score: round4(Number(item.base) || 0), node: item.node })),
    stats: {
      themes: index.themes.length,
      atomics: index.atomics.length,
      edges: index.edges.length,
      anchors: topThemes.length + topAtomics.length,
      returned: ranked.length,
      beta: { time: settings.betaTime, role: settings.betaRole, conf: settings.betaConf },
    },
  }
}

/** 生成 cross-encoder 用的 passage。 */
export function graphPassage(node) {
  if (!node || typeof node !== 'object') return ''
  const pieces = [node.title, node.statement, node.cSum]
  return pieces.filter((item) => item !== undefined && item !== null && String(item) !== '').join('\n')
}

function sigmoid(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0.5
  return 1 / (1 + Math.exp(-number))
}

/**
 * 带本地双模型的图检索：bi-encoder 余弦补锚定分，cross-encoder 重排 topN。
 * 任何一步模型失败都退回纯词面/纯 β，不抛错。
 */
export async function retrieveGraphWithModels(options = {}) {
  const graph = options.graph
  const models = options.models
  const query = String(options.query || '')
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now()
  if (!graph) throw new Error('retrieveGraphWithModels needs graph')
  if (!models || models.available !== true || typeof models.embed !== 'function') {
    return { ...retrieveGraph({ ...options, now }), rerank: 'none', modelFallback: true }
  }
  const index = buildGraphIndex(graph, { limit: options.nodeLimit })
  const queryTokens = tokenizeGraphText(query)
  const precomputedScores = new Map()
  const shortlist = []
  for (const node of [...index.themes, ...index.atomics]) {
    const score = lexicalScore(queryTokens, node)
    precomputedScores.set(node.nodeId, score)
    if (score > 0) shortlist.push({ node, score })
  }
  shortlist.sort((left, right) => right.score - left.score)
  const embeddingScores = new Map()
  try {
    const queryVector = await models.embed(query)
    if (queryVector) {
      for (const item of shortlist.slice(0, GRAPH_RETRIEVAL_DEFAULTS.shortlist)) {
        const vector = await models.embed(graphPassage(item.node))
        if (vector) embeddingScores.set(item.node.nodeId, cosine(queryVector, vector))
      }
    }
  } catch {
    // 嵌入失败：保持纯词面锚定。
  }
  const result = retrieveGraph({ ...options, graph, now, precomputedScores, embeddingScores })
  if (!result.candidates.length || typeof models.rerank !== 'function') {
    return { ...result, rerank: 'none' }
  }
  const reranked = []
  try {
    for (const candidate of result.candidates.slice(0, GRAPH_RETRIEVAL_DEFAULTS.rerankTopN)) {
      const logit = await models.rerank(query, graphPassage(candidate.node))
      const ce = logit === null || logit === undefined ? 0.5 : sigmoid(logit)
      reranked.push({
        ...candidate,
        rerankScore: round4(ce),
        score: round4(candidate.score * 0.4 + ce * 0.6),
      })
    }
  } catch {
    return { ...result, rerank: 'none', modelFallback: true }
  }
  reranked.sort((left, right) => right.score - left.score || left.nodeId.localeCompare(right.nodeId))
  return { ...result, candidates: reranked, rerank: 'cross-encoder' }
}

export default retrieveGraph
