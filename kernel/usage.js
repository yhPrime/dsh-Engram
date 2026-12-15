/**
 * usage.js — usage.jsonl 兼容扩展（P2-5 冷启动与成本可见）。
 *
 * 历史：dev 工作区原先没有 kernel/usage.js；logUsage/readUsage/sanitizeUsageText 等实现都在
 * kernel/store.js（USAGE_FILE_NAME='usage.jsonl'）。本文件把同一套 API 原样搬出并做向后兼容扩展：
 * 旧导出名/旧字段/轮转/脱敏/损坏行容错/maxBytes 语义保持不变，store.js 的旧实现未被本文件改动。
 *
 * 导出契约：
 * - USAGE_FILE_NAME='usage.jsonl' / USAGE_MAX_BYTES=1MiB / USAGE_TEXT_LIMIT=120 / TOKEN_ESTIMATE_VERSION
 * - sanitizeUsageText(raw, limit?) -> string（家目录折叠 ~、常见凭据打码、压空白、按码点截断）
 * - tokenEstimateOf(text) -> integer
 *     估算公式（heuristic-v1，非真实计费）：先压 whitespace 并 trim；空串 -> 0；
 *     CJK 表意(Han)/假名(Hiragana/Katakana)/谚文(Hangul)/全角符号(CJK 标点 + U+FF00–FFEF)
 *     每个码点约 1 token；其余 ASCII/拉丁/数字/符号约 4 字符 1 token；最后向上取整：
 *     ceil(cjkChars + otherChars / 4)。char 按码点计（for..of），emoji 记 1 个 other。
 *     限制：只用于量级/成本粗估，不等价于任何 tokenizer，不用于计费对账。
 * - estimateCostOf({provider, model, inputTokens, outputTokens, totalTokens, chars, rates, config}, options?)
 *     rates 可显式传，或 config.llmPricing（options 可传 {rates} / {config}）。
 *     rates 形状：{ 'provider/model': {inputPer1M, outputPer1M} }，也支持按 provider 兜底与 '*' 兜底；
 *     价格单位 USD / 1M tokens；命中精确键优先，其次 provider，最后 '*'。
 *     输入/输出分别按各自每百万 token 单价线性估算；无有效费率/无任何 token（或全 0）-> null。
 *     若只给 totalTokens：优先补缺失的一侧；两侧都缺时全按 input 单价计（outputUSD=0）。
 *     若 token 全缺但给 chars：作为最后手段估算 token（字符串走 tokenEstimateOf，数字 ceil(chars/4)）。
 *     返回 {currency:'USD', inputUSD, outputUSD, totalUSD, estimated:true, rateKey}（金额保留 6 位小数）。
 * - logUsage(dataDir, entry, options?) -> boolean（旧签名/旧语义 + 新字段）
 *     新字段：estimatedTokens、tokenEstimateMethod ('text-heuristic'|'chars-upper-bound'|'provided'|'none')、
 *     provider/model（仅提供时透传）、costEstimate（能算则对象否则 null）。
 *     估算优先用 options.text / entry.text / options.tokenEstimateOfText / entry.tokenEstimateOfText（这些原文不落盘），
 *     否则按 chars 做上界粗估：每字符最多约 1 token，estimatedTokens=ceil(chars)（CJK 最坏情况；纯 ASCII 会明显高估）；
 *     不把 chars 当 token 原样记账。若 entry 自带 estimatedTokens 则尊重调用方值并标 provided。
 *     options.rates / options.config.llmPricing 可用于附加 costEstimate；无费率/无 token -> costEstimate:null。
 *     旧字段（at/tool/event/ids/scores/similarities/outcomes/memoryIds/chars/skipped/intent/action/...）原样保留。
 *     兼容闸：新字段只附加到 passive-recall 行（event 为 inject/shadow），或显式传 estimate:true / 估算输入 / provider/model / costEstimate / rates 的调用；
 *     旧工具调用（如 engram_recall/engram_record）的键集保持原样，不改变既有测试与下游对账语义。
 * - readUsage(dataDir, limit=200) -> rows（.1 + 当前文件，时间顺序，损坏行跳过，最后 limit 行）
 * - summarizeUsage(entriesOrDataDir, {rates?, config?, limit?}) -> {
 *     entries, injectCalls, shadowCalls, otherCalls, injectItems, shadowItems,
 *     chars, injectChars, shadowChars,
 *     estimatedTokensTotal, estimatedTokensCount, estimatedTokensAvg, injectEstimatedTokensTotal, injectEstimatedTokensAvg,
 *     inputUSD, outputUSD, costUSD, costEstimateCount, missingCost, currency:'USD',
 *     byProviderModel: { [key]: {entries, injectCalls, shadowCalls, chars, estimatedTokensTotal, estimatedTokensCount,
 *                                estimatedTokensAvg, inputUSD, outputUSD, costUSD, costEstimateCount, missingCost} },
 *     skipped: { [reason]: count }, skippedTotal }
 *   items = inject/shadow 行的 ids 数组长度 + memoryIds 数组长度；chars/费用按行累加，缺失行不计入均值分子/分母。
 *   cost 优先用行内 costEstimate，否则在提供 rates 时由 provider/model + token 字段重算；都得不到则计入 missingCost。
 * - coldStartDecision({config, librarySize, turn, confidence}) -> {mode, active, reason}
 *     config.coldStart 'off'|'shadow'|'on'（默认 shadow；true->on，false->off）；coldStartTurns 默认 10，钳制 1..100；
 *     coldStartMinConfidence 默认 null。newLibrary = librarySize <= 0；inWarmup = turn 为 1..N 的整数；
 *     lowConfidence = 阈值为有限数字 && confidence 为有限数字 && confidence < 阈值；
 *     active = newLibrary && (inWarmup || lowConfidence)；mode=off 时 active=false。
 *     reason 优先级：disabled > existing-library > cold-library > low-confidence > warm。
 *     纯建议：shadow 默认不改变任何现有行为（active 只供记账/影子对照），由调用方在 mode=on 时执行。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const USAGE_FILE_NAME = 'usage.jsonl'
export const USAGE_MAX_BYTES = 1024 * 1024
export const USAGE_TEXT_LIMIT = 120
export const TOKEN_ESTIMATE_VERSION = 'heuristic-v1'

const USAGE_REDACTIONS = [
  [/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***'],
  [/\bgh[pousr]_[A-Za-z0-9]{8,}/g, 'gh***'],
  [/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer ***'],
  [/(password|passwd|token|secret|api[_-]?key)\s*[=:]\s*[^\s,;]+/gi, '$1=***'],
]

/** 日志文本脱敏 + 截断：家目录折叠成 ~，常见凭据样式打码，再按码点截长度（与 store.js 旧实现一致）。 */
export function sanitizeUsageText(raw, limit = USAGE_TEXT_LIMIT) {
  let text = String(raw === undefined || raw === null ? '' : raw).replace(/\s+/g, ' ').trim()
  try {
    const home = os.homedir()
    if (home && text.includes(home)) text = text.split(home).join('~')
  } catch {
    // 拿不到家目录就不折叠。
  }
  for (const [pattern, replacement] of USAGE_REDACTIONS) text = text.replace(pattern, replacement)
  const max = Math.max(0, Math.trunc(Number(limit) || USAGE_TEXT_LIMIT))
  if (text.length <= max) return text
  const points = Array.from(text)
  return points.length > max ? points.slice(0, max).join('') : text
}

