/**
 * llm-ledger.js — LLM 调用独立账本（P2-5 成本可见），与注入成本 usage.jsonl 分账。
 *
 * 独立追加式 JSONL：默认 <dataDir>/llm-usage.jsonl；可用 {file|ledgerFile|ledgerPath} 覆盖路径，
 * maxBytes 默认 1MiB（下限 1024，与 usage.jsonl 轮转语义一致：写前若当前文件 size>=maxBytes 则 rename 成 .1）。
 * 只记元数据白名单字段，未知字段（prompt/正文/密钥等）一律丢弃；字符串做脱敏 + 按码点截断；
 * token 缺失保持 null（不推导 totalTokens、不填 0 伪造）；读取时跳过损坏行（含坏尾行）。
 *
 * 记录行字段（version 1）：
 *   { version:1, ts:ISO, entryId, usage, provider, model,
 *     inputTokens:number|null, outputTokens:number|null, totalTokens:number|null,
 *     durationMs:number|null, degraded:boolean, fallbackReason:string|null,
 *     budgetHit:boolean, jobKey:string|null, source:string|null }
 *
 * 导出：
 * - LLM_LEDGER_FILE_NAME='llm-usage.jsonl' / LLM_LEDGER_MAX_BYTES=1MiB / LLM_LEDGER_VERSION=1 / LLM_LEDGER_TEXT_LIMIT=80
 * - llmLedgerPath(dataDirOrOptions) -> absolute path | ''
 * - recordLlmCall(dataDirOrOptions, entry?) -> record|null
 *     dataDirOrOptions 可传 dataDir 字符串或 {dataDir, file?, maxBytes?, enabled?, ...entry}；entry 覆盖前者同名字段。
 *     字段：dataDir, file?, usage, provider, model, inputTokens=null, outputTokens=null, totalTokens=null,
 *     durationMs=null, degraded=false, fallbackReason=null, budgetHit=false, jobKey=null, source=null,
 *     now?, maxBytes?, entryId?, enabled?；失败静默返回 null。
 * - readLlmLedger(dataDirOrOptions, {limit}?) -> rows（.1 + 当前文件，按顺序，损坏行跳过，缺文件/空目录 -> []）
 * - summarizeLlmCosts(entriesOrOptions, {rates}?) -> 汇总（见函数注释）
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { estimateCostOf, sanitizeUsageText } from './usage.js'

export const LLM_LEDGER_FILE_NAME = 'llm-usage.jsonl'
export const LLM_LEDGER_MAX_BYTES = 1024 * 1024
export const LLM_LEDGER_VERSION = 1
export const LLM_LEDGER_TEXT_LIMIT = 80

function specOf(dataDirOrOptions) {
  if (typeof dataDirOrOptions === 'string') return { dataDir: dataDirOrOptions }
  if (dataDirOrOptions !== null && typeof dataDirOrOptions === 'object' && !Array.isArray(dataDirOrOptions)) return dataDirOrOptions
  return {}
}

function explicitFileOf(spec) {
  for (const key of ['file', 'ledgerFile', 'ledgerPath']) {
    const value = spec[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

/** 账本文件绝对路径；既无 dataDir 也无显式路径时返回 ''。显式相对路径按 dataDir 解析。 */
export function llmLedgerPath(dataDirOrOptions) {
  const spec = specOf(dataDirOrOptions)
  const dir = typeof spec.dataDir === 'string' ? spec.dataDir.trim() : ''
  const explicit = explicitFileOf(spec)
  if (explicit !== '') {
    if (path.isAbsolute(explicit)) return path.resolve(explicit)
    return dir === '' ? path.resolve(explicit) : path.resolve(dir, explicit)
  }
  if (dir === '') return ''
  return path.resolve(dir, LLM_LEDGER_FILE_NAME)
}

function textOrNull(value, limit = LLM_LEDGER_TEXT_LIMIT) {
  if (typeof value !== 'string') return null
  const cleaned = sanitizeUsageText(value, limit)
  return cleaned === '' ? null : cleaned
}

function nonNegIntOrNull(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.trunc(value)
}

function isoOf(now) {
  const date = now instanceof Date ? now : (now === undefined || now === null ? new Date() : new Date(now))
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString()
}

/**
 * 追加一条 LLM 调用元数据。只保留白名单字段；未知字段丢弃；失败静默返回 null。
 * @returns {object|null} 实际写入的归一化记录（含 version/ts/entryId）
 */
