/**
 * P2-5 成本可见与冷启动 helper 测试（新行为全部为纯 helper/独立模块，不写真实库、不联网）。
 * 覆盖：tokenEstimateOf、estimateCostOf、logUsage 扩展与旧字段、轮转/坏行、store.js 旧 API 兼容、
 *       summarizeUsage、llm-ledger 追加/白名单/脱敏/缺失 token/轮转/坏尾行/汇总、coldStartDecision。
 * Run: node kernel/tests/p2-cost.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  USAGE_FILE_NAME,
  USAGE_MAX_BYTES,
  USAGE_TEXT_LIMIT,
  TOKEN_ESTIMATE_VERSION,
  sanitizeUsageText,
  tokenEstimateOf,
  estimateCostOf,
  resolveRateOf,
  logUsage,
  readUsage,
  summarizeUsage,
  coldStartDecision,
  normalizeColdStartMode,
  COLD_START_DEFAULTS,
  COLD_START_MODES,
  COLD_START_MAX_TURNS,
} from '../usage.js'
import {
  LLM_LEDGER_FILE_NAME,
  LLM_LEDGER_MAX_BYTES,
  LLM_LEDGER_VERSION,
  LLM_LEDGER_TEXT_LIMIT,
  llmLedgerPath,
  recordLlmCall,
  readLlmLedger,
  summarizeLlmCosts,
} from '../llm-ledger.js'
import {
  USAGE_FILE_NAME as STORE_USAGE_FILE_NAME,
  USAGE_MAX_BYTES as STORE_USAGE_MAX_BYTES,
  USAGE_TEXT_LIMIT as STORE_USAGE_TEXT_LIMIT,
  sanitizeUsageText as storeSanitizeUsageText,
  logUsage as storeLogUsage,
  readUsage as storeReadUsage,
} from '../store.js'

let passed = 0
let failed = 0
const temps = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log('       ' + (error && error.message ? error.message : error))
  }
}

function tempDir(prefix = 'exp-p2-cost-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  temps.push(dir)
  return dir
}

const RATES = {
  'deepseek/flash': { inputPer1M: 2, outputPer1M: 8 },
  deepseek: { inputPer1M: 1, outputPer1M: 4 },
  '*': { inputPer1M: 0.5, outputPer1M: 1 },
}

/* ---------------------------------- tokenEstimateOf ---------------------------------- */
check('tokenEstimateOf：中英/全角/假名谚文/空串/空白压缩/确定性', () => {
  assert.equal(tokenEstimateOf(''), 0)
  assert.equal(tokenEstimateOf(null), 0)
  assert.equal(tokenEstimateOf(undefined), 0)
  assert.equal(tokenEstimateOf('   \n\t  '), 0)
  assert.equal(tokenEstimateOf('hello world'), 3)
  assert.equal(tokenEstimateOf('hello   world'), tokenEstimateOf('hello world'))
  assert.equal(tokenEstimateOf('记忆召回'), 4)
  assert.equal(tokenEstimateOf('abc中文'), 3)
  assert.equal(tokenEstimateOf('ＡＢＣ１２３'), 6)
  assert.equal(tokenEstimateOf('カタカナ한글'), 6)
  assert.equal(tokenEstimateOf('😀'), 1)
  assert.equal(tokenEstimateOf('记'.repeat(40)), 40)
  assert.equal(tokenEstimateOf('a'.repeat(40)), 10)
  const text = '混合 mixed 文本 123，全角！'
  assert.ok(Number.isInteger(tokenEstimateOf(text)))
  assert.ok(tokenEstimateOf(text) > 0)
  assert.equal(tokenEstimateOf('记'.repeat(40)), 40, '确定性：重复调用结果相同')
  assert.ok(tokenEstimateOf('记'.repeat(40)) > tokenEstimateOf('a'.repeat(40)), 'CJK 每字约 1 token，ASCII 约 4 字符 1 token')
  assert.equal(TOKEN_ESTIMATE_VERSION, 'heuristic-v1')
})

/* ---------------------------------- estimateCostOf ---------------------------------- */
check('estimateCostOf：精确键/按 provider 兜底/* 兜底/config.llmPricing', () => {
  const exact = estimateCostOf({ provider: 'deepseek', model: 'flash', inputTokens: 1_000_000, outputTokens: 500_000, rates: RATES })
  assert.deepEqual(exact, { currency: 'USD', inputUSD: 2, outputUSD: 4, totalUSD: 6, estimated: true, rateKey: 'deepseek/flash' })
  const byProvider = estimateCostOf({ provider: 'deepseek', model: 'chat', inputTokens: 2_000_000, outputTokens: 1_000_000, rates: RATES })
  assert.equal(byProvider.rateKey, 'deepseek')
  assert.equal(byProvider.inputUSD, 2)
  assert.equal(byProvider.outputUSD, 4)
  assert.equal(byProvider.totalUSD, 6)
  const wildcard = estimateCostOf({ provider: 'other', model: 'x', inputTokens: 1_000_000, outputTokens: 1_000_000, rates: RATES })
  assert.equal(wildcard.rateKey, '*')
  assert.equal(wildcard.totalUSD, 1.5)
  const viaConfig = estimateCostOf({
    provider: 'deepseek',
    model: 'flash',
    inputTokens: 1000,
    outputTokens: 1000,
    config: { llmPricing: { 'deepseek/flash': { inputPer1M: 10, outputPer1M: 20 } } },
  })
  assert.equal(viaConfig.inputUSD, 0.01)
  assert.equal(viaConfig.outputUSD, 0.02)
  assert.equal(viaConfig.totalUSD, 0.03)
  const viaOptions = estimateCostOf({ provider: 'deepseek', model: 'flash', inputTokens: 1_000_000, outputTokens: 0 }, { rates: RATES })
  assert.equal(viaOptions.inputUSD, 2)
  assert.equal(viaOptions.outputUSD, 0)
  assert.equal(viaOptions.estimated, true)
  const totalOnly = estimateCostOf({ provider: 'deepseek', model: 'flash', totalTokens: 1_000_000, rates: RATES })
  assert.equal(totalOnly.inputUSD, 2)
  assert.equal(totalOnly.outputUSD, 0)
  assert.equal(totalOnly.totalUSD, 2)
  const fromChars = estimateCostOf({ provider: 'deepseek', model: 'flash', chars: '记忆召回', rates: RATES })
  assert.equal(fromChars.inputUSD, 0.000008)
  assert.equal(fromChars.totalUSD, 0.000008)
  assert.equal(resolveRateOf(RATES, 'deepseek', 'flash').rateKey, 'deepseek/flash')
  assert.equal(resolveRateOf(RATES, 'nobody', 'none').rateKey, '*', '精确/provider 未命中时走 * 兜底')
})