function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/* -------------------------------------------------------------------------- */
/* token / 成本估算（纯函数）                                                   */
/* -------------------------------------------------------------------------- */

// CJK 表意/假名/谚文/全角符号：每码点约 1 token。
const CJK_TOKEN_CHAR = new RegExp('[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\u3000-\\u303f\\uff00-\\uffef]', 'u')

/** 粗估文本 token 数（整数）。空串/null/纯空白 -> 0；不依赖任何 tokenizer，仅用于量级/成本粗估。 */
export function tokenEstimateOf(text) {
  const raw = text === undefined || text === null ? '' : String(text)
  const normalized = raw.replace(/\s+/g, ' ').trim()
  if (normalized === '') return 0
  let cjk = 0
  let other = 0
  for (const ch of normalized) {
    if (CJK_TOKEN_CHAR.test(ch)) cjk += 1
    else other += 1
  }
  return Math.ceil(cjk + other / 4)
}

function round6(value) {
  return Math.round((Number(value) + Number.EPSILON) * 1e6) / 1e6
}

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100
}

function validPrice(value) {
  const n = toFiniteNumber(value)
  return n !== null && n >= 0 ? n : null
}

function priceEntryOf(entry) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null
  const inputPer1M = validPrice(entry.inputPer1M)
  const outputPer1M = validPrice(entry.outputPer1M)
  if (inputPer1M === null || outputPer1M === null) return null
  return { inputPer1M, outputPer1M }
}

