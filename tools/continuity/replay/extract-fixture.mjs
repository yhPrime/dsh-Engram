/**
 * 仅人工重新取证用的来源脚本：从显式传入的本地会话日志/usage 与只读隔离的临时库副本，提取脱敏小夹具。
 * - 不被常规回放/测试导入或调用；所有源路径必填，没有隐式真实库默认路径。
 * - 不写来源 .exp、sessions 或 profile；来源库只交给 createIsolatedCopy，再读临时副本。
 * - 生成的 mini-exp 只保留决定本次被动召回读数的记录/图节点，不含 sessionId/cwd/opaque 元数据。
 * - 用法见 tools/continuity/replay/README.md。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { createIsolatedCopy, replayConversation } from './replay-core.mjs'
import { readStore, visibleExperiences, writeStore } from '../../../kernel/store.js'
import { FLAT_LAYOUT } from '../../../kernel/shard-paths.js'
import { passiveQueryVariants } from '../../../kernel/passive-recall.js'
import { retrieveV2 } from '../../../kernel/retrieval.js'
import { openGraphStore } from '../../../kernel/graph/graph-store.js'
import { retrieveGraph } from '../../../kernel/retrieval-graph/retriever.js'

const repo = path.resolve(import.meta.dirname, '../../..')
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex')
const sum = (rows) => rows.reduce((a, b) => a + b, 0)
const PRIVATE_PATTERNS = [
  /session-[0-9a-f]{8}-[0-9a-f-]{27,}/gi,
  /C:[\\/]Users[\\/][^\s"']+/gi,
  /\/home\/[^\s"']+/gi,
  /rpcId/gi,
  /tail-encrypted:/gi,
]

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    if (!key.startsWith('--')) throw new Error('unexpected argument ' + key)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) throw new Error('missing value for ' + key)
    out[key.slice(2)] = value
    i += 1
  }
  return out
}

function loadSessionEvents(root, sessionId) {
  const found = fs.readdirSync(root).map((d) => path.join(root, d, sessionId, 'session.v4.jsonl.zstd')).filter((p) => fs.existsSync(p))
  if (found.length !== 1) throw new Error('expect exactly one session log, got ' + found.length)
  return zlib.zstdDecompressSync(fs.readFileSync(found[0])).toString('utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

function textOf(content) {
  return Array.isArray(content) ? content.filter((x) => x && x.type === 'text').map((x) => x.text).join('') : String(content || '')
}

function classifyEvents(events, usageRows) {
  const counts = {}
  let currentTurn = 0
  const humanByTurn = new Map()
  const injections = []
  const runtimeContexts = []
  const turnEnds = []
  const rootByTurn = {}
  const ptcByTurn = {}
  const tokensByTurn = {}
  const rootNames = {}
  const ptcNames = {}
  let compactionEvents = []
  for (const event of events) {
    counts[event.type] = (counts[event.type] || 0) + 1
    if (/compact/i.test(event.type)) compactionEvents.push({ seq: event.seq, type: event.type })
    if (event.type === 'turn/start') { currentTurn = Number(event.data.turn); continue }
    if (event.type === 'user/message') {
      const data = event.data || {}
      const kind = data.source && data.source.kind
      if (kind === 'user') {
        const row = humanByTurn.get(currentTurn) || []
        row.push({ seq: event.seq, text: textOf(data.content) })
        humanByTurn.set(currentTurn, row)
      } else if (kind === 'engram-passive-recall') {
        const text = textOf(data.content)
        injections.push({
          turn: currentTurn, seq: event.seq, ids: data.source.ids || [], memoryIds: data.source.memoryIds || [],
          chars: data.source.chars, textChars: Array.from(text).length, textSha256: sha256(text),
          fingerprint: data.source.fingerprint || '', mode: data.source.mode || null, form: data.source.form || null,
        })
      } else if (kind === 'runtime-context') {
        const text = textOf(data.content)
        const marker = 'Current Timeline plan (turn-start state, not a new request): '
        const markerIndex = text.indexOf(marker)
        let plan = null
        if (markerIndex >= 0) {
          const line = text.slice(markerIndex + marker.length).split('\n')[0]
          try { plan = JSON.parse(line) } catch { plan = null }
        }
        runtimeContexts.push({
          seq: event.seq, turn: currentTurn, hasTimelinePlan: plan !== null,
          ...(plan ? { timeline: {
            selectedTree: plan.selectedTree || null,
            trees: Array.isArray(plan.trees) ? plan.trees.map((tree) => ({
              id: tree.id === plan.selectedTree ? 'tree-observed-selected' : 'tree-observed-other',
              title: tree.title || '', status: tree.status || null,
              taskCount: Array.isArray(tree.tasks) ? tree.tasks.length : null, tasks: [],
            })) : [],
          } } : {}),
        })
      }
    } else if (event.type === 'turn/end') {
      turnEnds.push({ turn: Number(event.data.turn), reason: event.data.reason || null })
    } else if (event.type === 'tool/call') {
      const name = event.data.name
      const t = rootByTurn[currentTurn] || { total: 0, byName: {} }
      t.total += 1; t.byName[name] = (t.byName[name] || 0) + 1; rootByTurn[currentTurn] = t
      rootNames[name] = (rootNames[name] || 0) + 1
    } else if (event.type === 'tool/ptc-dispatch') {
      const name = event.data.name
      const t = ptcByTurn[currentTurn] || { total: 0, errors: 0, byName: {} }
      t.total += 1; if (event.data.isError) t.errors += 1; t.byName[name] = (t.byName[name] || 0) + 1; ptcByTurn[currentTurn] = t
      ptcNames[name] = (ptcNames[name] || 0) + 1
    } else if (event.type === 'assistant/message') {
      const u = event.data.usage || {}
      const t = tokensByTurn[currentTurn] || { messages: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 }
      t.messages += 1
      for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens']) t[key] += Number(u[key]) || 0
      tokensByTurn[currentTurn] = t
    }
  }
  const turnNumbers = [...humanByTurn.keys()].sort((a, b) => a - b)
  const turns = turnNumbers.map((turn, index) => {
    const humans = humanByTurn.get(turn)
    if (humans.length !== 1) throw new Error('expected one human message in turn ' + turn + ', got ' + humans.length)
    const first = usageRows.find((row) => Number(row.turn) === turn)
    if (!first) throw new Error('no usage observation for turn ' + turn)
    const previous = index > 0 ? humanByTurn.get(turnNumbers[index - 1]) : null
    return { turn, at: first.at, intent: humans[0].text, extraTexts: previous ? previous.map((x) => x.text) : [] }
  })
  const usageTotals = { records: usageRows.length, byTurn: {}, skipCounts: {} }
  for (const row of usageRows) {
    usageTotals.byTurn[row.turn] = (usageTotals.byTurn[row.turn] || 0) + 1
    const key = row.skipped || 'none'
    usageTotals.skipCounts[key] = (usageTotals.skipCounts[key] || 0) + 1
  }
  const KEEP = ['at', 'turn', 'mode', 'ids', 'scores', 'similarities', 'outcomes', 'memoryIds', 'memorySimilarities', 'topSimilarity', 'topMemorySimilarity', 'chars', 'variants', 'rejected', 'rejectedTotal', 'skipped', 'fingerprint', 'estimatedTokens', 'tokenEstimateMethod', 'coldStart', 'governance']
  const firstAttempts = turns.map((turn) => {
    const row = usageRows.find((r) => Number(r.turn) === turn.turn)
    const out = {}
    for (const key of KEEP) if (row[key] !== undefined) out[key] = row[key]
    out.at = turn.at
    out.turn = turn.turn
    out.tool = row.tool; out.event = row.event
    return out
  })
  const rootTotal = sum(Object.values(rootByTurn).map((t) => t.total))
  const ptcTotal = sum(Object.values(ptcByTurn).map((t) => t.total))
  return {
    turns,
    usage: { totals: usageTotals, firstAttempts },
    observed: {
      sessionEvents: events.length,
      eventTypes: counts,
      compactionEvents,
      injections,
      runtimeContexts,
      turnEnds,
      tools: {
        rootCalls: rootTotal, rootNames, rootByTurn,
        ptcDispatches: ptcTotal, ptcNames, ptcByTurn,
        combinedObservedCalls: rootTotal + ptcTotal,
        toolCallEvents: counts['tool/call'] || 0,
        toolResultEvents: counts['tool/result'] || 0,
        ptcDispatchStartEvents: counts['tool/ptc-dispatch-start'] || 0,
      },
      tokens: { byTurn: tokensByTurn, totals: { messages: sum(Object.values(tokensByTurn).map((t) => t.messages)), inputTokens: sum(Object.values(tokensByTurn).map((t) => t.inputTokens)), outputTokens: sum(Object.values(tokensByTurn).map((t) => t.outputTokens)), cacheReadTokens: sum(Object.values(tokensByTurn).map((t) => t.cacheReadTokens)), cacheWriteTokens: sum(Object.values(tokensByTurn).map((t) => t.cacheWriteTokens)), totalTokens: sum(Object.values(tokensByTurn).map((t) => t.totalTokens)) } },
    },
  }
}

// sessionId/pageId 必须保留“非空”这一行为契约（passive memory 靠它识别会话记忆卡），
// 但真实值已替换成固定占位；experienceId 是经验节点与记忆节点的分类键，保留其不透明 ID。
const DROP_ATTRIBUTE_KEYS = new Set(['jobKey', 'rpcId', 'idempotencyKey', 'sourceEventIds', 'cursor', 'checkpoint'])
const ATTRIBUTE_PLACEHOLDERS = { sessionId: 'session-fixture', pageId: 'page-fixture' }
function scrubValue(value) {
  if (Array.isArray(value)) return value.map(scrubValue)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (DROP_ATTRIBUTE_KEYS.has(key)) continue
      if (ATTRIBUTE_PLACEHOLDERS[key] && item !== null && item !== undefined && item !== '') out[key] = ATTRIBUTE_PLACEHOLDERS[key]
      else out[key] = scrubValue(item)
    }
    return out
  }
  if (typeof value === 'string') {
    return value.replace(/session-[0-9a-f]{8}-[0-9a-f-]{27,}/gi, 'session-fixture').replace(/C:[\\/]+Users[\\/]+[^\s"']+/gi, '<user-home>')
  }
  return value
}

function privacyFindings(text) {
  const hits = []
  for (const re of PRIVATE_PATTERNS) {
    re.lastIndex = 0
    const match = re.exec(text)
    if (match) hits.push(String(match[0]).slice(0, 100))
  }
  return hits
}

function listFiles(root) {
  const out = []
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(full)); else out.push(full)
  }
  return out
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const sessionId = args['session-id']
  if (!sessionId) throw new Error('missing --session-id')
  // 只在人工重取证时显式传本地只读源；不设真实库默认路径，常规测试/回放从不调用本脚本。
  const sessionsRoot = args['sessions-root']
  const expSource = args['exp-source']
  const usageFile = args['usage-file']
  for (const [flag, value] of [['sessions-root', sessionsRoot], ['exp-source', expSource], ['usage-file', usageFile]]) {
    if (!value) throw new Error('missing --' + flag + ' (explicit local evidence path required; no implicit real-library default)')
  }
  const outDir = path.resolve(args.out || path.join(repo, 'kernel/tests/fixtures/continuity/replay'))
  if (outDir === path.resolve(repo) || outDir === path.resolve(expSource)) throw new Error('unsafe --out ' + outDir)
  const events = loadSessionEvents(sessionsRoot, sessionId)
  const usageRows = fs.readFileSync(usageFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.sessionId === sessionId && row.tool === 'passive-recall' && row.event === 'inject')
  if (usageRows.length === 0) throw new Error('no passive-recall usage rows for requested session')
  const extracted = classifyEvents(events, usageRows)
  const turns = extracted.turns
  const tmp = createIsolatedCopy(expSource)
  const fixtureDir = path.join(outDir, 'mini-exp')
  let sourceSummary = {}
  try {
    const store = readStore(tmp)
    const visible = visibleExperiences(store)
    const keep = new Set()
    for (const turn of turns) {
      for (const variant of passiveQueryVariants(turn.intent, turn.extraTexts)) {
        for (const neighbor of retrieveV2(visible, variant, { k: 16 })) keep.add(neighbor.experience.id)
      }
    }
    const subset = store.experiences.filter((row) => keep.has(row.id)).map((row) => {
      const { sessionId: _sid, cwd: _cwd, ...rest } = row
      return rest
    })
    if (subset.length !== keep.size) throw new Error('subset mismatch ' + subset.length + ' vs ' + keep.size)
    const graph = openGraphStore({ root: path.join(tmp, 'gam'), lock: false })
    try {
      const selectedNodes = new Set()
      const selectedEdges = new Set()
      const retrieval = []
      for (const turn of turns) {
        const r = retrieveGraph({ graph, query: turn.intent, now: new Date(turn.at).getTime() })
        for (const theme of r.themes) selectedNodes.add(theme.nodeId)
        for (const candidate of r.candidates) {
          selectedNodes.add(candidate.nodeId)
          for (const edgeId of candidate.path) selectedEdges.add(edgeId)
        }
        retrieval.push({ turn: turn.turn, topMemorySimilarity: r.candidates[0] ? r.candidates[0].score : 0, candidateIds: r.candidates.map((c) => c.nodeId) })
      }
      const allNodesCount = graph.listNodes({ limit: 10000 }).total
      const rawNodeLines = fs.readFileSync(path.join(tmp, 'gam/graph/nodes.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
      const insertOrder = []
      const seenInsert = new Set()
      for (const record of rawNodeLines) {
        if (record.op !== 'put' || !selectedNodes.has(record.nodeId) || seenInsert.has(record.nodeId)) continue
        seenInsert.add(record.nodeId); insertOrder.push(record.nodeId)
      }
      if (insertOrder.length !== selectedNodes.size) throw new Error('selected node order missing entries')
      const allEdges = graph.listEdges({ limit: 10000 }).items
      const edgeById = new Map(allEdges.map((edge) => [edge.edgeId, edge]))
      const edges = [...selectedEdges].map((edgeId) => {
        const edge = edgeById.get(edgeId)
        if (!edge) throw new Error('missing selected edge ' + edgeId)
        return { from: edge.from, to: edge.to, role: edge.role, confidence: edge.confidence, ts: edge.ts }
      })
      sourceSummary = {
        sourceExperiences: store.experiences.length, sourceVisibleExperiences: visible.length,
        sourceGraphNodes: allNodesCount, selectedNeighborIds: keep.size,
      }
      fs.rmSync(fixtureDir, { recursive: true, force: true })
      fs.mkdirSync(outDir, { recursive: true })
      writeStore(fixtureDir, { version: 1, types: store.types, experiences: subset }, { layout: FLAT_LAYOUT })
      // 按原插入顺序和原始时间戳逐条写，保留图检索的时间衰减；writer.verify 校验哈希链。
      fs.rmSync(path.join(fixtureDir, 'gam'), { recursive: true, force: true })
      fs.mkdirSync(path.join(fixtureDir, 'gam'), { recursive: true })
      let logicalNow = 0
      const writer = openGraphStore({ root: path.join(fixtureDir, 'gam'), lock: false, now: () => logicalNow })
      try {
        for (const nodeId of insertOrder) {
          const node = graph.getNode(nodeId)
          logicalNow = Date.parse(node.updatedAt)
          if (!Number.isFinite(logicalNow)) throw new Error('invalid node updatedAt for ' + nodeId)
          const input = {
            nodeId, granularity: node.granularity, kind: node.kind, title: node.title, statement: node.statement, cSum: node.cSum,
            attributes: scrubValue(node.attributes || {}), pinned: node.pinned, validFrom: node.validFrom, validTo: node.validTo,
          }
          writer.putNode(input)
        }
        for (const edge of edges) {
          logicalNow = Date.parse(edge.ts || graph.getNode(edge.from).updatedAt)
          writer.linkPointer({ from: edge.from, to: edge.to, role: edge.role, confidence: edge.confidence })
        }
        const verified = writer.verify()
        if (!verified.ok) throw new Error('rebuilt graph verify failed: ' + JSON.stringify(verified.errors).slice(0, 500))
        sourceSummary.rebuiltGraph = { nodes: verified.nodes, edges: verified.edges, verified: verified.ok }
      } finally { writer.close() }
      sourceSummary.fixtureExperienceRecords = subset.length
      sourceSummary.fixtureGraphEdges = edges.length
    } finally { graph.close() }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  const baseline = {
    schemaVersion: 1,
    note: '脱敏回放夹具；原会话 ID、本地路径、RPC ID 与不透明图元数据不落盘。原始目标是 session-1802…（本地只读取证）。',
    generatedBy: 'tools/continuity/replay/extract-fixture.mjs',
    turns,
    observed: extracted.observed,
    usage: extracted.usage,
    fixture: sourceSummary,
  }
  // 先在内存中检查即将落盘的数据，避免泄漏后才发现。
  const baselineText = JSON.stringify(baseline, null, 2) + '\n'
  const leaks = privacyFindings(baselineText)
  if (leaks.length > 0) throw new Error('baseline privacy scan failed: ' + leaks.join(' | '))
  fs.writeFileSync(path.join(outDir, 'session-baseline.json'), baselineText)
  for (const file of listFiles(outDir)) {
    if (file.endsWith('README.md')) continue
    const findings = privacyFindings(fs.readFileSync(file, 'utf8'))
    if (findings.length > 0) throw new Error('fixture privacy scan failed in ' + file + ': ' + findings.join(' | '))
  }
  const check = replayConversation(fixtureDir, turns)
  for (const [index, result] of check.entries()) {
    const injection = extracted.observed.injections.find((row) => row.turn === result.turn)
    if (injection && injection.textSha256 !== sha256(result.text)) throw new Error('turn ' + result.turn + ' replay text differs from raw injection')
    const first = extracted.usage.firstAttempts[index]
    for (const key of ['ids', 'scores', 'similarities', 'memoryIds', 'memorySimilarities', 'topSimilarity', 'topMemorySimilarity', 'chars', 'variants', 'skipped', 'rejectedTotal']) {
      const actual = key === 'variants' ? result.variantCount : result[key]
      if (JSON.stringify(actual) !== JSON.stringify(first[key])) throw new Error('turn ' + result.turn + ' mismatch ' + key + ': replay=' + JSON.stringify(actual) + ' observed=' + JSON.stringify(first[key]))
    }
    console.log('turn ' + result.turn + ': variants=' + result.variantCount + ' top=' + result.topSimilarity + ' topMemory=' + result.topMemorySimilarity + ' chars=' + result.chars + ' rejected=' + result.rejectedTotal + ' textSha256=' + sha256(result.text).slice(0, 16))
  }
  console.log('fixture=', fixtureDir)
  console.log('summary=', JSON.stringify(sourceSummary))
}

main().catch((error) => { console.error(error && error.stack ? error.stack : String(error)); process.exitCode = 1 })