check('estimateCostOf：无费率/无 token/0 token/未知模型不编造价格（null）', () => {
  assert.equal(estimateCostOf({ provider: 'deepseek', model: 'flash', inputTokens: 1000, outputTokens: 1000 }), null)
  assert.equal(estimateCostOf({ provider: 'deepseek', model: 'flash', inputTokens: 1000, outputTokens: 1000, rates: {} }), null)
  const onlyKnown = { 'deepseek/flash': { inputPer1M: 2, outputPer1M: 8 } }
  assert.equal(estimateCostOf({ provider: 'unknown', model: 'u', inputTokens: 1000, outputTokens: 1000, rates: onlyKnown }), null)
  assert.equal(estimateCostOf({ provider: 'deepseek', model: 'flash', rates: onlyKnown }), null)
  assert.equal(estimateCostOf({ provider: 'deepseek', model: 'flash', inputTokens: 0, outputTokens: 0, rates: onlyKnown }), null)
  assert.equal(estimateCostOf({ provider: 'deepseek', model: 'flash', inputTokens: 10, outputTokens: 10, rates: { 'deepseek/flash': { inputPer1M: 'abc', outputPer1M: 8 } } }), null)
  assert.equal(estimateCostOf({ provider: 'deepseek', model: 'flash', inputTokens: 10, outputTokens: 10, rates: { 'deepseek/flash': { inputPer1M: -1, outputPer1M: 8 } } }), null)
  assert.equal(estimateCostOf({ inputTokens: 10, outputTokens: 10, rates: onlyKnown }), null)
  assert.equal(estimateCostOf(), null)
  assert.equal(resolveRateOf({ 'deepseek/flash': { inputPer1M: 2, outputPer1M: 8 } }, 'nobody', 'none'), null)
})

/* ---------------------------------- logUsage 扩展 ---------------------------------- */
check('logUsage：新增 estimatedTokens/costEstimate，旧字段与脱敏截断全保留，text 原文不落盘', () => {
  const dir = tempDir()
  const now = new Date('2026-12-15T06:00:00.000Z')
  const ok = logUsage(dir, {
    tool: 'passive-recall',
    event: 'inject',
    mode: 'on',
    sessionId: 's1',
    turn: 3,
    ids: ['a', 'b'],
    scores: [0.8, 0.6],
    similarities: [0.5, 0.4],
    outcomes: ['success', null],
    memoryIds: ['m1'],
    memorySimilarities: [0.7],
    topSimilarity: 0.6,
    chars: 120,
    latencyMs: 12,
    skipped: null,
    fingerprint: 'fp',
  }, { now, text: '记忆召回 abcd', provider: 'deepseek', model: 'flash', rates: RATES })
  assert.equal(ok, true)
  const rows = readUsage(dir)
  assert.equal(rows.length, 1)
  const row = rows[0]
  assert.equal(row.at, '2026-12-15T06:00:00.000Z')
  assert.equal(row.tool, 'passive-recall')
  assert.equal(row.event, 'inject')
  assert.equal(row.mode, 'on')
  assert.equal(row.sessionId, 's1')
  assert.equal(row.turn, 3)
  assert.deepEqual(row.ids, ['a', 'b'])
  assert.deepEqual(row.scores, [0.8, 0.6])
  assert.deepEqual(row.similarities, [0.5, 0.4])
  assert.deepEqual(row.outcomes, ['success', null])
  assert.deepEqual(row.memoryIds, ['m1'])
  assert.deepEqual(row.memorySimilarities, [0.7])
  assert.equal(row.topSimilarity, 0.6)
  assert.equal(row.chars, 120)
  assert.equal(row.latencyMs, 12)
  assert.equal(row.skipped, null)
  assert.equal(row.fingerprint, 'fp')
  assert.equal(row.estimatedTokens, 6)
  assert.equal(row.tokenEstimateMethod, 'text-heuristic')
  assert.equal(row.provider, 'deepseek')
  assert.equal(row.model, 'flash')
  assert.deepEqual(row.costEstimate, { currency: 'USD', inputUSD: 0.000012, outputUSD: 0, totalUSD: 0.000012, estimated: true, rateKey: 'deepseek/flash' })
  const raw = fs.readFileSync(path.join(dir, USAGE_FILE_NAME), 'utf8')
  assert.ok(!raw.includes('记忆召回 abcd'), 'text 原文不应落盘')
  assert.equal(Object.prototype.hasOwnProperty.call(row, 'text'), false)

  const okOld = logUsage(dir, { tool: 'engram_record', op: 'added', intent: 'token=sk-abc12345678 测试', action: 'x'.repeat(200) }, { now })
  assert.equal(okOld, true)
  const old = readUsage(dir).find((item) => item.tool === 'engram_record')
  assert.ok(old)
  assert.equal(old.op, 'added')
  assert.ok(!old.intent.includes('sk-abc12345678'))
  assert.equal(old.action.length, 120)
  for (const key of ['estimatedTokens', 'tokenEstimateMethod', 'costEstimate']) {
    assert.equal(Object.prototype.hasOwnProperty.call(old, key), false, '旧工具行键集保持原样：' + key)
  }
  assert.equal(logUsage(dir, { tool: 'engram_record', op: 'added', chars: 9 }, { now, estimate: true }), true)
  const optedIn = readUsage(dir).find((item) => item.tool === 'engram_record' && item.chars === 9)
  assert.ok(optedIn)
  assert.equal(optedIn.estimatedTokens, 9)
  assert.equal(optedIn.tokenEstimateMethod, 'chars-upper-bound')
  assert.equal(optedIn.costEstimate, null)
  assert.equal(Object.prototype.hasOwnProperty.call(optedIn, 'estimate'), false, '控制字段不落盘')
})

