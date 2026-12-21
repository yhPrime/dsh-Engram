/**
 * Read-only adapters for the legacy text store. Nothing in this module opens a
 * writer, creates a directory, repairs a manifest, or touches .exp in place.
 * Legacy graph logs are verified with the same canonical hash rules as
 * kernel/graph/graph-store.js before their records become import candidates.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { canonicalJson, sha256Hex } from '../event/event-log.js'

export const ZERO_HASH = '0'.repeat(64)
export const LEGACY_NODE_KEYS = Object.freeze(['granularity', 'kind', 'title', 'statement', 'cSum', 'attributes', 'pinned', 'validFrom', 'validTo'])
export const LEGACY_EDGE_ROLES = Object.freeze(['source', 'mention', 'causal', 'theme', 'cross', 'supports', 'contradicts'])
export const LEGACY_EDGE_KINDS = Object.freeze(['event', 'page', 'node', 'theme'])
export const M1_CORRUPT_PAGE_POLICIES = Object.freeze(['strict', 'quarantine'])
export const M1_QUARANTINED_PAGE_STATUS = 'quarantined, not imported as valid'
const HEX64 = /^[0-9a-f]{64}$/

export function migrationError(code, message, details) {
  const error = new Error(message)
  error.code = code
  if (details !== undefined) error.details = details
  return error
}

export function sha256Bytes(value) { return crypto.createHash('sha256').update(value).digest('hex') }

export function legacyRel(dataDir, file) {
  return path.relative(path.resolve(dataDir), file).split(path.sep).join('/')
}

function readLogFile(file, stream) {
  let bytes
  try { bytes = fs.readFileSync(file) } catch (error) {
    if (error && error.code === 'ENOENT') return { records: [], exists: false, bytes: 0, sha256: sha256Bytes(Buffer.alloc(0)) }
    throw migrationError('LEGACY_GRAPH_UNREADABLE', 'legacy ' + stream + ' log cannot be read: ' + file, { cause: String(error && error.message) })
  }
  return { bytes, exists: true, records: null, sha256: sha256Bytes(bytes) }
}

function parseJsonLine(line, stream, lineNo) {
  try { return JSON.parse(line) } catch (error) {
    throw migrationError('LEGACY_GRAPH_INVALID_JSON', stream + ' line ' + lineNo + ' is not valid JSON', { stream, line: lineNo })
  }
}

function invalidRecord(stream, lineNo, why, extra) {
  return migrationError('LEGACY_GRAPH_INVALID_RECORD', stream + ' line ' + lineNo + ': ' + why, { stream, line: lineNo, ...(extra || {}) })
}

function verifyChain(records, stream) {
  let prev = ZERO_HASH
  let seq = 0
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    const line = i + 1
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw invalidRecord(stream, line, 'record is not an object')
    if (record.v !== 1) throw invalidRecord(stream, line, 'unsupported record version')
    if (!Number.isInteger(record.seq) || record.seq !== seq + 1) throw invalidRecord(stream, line, 'seq must be contiguous from 1')
    if (typeof record.ts !== 'string' || record.ts === '') throw invalidRecord(stream, line, 'ts must be a non-empty string')
    if (typeof record.prev !== 'string' || record.prev !== prev) throw invalidRecord(stream, line, 'prev does not match the preceding record hash')
    if (typeof record.hash !== 'string' || !HEX64.test(record.hash)) throw invalidRecord(stream, line, 'hash is not a sha256 hex digest')
    const { hash, ...unsigned } = record
    if (sha256Hex(canonicalJson(unsigned)) !== hash) throw invalidRecord(stream, line, 'record hash does not match its canonical content')
    seq = record.seq
    prev = hash
  }
  return { seq, hash: prev }
}

function validateNode(node, stream, line) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) throw invalidRecord(stream, line, 'node must be an object')
  const keys = Object.keys(node)
  const missing = LEGACY_NODE_KEYS.filter((key) => !Object.prototype.hasOwnProperty.call(node, key))
  const extra = keys.filter((key) => !LEGACY_NODE_KEYS.includes(key))
  if (missing.length || extra.length) throw invalidRecord(stream, line, 'node has fields this importer cannot carry losslessly', { missing, extra })
  if (!['theme', 'atomic'].includes(node.granularity)) throw invalidRecord(stream, line, 'node granularity is unsupported')
  if (typeof node.kind !== 'string' || node.kind === '') throw invalidRecord(stream, line, 'node kind must be a non-empty string')
  for (const key of ['title', 'statement', 'cSum', 'validFrom', 'validTo']) {
    if (node[key] !== null && typeof node[key] !== 'string') throw invalidRecord(stream, line, 'node.' + key + ' must be a string or null')
  }
  if (!node.attributes || typeof node.attributes !== 'object' || Array.isArray(node.attributes)) throw invalidRecord(stream, line, 'node.attributes must be an object')
  if (typeof node.pinned !== 'boolean') throw invalidRecord(stream, line, 'node.pinned must be boolean')
  if (node.granularity === 'theme' && !(typeof node.title === 'string' && node.title !== '')) throw invalidRecord(stream, line, 'theme node title is required')
  if (node.granularity === 'atomic' && !(typeof node.statement === 'string' && node.statement !== '')) throw invalidRecord(stream, line, 'atomic node statement is required')
}

function validateNodeRecord(record, stream, line, versions) {
  if (record.op !== 'put') throw migrationError('LEGACY_GRAPH_UNSUPPORTED_OP', stream + ' line ' + line + ': unsupported graph op ' + String(record.op), { stream, line })
  if (typeof record.nodeId !== 'string' || record.nodeId === '') throw invalidRecord(stream, line, 'nodeId is required')
  if (!Number.isInteger(record.version) || record.version < 1) throw invalidRecord(stream, line, 'version must be a positive integer')
  const expected = (versions.get(record.nodeId) || 0) + 1
  if (record.version !== expected) throw invalidRecord(stream, line, 'node version is not contiguous (expected ' + expected + ')')
  if (record.actor !== null && typeof record.actor !== 'string') throw invalidRecord(stream, line, 'actor must be a string or null')
  if (record.idempotencyKey !== undefined && record.idempotencyKey !== null && typeof record.idempotencyKey !== 'string') throw invalidRecord(stream, line, 'idempotencyKey must be a string or null')
  if (record.sourceEventIds !== undefined && !Array.isArray(record.sourceEventIds)) throw invalidRecord(stream, line, 'sourceEventIds must be an array')
  validateNode(record.node, stream, line)
  versions.set(record.nodeId, record.version)
}

function validatePointerRecord(record, stream, line, edgeIds) {
  if (record.op !== 'link') throw migrationError('LEGACY_GRAPH_UNSUPPORTED_OP', stream + ' line ' + line + ': unsupported graph op ' + String(record.op), { stream, line })
  if (typeof record.edgeId !== 'string' || record.edgeId === '') throw invalidRecord(stream, line, 'edgeId is required')
  if (edgeIds.has(record.edgeId)) throw migrationError('LEGACY_GRAPH_DUPLICATE_EDGE', stream + ' line ' + line + ': duplicate edgeId cannot be represented losslessly', { stream, line, edgeId: record.edgeId })
  edgeIds.add(record.edgeId)
  if (typeof record.from !== 'string' || record.from === '') throw invalidRecord(stream, line, 'from is required')
  const to = record.to
  if (!to || typeof to !== 'object' || Array.isArray(to) || Object.keys(to).sort().join(',') !== 'id,kind' || typeof to.id !== 'string' || to.id === '' || !LEGACY_EDGE_KINDS.includes(to.kind)) throw invalidRecord(stream, line, 'to must be {kind,id} with a supported kind')
  if (!LEGACY_EDGE_ROLES.includes(record.role)) throw invalidRecord(stream, line, 'unsupported pointer role')
  if (record.confidence !== null && record.confidence !== undefined && (typeof record.confidence !== 'number' || !Number.isFinite(record.confidence) || record.confidence < 0 || record.confidence > 1)) throw invalidRecord(stream, line, 'confidence must be null or within 0..1')
  if (record.evidence !== undefined && (!Array.isArray(record.evidence) || record.evidence.some((item) => typeof item !== 'string'))) throw invalidRecord(stream, line, 'evidence must be an array of strings')
  if (record.resolved !== null && typeof record.resolved !== 'boolean') throw invalidRecord(stream, line, 'resolved must be true, false, or null')
  if (record.actor !== null && record.actor !== undefined && typeof record.actor !== 'string') throw invalidRecord(stream, line, 'actor must be a string or null')
}

/**
 * Verify and decode one legacy append-only log. Empty/absent logs are valid
 * empty streams; an unterminated tail, blank-line-tolerant otherwise, is not.
 */