export function recordLlmCall(dataDirOrOptions, entry = {}) {
  try {
    const first = specOf(dataDirOrOptions)
    const second = entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? entry : {}
    const spec = { ...first, ...second }
    if (spec.enabled === false) return null
    const file = llmLedgerPath(spec)
    if (file === '') return null
    const maxBytes = Number.isFinite(Number(spec.maxBytes)) ? Math.max(1024, Number(spec.maxBytes)) : LLM_LEDGER_MAX_BYTES
    fs.mkdirSync(path.dirname(file), { recursive: true })
    try {
      if (fs.statSync(file).size >= maxBytes) fs.renameSync(file, file + '.1')
    } catch {
      // 文件还不存在 / 轮转失败都不影响追加。
    }
    const entryId = textOrNull(spec.entryId, 120) || randomUUID()
    const record = {
      version: LLM_LEDGER_VERSION,
      ts: isoOf(spec.now),
      entryId,
      usage: textOrNull(spec.usage, 60),
      provider: textOrNull(spec.provider, 60),
      model: textOrNull(spec.model, 80),
      inputTokens: nonNegIntOrNull(spec.inputTokens),
      outputTokens: nonNegIntOrNull(spec.outputTokens),
      totalTokens: nonNegIntOrNull(spec.totalTokens),
      durationMs: nonNegIntOrNull(spec.durationMs),
      degraded: spec.degraded === true,
      fallbackReason: textOrNull(spec.fallbackReason, LLM_LEDGER_TEXT_LIMIT),
      budgetHit: spec.budgetHit === true,
      jobKey: textOrNull(spec.jobKey, LLM_LEDGER_TEXT_LIMIT),
      source: textOrNull(spec.source, LLM_LEDGER_TEXT_LIMIT),
    }
    fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8')
    return record
  } catch {
    return null
  }
}

/** 读回 LLM 账本（.1 + 当前文件）；坏行跳过，缺文件返回 []；limit 给正数时取末尾 limit 条。 */
export function readLlmLedger(dataDirOrOptions, options = {}) {
  const spec = specOf(dataDirOrOptions)
  const file = llmLedgerPath(spec)
  if (file === '') return []
  const opts = options !== null && typeof options === 'object' ? options : {}
  const rawLimit = opts.limit !== undefined ? opts.limit : spec.limit
  const rows = []
  for (const candidate of [file + '.1', file]) {
    try {
      const lines = fs.readFileSync(candidate, 'utf8').split('\n')
      for (const line of lines) {
        if (line.trim() === '') continue
        try {
          const parsed = JSON.parse(line)
          if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) rows.push(parsed)
        } catch {
          // 坏行（含半截坏尾行）跳过，不拖垮整本账。
        }
      }
    } catch {
      // 文件不存在就跳过。
    }
  }
  if (rawLimit !== undefined && rawLimit !== null) {
    const n = Math.trunc(Number(rawLimit))
    if (Number.isFinite(n)) {
      if (n === 0) return []
      if (n > 0) return rows.slice(-n)
    }
  }
  return rows
}

/* -------------------------------------------------------------------------- */
/* 汇总                                                                         */
/* -------------------------------------------------------------------------- */

function round6(value) {
  return Math.round((Number(value) + Number.EPSILON) * 1e6) / 1e6
}

function round4(value) {
  return Math.round((Number(value) + Number.EPSILON) * 1e4) / 1e4
}

function tokenOf(value) {
  return nonNegIntOrNull(value)
}

function ratesOf(candidate) {
  if (!candidate || typeof candidate !== 'object') return null
  if (candidate.llmPricing && typeof candidate.llmPricing === 'object' && Object.keys(candidate.llmPricing).length > 0) return candidate.llmPricing
  if (candidate.rates && typeof candidate.rates === 'object' && Object.keys(candidate.rates).length > 0) return candidate.rates
  const config = candidate.config
  if (config && typeof config === 'object') {
    if (config.llmPricing && typeof config.llmPricing === 'object' && Object.keys(config.llmPricing).length > 0) return config.llmPricing
    if (config.rates && typeof config.rates === 'object' && Object.keys(config.rates).length > 0) return config.rates
  }
  return null
}