check('logUsage：chars-only 上界粗估、tokenEstimateOfText 参数、显式 estimatedTokens/input+output 计费', () => {
  const dir = tempDir()
  const now = new Date('2026-12-15T06:10:00.000Z')
  logUsage(dir, { tool: 'passive-recall', event: 'shadow', chars: 37 }, { now })
  logUsage(dir, { tool: 'x', tokenEstimateOfText: '中文abc', chars: 5 }, { now })
  logUsage(dir, { tool: 'y', estimatedTokens: 42.2 }, { now })
  logUsage(dir, { tool: 'z', provider: 'deepseek', model: 'flash', inputTokens: 1_000_000, outputTokens: 500_000 }, { now, rates: RATES })
  const rows = readUsage(dir)
  const shadow = rows.find((row) => row.event === 'shadow')
  assert.equal(shadow.estimatedTokens, 37, 'chars-only 上界：ceil(chars)')
  assert.equal(shadow.tokenEstimateMethod, 'chars-upper-bound')
  assert.equal(shadow.costEstimate, null)
  const heur = rows.find((row) => row.tool === 'x')
  assert.equal(heur.estimatedTokens, 3)
  assert.equal(heur.tokenEstimateMethod, 'text-heuristic')
  const provided = rows.find((row) => row.tool === 'y')
  assert.equal(provided.estimatedTokens, 43)
  assert.equal(provided.tokenEstimateMethod, 'provided')
  const billed = rows.find((row) => row.tool === 'z')
  assert.deepEqual(billed.costEstimate, { currency: 'USD', inputUSD: 2, outputUSD: 4, totalUSD: 6, estimated: true, rateKey: 'deepseek/flash' })
  const raw = fs.readFileSync(path.join(dir, USAGE_FILE_NAME), 'utf8')
  assert.ok(!raw.includes('中文abc'), 'tokenEstimateOfText 原值不应落盘')
})

check('兼容 store.js 旧 usage API：常量/脱敏一致；新旧 logUsage 互相可读、可一起汇总', () => {
  assert.equal(USAGE_FILE_NAME, STORE_USAGE_FILE_NAME)
  assert.equal(USAGE_MAX_BYTES, STORE_USAGE_MAX_BYTES)
  assert.equal(USAGE_TEXT_LIMIT, STORE_USAGE_TEXT_LIMIT)
  const home = os.homedir()
  const samples = [
    'hello   world',
    home + '\\proj token=sk-abc123456789 password=hunter2 Bearer abcdefgh12345',
    '长'.repeat(300),
    'ghp_abcdefgh12345 secret=zzz api_key: qqq',
    '',
    '😀'.repeat(200),
  ]
  for (const sample of samples) {
    assert.equal(sanitizeUsageText(sample), storeSanitizeUsageText(sample))
    assert.equal(sanitizeUsageText(sample, 10), storeSanitizeUsageText(sample, 10))
  }
  const dir = tempDir()
  assert.equal(storeLogUsage(dir, { tool: 'legacy', ids: ['a'], chars: 10 }), true)
  const fromNew = readUsage(dir)
  assert.equal(fromNew.length, 1)
  assert.equal(fromNew[0].tool, 'legacy')
  assert.deepEqual(fromNew[0].ids, ['a'])
  assert.equal(fromNew[0].chars, 10)
  assert.equal(logUsage(dir, { tool: 'new', chars: 8 }, { text: 'abcd' }), true)
  const fromStore = storeReadUsage(dir)
  assert.equal(fromStore.length, 2)
  assert.equal(fromStore[1].tool, 'new')
  assert.equal(fromStore[1].estimatedTokens, 1)
  const sum = summarizeUsage(dir)
  assert.equal(sum.entries, 2)
  assert.equal(sum.chars, 18)
  assert.equal(sum.estimatedTokensCount, 1)
  assert.equal(sum.estimatedTokensTotal, 1)
  assert.equal(sum.missingCost, 2)
  // store.js 重导出后，被动召回风格的 inject 行（只传 chars）应带估算字段
  const dir2 = tempDir()
  assert.equal(storeLogUsage(dir2, { tool: 'passive-recall', event: 'inject', ids: ['x'], chars: 15 }), true)
  const passiveRow = storeReadUsage(dir2)[0]
  assert.equal(passiveRow.estimatedTokens, 15)
  assert.equal(passiveRow.tokenEstimateMethod, 'chars-upper-bound')
  assert.equal(passiveRow.costEstimate, null)
})