export function readLegacyTextLog(file, stream) {
  const opened = readLogFile(file, stream)
  const result = { stream, file: path.basename(file), exists: opened.exists, bytes: opened.bytes, sha256: opened.sha256, records: [], recordCount: 0, tail: { seq: 0, hash: ZERO_HASH } }
  if (!opened.exists) return result
  const text = opened.bytes.toString('utf8')
  if (Buffer.from(text, 'utf8').length !== opened.bytes.length || (text.length > 0 && !text.endsWith('\n'))) {
    throw migrationError('LEGACY_GRAPH_INCOMPLETE_TAIL', stream + ' log has invalid UTF-8 or an unterminated tail')
  }
  const records = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === '') continue
    records.push(parseJsonLine(lines[i], stream, i + 1))
  }
  result.tail = verifyChain(records, stream)
  result.records = records
  result.recordCount = records.length
  return result
}

export function materializeLegacyGraph(nodesLog, pointersLog) {
  const nodes = new Map()
  const versions = new Map()
  for (const record of nodesLog.records) validateNodeRecord(record, 'nodes', record.seq, versions)
  const edges = new Map()
  const edgeIds = new Set()
  for (const record of pointersLog.records) validatePointerRecord(record, 'pointers', record.seq, edgeIds)
  for (const record of nodesLog.records) {
    const previous = nodes.get(record.nodeId)
    nodes.set(record.nodeId, {
      ...record.node,
      nodeId: record.nodeId,
      version: record.version,
      idempotencyKey: record.idempotencyKey || null,
      sourceEventIds: Array.isArray(record.sourceEventIds) ? record.sourceEventIds : [],
      updatedAt: record.ts,
      historyDepth: previous ? previous.historyDepth + 1 : 1,
    })
  }
  for (const record of pointersLog.records) {
    if (!nodes.has(record.from)) throw migrationError('LEGACY_GRAPH_ORPHAN_EDGE', 'pointer ' + record.edgeId + ' starts at a node absent from the legacy graph', { edgeId: record.edgeId, from: record.from, seq: record.seq })
    edges.set(record.edgeId, {
      ...record,
      confidence: record.confidence === undefined ? null : record.confidence,
      evidence: Array.isArray(record.evidence) ? record.evidence : [],
      resolved: record.resolved === undefined ? null : record.resolved,
      actor: record.actor === undefined ? null : record.actor,
    })
  }
  return { nodes, edges }
}