function aggregateLlmRows(rows, rates) {
  const calls = rows.length
  let inputTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  let unknownTokenCalls = 0
  let durationMs = 0
  let durationMsCount = 0
  let degradedCalls = 0
  let fallbackCalls = 0
  let budgetHitCalls = 0
  let inputUSD = 0
  let outputUSD = 0
  let totalUSD = 0
  let estimatedCalls = 0
  let missingCostCalls = 0
  for (const row of rows) {
    const inTok = tokenOf(row.inputTokens)
    const outTok = tokenOf(row.outputTokens)
    const totTok = tokenOf(row.totalTokens)
    if (inTok !== null) inputTokens += inTok
    if (outTok !== null) outputTokens += outTok
    let knownTotal = totTok
    if (knownTotal === null && inTok !== null && outTok !== null) knownTotal = inTok + outTok
    if (knownTotal === null) unknownTokenCalls += 1
    else totalTokens += knownTotal
    if (typeof row.durationMs === 'number' && Number.isFinite(row.durationMs) && row.durationMs >= 0) {
      durationMs += row.durationMs
      durationMsCount += 1
    }
    if (row.degraded === true) degradedCalls += 1
    if (typeof row.fallbackReason === 'string' && row.fallbackReason.trim() !== '') fallbackCalls += 1
    if (row.budgetHit === true) budgetHitCalls += 1
    let cost = null
    if (rates) {
      cost = estimateCostOf({ provider: row.provider, model: row.model, inputTokens: inTok, outputTokens: outTok, totalTokens: totTok, rates })
    }
    if (cost) {
      inputUSD += cost.inputUSD
      outputUSD += cost.outputUSD
      totalUSD += cost.totalUSD
      estimatedCalls += 1
    } else {
      missingCostCalls += 1
    }
  }
  return {
    calls,
    inputTokens,
    outputTokens,
    totalTokens,
    unknownTokenCalls,
    durationMs: durationMsCount > 0 ? durationMs : 0,
    durationMsCount,
    durationMsAvg: durationMsCount > 0 ? round4(durationMs / durationMsCount) : null,
    degradedCalls,
    degradedRate: calls > 0 ? round4(degradedCalls / calls) : 0,
    fallbackCalls,
    fallbackRate: calls > 0 ? round4(fallbackCalls / calls) : 0,
    budgetHitCalls,
    budgetHitRate: calls > 0 ? round4(budgetHitCalls / calls) : 0,
    costEstimate: rates
      ? {
          currency: 'USD',
          inputUSD: round6(inputUSD),
          outputUSD: round6(outputUSD),
          totalUSD: round6(totalUSD),
          estimatedCalls,
          missingCostCalls,
        }
      : null,
  }
}

function groupOf(rows, rates, keyOf) {
  const groups = new Map()
  for (const row of rows) {
    const key = keyOf(row)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  const out = {}
  for (const [key, list] of groups.entries()) out[key] = aggregateLlmRows(list, rates)
  return out
}

/**
 * 汇总 LLM 调用账本（条目数组，或 {dataDir|file|entries|rates|config|limit} 选项）。
 * 返回：{
 *   calls, inputTokens, outputTokens, totalTokens, unknownTokenCalls,
 *   durationMs, durationMsCount, durationMsAvg,
 *   degradedCalls, degradedRate, fallbackCalls, fallbackRate, budgetHitCalls, budgetHitRate,
 *   costEstimate: null（无费率）| {currency:'USD', inputUSD, outputUSD, totalUSD, estimatedCalls, missingCostCalls},
 *   byUsage, byProviderModel, byJobKey （每组同除分组外的汇总字段）
 * }
 * 口径：token 只累加已知值；unknownTokenCalls = 既无 totalTokens、也无法由 input+output 同时已知得出总数的调用；
 * 费率来自参数 rates 或 config.llmPricing；缺 token/缺该模型费率计入 missingCostCalls，不编造价。
 */
export function summarizeLlmCosts(entriesOrOptions, options = {}) {
  const opts = options !== null && typeof options === 'object' ? options : {}
  let rowsSource
  let rates = null
  if (Array.isArray(entriesOrOptions)) {
    rowsSource = entriesOrOptions
    rates = ratesOf(opts)
  } else {
    const spec = specOf(entriesOrOptions)
    const fromSpec = ratesOf(spec)
    const fromOpts = ratesOf(opts)
    rates = fromSpec || fromOpts
    if (Array.isArray(spec.entries)) rowsSource = spec.entries
    else rowsSource = readLlmLedger(spec, { limit: spec.limit })
  }
  const rows = rowsSource.filter((row) => row !== null && typeof row === 'object' && !Array.isArray(row))
  const base = aggregateLlmRows(rows, rates)
  return {
    ...base,
    byUsage: groupOf(rows, rates, (row) => (typeof row.usage === 'string' && row.usage.trim() !== '' ? row.usage : '(none)')),
    byProviderModel: groupOf(rows, rates, (row) => {
      const provider = typeof row.provider === 'string' && row.provider.trim() !== '' ? row.provider : '(none)'
      const model = typeof row.model === 'string' && row.model.trim() !== '' ? row.model : '(none)'
      return provider + '/' + model
    }),
    byJobKey: groupOf(rows, rates, (row) => (typeof row.jobKey === 'string' && row.jobKey.trim() !== '' ? row.jobKey : '(none)')),
  }
}