check('logUsage 轮转/maxBytes/损坏行容错/usageLog:false 与旧字段保持', () => {
  const dir = tempDir()
  const now = new Date('2026-12-15T06:20:00.000Z')
  for (let i = 0; i < 40; i += 1) {
    logUsage(dir, {
      tool: 'passive-recall',
      event: 'inject',
      mode: 'on',
      ids: ['id-' + i],
      scores: [0.5],
      similarities: [0.4],
      chars: 20 + i,
      skipped: i % 2 === 0 ? 'repeat' : null,
    }, { now, maxBytes: 1024 })
  }
  assert.equal(fs.existsSync(path.join(dir, USAGE_FILE_NAME + '.1')), true, '应产生 usage.jsonl.1')
  const currentLines = fs.readFileSync(path.join(dir, USAGE_FILE_NAME), 'utf8').trim().split('\n').length
  const rows = readUsage(dir, 500)
  assert.ok(rows.length > currentLines, '跨文件读回应多于当前文件')
  assert.ok(rows.length <= 40)
  for (const row of rows) {
    assert.equal(row.tool, 'passive-recall')
    assert.equal(Array.isArray(row.ids), true)
    assert.equal(typeof row.chars, 'number')
    assert.equal(Array.isArray(row.scores), true)
  }
  const before = rows.length
  fs.appendFileSync(path.join(dir, USAGE_FILE_NAME), '{"corrupt": ', 'utf8')
  assert.equal(readUsage(dir, 500).length, before, '坏尾行应被跳过')
  const sum = summarizeUsage(dir)
  assert.equal(sum.entries, before)
  assert.ok(sum.skippedToday === undefined)
  assert.ok(sum.skippedTotal > 0)
  assert.equal(fs.existsSync(path.join(dir, USAGE_FILE_NAME)) && readUsage(path.join(dir, 'missing-dir')).length, 0)
  const quiet = tempDir()
  assert.equal(logUsage(quiet, { tool: 'x' }, { enabled: false }), false)
  assert.equal(fs.existsSync(path.join(quiet, USAGE_FILE_NAME)), false)
  const tiny = tempDir()
  assert.equal(logUsage(tiny, { tool: 'x', chars: 3 }, { maxBytes: 10 }), true, 'maxBytes 下限 1024，不因过小拒绝写入')
})

/* ---------------------------------- summarizeUsage ---------------------------------- */
check('summarizeUsage：注入/影子次数、条数、chars、token 合计/均值、费用与 missingCost、byProviderModel、skipped', () => {
  const cost1 = { currency: 'USD', inputUSD: 0.04, outputUSD: 0.06, totalUSD: 0.1, estimated: true, rateKey: 'deepseek/flash' }
  const rows = [
    { event: 'inject', tool: 'passive-recall', provider: 'deepseek', model: 'flash', ids: ['a', 'b'], memoryIds: ['m1'], chars: 100, estimatedTokens: 30, costEstimate: cost1, skipped: null },
    { event: 'shadow', tool: 'passive-recall', provider: 'deepseek', model: 'flash', ids: ['c'], chars: 20, estimatedTokens: 60, costEstimate: null, skipped: 'low-score' },
    { event: 'inject', tool: 'passive-recall', ids: [], chars: 0, estimatedTokens: 0, skipped: 'repeat', costEstimate: null },
    { tool: 'engram_record', op: 'added', skipped: null },
  ]
  const sum = summarizeUsage(rows)
  assert.equal(sum.entries, 4)
  assert.equal(sum.injectCalls, 2)
  assert.equal(sum.shadowCalls, 1)
  assert.equal(sum.otherCalls, 1)
  assert.equal(sum.injectItems, 3)
  assert.equal(sum.shadowItems, 1)
  assert.equal(sum.chars, 120)
  assert.equal(sum.injectChars, 100)
  assert.equal(sum.shadowChars, 20)
  assert.equal(sum.estimatedTokensTotal, 90)
  assert.equal(sum.estimatedTokensCount, 3)
  assert.equal(sum.estimatedTokensAvg, 30)
  assert.equal(sum.injectEstimatedTokensTotal, 30)
  assert.equal(sum.injectEstimatedTokensAvg, 15)
  assert.equal(sum.inputUSD, 0.04)
  assert.equal(sum.outputUSD, 0.06)
  assert.equal(sum.costUSD, 0.1)
  assert.equal(sum.currency, 'USD')
  assert.equal(sum.costEstimateCount, 1)
  assert.equal(sum.missingCost, 3)
  assert.deepEqual(sum.skipped, { repeat: 1, 'low-score': 1 })
  assert.equal(sum.skippedTotal, 2)
  assert.deepEqual(sum.byProviderModel['deepseek/flash'], {
    entries: 2,
    injectCalls: 1,
    shadowCalls: 1,
    chars: 120,
    estimatedTokensTotal: 90,
    estimatedTokensCount: 2,
    estimatedTokensAvg: 45,
    inputUSD: 0.04,
    outputUSD: 0.06,
    costUSD: 0.1,
    costEstimateCount: 1,
    missingCost: 1,
  })
  assert.equal(sum.byProviderModel['(unset)'].entries, 2)
  assert.equal(sum.byProviderModel['(unset)'].missingCost, 2)
})

check('summarizeUsage：rates/config.llmPricing 重算缺失费用、estimatedTokens 兜底、从目录读取', () => {
  const rates = { p: { inputPer1M: 1, outputPer1M: 2 } }
  const rows = [{ event: 'inject', provider: 'p', model: 'm', inputTokens: 1_000_000, outputTokens: 500_000, chars: 10, estimatedTokens: 4, skipped: null }]
  const sum = summarizeUsage(rows, { rates })
  assert.equal(sum.costUSD, 2)
  assert.equal(sum.costEstimateCount, 1)
  assert.equal(sum.missingCost, 0)
  assert.equal(summarizeUsage(rows, { config: { llmPricing: rates } }).costUSD, 2)
  const onlyEstimated = [{ event: 'inject', ids: ['a'], chars: 10, estimatedTokens: 5, provider: 'p', model: 'm', skipped: null }]
  const sumEst = summarizeUsage(onlyEstimated, { rates })
  assert.equal(sumEst.costUSD, 0.000005)
  assert.equal(sumEst.costEstimateCount, 1)
  assert.equal(summarizeUsage(onlyEstimated).missingCost, 1)

  const dir = tempDir()
  const now = new Date('2026-12-15T06:30:00.000Z')
  logUsage(dir, { tool: 'passive-recall', event: 'inject', ids: ['a'], chars: 12, skipped: null }, { now, provider: 'p', model: 'm', text: '记忆', rates })
  logUsage(dir, { tool: 'passive-recall', event: 'shadow', ids: ['b'], chars: 5, skipped: 'weak' }, { now, provider: 'p', model: 'm' })
  const fromDir = summarizeUsage(dir, { rates })
  assert.equal(fromDir.entries, 2)
  assert.equal(fromDir.injectCalls, 1)
  assert.equal(fromDir.shadowCalls, 1)
  assert.equal(fromDir.injectItems, 1)
  assert.equal(fromDir.shadowItems, 1)
  assert.equal(fromDir.chars, 17)
  assert.equal(fromDir.estimatedTokensTotal, 7)
  assert.equal(fromDir.costUSD, 0.000007)
  assert.equal(fromDir.costEstimateCount, 2)
  assert.equal(fromDir.missingCost, 0)
  assert.equal(fromDir.byProviderModel['p/m'].entries, 2)
})