/**
 * Pure byte-level read of legacy GAM files; the result is a detached snapshot
 * that can be compared with SQLite projections after staging.
 */
export function readLegacyGraph(dataDir) {
  const dir = path.join(dataDir, 'gam', 'graph')
  const nodes = readLegacyTextLog(path.join(dir, 'nodes.jsonl'), 'nodes')
  const pointers = readLegacyTextLog(path.join(dir, 'pointers.jsonl'), 'pointers')
  const view = materializeLegacyGraph(nodes, pointers)
  // Keep the verified append-only logs distinct from the latest-state Maps.
  return { nodesLog: nodes, pointersLog: pointers, nodes: view.nodes, edges: view.edges }
}

/**
 * Scan page envelopes under gam/pages/<shard>/<sha>.json without rewriting them.
 * Default policy is strict fail-closed. Only an explicit operator opt-in
 * (`corruptPagePolicy: 'quarantine'`) classifies content-hash mismatches as
 * quarantined originals: they are excluded from the valid-page inventory and
 * never rewritten. Malformed JSON or envelope identities remain fatal errors.
 * Diagnostics contain paths, sizes and hashes only, never page text.
 */
export function readLegacyPageInventory(dataDir, options = {}) {
  const policy = options && options.corruptPagePolicy !== undefined ? options.corruptPagePolicy : 'strict'
  if (!M1_CORRUPT_PAGE_POLICIES.includes(policy)) {
    throw migrationError('LEGACY_PAGE_POLICY_INVALID', 'corruptPagePolicy must be "strict" (default) or "quarantine"')
  }
  const root = path.join(dataDir, 'gam', 'pages')
  const pages = []
  const quarantined = []
  const mismatches = []
  let scannedFiles = 0
  let shards = []
  try { shards = fs.readdirSync(root, { withFileTypes: true }) } catch (error) {
    if (error && error.code === 'ENOENT') return { policy, pages, quarantined, scannedFiles, validFiles: 0 }
    throw migrationError('LEGACY_PAGES_UNREADABLE', 'cannot list legacy pages: ' + String(error && error.message))
  }
  for (const shard of shards.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (!shard.isDirectory() || !/^[0-9a-f]{2}$/.test(shard.name)) continue
    const dir = path.join(root, shard.name)
    for (const name of fs.readdirSync(dir).sort()) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue
      const file = path.join(dir, name)
      scannedFiles++
      const stat = fs.lstatSync(file)
      if (!stat.isFile()) throw migrationError('LEGACY_PAGE_NON_FILE', 'legacy page is not a regular file: ' + name)
      const bytes = fs.readFileSync(file)
      let meta
      try { meta = JSON.parse(bytes.toString('utf8')) } catch { throw migrationError('LEGACY_PAGE_INVALID', 'legacy page is not valid JSON: ' + name) }
      const expected = name.slice(0, 64)
      if (!meta || typeof meta !== 'object' || Array.isArray(meta) || typeof meta.text !== 'string' || meta.sha256 !== expected || meta.pageId !== 'page_' + expected) {
        throw migrationError('LEGACY_PAGE_INVALID', 'legacy page envelope identity is invalid: ' + name)
      }
      const actual = sha256Hex(meta.text)
      if (actual !== expected) {
        const item = {
          status: M1_QUARANTINED_PAGE_STATUS, importedAsValid: false, reason: 'content-hash-mismatch',
          relPath: legacyRel(dataDir, file), expectedHash: expected, actualHash: actual,
          fileBytes: bytes.length, fileSha256: sha256Bytes(bytes), envelopeBytes: Number.isFinite(meta.bytes) ? meta.bytes : null,
          rawTextBytes: Buffer.byteLength(meta.text, 'utf8'),
        }
        if (policy === 'quarantine') { quarantined.push(item); continue }
        mismatches.push(item)
        continue
      }
      pages.push({ relPath: legacyRel(dataDir, file), meta, fileSha256: sha256Bytes(bytes), fileBytes: bytes.length, rawBytes: Buffer.byteLength(meta.text, 'utf8'), contentHash: expected })
    }
  }
  if (mismatches.length) {
    const first = mismatches[0]
    throw migrationError('LEGACY_PAGE_HASH_MISMATCH',
      'legacy page content verification failed for ' + mismatches.length + ' page(s); first expected ' + first.expectedHash + ' actual ' + first.actualHash + ' at ' + first.relPath + '; backend not switched and source untouched; operator may explicitly set corruptPagePolicy:"quarantine" to isolate unreadable pages without importing them as valid',
      { policy: 'strict', corruptPages: mismatches.length, first: { ...first } })
  }
  return { policy, pages, quarantined, scannedFiles, validFiles: pages.length }
}

/** Backward-compatible valid-page accessor. Explicit quarantine callers should use readLegacyPageInventory. */
export function readLegacyPages(dataDir, options = {}) {
  return readLegacyPageInventory(dataDir, options).pages
}

/** Read optional legacy JSON registries as raw bytes plus parsed value. */
export function readLegacyJson(dataDir, relPath) {
  const file = path.join(dataDir, ...relPath.split('/'))
  let bytes
  try { bytes = fs.readFileSync(file) } catch (error) {
    if (error && error.code === 'ENOENT') return { relPath, exists: false, bytes: 0, sha256: null, value: null }
    throw error
  }
  let value
  try { value = JSON.parse(bytes.toString('utf8')) } catch { throw migrationError('LEGACY_REGISTRY_INVALID', 'legacy registry is not valid JSON: ' + relPath) }
  return { relPath, exists: true, bytes: bytes.length, sha256: sha256Bytes(bytes), value }
}

export function legacyGraphRecordCounts(view) {
  return { nodesRaw: view.nodesLog.recordCount, pointersRaw: view.pointersLog.recordCount, nodesCurrent: view.nodes.size, edgesCurrent: view.edges.size }
}