/** 查费率：'provider/model' 精确命中 -> 按 provider 兜底 -> '*' 兜底；无效条目视为未命中。 */
export function resolveRateOf(rates, provider, model) {
  if (rates === null || typeof rates !== 'object' || Array.isArray(rates)) return null
  const p = provider === undefined || provider === null ? '' : String(provider).trim()
  const m = model === undefined || model === null ? '' : String(model).trim()
  const keys = []
  if (p !== '' && m !== '') keys.push(p + '/' + m)
  if (p !== '') keys.push(p)
  keys.push('*')
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(rates, key)) continue
    const price = priceEntryOf(rates[key])
    if (price) return { rateKey: key, ...price }
  }
  return null
}

function pricingMapOf(args) {
  for (const candidate of args) {
    if (candidate === null || typeof candidate !== 'object') continue
    if (candidate.llmPricing && typeof candidate.llmPricing === 'object') return candidate.llmPricing
    if (candidate.rates && typeof candidate.rates === 'object') return candidate.rates
    const config = candidate.config
    if (config && typeof config === 'object') {
      if (config.llmPricing && typeof config.llmPricing === 'object') return config.llmPricing
      if (config.rates && typeof config.rates === 'object') return config.rates
    }
  }
  return null
}

function tokenCountOf(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.trunc(value)
}

/**
 * 估算一次调用的美元成本（USD / 1M tokens 单价）。无费率/无 token/全 0 -> null，不编造价格。
 * 返回 {currency:'USD', inputUSD, outputUSD, totalUSD, estimated:true, rateKey}。
 */
export function estimateCostOf(input = {}, options = {}) {
  const spec = input !== null && typeof input === 'object' ? input : {}
  const opts = options !== null && typeof options === 'object' ? options : {}
  const rates = spec.rates && typeof spec.rates === 'object' ? spec.rates : pricingMapOf([opts, spec])
  if (!rates) return null
  const provider = spec.provider !== undefined ? spec.provider : opts.provider
  const model = spec.model !== undefined ? spec.model : opts.model
  const rate = resolveRateOf(rates, provider, model)
  if (!rate) return null
  let inputTokens = tokenCountOf(spec.inputTokens)
  let outputTokens = tokenCountOf(spec.outputTokens)
  const totalTokens = tokenCountOf(spec.totalTokens)
  if (inputTokens === null && outputTokens === null && totalTokens === null) {
    // 最后手段：只给 chars 时粗估 token（字符串按文本估算，数字按 4 字符约 1 token 上取整）。
    if (spec.chars === undefined || spec.chars === null) return null
    let estimated = null
    if (typeof spec.chars === 'string') estimated = tokenEstimateOf(spec.chars)
    else {
      const chars = toFiniteNumber(spec.chars)
      if (chars !== null && chars > 0) estimated = Math.ceil(chars / 4)
    }
    if (estimated === null || estimated <= 0) return null
    inputTokens = estimated
  }
  if (totalTokens !== null) {
    if (inputTokens !== null && outputTokens === null) outputTokens = Math.max(0, totalTokens - inputTokens)
    else if (outputTokens !== null && inputTokens === null) inputTokens = Math.max(0, totalTokens - outputTokens)
    else if (inputTokens === null && outputTokens === null) inputTokens = totalTokens
  }
  if (inputTokens === null) inputTokens = 0
  if (outputTokens === null) outputTokens = 0
  if (inputTokens + outputTokens <= 0) return null
  const rawInput = (inputTokens * rate.inputPer1M) / 1e6
  const rawOutput = (outputTokens * rate.outputPer1M) / 1e6
  const inputUSD = round6(rawInput)
  const outputUSD = round6(rawOutput)
  return {
    currency: 'USD',
    inputUSD,
    outputUSD,
    totalUSD: round6(rawInput + rawOutput),
    estimated: true,
    rateKey: rate.rateKey,
  }
}