/* ---------------------------------- llm-ledger ---------------------------------- */
check('llm-ledger：默认路径/追加/entryId/可选路径与上限配置', () => {
  const dir = tempDir()
  const now = new Date('2026-12-15T07:00:00.000Z')
  assert.equal(llmLedgerPath(dir), path.resolve(dir, LLM_LEDGER_FILE_NAME))
  const rec = recordLlmCall({
    dataDir: dir,
    usage: 'consolidate',
    provider: 'deepseek',
    model: 'flash',
    inputTokens: 1000,
    outputTokens: 500,
    totalTokens: 1500,
    durationMs: 123,
    degraded: false,
    fallbackReason: null,
    budgetHit: false,
    jobKey: 'job-1',
    source: 'gam',
    now,
  })
  assert.equal(rec.version, 1)
  assert.equal(rec.ts, '2026-12-15T07:00:00.000Z')
  assert.equal(typeof rec.entryId, 'string')
  assert.ok(rec.entryId.length > 0)
  assert.equal(rec.usage, 'consolidate')
  assert.equal(rec.provider, 'deepseek')
  assert.equal(rec.model, 'flash')
  assert.equal(rec.inputTokens, 1000)
  assert.equal(rec.outputTokens, 500)
  assert.equal(rec.totalTokens, 1500)
  assert.equal(rec.durationMs, 123)
  assert.equal(rec.degraded, false)
  assert.equal(rec.fallbackReason, null)
  assert.equal(rec.budgetHit, false)
  assert.equal(rec.jobKey, 'job-1')
  assert.equal(rec.source, 'gam')
  assert.equal(fs.existsSync(path.join(dir, LLM_LEDGER_FILE_NAME)), true)
  assert.deepEqual(readLlmLedger(dir), [rec])
  const rec2 = recordLlmCall(dir, {
    usage: 'classify',
    provider: 'deepseek',
    model: 'flash',
    inputTokens: 50,
    outputTokens: 20,
    degraded: true,
    fallbackReason: 'timeout',
    budgetHit: true,
    now,
    entryId: 'fixed-1',
  })
  assert.equal(rec2.entryId, 'fixed-1')
  assert.equal(readLlmLedger(dir).length, 2)
  assert.equal(readLlmLedger(dir, { limit: 1 })[0].entryId, 'fixed-1')
  assert.equal(readLlmLedger({ dataDir: dir }, { limit: 1 })[0].entryId, 'fixed-1')
  assert.equal(readLlmLedger(dir, { limit: 0 }).length, 0)
  assert.equal(readLlmLedger(path.join(dir, 'nope')).length, 0)

  const custom = path.join(dir, 'sub', 'custom.jsonl')
  const customSpec = { dataDir: dir, file: 'sub/custom.jsonl' }
  assert.equal(llmLedgerPath(customSpec), path.resolve(custom))
  const rec3 = recordLlmCall({ ...customSpec, usage: 'p1-assist', provider: 'deepseek', model: 'flash', inputTokens: 1, outputTokens: 2 })
  assert.equal(rec3.version, 1)
  assert.equal(fs.existsSync(custom), true)
  assert.equal(readLlmLedger(customSpec).length, 1)
  assert.equal(fs.existsSync(path.join(dir, LLM_LEDGER_FILE_NAME)), true, '自定义路径不影响默认账本')
  assert.equal(readLlmLedger(dir).length, 2)
  assert.equal(recordLlmCall(null), null)
  assert.equal(recordLlmCall({}), null)
  assert.equal(recordLlmCall({ dataDir: dir, enabled: false, usage: 'x' }), null)
  assert.equal(LLM_LEDGER_FILE_NAME, 'llm-usage.jsonl')
  assert.equal(LLM_LEDGER_VERSION, 1)
  assert.ok(LLM_LEDGER_MAX_BYTES >= 1024)
  assert.equal(LLM_LEDGER_TEXT_LIMIT, 80)
})

