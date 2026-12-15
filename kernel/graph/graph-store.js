/**
 * 图存储骨架（P1，计划书 §3.1 / §5）：双粒度节点 + 跨层指针，append-only，零模型。
 *
 * 节点两种粒度：
 *  - theme：主题节点，title + cSum（巩固摘要，P3 填）；
 *  - atomic：原子节点，statement（一条可指回原文的事实/经验/承诺/纠正）。
 * 版本：每次 put 追加一行，nodeId 的 version 递增；同 idempotencyKey 重复 put 不追加。
 * 指针：from=节点，to={event|page|node|theme}，role 表示来源/提及/因果/跨层；
 *       有 resolver 时记 resolved，没有则 resolved=null（未知，不假装已验证）。
 *
 * 布局：graph/nodes.jsonl、graph/pointers.jsonl；各自带 seq/prev/hash 链；单写者目录锁。
 */
import fs from 'node:fs'
import path from 'node:path'

import { acquireDirLock, canonicalJson, sha256Hex } from '../event/event-log.js'

export const GRAPH_STORE_VERSION = 1
export const NODE_GRANULARITIES = Object.freeze(['theme', 'atomic'])
export const POINTER_KINDS = Object.freeze(['event', 'page', 'node', 'theme'])
export const POINTER_ROLES = Object.freeze(['source', 'mention', 'causal', 'theme', 'cross', 'supports', 'contradicts'])

function graphError(code, message, extra) {
  const error = new Error(message)
  error.code = code
  if (extra) Object.assign(error, extra)
  return error
}