/* -------------------------------------------------------------------------- */
/* usage.jsonl 读写（兼容 store.js 旧实现）                                     */
/* -------------------------------------------------------------------------- */

/**
 * 追加一行用法日志（同步、失败静默）。旧字段原样保留；新增 estimatedTokens / tokenEstimateMethod / costEstimate。
 * @param {string} dataDir
 * @param {{tool?: string} & Record<string, unknown>} entry
 * @param {{enabled?: boolean, maxBytes?: number, now?: Date, text?: string, tokenEstimateOfText?: string, rates?: object, config?: object, provider?: string, model?: string}} [options]
 * @returns {boolean}
 */
export function logUsage(dataDir, entry, options = {}) {
  if (options.enabled === false) return false
  try {
    const file = path.join(String(dataDir === undefined || dataDir === null ? '' : dataDir), USAGE_FILE_NAME)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const maxBytes = Number.isFinite(Number(options.maxBytes)) ? Math.max(1024, Number(options.maxBytes)) : USAGE_MAX_BYTES
    try {
      if (fs.statSync(file).size >= maxBytes) fs.renameSync(file, file + '.1')
    } catch {
      // 文件还不存在 / 轮转失败都不影响写入。
    }
    const input = entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? entry : {}
    const line = { at: (options.now instanceof Date ? options.now : new Date()).toISOString(), ...input }
    // 原文只用于估算，绝不落盘。
    delete line.text
    delete line.tokenEstimateOfText
    delete line.estimate
    if (typeof line.intent === 'string') line.intent = sanitizeUsageText(line.intent)
    if (typeof line.action === 'string') line.action = sanitizeUsageText(line.action)
    if (line.provider === undefined && typeof options.provider === 'string') line.provider = options.provider
    if (line.model === undefined && typeof options.model === 'string') line.model = options.model

    const rates = options.rates && typeof options.rates === 'object'
      ? options.rates
      : pricingMapOf([options, input])
    const isPassiveEvent = input.event === 'inject' || input.event === 'shadow'
    // 兼容闸：只有被动召回 inject/shadow 行或显式启用估算的调用才追加新字段；
    // 其余旧工具行（engram_recall 等）保持原键集，避免旧键集断言/下游对账漂移。
    const wantsEstimate = isPassiveEvent
      || options.estimate === true || input.estimate === true
      || (input.estimatedTokens !== undefined && input.estimatedTokens !== null)
      || typeof options.text === 'string' || typeof input.text === 'string'
      || typeof options.tokenEstimateOfText === 'string' || typeof input.tokenEstimateOfText === 'string'
      || typeof line.provider === 'string' || typeof line.model === 'string'
      || (input.costEstimate !== undefined && input.costEstimate !== null)
      || rates !== null
    if (wantsEstimate) {
      let estimateText = null
      if (typeof options.text === 'string') estimateText = options.text
      else if (typeof input.text === 'string') estimateText = input.text
      else if (typeof options.tokenEstimateOfText === 'string') estimateText = options.tokenEstimateOfText
      else if (typeof input.tokenEstimateOfText === 'string') estimateText = input.tokenEstimateOfText
      const charsRaw = input.chars === undefined || input.chars === null ? null : toFiniteNumber(input.chars)
      const hasChars = charsRaw !== null && charsRaw >= 0
      let estimatedTokens = 0
      let tokenEstimateMethod = 'none'
      if (input.estimatedTokens !== undefined && input.estimatedTokens !== null) {
        const provided = toFiniteNumber(input.estimatedTokens)
        estimatedTokens = provided !== null && provided >= 0 ? Math.ceil(provided) : 0
        tokenEstimateMethod = 'provided'
      } else if (estimateText !== null) {
        estimatedTokens = tokenEstimateOf(estimateText)
        tokenEstimateMethod = 'text-heuristic'
      } else if (hasChars) {
        // 不知道 CJK/ASCII 组成：按最坏情况每字符约 1 token 作上界粗估（不是把 chars 当 token 实测值）。
        estimatedTokens = Math.ceil(charsRaw)
        tokenEstimateMethod = 'chars-upper-bound'
      }
      line.estimatedTokens = estimatedTokens
      line.tokenEstimateMethod = tokenEstimateMethod
      if (line.costEstimate === undefined || line.costEstimate === null) {
        let computed = null
        if (rates && (line.provider !== undefined || line.model !== undefined)) {
          computed = estimateCostOf({
            provider: line.provider,
            model: line.model,
            inputTokens: line.inputTokens,
            outputTokens: line.outputTokens,
            totalTokens: line.totalTokens,
            rates,
          })
          if (computed === null && estimatedTokens > 0) {
            computed = estimateCostOf({ provider: line.provider, model: line.model, inputTokens: estimatedTokens, outputTokens: 0, rates })
          }
        }
        line.costEstimate = computed
      }
    }
    fs.appendFileSync(file, JSON.stringify(line) + '\n', 'utf8')
    return true
  } catch {
    return false
  }
}