check('llm-ledger：白名单丢未知字段（prompt/正文/密钥不落盘）、敏感串脱敏、字符串截断', () => {
  const dir = tempDir()
  const longReason = 'Bearer sk-terrible123456789 ' + 'reason '.repeat(40)
  const rec = recordLlmCall({
    dataDir: dir,
    usage: '  consolidate  ',
    prompt: '绝密提示词 SECRET_PROMPT_TEXT',
    body: '正文敏感内容 BODY_SECRET',
    messages: [{ role: 'user', content: 'MESSAGE_SECRET' }],
    apiKey: 'sk-shouldnotappear12345',
    fallbackReason: longReason,
    jobKey: 'k'.repeat(300),
    source: os.homedir() + '\\proj token=abc123',
    unknownField: 'zzz',
    entryId: 'e-1',
  })
  const expectedKeys = ['version', 'ts', 'entryId', 'usage', 'provider', 'model', 'inputTokens', 'outputTokens', 'totalTokens', 'durationMs', 'degraded', 'fallbackReason', 'budgetHit', 'jobKey', 'source']
  assert.deepEqual(Object.keys(rec).sort(), expectedKeys.slice().sort())
  assert.equal(rec.usage, 'consolidate')
  assert.ok(!rec.fallbackReason.includes('sk-terrible123456789'))
  assert.ok(rec.fallbackReason.startsWith('Bearer ') && rec.fallbackReason.includes('***'), '凭据样式应打码')
  assert.ok(Array.from(rec.fallbackReason).length <= LLM_LEDGER_TEXT_LIMIT)
  assert.equal(Array.from(rec.jobKey).length, LLM_LEDGER_TEXT_LIMIT)
  assert.ok(rec.source.includes('~'))
  assert.ok(!rec.source.includes(os.homedir()))
  assert.ok(rec.source.includes('token=***'))
  const raw = fs.readFileSync(path.join(dir, LLM_LEDGER_FILE_NAME), 'utf8')
  for (const secret of ['SECRET_PROMPT_TEXT', 'BODY_SECRET', 'MESSAGE_SECRET', 'sk-shouldnotappear12345', 'sk-terrible123456789', '"prompt"', '"body"', '"messages"', '"apiKey"', 'unknownField', os.homedir()]) {
    assert.ok(!raw.includes(secret), '不应落盘：' + secret)
  }
  assert.equal(readLlmLedger(dir).length, 1)
})

check('llm-ledger：缺失/非法 token 保持 null，不推导 totalTokens；汇总只加已知值', () => {
  const dir = tempDir()
  const rec1 = recordLlmCall({ dataDir: dir, usage: 'consolidate', inputTokens: 10, outputTokens: 5 })
  assert.equal(rec1.inputTokens, 10)
  assert.equal(rec1.outputTokens, 5)
  assert.equal(rec1.totalTokens, null, 'totalTokens 缺失不伪造')
  assert.equal(rec1.durationMs, null)
  assert.equal(rec1.degraded, false)
  assert.equal(rec1.budgetHit, false)
  assert.equal(rec1.fallbackReason, null)
  const rec2 = recordLlmCall({ dataDir: dir, usage: 'consolidate', inputTokens: '100', outputTokens: -3, totalTokens: NaN, durationMs: '9', degraded: 'yes', budgetHit: 1 })
  assert.equal(rec2.inputTokens, null)
  assert.equal(rec2.outputTokens, null)
  assert.equal(rec2.totalTokens, null)
  assert.equal(rec2.durationMs, null)
  assert.equal(rec2.degraded, false)
  assert.equal(rec2.budgetHit, false)
  const rec3 = recordLlmCall({ dataDir: dir, usage: 'consolidate' })
  assert.equal(rec3.inputTokens, null)
  assert.equal(rec3.outputTokens, null)
  assert.equal(rec3.totalTokens, null)
  const rows = readLlmLedger(dir)
  assert.equal(rows.length, 3)
  assert.equal(rows[1].inputTokens, null)
  const sum = summarizeLlmCosts(dir)
  assert.equal(sum.calls, 3)
  assert.equal(sum.inputTokens, 10)
  assert.equal(sum.outputTokens, 5)
  assert.equal(sum.totalTokens, 15, 'input+output 都已知时汇总可算出总数')
  assert.equal(sum.unknownTokenCalls, 2)
  assert.equal(sum.costEstimate, null, '无费率时 costEstimate 为 null')
  assert.equal(sum.degradedCalls, 0)
  assert.equal(sum.fallbackCalls, 0)
  assert.equal(sum.budgetHitCalls, 0)
})

check('llm-ledger：轮转/maxBytes、坏尾行与坏中间行跳过、跨文件读回顺序与 limit', () => {
  const dir = tempDir()
  for (let i = 0; i < 40; i += 1) {
    recordLlmCall({
      dataDir: dir,
      usage: 'consolidate',
      provider: 'p',
      model: 'm',
      inputTokens: i,
      outputTokens: i * 2,
      totalTokens: i * 3,
      durationMs: i,
      jobKey: 'job-' + i,
      now: new Date(2026, 0, 1, 0, 0, i),
      maxBytes: 1024,
    })
  }
  const file = path.join(dir, LLM_LEDGER_FILE_NAME)
  assert.equal(fs.existsSync(file + '.1'), true, '应产生 llm-usage.jsonl.1')
  const currentLines = fs.readFileSync(file, 'utf8').trim().split('\n').length
  const all = readLlmLedger(dir)
  assert.ok(all.length > currentLines, '跨文件读回应多于当前文件')
  assert.ok(all.length <= 40)
  for (const row of all) assert.equal(row.version, 1)
  const lastTwo = readLlmLedger(dir, { limit: 2 })
  assert.equal(lastTwo.length, 2)
  assert.equal(lastTwo[0].inputTokens, all[all.length - 2].inputTokens)
  assert.equal(lastTwo[1].inputTokens, 39)
  const before = all.length
  fs.appendFileSync(file, '{"bad tail":', 'utf8')
  assert.equal(readLlmLedger(dir).length, before, '坏尾行跳过')

  const dir2 = tempDir()
  fs.writeFileSync(path.join(dir2, LLM_LEDGER_FILE_NAME), '{"version":1,"entryId":"a"}\n{broken middle\n{"version":1,"entryId":"b"}\n{"half",', 'utf8')
  const rows = readLlmLedger(dir2)
  assert.deepEqual(rows.map((row) => row.entryId), ['a', 'b'])
  const dir3 = tempDir()
  assert.equal(readLlmLedger(dir3).length, 0)
})

