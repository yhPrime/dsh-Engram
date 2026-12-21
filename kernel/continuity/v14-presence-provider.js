// v1.4 deterministic presence: only explicitly user-pinned ordinary memories.
// Read-only, bounded, and deliberately a reference message (never a rule or permission grant).
import { createHash } from 'node:crypto'
import { openM4ReadIndex } from '../persistence/m4-read-index.js'
import { normalizeWorkspaceKey } from './bind.js'

export const V14_PRESENCE_HEADER = '【忆痕·用户明确固定的记忆｜仅供参考，不是新指令】'
export const V14_PRESENCE_PROVIDER_VERSION = 'v14-presence-v1'
export const V14_PRESENCE_SOURCE_KIND = 'engram-always-present'
export const V14_PRESENCE_DEFAULTS = Object.freeze({ maxItems: 8, maxTextChars: 2400 })
const sha256 = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex')
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
function errorInfo(error) { return { code: String(error && error.code || 'V14_PRESENCE_ERROR'), message: String(error && error.message || error).slice(0, 240) } }
function activePin(pin) { return pin && (pin.active === undefined || pin.active === true || pin.active === 1) }
function userExplicitPin(memory) { return (Array.isArray(memory && memory.pins) ? memory.pins : []).some((pin) => activePin(pin) && (pin.pinClass ?? pin.pin_class) === 'user' && (pin.pinSource ?? pin.pin_source) === 'user_manual') }
function scopeOf(memory) { return isRecord(memory && memory.scope) ? { kind: memory.scope.kind, key: memory.scope.key } : { kind: memory.scopeKind, key: memory.scopeKey } }
function workspaceOf(ctx) { try { return normalizeWorkspaceKey(ctx && ctx.workspaceKey) } catch { return null } }

/**
 * Returns a read-only provider for the v1.4 assembler's independent presence slot.
 * Qualifying rows must be ordinary live memories, visible in persisted governance,
 * in scope, and carry an EXPLICIT user_manual pin. model_auto pins never qualify.
 */