/** 读回用法日志：当前文件 + 轮转文件 .1 一起读，按时间顺序返回最后 limit 行；损坏行跳过。 */
export function readUsage(dataDir, limit = 200) {
  const max = Math.max(1, Math.trunc(Number(limit) || 200))
  const rows = []
  const base = path.join(String(dataDir === undefined || dataDir === null ? '' : dataDir), USAGE_FILE_NAME)
  for (const file of [base + '.1', base]) {
    try {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line)
          if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) rows.push(parsed)
        } catch {
          // 跳过损坏行，不因一行坏掉整个统计。
        }
      }
    } catch {
      // 文件不存在就跳过。
    }
  }
  return rows.slice(-max)
}

/* -------------------------------------------------------------------------- */
/* 汇总                                                                         */
/* -------------------------------------------------------------------------- */

function emptyUsageBucket() {
  return {
    entries: 0,
    injectCalls: 0,
    shadowCalls: 0,
    chars: 0,
    estimatedTokensTotal: 0,
    estimatedTokensCount: 0,
    inputUSD: 0,
    outputUSD: 0,
    costUSD: 0,
    costEstimateCount: 0,
    missingCost: 0,
  }
}

function finalizeUsageBucket(bucket) {
  return {
    entries: bucket.entries,
    injectCalls: bucket.injectCalls,
    shadowCalls: bucket.shadowCalls,
    chars: bucket.chars,
    estimatedTokensTotal: bucket.estimatedTokensTotal,
    estimatedTokensCount: bucket.estimatedTokensCount,
    estimatedTokensAvg: bucket.estimatedTokensCount > 0 ? round2(bucket.estimatedTokensTotal / bucket.estimatedTokensCount) : null,
    inputUSD: round6(bucket.inputUSD),
    outputUSD: round6(bucket.outputUSD),
    costUSD: round6(bucket.costUSD),
    costEstimateCount: bucket.costEstimateCount,
    missingCost: bucket.missingCost,
  }
}

function hasNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function costOfUsageRow(row, rates) {
  if (row.costEstimate !== null && typeof row.costEstimate === 'object' && hasNumber(Number(row.costEstimate.totalUSD)) && Number.isFinite(Number(row.costEstimate.totalUSD))) {
    const total = Number(row.costEstimate.totalUSD)
    const input = Number.isFinite(Number(row.costEstimate.inputUSD)) ? Number(row.costEstimate.inputUSD) : 0
    const output = Number.isFinite(Number(row.costEstimate.outputUSD)) ? Number(row.costEstimate.outputUSD) : Math.max(0, total - input)
    return { inputUSD: input, outputUSD: output, totalUSD: total }
  }
  if (!rates) return null
  let computed = estimateCostOf({
    provider: row.provider,
    model: row.model,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    totalTokens: row.totalTokens,
    chars: hasNumber(row.estimatedTokens) ? undefined : row.chars,
    rates,
  })
  if (computed === null && hasNumber(row.estimatedTokens) && row.estimatedTokens > 0) {
    computed = estimateCostOf({ provider: row.provider, model: row.model, inputTokens: row.estimatedTokens, outputTokens: 0, rates })
  }
  return computed ? { inputUSD: computed.inputUSD, outputUSD: computed.outputUSD, totalUSD: computed.totalUSD } : null
}