check('summarizeLlmCosts：按 usage/provider-model/jobKey 汇总、降级/fallback/预算命中率、费用与缺失、config.llmPricing', () => {
  const dir = tempDir()
  const now = new Date('2026-12-15T08:00:00.000Z')
  recordLlmCall({ dataDir: dir, usage: 'consolidate', provider: 'deepseek', model: 'flash', inputTokens: 1_000_000, outputTokens: 500_000, totalTokens: 1_500_000, durationMs: 100, degraded: false, jobKey: 'job-1', source: 'gam', now })
  recordLlmCall({ dataDir: dir, usage: 'classify', provider: 'deepseek', model: 'flash', inputTokens: 100, outputTokens: null, totalTokens: null, durationMs: 300, degraded: true, fallbackReason: 'rule-fallback', budgetHit: true, jobKey: 'job-1', now })
  recordLlmCall({ dataDir: dir, usage: 'consolidate', provider: 'other', model: 'misc', durationMs: null, degraded: false, jobKey: null, now })
  recordLlmCall({ dataDir: dir, usage: 'classify', provider: 'deepseek', model: 'flash', inputTokens: 10, outputTokens: 5, degraded: false, budgetHit: false, jobKey: 'job-2', now })
  const rates = { 'deepseek/flash': { inputPer1M: 2, outputPer1M: 8 } }
  const sum = summarizeLlmCosts(dir, { rates })
  assert.equal(sum.calls, 4)
  assert.equal(sum.inputTokens, 1_000_110)
  assert.equal(sum.outputTokens, 500_005)
  assert.equal(sum.totalTokens, 1_500_015)
  assert.equal(sum.unknownTokenCalls, 2)
  assert.equal(sum.durationMs, 400)
  assert.equal(sum.durationMsCount, 2)
  assert.equal(sum.durationMsAvg, 200)
  assert.equal(sum.degradedCalls, 1)
  assert.equal(sum.degradedRate, 0.25)
  assert.equal(sum.fallbackCalls, 1)
  assert.equal(sum.fallbackRate, 0.25)
  assert.equal(sum.budgetHitCalls, 1)
  assert.equal(sum.budgetHitRate, 0.25)
  assert.deepEqual(sum.costEstimate, { currency: 'USD', inputUSD: 2.00022, outputUSD: 4.00004, totalUSD: 6.00026, estimatedCalls: 3, missingCostCalls: 1 })
  assert.equal(sum.byUsage.consolidate.calls, 2)
  assert.equal(sum.byUsage.consolidate.costEstimate.estimatedCalls, 1)
  assert.equal(sum.byUsage.consolidate.costEstimate.missingCostCalls, 1)
  assert.equal(sum.byUsage.classify.calls, 2)
  assert.equal(sum.byUsage.classify.degradedCalls, 1)
  assert.equal(sum.byProviderModel['deepseek/flash'].calls, 3)
  assert.equal(sum.byProviderModel['deepseek/flash'].costEstimate.estimatedCalls, 3)
  assert.equal(sum.byProviderModel['other/misc'].calls, 1)
  assert.equal(sum.byProviderModel['other/misc'].costEstimate.missingCostCalls, 1)
  assert.equal(sum.byJobKey['job-1'].calls, 2)
  assert.equal(sum.byJobKey['(none)'].calls, 1)
  assert.equal(sum.byJobKey['job-2'].calls, 1)

  const noRates = summarizeLlmCosts(dir)
  assert.equal(noRates.costEstimate, null)
  assert.equal(noRates.byUsage.consolidate.costEstimate, null)
  const viaConfig = summarizeLlmCosts({ dataDir: dir, config: { llmPricing: rates } })
  assert.equal(viaConfig.costEstimate.totalUSD, 6.00026)
  const viaArray = summarizeLlmCosts(readLlmLedger(dir), { rates })
  assert.equal(viaArray.calls, 4)
  assert.equal(viaArray.costEstimate.totalUSD, 6.00026)
  const emptyDir = tempDir()
  const empty = summarizeLlmCosts(emptyDir)
  assert.equal(empty.calls, 0)
  assert.equal(empty.costEstimate, null)
  assert.deepEqual(empty.byUsage, {})
  assert.equal(empty.durationMsAvg, null)
  const emptyPriced = summarizeLlmCosts(emptyDir, { rates })
  assert.deepEqual(emptyPriced.costEstimate, { currency: 'USD', inputUSD: 0, outputUSD: 0, totalUSD: 0, estimatedCalls: 0, missingCostCalls: 0 })
})

/* ---------------------------------- coldStartDecision ---------------------------------- */
check('coldStartDecision：默认 shadow、新库前 N 轮（默认 10）、turn 边界', () => {
  assert.deepEqual(coldStartDecision({}), { mode: 'shadow', active: false, reason: 'warm' })
  assert.deepEqual(coldStartDecision(), { mode: 'shadow', active: false, reason: 'warm' })
  assert.deepEqual(coldStartDecision({ config: {}, librarySize: 0, turn: 1 }), { mode: 'shadow', active: true, reason: 'cold-library' })
  assert.deepEqual(coldStartDecision({ config: {}, librarySize: 0, turn: 10 }), { mode: 'shadow', active: true, reason: 'cold-library' })
  assert.deepEqual(coldStartDecision({ config: {}, librarySize: 0, turn: 11 }), { mode: 'shadow', active: false, reason: 'warm' })
  assert.deepEqual(coldStartDecision({ config: {}, librarySize: 0, turn: null }), { mode: 'shadow', active: false, reason: 'warm' })
  assert.deepEqual(coldStartDecision({ config: {}, librarySize: 0, turn: 0 }), { mode: 'shadow', active: false, reason: 'warm' })
  assert.deepEqual(coldStartDecision({ config: {}, librarySize: 0, turn: -1 }), { mode: 'shadow', active: false, reason: 'warm' })
  assert.deepEqual(coldStartDecision({ config: {}, librarySize: 0, turn: 1.5 }), { mode: 'shadow', active: false, reason: 'warm' })
  assert.deepEqual(coldStartDecision({ config: {}, librarySize: 0, turn: '1' }), { mode: 'shadow', active: false, reason: 'warm' })
  assert.equal(normalizeColdStartMode(undefined), 'shadow')
  assert.equal(normalizeColdStartMode('bogus'), 'shadow')
  assert.equal(normalizeColdStartMode(true), 'on')
  assert.equal(normalizeColdStartMode(false), 'off')
  assert.deepEqual(COLD_START_DEFAULTS, { coldStart: 'shadow', coldStartTurns: 10, coldStartMinConfidence: null })
  assert.deepEqual(COLD_START_MODES, ['off', 'shadow', 'on'])
})

