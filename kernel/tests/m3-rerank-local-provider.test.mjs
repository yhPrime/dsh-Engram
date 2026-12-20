/**
 * M3 reranker stage-3 optional local adapter tests.
 * Synthetic fixtures only: fake @huggingface/transformers runtime + tiny files in os.tmpdir.
 * No network, no real model weights, no real user data. One optional REAL test is gated by env
 * DSH_M3_RERANK_TEST_RUNTIME_DIR / DSH_M3_RERANK_TEST_MODEL_DIR / DSH_M3_RERANK_TEST_TOKENIZER_DIR.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  createLocalRerankerProvider, RERANK_LOCAL_MODEL, RERANK_LOCAL_PROVIDER_CODES, RerankLocalProviderError,
} from '../continuity/reranker-local-provider.js'

const CODE = RERANK_LOCAL_PROVIDER_CODES
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex')
const readLog = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []

function fakeRuntimeSource(logPath) {
  return [
    "'use strict'",
    "const fs = require('node:fs')",
    'const LOG = ' + JSON.stringify(logPath),
    'const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))',
    'function record(entry) { try { fs.appendFileSync(LOG, JSON.stringify(entry) + "\\n") } catch (error) {} }',
    'const env = {}',
    'async function from_pretrained_tokenizer(dir, options) {',
    "  record({ op: 'tokenizer.load', dir, localFilesOnly: options && options.local_files_only })",
    "  if (dir.includes('fail-tokenizer')) throw new Error('synthetic tokenizer load failure')",
    "  if (dir.includes('slowload')) await delay(3000)",
    '  return async function tokenize(queries, opts = {}) {',
    "    if (!Array.isArray(queries) || queries.length < 1) throw new Error('synthetic invalid tokenizer input')",
    "    const passages = Array.isArray(opts.text_pair) ? opts.text_pair.slice() : []",
    "    record({ op: 'tokenize', queries: queries.slice(), passages, options: { truncation: opts.truncation, max_length: opts.max_length, padding: opts.padding, add_special_tokens: opts.add_special_tokens, return_tensor: opts.return_tensor } })",
    "    if (queries.some((q) => q.includes('__tokenize_throw__'))) throw new Error('synthetic tokenize failure')",
    "    if (queries.some((q) => q.includes('__slow__')) || passages.some((p) => p.includes('__slow__'))) await delay(5000)",
    '    return { input_ids: { dims: [queries.length, 4], data: new Array(queries.length * 4).fill(1) }, __fake: { queries: queries.slice(), passages } }',
    '  }',
    '}',
    'async function from_pretrained_model(dir, options) {',
    "  record({ op: 'model.load', dir, options: { local_files_only: options && options.local_files_only, subfolder: options && options.subfolder, dtype: options && options.dtype, device: options && options.device, use_external_data_format: options && options.use_external_data_format } })",
    "  if (dir.includes('fail-model')) throw new Error('synthetic ONNX load failure')",
    '  return async function infer(enc) {',
    '    const fake = enc && enc.__fake',
    "    if (!fake) throw new Error('synthetic missing encoding')",
    '    const n = fake.queries.length',
    "    record({ op: 'infer', queries: fake.queries.slice(), passages: fake.passages.slice(), dims: enc.input_ids.dims })",
    "    if (fake.queries.some((q) => q.includes('__slow__')) || fake.passages.some((p) => p.includes('__slow__'))) await delay(5000)",
    '    const values = fake.queries.map((q, i) => {',
    '      const p = fake.passages[i]',
    "      if (q.includes('__infer_throw__')) throw new Error('synthetic inference failure')",
    "      if (q === 'query-alpha' && p === 'passage-beta') return 7.25",
    "      if (p.includes('__neg__')) return -4.5",
    "      if (p.includes('__nan__')) return Number.NaN",
    "      if (q === 'before' && p === 'after') return 0.75",
    '      return Array.from(p).length + 0.125',
    '    })',
    "    if (fake.passages.some((p) => p.includes('__twocol__'))) return { logits: { dims: [n, 2], data: new Array(n * 2).fill(1) } }",
    "    if (fake.passages.some((p) => p.includes('__rows__'))) return { logits: { dims: [n + 1, 1], data: new Array(n + 1).fill(1) } }",
    '',
    '    return { logits: { dims: [n, 1], data: values } }',
    '  }',
    '}',
    'module.exports = { env, AutoTokenizer: { from_pretrained: from_pretrained_tokenizer }, AutoModelForSequenceClassification: { from_pretrained: from_pretrained_model } }',
  ].join('\n')
}

function makeFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m3-rerank-'))
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }) } catch (error) {} })
  const runtimeDir = path.join(root, 'runtime')
  const logPath = path.join(root, 'runtime-calls.jsonl')
  const pkgDir = path.join(runtimeDir, 'node_modules', '@huggingface', 'transformers')
  fs.mkdirSync(pkgDir, { recursive: true })
  fs.writeFileSync(path.join(runtimeDir, 'package.json'), JSON.stringify({ name: 'm3-rerank-fake-runtime', version: '0.0.0', main: 'index.cjs' }))
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@huggingface/transformers', version: '9.9.9-fake', main: 'index.cjs' }))
  fs.writeFileSync(path.join(pkgDir, 'index.cjs'), fakeRuntimeSource(logPath))
  const modelDir = path.join(root, 'model')
  fs.mkdirSync(path.join(modelDir, 'onnx'), { recursive: true })
  const modelBuf = Buffer.from('synthetic-rerank-onnx-model-bytes-not-real-weights')
  fs.writeFileSync(path.join(modelDir, 'onnx', 'model.onnx'), modelBuf)
  const tokenizerDir = path.join(root, 'tokenizer')
  fs.mkdirSync(tokenizerDir, { recursive: true })
  const tokenizerBuf = Buffer.from('{"synthetic":"tokenizer-json-not-real"}')
  fs.writeFileSync(path.join(tokenizerDir, 'tokenizer.json'), tokenizerBuf)
  const expectedAssets = { onnxModel: { bytes: modelBuf.length, sha256: sha256(modelBuf) }, tokenizer: { bytes: tokenizerBuf.length, sha256: sha256(tokenizerBuf) } }
  const config = (extra = {}) => ({ runtimeDir, modelDir, tokenizerDir, expectedAssets, startupTimeoutMs: 5000, requestTimeoutMs: 3000, ...extra })
  return { root, runtimeDir, logPath, modelDir, tokenizerDir, expectedAssets, config }
}

function copyVariant(srcDir, relative, destRoot, name) {
  const dest = path.join(destRoot, name)
  fs.mkdirSync(dest, { recursive: true })
  const srcFile = path.join(srcDir, relative)
  const destFile = path.join(dest, relative)
  fs.mkdirSync(path.dirname(destFile), { recursive: true })
  fs.copyFileSync(srcFile, destFile)
  return dest
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => { assert.ok(error instanceof RerankLocalProviderError || error instanceof Error); assert.ok(error.code === code, 'expected ' + code + ' but got ' + error.code + ': ' + error.message); return true })
}

test('RR-CFG-01 default off and invalid configuration are inert, typed and spawn nothing', async (t) => {
  const fx = makeFixture(t)
  const defaults = createLocalRerankerProvider()
  assert.equal(defaults.available, false); assert.equal(defaults.reason, CODE.OFF); assert.equal(defaults.status().configured, false); assert.equal(defaults.status().state, 'off'); assert.equal(defaults.status().childPid, null)
  assert.equal(defaults.status().output.calibrated, false); assert.equal(defaults.status().capabilities.rawLogits, false)
  await expectCode(defaults.scorePairs({ query: 'q', candidates: ['c'] }), CODE.OFF)
  await expectCode(defaults.warmup(), CODE.OFF)
  await defaults.close(); await defaults.close()
  assert.equal(defaults.status().state, 'closed'); await expectCode(defaults.warmup(), CODE.CLOSED)
  const disabled = createLocalRerankerProvider({ enabled: false, ...fx.config() })
  assert.equal(disabled.reason, CODE.OFF); assert.equal(disabled.status().childPid, null); await disabled.close()
  const emptyObject = createLocalRerankerProvider({ onAudit: () => { throw new Error('audit must not break off') } })
  assert.equal(emptyObject.reason, CODE.OFF)
  const invalidCases = [
    { enabled: true },
    { ...fx.config(), tokenizerDir: undefined },
    { ...fx.config(), modelDir: 'relative/model' },
    { ...fx.config(), maxPairs: 0 },
    { ...fx.config(), maxPairs: 17 },
    { ...fx.config(), maxLength: 1000 },
    { ...fx.config(), requestTimeoutMs: 5 },
    { ...fx.config(), expectedAssets: { onnxModel: { bytes: 1, sha256: 'abc' }, tokenizer: fx.expectedAssets.tokenizer } },
  ]
  for (const options of invalidCases) {
    const audits = []
    const provider = createLocalRerankerProvider({ ...options, onAudit: (entry) => audits.push(entry) })
    assert.equal(provider.available, false); assert.equal(provider.reason, CODE.CONFIG_INVALID, JSON.stringify(options))
    assert.equal(provider.status().state, 'unavailable'); assert.equal(provider.status().childPid, null)
    await expectCode(provider.warmup(), CODE.CONFIG_INVALID); await expectCode(provider.scorePairs({ query: 'q', candidates: ['c'] }), CODE.CONFIG_INVALID)
    assert.equal(audits.length, 1); assert.equal(audits[0].type, 'unavailable')
    await provider.close()
  }
  const nonRecord = createLocalRerankerProvider('not-an-object')
  assert.equal(nonRecord.reason, CODE.CONFIG_INVALID)
  assert.deepEqual(readLog(fx.logPath), [])
})

test('RR-WARM-02 lazy explicit warmup loads once offline inside the isolated child', async (t) => {
  const fx = makeFixture(t)
  const audits = []
  const provider = createLocalRerankerProvider({ ...fx.config(), onAudit: (entry) => audits.push(entry) })
  try {
    assert.equal(provider.available, false); assert.equal(provider.reason, CODE.NOT_WARMED); assert.equal(provider.status().state, 'idle'); assert.equal(provider.status().childPid, null)
    assert.deepEqual(readLog(fx.logPath), [])
    const ready = await provider.warmup()
    assert.equal(ready.ready, true); assert.equal(ready.model.modelId, RERANK_LOCAL_MODEL.modelId); assert.equal(ready.output.calibrated, false); assert.equal(ready.output.probability, null)
    assert.ok(Number.isFinite(ready.loadMs) && ready.loadMs >= 0); assert.equal(ready.integrity.onnxModel.sha256, fx.expectedAssets.onnxModel.sha256); assert.equal(ready.integrity.tokenizer.sha256, fx.expectedAssets.tokenizer.sha256); assert.equal(Object.isFrozen(ready), true)
    const status = provider.status()
    assert.equal(provider.available, true); assert.equal(status.state, 'ready'); assert.equal(status.available, true); assert.equal(status.reason, null)
    assert.ok(Number.isInteger(status.childPid) && status.childPid > 0); assert.equal(status.packages.transformers, '9.9.9-fake'); assert.deepEqual({ ...status.counters }, { requested: 0, completed: 0, failed: 0, timeouts: 0, cancelled: 0, rejected: 0, lateReplies: 0 })
    assert.deepEqual(audits.map((entry) => entry.type), ['loading', 'spawned', 'ready'])
    let log = readLog(fx.logPath)
    const tokenizerLoads = log.filter((entry) => entry.op === 'tokenizer.load')
    const modelLoads = log.filter((entry) => entry.op === 'model.load')
    assert.equal(tokenizerLoads.length, 1); assert.equal(tokenizerLoads[0].localFilesOnly, true); assert.equal(modelLoads.length, 1)
    assert.deepEqual({ ...modelLoads[0].options }, { local_files_only: true, subfolder: 'onnx', dtype: 'fp32', device: 'cpu', use_external_data_format: false })
    const warmTokenize = log.filter((entry) => entry.op === 'tokenize')
    assert.equal(warmTokenize.length, 1); assert.deepEqual(warmTokenize[0].queries, ['warmup probe']); assert.deepEqual(warmTokenize[0].passages, ['warmup passage'])
    assert.equal(warmTokenize[0].options.truncation, true); assert.equal(warmTokenize[0].options.max_length, 512); assert.equal(warmTokenize[0].options.add_special_tokens, true)
    const again = await provider.warmup()
    assert.equal(again.ready, true); assert.equal(provider.status().childPid, status.childPid)
    log = readLog(fx.logPath)
    assert.equal(log.filter((entry) => entry.op === 'tokenizer.load').length, 1); assert.equal(log.filter((entry) => entry.op === 'model.load').length, 1)
    assert.equal(audits.filter((entry) => entry.type === 'ready').length, 1)
  } finally { await provider.close() }
})

test('RR-SCORE-03 raw unbounded logits keep candidate order and the query is always first', async (t) => {
  const fx = makeFixture(t)
  const provider = createLocalRerankerProvider(fx.config())
  try {
    await provider.warmup()
    const input = { query: 'query-alpha', candidates: [{ id: 'res-high', text: 'passage-beta' }, 'plain other', { id: 'neg', text: '__neg__passage' }] }
    const result = await provider.scorePairs(input)
    assert.equal(result.ok, true); assert.equal(result.orientation, 'query-first'); assert.equal(result.model.modelId, RERANK_LOCAL_MODEL.modelId); assert.equal(result.model.calibration, undefined)
    assert.equal(Object.isFrozen(result), true); assert.equal(Object.isFrozen(result.scores), true); assert.equal(Object.isFrozen(result.rawLogits), true)
    assert.deepEqual(result.scores.map((entry) => ({ index: entry.index, id: entry.id, rawLogit: entry.rawLogit })), [
      { index: 0, id: 'res-high', rawLogit: 7.25 }, { index: 1, id: null, rawLogit: 11.125 }, { index: 2, id: 'neg', rawLogit: -4.5 },
    ])
    assert.deepEqual([...result.rawLogits], [7.25, 11.125, -4.5])
    assert.equal(result.output.type, 'raw-logit'); assert.equal(result.output.calibrated, false); assert.equal(result.output.probability, null); assert.equal('probabilities' in result, false)
    assert.equal('probability' in result.scores[0], false); assert.equal('sigmoid' in result.scores[0], false)
    assert.ok(Number.isFinite(result.metrics.elapsedMs)); assert.ok(Number.isFinite(result.metrics.loadMs)); assert.ok(Number.isFinite(result.metrics.inferMs)); assert.equal(result.metrics.sequenceLength, 1)
    const log = readLog(fx.logPath)
    const warmIndex = log.findIndex((entry) => entry.op === 'infer')
    const infer = log.slice(warmIndex).find((entry) => entry.op === 'infer' && entry.queries[0] === 'query-alpha')
    assert.ok(infer, 'parent->child->runtime reached inference')
    assert.deepEqual(infer.queries, ['query-alpha', 'query-alpha', 'query-alpha']); assert.deepEqual(infer.passages, ['passage-beta', 'plain other', '__neg__passage'])
    const tok = log.filter((entry) => entry.op === 'tokenize' && entry.queries[0] === 'query-alpha')
    assert.equal(tok.length, 1); assert.deepEqual(tok[0].passages, input.candidates.map((candidate) => typeof candidate === 'string' ? candidate : candidate.text))
    const status = provider.status()
    assert.deepEqual({ ...status.counters }, { requested: 1, completed: 1, failed: 0, timeouts: 0, cancelled: 0, rejected: 0, lateReplies: 0 })
    assert.deepEqual([...status.lastRequest.rawLogits], [7.25, 11.125, -4.5]); assert.equal(status.lastRequest.candidateCount, 3); assert.ok(!('query' in status.lastRequest)); assert.ok(!('candidates' in status.lastRequest))
    const serialized = JSON.stringify(status)
    for (const secret of ['query-alpha', 'passage-beta', 'plain other', '__neg__passage']) assert.equal(serialized.includes(secret), false)
    // Explicit query/passage orientation probe: only query-first order scores 0.75 in the fake.
    const probe = await provider.scorePairs({ query: 'before', candidates: [{ id: 'p', text: 'after' }] })
    assert.equal(probe.rawLogits[0], 0.75); assert.equal(provider.status().counters.completed, 2)
  } finally { await provider.close() }
})

test('RR-ERR-04 invalid input and pre-aborted signals are typed and never spawn a worker', async (t) => {
  const fx = makeFixture(t)
  const provider = createLocalRerankerProvider(fx.config({ maxPairs: 2, maxQueryChars: 16, maxCandidateChars: 16 }))
  try {
    const badInputs = [
      undefined, null, [], {},
      { query: '', candidates: ['ok'] },
      { query: '   ', candidates: ['ok'] },
      { query: 'x'.repeat(17), candidates: ['ok'] },
      { query: 'q', candidates: [] },
      { query: 'q', candidates: ['a', 'b', 'c'] },
      { query: 'q', candidates: [''] },
      { query: 'q', candidates: [{}] },
      { query: 'q', candidates: [{ id: 7, text: 'ok' }] },
      { query: 'q', candidates: [{ id: 'i', text: '   ' }] },
      { query: 'q', candidates: [{ id: 'i', text: 'x'.repeat(17) }] },
      { query: 'q', candidates: ['ok'], timeoutMs: 5 },
      { query: 'q', candidates: ['ok'], signal: {} },
    ]
    for (const input of badInputs) await expectCode(provider.scorePairs(input), CODE.INVALID_INPUT)
    await expectCode(provider.warmup({ timeoutMs: 5 }), CODE.INVALID_INPUT)
    assert.equal(provider.status().state, 'idle'); assert.equal(provider.status().childPid, null); assert.equal(provider.status().counters.requested, 0)
    assert.deepEqual(readLog(fx.logPath), [])
    const controller = new AbortController(); controller.abort('synthetic')
    await expectCode(provider.scorePairs({ query: 'q', candidates: ['ok'], signal: controller.signal }), CODE.CANCELLED)
    const status = provider.status()
    assert.equal(status.state, 'idle'); assert.equal(status.childPid, null); assert.equal(status.counters.cancelled, 1); assert.equal(status.counters.requested, 0)
  } finally { await provider.close() }
})

test('RR-FAIL-05 request timeout, abort and close terminate the child without hanging or reusing it', async (t) => {
  const fx = makeFixture(t)
  // timeout while scoring
  const timed = createLocalRerankerProvider(fx.config({ requestTimeoutMs: 250 }))
  try {
    await timed.warmup()
    const pid = timed.status().childPid
    const started = Date.now()
    await expectCode(timed.scorePairs({ query: 'slow please', candidates: [{ id: 's', text: '__slow__' }] }), CODE.TIMEOUT)
    assert.ok(Date.now() - started < 2500, 'timeout should fire near its deadline, not after model completion')
    await sleep(150)
    const status = timed.status()
    assert.equal(timed.available, false); assert.equal(status.state, 'unavailable'); assert.equal(status.reason, CODE.TIMEOUT); assert.equal(status.childPid, null); assert.equal(status.lastError.code, CODE.TIMEOUT)
    assert.equal(status.counters.timeouts, 1); assert.equal(status.counters.failed, 1); assert.equal(status.counters.completed, 0)
    await expectCode(timed.scorePairs({ query: 'q', candidates: ['ok'] }), CODE.TIMEOUT)
    await expectCode(timed.warmup(), CODE.TIMEOUT)
    assert.equal(timed.status().counters.requested, 1, 'an unavailable provider never starts new work')
    try { process.kill(pid, 0); assert.fail('timed-out child PID should be gone') } catch (error) { assert.notEqual(error.code, 'ERR_ASSERTION') }
  } finally { await timed.close() }
  // abort during scoring
  const aborted = createLocalRerankerProvider(fx.config({ requestTimeoutMs: 5000 }))
  try {
    await aborted.warmup()
    const controller = new AbortController()
    const pending = aborted.scorePairs({ query: '__slow__', candidates: ['x'], signal: controller.signal, timeoutMs: 5000 })
    setTimeout(() => controller.abort('test abort'), 80)
    await expectCode(pending, CODE.CANCELLED)
    await sleep(150)
    const status = aborted.status()
    assert.equal(status.state, 'unavailable'); assert.equal(status.reason, CODE.CANCELLED); assert.equal(status.childPid, null); assert.equal(status.counters.cancelled, 1); assert.equal(status.counters.failed, 1)
  } finally { await aborted.close() }
  // close while a request is pending: pending rejects CLOSED, child is killed after grace and close is idempotent
  const closing = createLocalRerankerProvider(fx.config({ requestTimeoutMs: 5000 }))
  await closing.warmup()
  const pending = closing.scorePairs({ query: '__slow__', candidates: ['x'], timeoutMs: 5000 })
  await sleep(80)
  const closeStarted = Date.now()
  const closePromise = closing.close()
  await expectCode(pending, CODE.CLOSED)
  await closePromise; await closing.close()
  assert.ok(Date.now() - closeStarted < 2500, 'close bounded by its grace timers')
  assert.equal(closing.available, false); assert.equal(closing.status().state, 'closed'); assert.equal(closing.status().childPid, null); assert.equal(closing.status().reason, CODE.CLOSED)
  await expectCode(closing.scorePairs({ query: 'q', candidates: ['c'] }), CODE.CLOSED); await expectCode(closing.warmup(), CODE.CLOSED)
})

test('RR-FAIL-05b startup timeout kills a slow-loading child and is reported as a bounded typed failure', async (t) => {
  const fx = makeFixture(t)
  const slowTokenizerDir = copyVariant(fx.tokenizerDir, 'tokenizer.json', fx.root, 'slowload-tokenizer')
  const provider = createLocalRerankerProvider(fx.config({ tokenizerDir: slowTokenizerDir, startupTimeoutMs: 5000 }))
  try {
    const started = Date.now()
    await expectCode(provider.scorePairs({ query: 'q', candidates: ['c'], timeoutMs: 120 }), CODE.TIMEOUT)
    assert.ok(Date.now() - started < 2000)
    await sleep(150)
    const status = provider.status()
    assert.equal(status.state, 'unavailable'); assert.equal(status.reason, CODE.TIMEOUT); assert.equal(status.childPid, null); assert.equal(status.counters.requested, 1); assert.equal(status.counters.timeouts, 1)
  } finally { await provider.close() }
})

test('RR-LOAD-06 integrity mismatch and runtime/spawn failures are explicit, leave no child, and never fabricate scores', async (t) => {
  const fx = makeFixture(t)
  // Tampered ONNX bytes: verify fails before any runtime module is required.
  fs.appendFileSync(path.join(fx.modelDir, 'onnx', 'model.onnx'), Buffer.from('tampered'))
  const tamperedModel = createLocalRerankerProvider(fx.config())
  try {
    await expectCode(tamperedModel.warmup(), CODE.MODEL_INTEGRITY)
    await sleep(100)
    const status = tamperedModel.status()
    assert.equal(status.state, 'unavailable'); assert.equal(status.reason, CODE.MODEL_INTEGRITY); assert.equal(status.lastError.code, CODE.MODEL_INTEGRITY); assert.equal(status.childPid, null); assert.equal(status.available, false)
    await expectCode(tamperedModel.scorePairs({ query: 'q', candidates: ['c'] }), CODE.MODEL_INTEGRITY)
    assert.deepEqual(readLog(fx.logPath), [], 'tamper is rejected before loading the runtime')
  } finally { await tamperedModel.close() }
  // Restore original ONNX bytes, tamper tokenizer only.
  const goodFx = makeFixture(t)
  fs.appendFileSync(path.join(goodFx.tokenizerDir, 'tokenizer.json'), Buffer.from(' '))
  const tamperedTokenizer = createLocalRerankerProvider(goodFx.config())
  try {
    await expectCode(tamperedTokenizer.warmup(), CODE.MODEL_INTEGRITY)
    assert.equal(tamperedTokenizer.status().lastError.message.includes('tokenizer'), true)
    assert.equal(tamperedTokenizer.status().reason, CODE.MODEL_INTEGRITY)
  } finally { await tamperedTokenizer.close() }
  // Restore the tokenizer bytes before reusing this fixture for loader-failure cases.
  fs.writeFileSync(path.join(goodFx.tokenizerDir, 'tokenizer.json'), Buffer.from('{"synthetic":"tokenizer-json-not-real"}'))
  assert.equal(sha256(fs.readFileSync(path.join(goodFx.tokenizerDir, 'tokenizer.json'))), goodFx.expectedAssets.tokenizer.sha256)
  // Runtime module missing entirely.
  const emptyRuntime = path.join(goodFx.root, 'runtime-empty'); fs.mkdirSync(emptyRuntime, { recursive: true })
  const missingRuntime = createLocalRerankerProvider(goodFx.config({ runtimeDir: emptyRuntime }))
  try {
    await expectCode(missingRuntime.warmup(), CODE.LOAD_FAILED)
    await sleep(100)
    assert.equal(missingRuntime.status().state, 'unavailable'); assert.equal(missingRuntime.status().reason, CODE.LOAD_FAILED); assert.equal(missingRuntime.status().childPid, null)
  } finally { await missingRuntime.close() }
  // Tokenizer and model load failures inside the installed runtime.
  const failTokenizerDir = copyVariant(goodFx.tokenizerDir, 'tokenizer.json', goodFx.root, 'fail-tokenizer')
  const tokenizerFailure = createLocalRerankerProvider(goodFx.config({ tokenizerDir: failTokenizerDir }))
  try { await expectCode(tokenizerFailure.warmup(), CODE.LOAD_FAILED); assert.equal(tokenizerFailure.status().reason, CODE.LOAD_FAILED) } finally { await tokenizerFailure.close() }
  const failModelDir = copyVariant(goodFx.modelDir, path.join('onnx', 'model.onnx'), goodFx.root, 'fail-model')
  const modelFailure = createLocalRerankerProvider(goodFx.config({ modelDir: failModelDir }))
  try { await expectCode(modelFailure.warmup(), CODE.LOAD_FAILED); assert.equal(modelFailure.status().reason, CODE.LOAD_FAILED) } finally { await modelFailure.close() }
  // Spawn failure: nonexistent Node executable.
  const spawned = []
  const badExec = createLocalRerankerProvider(goodFx.config({ nodePath: path.join(goodFx.root, 'missing-node-executable.exe'), onAudit: (entry) => spawned.push(entry.type) }))
  try {
    await assert.rejects(badExec.warmup(), (error) => { assert.ok(error instanceof RerankLocalProviderError); assert.ok([CODE.SPAWN_FAILED, CODE.CHILD_EXIT].includes(error.code), 'got ' + error.code); return true })
    await sleep(150)
    assert.equal(badExec.available, false); assert.equal(badExec.status().childPid, null)
    assert.ok([CODE.SPAWN_FAILED, CODE.CHILD_EXIT, CODE.UNAVAILABLE].includes(badExec.status().reason))
  } finally { await badExec.close() }
})

test('RR-ISOL-07 inference errors and malformed outputs reject without crashing the host; later valid calls still work', async (t) => {
  const fx = makeFixture(t)
  const provider = createLocalRerankerProvider(fx.config())
  try {
    await provider.warmup()
    const pid = provider.status().childPid
    await expectCode(provider.scorePairs({ query: '__infer_throw__', candidates: ['good passage'] }), CODE.INFER_FAILED)
    assert.equal(provider.available, true); assert.equal(provider.status().childPid, pid); assert.equal(provider.status().counters.failed, 1); assert.equal(provider.status().counters.completed, 0)
    for (const text of ['__nan__', '__twocol__', '__rows__']) await expectCode(provider.scorePairs({ query: 'normal query', candidates: [{ id: 'x', text }] }), CODE.BAD_OUTPUT)
    const stillReady = provider.status()
    assert.equal(stillReady.state, 'ready'); assert.equal(stillReady.lastError, null); assert.equal(stillReady.counters.failed, 4)
    const ok = await provider.scorePairs({ query: 'normal query', candidates: [{ id: 'ok', text: 'abc' }] })
    assert.equal(ok.rawLogits[0], 3.125); assert.equal(provider.status().counters.completed, 1); assert.equal(provider.status().childPid, pid)
    await expectCode(provider.scorePairs({ query: '__tokenize_throw__', candidates: ['p'] }), CODE.INFER_FAILED)
    const after = await provider.scorePairs({ query: 'before', candidates: [{ id: 'after', text: 'after' }] })
    assert.equal(after.rawLogits[0], 0.75); assert.equal(provider.status().counters.completed, 2)
  } finally { await provider.close() }
})

test('RR-BUSY-08 bounded queue rejects excess work and timeout rejects every pending caller once', async (t) => {
  const fx = makeFixture(t)
  const bounded = createLocalRerankerProvider(fx.config({ maxPending: 1, requestTimeoutMs: 900 }))
  try {
    await bounded.warmup()
    const first = bounded.scorePairs({ query: 'first slow', candidates: ['__slow__'], timeoutMs: 900 })
    let waited = 0; while (bounded.status().pending < 1 && waited < 1000) { await sleep(10); waited += 10 }
    assert.equal(bounded.status().pending, 1)
    await expectCode(bounded.scorePairs({ query: 'second', candidates: ['ok'], timeoutMs: 500 }), CODE.BUSY)
    await expectCode(first, CODE.TIMEOUT)
    assert.equal(bounded.status().counters.rejected, 1); assert.equal(bounded.status().reason, CODE.TIMEOUT)
  } finally { await bounded.close() }
  const shared = createLocalRerankerProvider(fx.config({ maxPending: 2, requestTimeoutMs: 700 }))
  try {
    await shared.warmup()
    const a = shared.scorePairs({ query: 'queued one', candidates: ['__slow__'], timeoutMs: 700 })
    const b = shared.scorePairs({ query: 'queued two', candidates: ['__slow__'], timeoutMs: 700 })
    const results = await Promise.allSettled([a, b])
    assert.equal(results[0].status, 'rejected'); assert.equal(results[1].status, 'rejected'); assert.equal(results[0].reason.code, CODE.TIMEOUT); assert.equal(results[1].reason.code, CODE.TIMEOUT)
    await sleep(120)
    assert.equal(shared.status().pending, 0); assert.equal(shared.status().childPid, null); assert.equal(shared.status().state, 'unavailable'); assert.equal(shared.status().counters.requested, 2)
  } finally { await shared.close() }
})

test('RR-REAL-09 opt-in real model smoke (skipped unless explicit env directories are provided)', async (t) => {
  const runtimeDir = process.env.DSH_M3_RERANK_TEST_RUNTIME_DIR
  const modelDir = process.env.DSH_M3_RERANK_TEST_MODEL_DIR
  const tokenizerDir = process.env.DSH_M3_RERANK_TEST_TOKENIZER_DIR
  if (!runtimeDir || !modelDir || !tokenizerDir) { t.skip('real reranker env directories not configured; synthetic tests above cover the adapter contract only'); return }
  const provider = createLocalRerankerProvider({ enabled: true, runtimeDir, modelDir, tokenizerDir, startupTimeoutMs: 120000, requestTimeoutMs: 120000, maxPairs: 2 })
  try {
    const ready = await provider.warmup({ timeoutMs: 120000 })
    assert.equal(ready.ready, true); assert.equal(ready.model.modelId, RERANK_LOCAL_MODEL.modelId); assert.equal(ready.integrity.onnxModel.sha256, 'c866580692c6bf274b11ca622db4329f4cbfd6f08f96af964badc31d748ef243'); assert.equal(ready.integrity.tokenizer.sha256, '609d8f4c067cd3950f88594c5a802616cea245823836ef5848ee4fc40aab5b6f')
    const result = await provider.scorePairs({ query: '如何恢复 SQLite 迁移失败？', candidates: [{ id: 'a', text: '回滚事务并校验 WAL，然后重试迁移。' }, { id: 'b', text: '今天天气晴朗，适合去公园散步。' }], timeoutMs: 120000 })
    assert.equal(result.scores.length, 2); assert.equal(typeof result.scores[0].rawLogit, 'number'); assert.equal(Number.isFinite(result.scores[0].rawLogit), true); assert.equal(Number.isFinite(result.scores[1].rawLogit), true)
    assert.equal(result.output.calibrated, false); assert.ok(Number.isFinite(result.metrics.inferMs))
  } finally { await provider.close() }
})