function addUsageRowToBucket(bucket, row, cost) {
  const isInject = row.event === 'inject'
  const isShadow = row.event === 'shadow'
  bucket.entries += 1
  if (isInject) bucket.injectCalls += 1
  if (isShadow) bucket.shadowCalls += 1
  if (hasNumber(row.chars)) bucket.chars += Math.max(0, row.chars)
  if (hasNumber(row.estimatedTokens)) {
    bucket.estimatedTokensTotal += Math.max(0, row.estimatedTokens)
    bucket.estimatedTokensCount += 1
  }
  if (cost) {
    bucket.inputUSD += cost.inputUSD
    bucket.outputUSD += cost.outputUSD
    bucket.costUSD += cost.totalUSD
    bucket.costEstimateCount += 1
  } else {
    bucket.missingCost += 1
  }
  return { isInject, isShadow }
}

/**
 * 汇总 usage 行（数组或数据目录）。注入/影子次数、条数、chars、estimatedTokens 合计/均值、
 * costEstimate 合计（仅非 null 行）与 missingCost、byProviderModel、skipped 分布。
 */
export function summarizeUsage(entriesOrDataDir, options = {}) {
  const opts = options !== null && typeof options === 'object' ? options : {}
  const rowsSource = Array.isArray(entriesOrDataDir)
    ? entriesOrDataDir
    : readUsage(String(entriesOrDataDir === undefined || entriesOrDataDir === null ? '' : entriesOrDataDir), Number(opts.limit) > 0 ? Number(opts.limit) : 1e9)
  const rows = rowsSource.filter((row) => row !== null && typeof row === 'object' && !Array.isArray(row))
  const rates = opts.rates && typeof opts.rates === 'object' ? opts.rates : pricingMapOf([opts])
  const total = emptyUsageBucket()
  const buckets = new Map()
  const skipped = {}
  let skippedTotal = 0
  let injectItems = 0
  let shadowItems = 0
  let injectChars = 0
  let shadowChars = 0
  let injectEstimatedTotal = 0
  let injectEstimatedCount = 0
  for (const row of rows) {
    const cost = costOfUsageRow(row, rates)
    const flags = addUsageRowToBucket(total, row, cost)
    const idsCount = Array.isArray(row.ids) ? row.ids.length : 0
    const memoryIdsCount = Array.isArray(row.memoryIds) ? row.memoryIds.length : 0
    if (flags.isInject) {
      injectItems += idsCount + memoryIdsCount
      if (hasNumber(row.chars)) injectChars += Math.max(0, row.chars)
      if (hasNumber(row.estimatedTokens)) {
        injectEstimatedTotal += Math.max(0, row.estimatedTokens)
        injectEstimatedCount += 1
      }
    }
    if (flags.isShadow) {
      shadowItems += idsCount + memoryIdsCount
      if (hasNumber(row.chars)) shadowChars += Math.max(0, row.chars)
    }
    const provider = row.provider === undefined || row.provider === null || String(row.provider).trim() === '' ? '' : String(row.provider).trim()
    const model = row.model === undefined || row.model === null || String(row.model).trim() === '' ? '' : String(row.model).trim()
    const key = provider === '' && model === '' ? '(unset)' : (provider === '' ? '/ ' + model : (model === '' ? provider : provider + '/' + model))
    if (!buckets.has(key)) buckets.set(key, emptyUsageBucket())
    addUsageRowToBucket(buckets.get(key), row, cost)
    const reasonValues = Array.isArray(row.skipped) ? row.skipped : [row.skipped]
    for (const reason of reasonValues) {
      if (typeof reason !== 'string' || reason.trim() === '') continue
      skipped[reason] = (skipped[reason] || 0) + 1
      skippedTotal += 1
    }
  }
  const byProviderModel = {}
  for (const [key, bucket] of buckets.entries()) byProviderModel[key] = finalizeUsageBucket(bucket)
  const finalTotal = finalizeUsageBucket(total)
  return {
    entries: rows.length,
    injectCalls: finalTotal.injectCalls,
    shadowCalls: finalTotal.shadowCalls,
    otherCalls: rows.length - finalTotal.injectCalls - finalTotal.shadowCalls,
    injectItems,
    shadowItems,
    chars: finalTotal.chars,
    injectChars,
    shadowChars,
    estimatedTokensTotal: finalTotal.estimatedTokensTotal,
    estimatedTokensCount: finalTotal.estimatedTokensCount,
    estimatedTokensAvg: finalTotal.estimatedTokensAvg,
    injectEstimatedTokensTotal: injectEstimatedTotal,
    injectEstimatedTokensAvg: injectEstimatedCount > 0 ? round2(injectEstimatedTotal / injectEstimatedCount) : null,
    inputUSD: finalTotal.inputUSD,
    outputUSD: finalTotal.outputUSD,
    costUSD: finalTotal.costUSD,
    costEstimateCount: finalTotal.costEstimateCount,
    missingCost: finalTotal.missingCost,
    currency: 'USD',
    byProviderModel,
    skipped,
    skippedTotal,
  }
}