function splitLines(text) {
  const lines = text.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function readRecords(file) {
  let text = null
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
  if (text !== '' && !text.endsWith('\n')) {
    throw graphError('GRAPH_CORRUPT', 'graph log has an incomplete tail line: ' + file, { file })
  }
  const rows = []
  for (const line of splitLines(text)) {
    if (line === '') continue
    try {
      const value = JSON.parse(line)
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
      rows.push(value)
    } catch (error) {
      throw graphError('GRAPH_CORRUPT', 'bad graph line in ' + file + ': ' + (error && error.message ? error.message : error), { file })
    }
  }
  return rows
}

function tailState(records) {
  let seq = 0
  let hash = '0'.repeat(64)
  for (const record of records) {
    if (Number(record.seq) > seq) {
      seq = Number(record.seq)
      hash = String(record && record.hash ? record.hash : '')
    }
  }
  return { seq, hash: hash || '0'.repeat(64) }
}

function trimText(value, max) {
  if (value === undefined || value === null) return ''
  const text = String(value).trim()
  return text.length > max ? text.slice(0, max) : text
}

function normalizeNodeInput(input) {
  if (!input || typeof input !== 'object') throw graphError('NODE_INPUT_INVALID', 'node input must be an object')
  const granularity = String(input.granularity || '')
  if (!NODE_GRANULARITIES.includes(granularity)) {
    throw graphError('NODE_GRANULARITY_INVALID', 'granularity must be theme or atomic')
  }
  const title = trimText(input.title, 400)
  const statement = trimText(input.statement, 4000)
  if (granularity === 'theme' && title === '') throw graphError('NODE_TITLE_REQUIRED', 'theme node needs a title')
  if (granularity === 'atomic' && statement === '') throw graphError('NODE_STATEMENT_REQUIRED', 'atomic node needs a statement')
  const node = {
    granularity,
    kind: String(input.kind || (granularity === 'theme' ? 'theme' : 'fact')).slice(0, 60),
    title: title === '' ? null : title,
    statement: statement === '' ? null : statement,
    cSum: input.cSum === undefined || input.cSum === null ? null : String(input.cSum),
    attributes: input.attributes && typeof input.attributes === 'object' && !Array.isArray(input.attributes) ? input.attributes : {},
    pinned: input.pinned === true,
    validFrom: input.validFrom ? String(input.validFrom) : null,
    validTo: input.validTo ? String(input.validTo) : null,
  }
  return node
}

function nodeContentOf(value) {
  return {
    granularity: value.granularity,
    kind: value.kind,
    title: value.title === undefined ? null : value.title,
    statement: value.statement === undefined ? null : value.statement,
    cSum: value.cSum === undefined ? null : value.cSum,
    attributes: value.attributes && typeof value.attributes === 'object' ? value.attributes : {},
    pinned: value.pinned === true,
    validFrom: value.validFrom === undefined ? null : value.validFrom,
    validTo: value.validTo === undefined ? null : value.validTo,
  }
}

function normalizePointerInput(input) {
  if (!input || typeof input !== 'object') throw graphError('POINTER_INPUT_INVALID', 'pointer input must be an object')
  const from = String(input.from || '')
  const to = input.to && typeof input.to === 'object' ? input.to : null
  if (from === '') throw graphError('POINTER_FROM_REQUIRED', 'pointer from is required')
  if (!to || String(to.id || '') === '') throw graphError('POINTER_TO_REQUIRED', 'pointer to.id is required')
  const kind = String(to.kind || '')
  if (!POINTER_KINDS.includes(kind)) throw graphError('POINTER_KIND_INVALID', 'pointer kind must be one of ' + POINTER_KINDS.join('/'))
  const role = String(input.role || 'mention')
  if (!POINTER_ROLES.includes(role)) throw graphError('POINTER_ROLE_INVALID', 'pointer role must be one of ' + POINTER_ROLES.join('/'))
  const confidence = input.confidence === undefined || input.confidence === null
    ? null
    : Math.max(0, Math.min(1, Number(input.confidence)))
  return {
    from,
    to: { kind, id: String(to.id) },
    role,
    confidence: Number.isFinite(confidence) ? confidence : null,
    evidence: Array.isArray(input.evidence) ? [...new Set(input.evidence.map((item) => String(item)).filter((item) => item !== ''))] : [],
  }
}

export function openGraphStore(options = {}) {
  const root = path.resolve(String(options.root || ''))
  if (root === path.resolve('')) throw graphError('GRAPH_STORE_NO_ROOT', 'graph store root is required')
  const dir = path.join(root, 'graph')
  fs.mkdirSync(dir, { recursive: true })
  const releaseLock = options.lock === false ? function releaseNoop() {} : acquireDirLock(path.join(dir, 'writer.lock'), options)
  try {
    const nodesFile = path.join(dir, 'nodes.jsonl')
    const pointersFile = path.join(dir, 'pointers.jsonl')
    const nodeRecords = readRecords(nodesFile)
    const pointerRecords = readRecords(pointersFile)
    const nodeTail = tailState(nodeRecords)
    const pointerTail = tailState(pointerRecords)
    let nodeSeq = nodeTail.seq
    let nodeHash = nodeTail.hash
    let pointerSeq = pointerTail.seq
    let pointerHash = pointerTail.hash
    const nodes = new Map()
    for (const record of nodeRecords) {
      if (record.op !== 'put') continue
      if (!record.nodeId) continue
      const previous = nodes.get(record.nodeId)
      const materialized = {
        ...record.node,
        nodeId: record.nodeId,
        version: record.version,
        idempotencyKey: record.idempotencyKey || null,
        sourceEventIds: Array.isArray(record.sourceEventIds) ? record.sourceEventIds : [],
        updatedAt: record.ts,
        historyDepth: (previous ? previous.historyDepth : 0) + 1,
      }
      nodes.set(record.nodeId, materialized)
    }
    const edges = new Map()
    for (const record of pointerRecords) {
      if (record.op !== 'link') continue
      edges.set(record.edgeId, record)
    }
    // Windows 上以追加模式（'a'/'a+'）打开的句柄不支持 ftruncateSync（EPERM），
    // 回滚需要截断文件，因此用读写句柄并在每次追加时显式写到文件末尾。
    const appendFlag = fs.constants.O_RDWR | fs.constants.O_CREAT
    const nodesFd = fs.openSync(nodesFile, appendFlag, 0o666)
    const pointersFd = fs.openSync(pointersFile, appendFlag, 0o666)
    const checkpointToken = Symbol('graph-store-checkpoint')
    const now = typeof options.now === 'function' ? options.now : () => Date.now()
    const resolveRef = typeof options.resolveRef === 'function' ? options.resolveRef : null
    let closed = false

    function ensureOpen() {
      if (closed) throw graphError('GRAPH_STORE_CLOSED', 'graph store is closed')
    }

    function appendLine(fd, record, state) {
      const hash = sha256Hex(canonicalJson({ ...record, prev: state.hash }))
      const stored = { ...record, prev: state.hash, hash }
      const buffer = Buffer.from(JSON.stringify(stored) + '\n', 'utf8')
      // 显式写到当前文件末尾：读写句柄没有 O_APPEND 语义，单写者下 fstat 即真实末尾。
      const position = fs.fstatSync(fd).size
      const written = fs.writeSync(fd, buffer, 0, buffer.length, position)
      if (written !== buffer.length) {
        throw graphError('GRAPH_WRITE_INCOMPLETE', 'graph append wrote ' + written + ' of ' + buffer.length + ' bytes', { written, expected: buffer.length })
      }
      state.seq = record.seq
      state.hash = hash
      return stored
    }

    function putNode(input = {}) {
      ensureOpen()
      const node = normalizeNodeInput(input)
      const idempotencyKey = input.idempotencyKey === undefined || input.idempotencyKey === null ? null : String(input.idempotencyKey)
      const explicitId = input.nodeId ? String(input.nodeId) : ''
      let nodeId = explicitId
      if (nodeId === '') {
        const identity = idempotencyKey || node.title || node.statement
        nodeId = 'node_' + sha256Hex(canonicalJson({ granularity: node.granularity, kind: node.kind, identity })).slice(0, 32)
      }
      const existing = nodes.get(nodeId) || null
      if (existing) {
        const sameContent = canonicalJson(nodeContentOf(existing)) === canonicalJson(node)
        const sameKey = idempotencyKey === null ? existing.idempotencyKey === null : existing.idempotencyKey === idempotencyKey
        if (sameContent && sameKey) return { nodeId, version: existing.version, created: false, idempotent: true }
        if (idempotencyKey !== null && sameKey && !sameContent) {
          throw graphError('NODE_IDEMPOTENCY_CONFLICT', 'same idempotencyKey used with different node content: ' + idempotencyKey)
        }
      }
      const version = existing ? existing.version + 1 : 1
      const ts = new Date(now()).toISOString()
      const record = {
        v: GRAPH_STORE_VERSION,
        seq: nodeSeq + 1,
        ts,
        op: 'put',
        nodeId,
        version,
        idempotencyKey,
        actor: input.actor === undefined || input.actor === null ? 'system' : String(input.actor),
        sourceEventIds: Array.isArray(input.sourceEventIds) ? input.sourceEventIds.map((id) => String(id)) : [],
        node,
      }
      const stored = appendLine(nodesFd, record, { get seq() { return nodeSeq }, set seq(value) { nodeSeq = value }, get hash() { return nodeHash }, set hash(value) { nodeHash = value } })
      nodeRecords.push(stored)
      const materialized = {
        ...node,
        nodeId,
        version,
        idempotencyKey,
        sourceEventIds: record.sourceEventIds,
        updatedAt: ts,
        historyDepth: (existing ? existing.historyDepth : 0) + 1,
      }
      nodes.set(nodeId, materialized)
      return { nodeId, version, created: version === 1, idempotent: false, hash: stored.hash }
    }

    function getNode(nodeId) {
      const found = nodes.get(String(nodeId || ''))
      return found || null
    }

    function hasNode(nodeId) {
      return nodes.has(String(nodeId || ''))
    }

    function listNodes(rawOptions = {}) {
      const granularity = rawOptions.granularity ? String(rawOptions.granularity) : null
      const kind = rawOptions.kind ? String(rawOptions.kind) : null
      const limit = Math.max(1, Math.min(Number(rawOptions.limit) || 100, 10000))
      const offset = Math.max(0, Number(rawOptions.offset) || 0)
      const all = [...nodes.values()]
        .filter((node) => (granularity === null ? true : node.granularity === granularity))
        .filter((node) => (kind === null ? true : node.kind === kind))
        .sort((left, right) => String(left.updatedAt).localeCompare(String(right.updatedAt)))
      return { total: all.length, items: all.slice(offset, offset + limit) }
    }

    function nodeHistory(nodeId) {
      const wanted = String(nodeId || '')
      return nodeRecords.filter((record) => record.nodeId === wanted && record.op === 'put')
    }

    function linkPointer(input = {}) {
      ensureOpen()
      const normalized = normalizePointerInput(input)
      if (!nodes.has(normalized.from)) {
        throw graphError('POINTER_FROM_UNKNOWN', 'pointer from node does not exist: ' + normalized.from)
      }
      let resolved = null
      if (normalized.to.kind === 'node' || normalized.to.kind === 'theme') {
        resolved = nodes.has(normalized.to.id)
      } else if (resolveRef) {
        resolved = Boolean(resolveRef(normalized.to))
      }
      const identity = canonicalJson({ from: normalized.from, to: normalized.to, role: normalized.role })
      const edgeId = 'edge_' + sha256Hex(identity).slice(0, 32)
      const existing = edges.get(edgeId)
      if (existing) {
        return { edgeId, created: false, idempotent: true, resolved: existing.resolved === undefined ? null : existing.resolved }
      }
      const ts = new Date(now()).toISOString()
      const record = {
        v: GRAPH_STORE_VERSION,
        seq: pointerSeq + 1,
        ts,
        op: 'link',
        edgeId,
        ...normalized,
        resolved,
        actor: input.actor === undefined || input.actor === null ? 'system' : String(input.actor),
      }
      const state = { get seq() { return pointerSeq }, set seq(value) { pointerSeq = value }, get hash() { return pointerHash }, set hash(value) { pointerHash = value } }
      const stored = appendLine(pointersFd, record, state)
      edges.set(edgeId, { ...record, hash: stored.hash, prev: stored.prev })
      return { edgeId, created: true, idempotent: false, resolved }
    }

    function outgoing(nodeId) {
      const wanted = String(nodeId || '')
      return [...edges.values()].filter((edge) => edge.from === wanted)
    }

    function incoming(targetId) {
      const wanted = String(targetId || '')
      return [...edges.values()].filter((edge) => edge.to && edge.to.id === wanted)
    }

    function getEdge(edgeId) {
      return edges.get(String(edgeId || '')) || null
    }

    function listEdges(options = {}) {
      const role = options.role === undefined || options.role === null || options.role === '' ? '' : String(options.role)
      const limit = Math.max(1, Math.min(10000, Math.trunc(Number(options.limit) || 10000)))
      const all = [...edges.values()].filter((edge) => role === '' || edge.role === role)
      return { total: all.length, items: all.slice(0, limit) }
    }

    function unresolved() {
      return [...edges.values()].filter((edge) => edge.resolved === false)
    }

    function verify() {
      ensureOpen()
      const errors = []
      const checkChain = (records, label) => {
        let expected = 1
        let prev = '0'.repeat(64)
        for (const record of records) {
          if (Number(record.seq) !== expected) errors.push({ log: label, seq: record.seq, reason: 'seq mismatch: expected ' + expected })
          if (record.prev !== prev) errors.push({ log: label, seq: record.seq, reason: 'prev mismatch' })
          const { hash, ...rest } = record
          if (sha256Hex(canonicalJson(rest)) !== hash) errors.push({ log: label, seq: record.seq, reason: 'hash mismatch' })
          expected = Number(record.seq) + 1
          prev = String(hash || '')
        }
      }
      checkChain(readRecords(nodesFile), 'nodes')
      checkChain(readRecords(pointersFile), 'pointers')
      return { ok: errors.length === 0, nodes: nodes.size, edges: edges.size, errors }
    }

    function stats() {
      return {
        root,
        dir,
        nodes: nodes.size,
        themes: [...nodes.values()].filter((node) => node.granularity === 'theme').length,
        atomics: [...nodes.values()].filter((node) => node.granularity === 'atomic').length,
        edges: edges.size,
        unresolved: unresolved().length,
        nodeSeq,
        pointerSeq,
      }
    }

    function cloneMap(map) {
      const copy = new Map()
      for (const [key, value] of map) copy.set(key, value && typeof value === 'object' ? structuredClone(value) : value)
      return copy
    }

    /**
     * 同步事务检查点：记录两份日志的文件字节长度、已解析记录数、seq/hash 链尾，
     * 以及内存索引（nodes/edges Map）快照。单写者、同步写入区间内使用；
     * rollback(checkpoint) 把两份日志截回原字节长度并恢复内存状态，失败作业净零写入。
     */
    function checkpoint() {
      ensureOpen()
      return {
        [checkpointToken]: true,
        nodes: {
          size: fs.fstatSync(nodesFd).size,
          recordCount: nodeRecords.length,
          seq: nodeSeq,
          hash: nodeHash,
          map: cloneMap(nodes),
        },
        pointers: {
          size: fs.fstatSync(pointersFd).size,
          recordCount: pointerRecords.length,
          seq: pointerSeq,
          hash: pointerHash,
          map: cloneMap(edges),
        },
      }
    }

    function rollback(point) {
      ensureOpen()
      if (!point || point[checkpointToken] !== true) {
        throw graphError('GRAPH_CHECKPOINT_INVALID', 'rollback requires a checkpoint created by this graph store')
      }
      const failures = []
      try {
        fs.ftruncateSync(nodesFd, point.nodes.size)
      } catch (error) {
        failures.push({ log: 'nodes', code: error && error.code ? String(error.code) : 'UNKNOWN', message: error && error.message ? String(error.message) : String(error) })
      }
      try {
        fs.ftruncateSync(pointersFd, point.pointers.size)
      } catch (error) {
        failures.push({ log: 'pointers', code: error && error.code ? String(error.code) : 'UNKNOWN', message: error && error.message ? String(error.message) : String(error) })
      }
      if (failures.length > 0) {
        throw graphError('GRAPH_ROLLBACK_FAILED', 'graph rollback failed: ' + failures.map((item) => item.log + ':' + item.code).join(','), { errors: failures })
      }
      nodeRecords.length = point.nodes.recordCount
      pointerRecords.length = point.pointers.recordCount
      nodes.clear()
      for (const [key, value] of point.nodes.map) nodes.set(key, value)
      edges.clear()
      for (const [key, value] of point.pointers.map) edges.set(key, value)
      nodeSeq = point.nodes.seq
      nodeHash = point.nodes.hash
      pointerSeq = point.pointers.seq
      pointerHash = point.pointers.hash
      return true
    }

    function close() {
      if (closed) return
      closed = true
      try { fs.closeSync(nodesFd) } catch { /* ignore */ }
      try { fs.closeSync(pointersFd) } catch { /* ignore */ }
      releaseLock()
    }

    return { putNode, getNode, hasNode, listNodes, nodeHistory, linkPointer, outgoing, incoming, getEdge, listEdges, unresolved, verify, stats, checkpoint, rollback, close, root, dir }
  } catch (error) {
    releaseLock()
    throw error
  }
}

export default openGraphStore