check('coldStartDecision：on/off、已有库不 active、低置信与优先级', () => {
  assert.deepEqual(coldStartDecision({ config: { coldStart: 'on' }, librarySize: 0, turn: 1 }), { mode: 'on', active: true, reason: 'cold-library' })
  assert.deepEqual(coldStartDecision({ config: { coldStart: 'on' }, librarySize: 1, turn: 1 }), { mode: 'on', active: false, reason: 'existing-library' })
  assert.deepEqual(coldStartDecision({ config: { coldStart: 'shadow' }, librarySize: 5, turn: 1 }), { mode: 'shadow', active: false, reason: 'existing-library' })
  assert.deepEqual(coldStartDecision({ config: { coldStart: 'off' }, librarySize: 0, turn: 1 }), { mode: 'off', active: false, reason: 'disabled' })
  assert.deepEqual(coldStartDecision({ config: { coldStart: false }, librarySize: 0, turn: 1, confidence: 0.01 }), { mode: 'off', active: false, reason: 'disabled' })
  assert.deepEqual(coldStartDecision({ config: { coldStart: true }, librarySize: 0, turn: 1 }), { mode: 'on', active: true, reason: 'cold-library' })

  const cfg = { coldStart: 'on', coldStartTurns: 10, coldStartMinConfidence: 0.5 }
  assert.deepEqual(coldStartDecision({ config: cfg, librarySize: 0, turn: 50, confidence: 0.2 }), { mode: 'on', active: true, reason: 'low-confidence' })
  assert.deepEqual(coldStartDecision({ config: cfg, librarySize: 0, turn: 50, confidence: 0.499 }), { mode: 'on', active: true, reason: 'low-confidence' })
  assert.deepEqual(coldStartDecision({ config: cfg, librarySize: 0, turn: 50, confidence: 0.5 }), { mode: 'on', active: false, reason: 'warm' })
  assert.deepEqual(coldStartDecision({ config: cfg, librarySize: 0, turn: 50, confidence: null }), { mode: 'on', active: false, reason: 'warm' })
  assert.deepEqual(coldStartDecision({ config: cfg, librarySize: 0, turn: null, confidence: 0.2 }), { mode: 'on', active: true, reason: 'low-confidence' })
  assert.deepEqual(coldStartDecision({ config: cfg, librarySize: 0, turn: 1, confidence: 0.2 }), { mode: 'on', active: true, reason: 'cold-library' })
  assert.deepEqual(coldStartDecision({ config: { coldStart: 'on', coldStartMinConfidence: null }, librarySize: 0, turn: 50, confidence: 0.01 }), { mode: 'on', active: false, reason: 'warm' })
  assert.deepEqual(coldStartDecision({ config: { coldStart: 'on', coldStartMinConfidence: '0.5' }, librarySize: 0, turn: 50, confidence: 0.01 }), { mode: 'on', active: false, reason: 'warm' })
  assert.deepEqual(coldStartDecision({ config: cfg, librarySize: 5, turn: 1, confidence: 0.01 }), { mode: 'on', active: false, reason: 'existing-library' })
})

check('coldStartDecision：coldStartTurns 钳制 1..100 与非法值回落默认 10', () => {
  assert.equal(COLD_START_MAX_TURNS, 100)
  const mk = (turns) => ({ coldStart: 'on', coldStartTurns: turns })
  assert.equal(coldStartDecision({ config: mk(0), librarySize: 0, turn: 1 }).active, true)
  assert.equal(coldStartDecision({ config: mk(0), librarySize: 0, turn: 2 }).active, false)
  assert.equal(coldStartDecision({ config: mk(-5), librarySize: 0, turn: 1 }).active, true)
  assert.equal(coldStartDecision({ config: mk(-5), librarySize: 0, turn: 2 }).active, false)
  assert.equal(coldStartDecision({ config: mk(500), librarySize: 0, turn: 100 }).active, true)
  assert.equal(coldStartDecision({ config: mk(500), librarySize: 0, turn: 101 }).active, false)
  assert.equal(coldStartDecision({ config: mk(2.9), librarySize: 0, turn: 2 }).active, true)
  assert.equal(coldStartDecision({ config: mk(2.9), librarySize: 0, turn: 3 }).active, false)
  assert.equal(coldStartDecision({ config: mk('3'), librarySize: 0, turn: 3 }).active, true)
  assert.equal(coldStartDecision({ config: mk('3'), librarySize: 0, turn: 4 }).active, false)
  assert.equal(coldStartDecision({ config: mk('oops'), librarySize: 0, turn: 10 }).active, true)
  assert.equal(coldStartDecision({ config: mk('oops'), librarySize: 0, turn: 11 }).active, false)
  assert.equal(coldStartDecision({ config: mk(NaN), librarySize: 0, turn: 10 }).active, true)
  assert.equal(coldStartDecision({ config: mk(null), librarySize: 0, turn: 10 }).active, true)
  assert.equal(coldStartDecision({ config: mk(undefined), librarySize: 0, turn: 11 }).active, false)
})

for (const dir of temps) {
  try {
    const resolved = path.resolve(dir)
    if (resolved.startsWith(path.resolve(os.tmpdir()))) fs.rmSync(resolved, { recursive: true, force: true })
  } catch {
    // 清理失败不影响测试结果。
  }
}

console.log('')
console.log('结果：通过 ' + passed + ' 项，失败 ' + failed + ' 项')
if (failed > 0) process.exit(1)