/* -------------------------------------------------------------------------- */
/* 冷启动 helper（纯函数，默认 shadow 不改变行为）                               */
/* -------------------------------------------------------------------------- */

export const COLD_START_MODES = Object.freeze(['off', 'shadow', 'on'])
export const COLD_START_DEFAULTS = Object.freeze({ coldStart: 'shadow', coldStartTurns: 10, coldStartMinConfidence: null })
export const COLD_START_MAX_TURNS = 100

export function normalizeColdStartMode(value) {
  if (value === true) return 'on'
  if (value === false) return 'off'
  const text = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  return COLD_START_MODES.includes(text) ? text : 'shadow'
}

/**
 * 冷启动判定（只给建议，不直接改注入）：
 *   newLibrary = librarySize <= 0；inWarmup = turn 为 1..N 的整数（N 钳制 1..100，默认 10）；
 *   lowConfidence = 阈值为有限数字 && confidence 为有限数字 && confidence < 阈值；
 *   active = mode !== 'off' && newLibrary && (inWarmup || lowConfidence)。
 * mode='shadow'（默认）时 active 仅作记账/影子对照，调用方只有 mode='on' 才应执行仅 shadow 保守动作。
 * @returns {{mode:'off'|'shadow'|'on', active:boolean, reason:'disabled'|'existing-library'|'cold-library'|'low-confidence'|'warm'}}
 */
export function coldStartDecision(input = {}) {
  const spec = input !== null && typeof input === 'object' ? input : {}
  const config = spec.config !== null && typeof spec.config === 'object' ? spec.config : {}
  const mode = normalizeColdStartMode(config.coldStart)
  if (mode === 'off') return { mode, active: false, reason: 'disabled' }
  const rawTurns = toFiniteNumber(config.coldStartTurns)
  const turns = rawTurns === null ? COLD_START_DEFAULTS.coldStartTurns : Math.min(COLD_START_MAX_TURNS, Math.max(1, Math.trunc(rawTurns)))
  const rawLibrary = toFiniteNumber(spec.librarySize)
  const librarySize = rawLibrary === null ? 0 : rawLibrary
  const newLibrary = librarySize <= 0
  if (!newLibrary) return { mode, active: false, reason: 'existing-library' }
  const thresholdRaw = config.coldStartMinConfidence
  const threshold = typeof thresholdRaw === 'number' && Number.isFinite(thresholdRaw) ? thresholdRaw : null
  const confidence = typeof spec.confidence === 'number' && Number.isFinite(spec.confidence) ? spec.confidence : null
  const lowConfidence = threshold !== null && confidence !== null && confidence < threshold
  const turn = spec.turn
  const inWarmup = typeof turn === 'number' && Number.isInteger(turn) && turn >= 1 && turn <= turns
  const active = newLibrary && (inWarmup || lowConfidence)
  let reason = 'warm'
  if (inWarmup) reason = 'cold-library'
  else if (lowConfidence) reason = 'low-confidence'
  return { mode, active, reason }
}