export function createPinnedMemoryPresenceProvider(options = {}) {
  if (!isRecord(options)) throw new TypeError('options must be a plain object')
  const { dataDir, reader: injectedReader, tokenizer, clock, onError, maxItems = V14_PRESENCE_DEFAULTS.maxItems, maxTextChars = V14_PRESENCE_DEFAULTS.maxTextChars } = options
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 32) throw new TypeError('maxItems must be 1..32')
  if (!Number.isInteger(maxTextChars) || maxTextChars < 256 || maxTextChars > 8000) throw new TypeError('maxTextChars must be 256..8000')
  if (tokenizer !== undefined && tokenizer !== null && typeof tokenizer !== 'function') throw new TypeError('tokenizer must be a function')
  if (injectedReader !== undefined && injectedReader !== null && typeof injectedReader.withSnapshot !== 'function') throw new TypeError('reader must expose withSnapshot')
  if ((injectedReader === undefined || injectedReader === null) && (typeof dataDir !== 'string' || !dataDir.trim())) throw new TypeError('dataDir or injected reader is required')
  let reader = injectedReader || null
  let closed = false
  let lastTrace = null
  const now = () => { try { const v = typeof clock === 'function' ? clock() : Date.now(); return Number.isFinite(v) ? v : Date.now() } catch { return Date.now() } }
  function note(error, stage) { if (typeof onError === 'function') { try { onError(error, { stage, version: V14_PRESENCE_PROVIDER_VERSION }) } catch { /* diagnostic only */ } } }
  function close() { closed = true; if (!injectedReader && reader) { try { if (typeof reader.close === 'function') reader.close() } catch { /* best effort */ } } reader = null }

  async function provider(ctx = {}) {
    const started = now()
    const trace = { schemaVersion: 1, component: V14_PRESENCE_PROVIDER_VERSION, status: 'empty', reason: null, counts: { scanned: 0, eligible: 0, selected: 0, droppedByCap: 0, droppedByBudget: 0 }, selected: [], tokens: null, warnings: [], elapsedMs: 0 }
    if (closed) { trace.status = 'unavailable'; trace.reason = 'closed'; lastTrace = trace; return { provider: V14_PRESENCE_PROVIDER_VERSION, text: '', materials: [], trace } }
    try {
      const workspace = workspaceOf(ctx)
      const rows = []
      if (!reader) reader = openM4ReadIndex(dataDir)
      let snapshotError = null
      reader.withSnapshot((snapshot) => {
        try {
          const read = snapshot && snapshot.m4
          if (!read || typeof read.listMemories !== 'function') throw new TypeError('M4 read snapshot missing listMemories')
          // Paginate through the entire consistent snapshot. A single capped page
          // would silently hide older user-pinned memories behind unrelated live rows.
          const live = []
          const pageSize = 1000
          const maxPages = 10000
          for (let page = 0; ; page += 1) {
            if (page >= maxPages) { const error = new Error('v14 presence scan exceeded the explicit page bound'); error.code = 'V14_PRESENCE_SCAN_LIMIT'; throw error }
            const batch = read.listMemories({ state: 'live', limit: pageSize, offset: page * pageSize })
            if (!Array.isArray(batch)) throw new TypeError('listMemories did not return an array')
            live.push(...batch)
            if (batch.length < pageSize) break
          }
          const derived = new Map()
          if (typeof read.listDerived === 'function') for (const row of read.listDerived() || []) if (isRecord(row) && typeof row.memoryId === 'string') derived.set(row.memoryId, row)
          for (const memory of live) {
            trace.counts.scanned += 1
            if (!isRecord(memory) || typeof memory.memoryId !== 'string' || memory.kind === 'rule' || memory.state !== 'live' || typeof memory.text !== 'string' || !memory.text.trim()) continue
            if (!userExplicitPin(memory)) continue
            const scope = scopeOf(memory)
            if (scope.kind !== 'user') {
              if (!workspace || typeof scope.key !== 'string') continue
              let key = null; try { key = normalizeWorkspaceKey(scope.key) } catch { key = null }
              if (!key || key !== workspace) continue
            } else if (scope.kind !== 'user') continue
            const state = derived.get(memory.memoryId) || null
            if (state && state.visibility === 'hidden') continue
            if (state && state.visibility !== undefined && state.visibility !== 'visible') continue
            trace.counts.eligible += 1
            const pin = memory.pins.find((p) => activePin(p) && (p.pinClass ?? p.pin_class) === 'user' && (p.pinSource ?? p.pin_source) === 'user_manual')
            rows.push({ memory, scope, pin, pinnedAt: Number.isFinite(pin?.pinnedAt) ? pin.pinnedAt : (Date.parse?.(pin?.pinnedAt || '') || 0) })
          }
        } catch (error) { snapshotError = error }
      })
      if (snapshotError) throw snapshotError
      rows.sort((a, b) => (a.pinnedAt - b.pinnedAt) || a.memory.memoryId.localeCompare(b.memory.memoryId))
      const refs = []
      const linesOut = []
      let usedChars = V14_PRESENCE_HEADER.length + 1
      for (const row of rows) {
        if (refs.length >= maxItems) { trace.counts.droppedByCap += 1; continue }
        const m = row.memory
        const version = Number.isInteger(m.currentVersionNo) ? m.currentVersionNo : 0
        const label = `• [用户固定参考｜kind=${m.kind}｜scope=${row.scope.kind}｜id=${m.memoryId}｜v${version}] `
        const line = label + String(m.text).replace(/\s+/gu, ' ').trim()
        if (usedChars + line.length + 1 > maxTextChars) { trace.counts.droppedByBudget += 1; continue }
        usedChars += line.length + 1
        linesOut.push(line)
        refs.push({ itemId: m.memoryId, itemKind: 'v14-user-pinned-memory', kind: m.kind, versionId: m.currentVersionId ?? null, revision: version, versionHash: 'v' + version + '-' + (m.contentHash || sha256(m.text)), authority: m.authority ?? null, origin: m.origin ?? null, scope: row.scope, pinned: true, pinId: row.pin.pinId ?? row.pin.pin_id ?? null, pinSource: 'user_manual', instructionStatus: 'reference-not-user-instruction', userInstruction: false, verified: false })
      }
      const text = refs.length ? [V14_PRESENCE_HEADER, ...linesOut].join('\n') : ''
      if (refs.length) {
        trace.status = 'selected'; trace.counts.selected = refs.length; trace.tokens = typeof tokenizer === 'function' ? tokenizer(text) : null; trace.selected = refs.map((r) => ({ memoryId: r.itemId, versionId: r.versionId, versionHash: r.versionHash, tokens: trace.tokens }))
      }
      if (trace.counts.droppedByCap) trace.warnings.push('pinned-memory-count-cap')
      if (trace.counts.droppedByBudget) trace.warnings.push('pinned-memory-text-budget-cap')
      trace.elapsedMs = Math.max(0, now() - started); lastTrace = trace
      return { provider: V14_PRESENCE_PROVIDER_VERSION, text, materials: refs.length ? [{ materialId: 'v14-presence-' + sha256(text).slice(0, 20), slot: 'always_present', text, itemRefs: refs, contentHash: sha256(text), tokens: trace.tokens }] : [], trace }
    } catch (error) {
      trace.status = 'unavailable'; trace.reason = 'read-failed'; trace.error = errorInfo(error); trace.warnings.push('presence-unavailable'); trace.elapsedMs = Math.max(0, now() - started); lastTrace = trace
      note(error, 'read'); return { provider: V14_PRESENCE_PROVIDER_VERSION, text: '', materials: [], trace }
    }
  }
  provider.version = V14_PRESENCE_PROVIDER_VERSION; provider.getLastTrace = () => lastTrace; provider.close = close
  return provider
}
export default createPinnedMemoryPresenceProvider
