/**
 * 0.21.3 主分类口径 · 第 8 轮 健壮性（计划书 v1.2 §0.1、§14、§21、§22、§23、§24）
 *
 * 第 8 轮仍是「坏输入 + 并发 + 一致性」，每条都换 R1~R7 没打过的坏法：
 *  ① `manifest.taskIndex` 被写坏：字段整体缺失 / 值是**合法 typeId 数组** / 自带
 *     `__proto__`·`constructor`·`hasOwnProperty` 这类原型敏感键 / 150000 字符超长键（超出
 *     manifest 128 KiB 预算）→ 记录与召回都不崩；写后索引可解析、值全是字符串 typeId、
 *     不污染 `Object.prototype`；超预算被摘键时 `taskIndexTruncated` 必须立起来（缺键不可信）。
 *  ② 分片缺一行（删末行 / 删首行）或整片文件丢失 → 明确报「分片损坏」且报**真实**行数
 *     （0 行不能谎报成 0），manifest 一个字节不改；修回后同一条仍就地纠正。
 *  ③ 分片多一行（同类型、新 id）/ 同文件重复 id / 尾部空行与空白行 → 读视图去重、自愈后
 *     `stats.visible`、桶声明合计、实际行数三者一致；重复 id 写后收敛成一份。
 *  ④ 并发：两个独立 tools 实例共享同一 dataDir，6 次同一 intent+action（2 次不同类型、1 次
 *     origin=auto、3 次不带类型）→ 同一 id、hits=1..6、最终类型确定、索引/usage 不串；
 *     两次独立运行归一化快照一致。
 *  ⑤ intent 含 `\u2028` / 零宽字符 / RTL 覆盖与 bidi 隔离符 / 孤立代理项 / 组合附加符 →
 *     键与落库/索引同源、重记合并；只有 `\u2028` 的 intent 被**干净拒绝**（0.23.1 起错误文案是
 *     「不能只有空白或控制字符」，不留残行、不改库）。
 *  ⑥ 10 万码点 action（国旗对 / 肤色修饰 / 组合符）与 10 万码点 intent → 分别截到 2000/500
 *     码点、键与落库同源、不劈代理对；恰好 2000 码点不截、2001 码点才截（不多截一码点）。
 *  ⑦ 类型被删后旧条仍在：按 id 删、重复删、未分类重记、显式给已删名重建 → 不悬挂、`engram_type
 *     list` 与可见行一致、索引不引用已删类型、无幽灵计数。
 *  ⑧ usage.jsonl 轮转（usageLogMaxBytes=1024，45 次召回多次轮转）→ 正常态每行都是合法 JSON、
 *     以换行结尾、shadow 行可读；往**当前**文件尾部注入半行后 `readUsage` 不崩、只返回合法行，
 *     继续轮转后 `.1` 收敛成合法 JSON，不无限增长。
 *
 * 只测不改内核；0.23.1 契约变更处只同步断言与说明（见计划书 §26）；不删用例、不 commit/push/install/重启。
 * Run: node kernel/tests/iter-0213-r8-robust.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readStore, readUsage, taskKeyOf } from '../store.js'
import { taskKeyHash } from '../shard-store.js'

const defineTool = (definition) => definition
let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

function agentAt(dir, config = {}) {
  const tools = buildTools(defineTool, { dataDir: dir, ...config })
  const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
  return {
    dir,
    call,
    record: (args) => call('engram_record', args),
    recall: (args) => call('engram_recall', args),
    type: (args) => call('engram_type', args),
  }
}

function newAgent(label, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r8-${label}-`))
  return agentAt(dir, config)
}

/** 克隆已 seed 的库：坏 manifest / 坏分片只在副本上做，避免互相污染。 */
function cloneAgent(source, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r8-${label}-`))
  fs.cpSync(source.dir, dir, { recursive: true })
  return agentAt(dir)
}

function manifestFile(dir) {
  return path.join(dir, 'manifest.json')
}

function readManifest(dir) {
  return JSON.parse(fs.readFileSync(manifestFile(dir), 'utf8'))
}

function writeManifestText(dir, text) {
  fs.writeFileSync(manifestFile(dir), text)
}

function typeByName(dir, name) {
  const manifest = readManifest(dir)
  return (Array.isArray(manifest.types) ? manifest.types : []).find((type) => type && type.name === name)
}

/** 按 manifest 读分片原始行（正常状态下用；坏行场景只数行数，不解析）。 */
function rawRows(dir) {
  if (!fs.existsSync(manifestFile(dir))) return []
  const manifest = readManifest(dir)
  const rows = []
  for (const bucket of Array.isArray(manifest.buckets) ? manifest.buckets : []) {
    const file = path.join(dir, String(bucket.file || ''))
    if (!fs.existsSync(file)) continue
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      rows.push({ file, line, row: JSON.parse(line), bucketTypeId: String(bucket.typeId || '') })
    }
  }
  return rows
}

/** 每个桶：manifest 声明的 count vs 文件实际非空行数（坏行也能数）。 */
function bucketStats(dir) {
  const manifest = readManifest(dir)
  return (Array.isArray(manifest.buckets) ? manifest.buckets : []).map((bucket) => {
    const file = path.join(dir, String(bucket.file || ''))
    const actual = fs.existsSync(file)
      ? fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').length
      : 0
    return { file: String(bucket.file || ''), typeId: String(bucket.typeId || ''), declared: Number(bucket.count) || 0, actual }
  })
}

function danglingTypeIds(dir) {
  const manifest = readManifest(dir)
  const known = new Set((Array.isArray(manifest.types) ? manifest.types : []).map((type) => String(type && type.id)))
  return rawRows(dir).filter(({ row }) => !known.has(String(row.typeId || ''))).map(({ row }) => row.id)
}

/** taskIndex 的每个值都必须只引用 manifest.types 里存在的 typeId。 */
function danglingIndexValues(dir) {
  const manifest = readManifest(dir)
  const known = new Set((Array.isArray(manifest.types) ? manifest.types : []).map((type) => String(type && type.id)))
  const index = manifest.taskIndex !== null && typeof manifest.taskIndex === 'object' && !Array.isArray(manifest.taskIndex)
    ? manifest.taskIndex
    : {}
  const bad = []
  for (const [key, value] of Object.entries(index)) {
    for (const typeId of String(value === undefined || value === null ? '' : value).split(',')) {
      const id = typeId.trim()
      if (id !== '' && !known.has(id)) bad.push(`${key.slice(0, 8)}=${id}`)
    }
  }
  return bad
}

function indexOf(dir, key) {
  const manifest = readManifest(dir)
  return manifest.taskIndex !== null && typeof manifest.taskIndex === 'object' && !Array.isArray(manifest.taskIndex)
    ? manifest.taskIndex[key]
    : undefined
}

function copiesOfRow(dir, rowId) {
  return rawRows(dir).filter(({ row }) => row.id === rowId)
}

function visibleRows(dir) {
  return readStore(dir).experiences
}

/** 一次写入后：行数 / 唯一 id / stats.visible / 桶声明合计是否与磁盘一致。 */
function consistency(dir) {
  const rows = visibleRows(dir)
  const unique = new Set(rows.map((row) => row.id)).size
  const manifest = readManifest(dir)
  const stats = manifest.stats !== null && typeof manifest.stats === 'object' ? manifest.stats : {}
  const buckets = bucketStats(dir)
  return {
    rows: rows.length,
    unique,
    visible: Number(stats.visible),
    declaredSum: buckets.reduce((sum, item) => sum + item.declared, 0),
    actualSum: buckets.reduce((sum, item) => sum + item.actual, 0),
    rows_: rows,
    danglingRows: danglingTypeIds(dir),
    danglingIndex: danglingIndexValues(dir),
    duplicates: manifest.duplicates,
  }
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/
const TYPE_ID_VALUE_RE = /^ty_[A-Za-z0-9_-]{1,64}$/

function assertIndexValuesAreTypeIdStrings(dir, label) {
  const manifest = readManifest(dir)
  const index = manifest.taskIndex !== null && typeof manifest.taskIndex === 'object' && !Array.isArray(manifest.taskIndex)
    ? manifest.taskIndex
    : {}
  for (const [key, value] of Object.entries(index)) {
    assert.equal(typeof value, 'string', `${label}：索引值必须是字符串（键 ${key.slice(0, 10)}… 实测 ${typeof value}）`)
    for (const part of value.split(',')) {
      assert.match(part.trim(), TYPE_ID_VALUE_RE, `${label}：索引值里的 typeId 形态不对（${part}）`)
    }
  }
  return index
}

// ① taskIndex 被写坏（新坏法：字段缺失 / 值是合法 typeId 数组 / 原型敏感键 / 超长键）
await check('① taskIndex 坏输入（字段缺失 / 值=合法 typeId 数组 / 原型敏感键 / 150k 超长键）：记录召回不崩、写后索引干净、原型不被污染', () => {
  const base = newAgent('bad-index')
  const intent = 'R8 坏索引意图'
  const action = 'R8 坏索引动作'
  const r0 = base.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
  const key = taskKeyOf(intent, action)
  const oldType = typeByName(base.dir, '测试迭代')
  base.type({ action: 'create', name: '开发' })
  const devType = typeByName(base.dir, '开发')
  assert.ok(oldType && devType, '前置：测试迭代 / 开发 应存在')

  const attempt = (label, prepare) => {
    const agent = cloneAgent(base, `idx-${label.replace(/[^\w]/g, '_')}`)
    const manifest = readManifest(agent.dir)
    const text = prepare(manifest, agent.dir)
    if (typeof text === 'string') writeManifestText(agent.dir, text)
    // 换全新 tools 实例：排除进程内缓存替坏索引兜底。
    const fresh = agentAt(agent.dir)
    let out = null
    let recordError = null
    let recallError = null
    let recallOut = null
    try {
      out = fresh.record({ intent, action, outcome: 'success', typeName: '开发' })
    } catch (error) {
      recordError = error
    }
    try {
      recallOut = fresh.recall({ intent, limit: 3 })
    } catch (error) {
      recallError = error
    }
    const rows = visibleRows(agent.dir)
    const manifestAfter = readManifest(agent.dir)
    return { agent, out, recordError, recallError, recallOut, rows, manifestAfter, text }
  }

  const problems = []
  const expectMerged = (label, result) => {
    const { out, recordError, recallError, recallOut, rows } = result
    if (recordError !== null) return `${label}：记录抛错（${recordError.message}）`
    if (recallError !== null) return `${label}：召回抛错（${recallError.message}）`
    if (out === null) return `${label}：记录无回执`
    if (!recallOut || !Array.isArray(recallOut.candidates)) return `${label}：召回回执缺 candidates`
    if (out.action !== 'updated' || out.id !== r0.id || out.hits !== 2 || out.typeName !== '开发') {
      return `${label}：action=${out.action} 同 id=${out.id === r0.id} hits=${out.hits} 类型=${out.typeName}（期望 updated/同 id/hits=2/开发）`
    }
    if (rows.length !== 1 || new Set(rows.map((row) => row.id)).size !== 1) {
      return `${label}：全库 ${rows.length} 行/唯一 ${new Set(rows.map((row) => row.id)).size}（期望 1/1）`
    }
    return ''
  }

  // 1a 字段整体缺失（不是对象 / 老 manifest）→ 必须退慢路径、就地纠正。
  {
    const label = '删除 taskIndex 字段'
    const result = attempt(label, (manifest) => {
      delete manifest.taskIndex
      return JSON.stringify(manifest)
    })
    const problem = expectMerged(label, result)
    if (problem !== '') problems.push(problem)
    else {
      const state = consistency(result.agent.dir)
      if (state.visible !== 1 || state.declaredSum !== 1 || state.actualSum !== 1) {
        problems.push(`${label}：写后 visible=${state.visible} 声明合计=${state.declaredSum} 实际合计=${state.actualSum}（期望 1/1/1）`)
      }
    }
  }

  // 1b 值 = 合法 typeId 数组（不只是 R7 的数字数组）：解析不出「全是 typeId 字符串」→ 退慢路径。
  {
    const label = '值=合法 typeId 数组'
    const result = attempt(label, (manifest) => {
      manifest.taskIndex[key] = [devType.id, oldType.id]
      return JSON.stringify(manifest)
    })
    const problem = expectMerged(label, result)
    if (problem !== '') problems.push(problem)
    else {
      const index = assertIndexValuesAreTypeIdStrings(result.agent.dir, label)
      if (String(index[key]) !== String(devType.id)) problems.push(`${label}：写后索引应指向开发（实测 ${String(index[key])}）`)
      const state = consistency(result.agent.dir)
      if (state.visible !== 1 || state.declaredSum !== state.actualSum || state.actualSum !== 1) {
        problems.push(`${label}：写后计数 ${state.visible}/${state.declaredSum}/${state.actualSum}（期望 1/1/1）`)
      }
      if (state.danglingRows.length > 0 || state.danglingIndex.length > 0) problems.push(`${label}：写后出现悬挂`)
    }
  }

  // 1c JSON 里自带 __proto__ / constructor / hasOwnProperty：不污染原型、不吞真实键。
  {
    const label = '原型敏感键 __proto__/constructor/hasOwnProperty'
    const result = attempt(label, (manifest) => {
      const text = JSON.stringify(manifest)
      const injected = text.replace(
        '"taskIndex":{',
        `"taskIndex":{"__proto__":"${devType.id}","constructor":"${devType.id}","hasOwnProperty":"${devType.id}",`,
      )
      assert.notEqual(injected, text, '前置：应能把原型敏感键注入 taskIndex')
      const parsed = JSON.parse(injected)
      assert.equal(Object.prototype.hasOwnProperty.call(parsed.taskIndex, '__proto__'), true, '前置：__proto__ 必须是自有键（不是原型）')
      return injected
    })
    const pollutionBefore = typeof ({}).typeId
    const problem = expectMerged(label, result)
    if (problem !== '') problems.push(problem)
    else {
      const index = assertIndexValuesAreTypeIdStrings(result.agent.dir, label)
      const manifestAfter = result.manifestAfter
      for (const name of ['__proto__', 'constructor', 'hasOwnProperty']) {
        if (Object.prototype.hasOwnProperty.call(index, name)) problems.push(`${label}：写后 taskIndex 仍留原型敏感自有键 ${name}`)
      }
      if (String(index[key]) !== String(devType.id)) problems.push(`${label}：真实键应指向开发（实测 ${String(index[key])}）`)
      if (typeof ({}).typeId !== pollutionBefore) problems.push(`${label}：Object.prototype 被污染`)
      if (manifestAfter.taskIndex === null || typeof manifestAfter.taskIndex !== 'object') problems.push(`${label}：写后 taskIndex 不是对象`)
    }
  }

  // 1d 150000 字符超长键（值指向未触碰的未知 typeId）：记录/召回不崩，真实键仍可定位；
  //    坏键是否被预算降采样摘掉取决于写路径，本用例只钉「不崩 + 不重开 + 索引值形态干净」。
  let longKeyBytes = 0
  {
    const label = '150000 字符超长键'
    const result = attempt(label, (manifest) => {
      manifest.taskIndex['k'.repeat(150000)] = 'ty_deadbeef'
      return JSON.stringify(manifest)
    })
    const problem = expectMerged(label, result)
    if (problem !== '') problems.push(problem)
    else {
      const bytes = fs.statSync(manifestFile(result.agent.dir)).size
      const manifestAfter = result.manifestAfter
      const index = manifestAfter.taskIndex !== null && typeof manifestAfter.taskIndex === 'object' && !Array.isArray(manifestAfter.taskIndex)
        ? manifestAfter.taskIndex
        : {}
      assertIndexValuesAreTypeIdStrings(result.agent.dir, label)
      const realKeyValue = index[key]
      if (realKeyValue !== undefined && String(realKeyValue) !== String(devType.id)) {
        problems.push(`${label}：真实键若保留必须指向开发（实测 ${String(realKeyValue)}）`)
      }
      if (realKeyValue === undefined && manifestAfter.taskIndexTruncated !== true) {
        problems.push(`${label}：真实键被摘掉时必须立 taskIndexTruncated（缺键不可信）`)
      }
      // 被摘键后仍要能就地纠正（缺键 → 慢路径），不能重开一条。
      const again = agentAt(result.agent.dir).record({ intent, action, outcome: 'success', typeName: '开发' })
      if (again.action !== 'updated' || again.id !== r0.id || again.hits !== 3) {
        problems.push(`${label}：重记应命中同一条（action=${again.action} 同 id=${again.id === r0.id} hits=${again.hits}）`)
      }
      if (visibleRows(result.agent.dir).length !== 1) problems.push(`${label}：重记把库撑成 ${visibleRows(result.agent.dir).length} 行`)
      longKeyBytes = bytes
    }
  }

  assert.deepEqual(problems, [], `坏 taskIndex 必须回落慢路径、写后索引干净：\n${problems.join('\n')}`)
  console.log(`       ① 实测：字段缺失 / typeId 数组 / 原型敏感键 / 150k 超长键 4 种坏法全部 updated+hits=2、召回不崩；原型敏感键写后被摘、无原型污染；150k 键存在时真实键仍命中同一条（写后 manifest ${longKeyBytes} 字节）`)
})

// ② 分片缺一行（末行 / 首行）或整片丢失
await check('② 分片缺一行（末行/首行）或整片丢失：明确报分片损坏且报真实行数、manifest 字节不改、修回可纠正', () => {
  const base = newAgent('read-integrity')
  for (let index = 1; index <= 8; index += 1) {
    base.record({ intent: `R8 读完整意图 ${index}`, action: `R8 读完整动作 ${index}`, outcome: 'success', typeName: '测试迭代' })
  }
  assert.equal(rawRows(base.dir).length, 8, '前置：分片应有 8 行')
  const target = bucketStats(base.dir).sort((left, right) => right.declared - left.declared)[0]
  assert.ok(target && target.declared >= 3, '前置：应有一个声明 ≥3 行的桶')
  const targetFile = path.join(base.dir, target.file)
  const goodText = fs.readFileSync(targetFile, 'utf8')
  const goodLines = goodText.split('\n').filter((line) => line.trim() !== '')

  const problems = []
  const scenarios = [
    {
      label: '删末行',
      mutate: (file) => fs.writeFileSync(file, `${goodLines.slice(0, -1).join('\n')}\n`),
      restore: (file) => fs.writeFileSync(file, goodText),
      expectActual: goodLines.length - 1,
    },
    {
      label: '删首行',
      mutate: (file) => fs.writeFileSync(file, `${goodLines.slice(1).join('\n')}\n`),
      restore: (file) => fs.writeFileSync(file, goodText),
      expectActual: goodLines.length - 1,
    },
    {
      label: '整片文件丢失',
      mutate: (file) => fs.renameSync(file, `${file}.bak`),
      restore: (file) => fs.renameSync(`${file}.bak`, file),
      expectActual: 0,
    },
  ]

  for (const scenario of scenarios) {
    const clone = cloneAgent(base, `missing-${scenario.label.replace(/[^\w]/g, '_')}`)
    const file = path.join(clone.dir, target.file)
    scenario.mutate(file)
    const before = fs.readFileSync(manifestFile(clone.dir))
    let error = null
    try {
      agentAt(clone.dir).record({ intent: 'R8 读完整意图 2', action: 'R8 读完整动作 2', outcome: 'success', typeName: '开发' })
    } catch (caught) {
      error = caught
    }
    if (error === null) problems.push(`${scenario.label}：缺行/丢文件必须明确报错`)
    else {
      const message = String(error.message)
      if (!/分片损坏/.test(message)) problems.push(`${scenario.label}：错误应点明「分片损坏」（实测：${message.slice(0, 80)}）`)
      if (!new RegExp(`实际\\s*${scenario.expectActual}\\s*行`).test(message)) {
        problems.push(`${scenario.label}：错误信息必须报真实行数 ${scenario.expectActual}（实测：${message.slice(0, 100)}）`)
      }
    }
    if (Buffer.compare(fs.readFileSync(manifestFile(clone.dir)), before) !== 0) {
      problems.push(`${scenario.label}：读取失败后 manifest 一个字节都不能改`)
    }
    if (scenario.label === '整片文件丢失') scenario.restore(file)
    else fs.writeFileSync(file, goodText)
    const fixed = agentAt(clone.dir).record({ intent: 'R8 读完整意图 2', action: 'R8 读完整动作 2', outcome: 'success', typeName: '开发' })
    if (fixed.action !== 'updated' || fixed.hits !== 2) {
      problems.push(`${scenario.label}：修回后应命中旧条（action=${fixed.action} hits=${fixed.hits}）`)
    }
    if (visibleRows(clone.dir).length !== 8) problems.push(`${scenario.label}：修回后 8 行不能丢（实测 ${visibleRows(clone.dir).length}）`)
  }

  assert.deepEqual(problems, [], `分片缺行/丢文件的拒绝与恢复必须自洽：\n${problems.join('\n')}`)
  console.log(`       ② 实测：删末行 / 删首行均报「分片损坏…实际 ${goodLines.length - 1} 行」、整片丢失报「实际 0 行」；三种场景 manifest 字节未变，修回后均 updated/hits=2、8 行不丢`)
})

// ③ 分片多一行（同类型新 id）/ 同文件重复 id / 尾部空白行
await check('③ 分片多一行（同类型新 id）/ 同文件重复 id / 尾部空白行：读视图去重、写后 visible/桶声明/实际行数一致', () => {
  const problems = []
  const seed = (label) => {
    const agent = newAgent(label)
    for (let index = 1; index <= 5; index += 1) {
      agent.record({ intent: `${label} 意图 ${index}`, action: `${label} 动作 ${index}`, outcome: 'success', typeName: '测试迭代' })
    }
    return agent
  }

  // 3a 多一行：同类型、新 id（错在「多出来的行」不是非法行）。
  {
    const agent = seed('R8-多行同类型')
    const target = rawRows(agent.dir)[0]
    const sample = JSON.parse(target.line)
    const extraId = 'ex_r8_extra_same_0001'
    fs.appendFileSync(target.file, `${JSON.stringify({ ...sample, id: extraId, intent: 'R8 多行额外意图', action: 'R8 多行额外动作', hits: 1 })}\n`)
    const before = visibleRows(agent.dir)
    const manifestBefore = readManifest(agent.dir)
    if (before.length !== 6) problems.push(`3a 注入后读视图应自愈成 6 行（实测 ${before.length}）`)
    if (Number(manifestBefore.stats && manifestBefore.stats.visible) !== 6) problems.push(`3a 注入后 stats.visible 应为 6（实测 ${manifestBefore.stats && manifestBefore.stats.visible}）`)
    const out = agentAt(agent.dir).record({ intent: 'R8-多行同类型 意图 2', action: 'R8-多行同类型 动作 2', outcome: 'success', typeName: '测试迭代' })
    const state = consistency(agent.dir)
    if (out.action !== 'updated' || out.hits !== 2) problems.push(`3a 多一行后重记应命中旧条（action=${out.action} hits=${out.hits}）`)
    if (state.rows !== 6 || state.unique !== 6) problems.push(`3a 写后 ${state.rows} 行/唯一 ${state.unique}（期望 6/6）`)
    if (!state.rows_.some((row) => row.id === extraId)) problems.push('3a 写后注入行不能丢')
    if (state.visible !== 6 || state.declaredSum !== 6 || state.actualSum !== 6) {
      problems.push(`3a 写后 visible=${state.visible} 声明合计=${state.declaredSum} 实际合计=${state.actualSum}（期望 6/6/6）`)
    }
    if (state.danglingRows.length > 0 || state.danglingIndex.length > 0) problems.push('3a 写后出现悬挂 typeId/索引值')
  }

  // 3b 同文件重复 id（正确副本与副本同片）：读时去重，写后收敛成一份。
  {
    const agent = seed('R8-重复同片')
    const target = rawRows(agent.dir).find(({ row }) => row.intent === 'R8-重复同片 意图 5')
    assert.ok(target, '3b 前置：应能定位末行')
    const duplicateId = target.row.id
    fs.appendFileSync(target.file, `${target.line}\n`)
    const before = visibleRows(agent.dir)
    const manifestBefore = readManifest(agent.dir)
    if (before.length !== 5 || new Set(before.map((row) => row.id)).size !== 5) {
      problems.push(`3b 读视图应去重成 5 行/5 唯一（实测 ${before.length}/${new Set(before.map((row) => row.id)).size}）`)
    }
    if (Number(manifestBefore.duplicates) !== 1) problems.push(`3b 重建时应登记 duplicates=1（实测 ${manifestBefore.duplicates}）`)
    const out = agentAt(agent.dir).record({ intent: 'R8-重复同片 意图 5', action: 'R8-重复同片 动作 5', outcome: 'success', typeName: '测试迭代' })
    const state = consistency(agent.dir)
    if (out.action !== 'updated' || out.hits !== 2) problems.push(`3b 重复 id 后重记应命中旧条（action=${out.action} hits=${out.hits}）`)
    if (copiesOfRow(agent.dir, duplicateId).length !== 1) problems.push(`3b 写后盘上该 id 必须只剩 1 份（实测 ${copiesOfRow(agent.dir, duplicateId).length}）`)
    if (state.rows !== 5 || state.unique !== 5 || state.visible !== 5) problems.push(`3b 写后 ${state.rows} 行/唯一 ${state.unique}/visible ${state.visible}（期望 5/5/5）`)
    if (state.declaredSum !== 5 || state.actualSum !== 5) problems.push(`3b 写后桶声明 ${state.declaredSum}/实际 ${state.actualSum}（期望 5/5）`)
    if (state.duplicates !== undefined) problems.push(`3b 写后 duplicates 标记必须清除（实测 ${state.duplicates}）`)
  }

  // 3c 尾部空白行（空行 / 纯空格 / Tab）：不是数据行，不能改计数。
  {
    const agent = seed('R8-空白行')
    const target = rawRows(agent.dir)[0]
    fs.appendFileSync(target.file, '\n   \n\t\n')
    const before = visibleRows(agent.dir)
    if (before.length !== 5) problems.push(`3c 空白行后读视图应仍是 5 行（实测 ${before.length}）`)
    const out = agentAt(agent.dir).record({ intent: 'R8-空白行 意图 2', action: 'R8-空白行 动作 2', outcome: 'success', typeName: '测试迭代' })
    const state = consistency(agent.dir)
    if (out.action !== 'updated' || out.hits !== 2) problems.push(`3c 空白行后重记应命中旧条（action=${out.action} hits=${out.hits}）`)
    if (state.rows !== 5 || state.unique !== 5 || state.visible !== 5) problems.push(`3c 写后 ${state.rows} 行/唯一 ${state.unique}/visible ${state.visible}（期望 5/5/5）`)
    if (state.declaredSum !== 5 || state.actualSum !== 5) problems.push(`3c 写后桶声明 ${state.declaredSum}/实际 ${state.actualSum}（期望 5/5）`)
  }

  assert.deepEqual(problems, [], `多一行/重复 id/空白行的合并与计数必须自洽（行不能丢）：\n${problems.join('\n')}`)
  console.log('       ③ 实测：同类型多一行自愈成 6 行且写后保留；同文件重复 id 去重成 5/5、写后收敛 1 份、duplicates 清除；尾部空白行不改计数；三种场景写后 visible/声明/实际三者一致')
})

// ④ 并发：两个独立 tools 实例共享同一 dataDir
await check('④ 两个 tools 实例并发 6 次同一 intent+action（2 类型 + 1 auto + 3 不带类型）：同一 id、hits 1..6、类型确定、两次运行一致', async () => {
  const runOnce = async (label) => {
    const agent = newAgent(`concurrent-${label}`)
    agent.type({ action: 'create', name: '类型甲' })
    agent.type({ action: 'create', name: '类型乙' })
    const intent = 'R8 并发意图'
    const action = 'R8 并发动作'
    const firstTools = agentAt(agent.dir)
    const secondTools = agentAt(agent.dir)
    const jobs = [
      () => firstTools.record({ intent, action, outcome: 'success' }),
      () => firstTools.record({ intent, action, outcome: 'success', typeName: '类型甲' }),
      () => secondTools.record({ intent, action, outcome: 'success', origin: 'auto' }),
      () => secondTools.record({ intent, action, outcome: 'success', typeName: '类型乙' }),
      () => firstTools.record({ intent, action, outcome: 'success' }),
      () => secondTools.record({ intent, action, outcome: 'success', typeName: '类型乙' }),
    ]
    const outs = await Promise.all(jobs.map((job) => Promise.resolve().then(job)))

    assert.equal(new Set(outs.map((out) => out.id)).size, 1, `${label}：6 个回执必须指向同一 id`)
    outs.forEach((out, index) => {
      assert.equal(out.hits, index + 1, `${label}：第 ${index + 1} 次回执 hits 应为 ${index + 1}`)
    })
    const rows = visibleRows(agent.dir)
    assert.equal(rows.length, 1, `${label}：6 次并发后必须只有 1 条`)
    assert.equal(rows[0].hits, 6, `${label}：hits 必须是 6`)
    assert.equal(rows[0].typeName, outs[5].typeName, `${label}：最终类型必须等于最后一次写入的类型`)
    const manifest = readManifest(agent.dir)
    const finalType = typeByName(agent.dir, rows[0].typeName)
    assert.ok(finalType, `${label}：最终类型应存在`)
    assert.equal(String(indexOf(agent.dir, taskKeyOf(intent, action))), String(finalType.id), `${label}：索引必须指向最终类型`)
    assert.equal(copiesOfRow(agent.dir, rows[0].id).length, 1, `${label}：盘上不能留副本`)
    assert.deepEqual(danglingTypeIds(agent.dir), [], `${label}：无悬挂 typeId`)
    assert.deepEqual(danglingIndexValues(agent.dir), [], `${label}：无悬挂索引值`)
    assert.equal(Number(manifest.stats && manifest.stats.visible), 1, `${label}：stats.visible 必须是 1`)
    const bucketSums = bucketStats(agent.dir)
    assert.equal(bucketSums.reduce((sum, item) => sum + item.declared, 0), 1, `${label}：桶声明合计必须是 1`)
    assert.equal(bucketSums.reduce((sum, item) => sum + item.actual, 0), 1, `${label}：桶实际合计必须是 1`)
    const list = agent.type({ action: 'list' })
    assert.equal(list.types.reduce((sum, type) => sum + Number(type.count || 0), 0), 1, `${label}：engram_type list 合计必须是 1`)

    const usage = readUsage(agent.dir, 500).filter((row) => row.tool === 'engram_record')
    assert.equal(usage.length, 6, `${label}：usage 应正好 6 行`)
    assert.deepEqual(usage.map((row) => row.hits), [1, 2, 3, 4, 5, 6], `${label}：usage hits 顺序不能串`)
    assert.deepEqual(usage.map((row) => row.typeName), outs.map((out) => out.typeName), `${label}：usage 类型顺序不能串`)

    return JSON.stringify({
      hits: outs.map((out) => out.hits),
      types: outs.map((out) => out.typeName),
      rows: rows.map((row) => ({ type: row.typeName, hits: row.hits })),
      usageHits: usage.map((row) => row.hits),
      usageTypes: usage.map((row) => row.typeName),
      indexType: rows[0].typeName,
      statsVisible: manifest.stats && manifest.stats.visible,
      listSum: list.types.reduce((sum, type) => sum + Number(type.count || 0), 0),
    })
  }

  const first = await runOnce('a')
  const second = await runOnce('b')
  const parsed = JSON.parse(first)
  assert.equal(first, second, '两次独立跨实例并发运行必须归一化一致（确定性）')
  assert.deepEqual(parsed.hits, [1, 2, 3, 4, 5, 6], '并发回执 hits 必须是 1..6')
  assert.equal(parsed.rows.length, 1, '最终 1 条')
  assert.equal(parsed.rows[0].hits, 6, '最终 hits=6')
  assert.equal(parsed.rows[0].type, '类型乙', '最终类型必须是最后一次写入的类型乙')
  console.log(`       ④ 实测：两次跨实例并发均 → 1 条、hits=${parsed.rows[0].hits}、类型序列=[${parsed.types.join(' → ')}]、最终「${parsed.rows[0].type}」、list 合计=${parsed.listSum}、usage 1..6；归一化快照一致`)
})

// ⑤ 特殊字符 intent（\u2028 / 零宽 / RTL / 孤立代理 / 组合符）
await check('⑤ intent 含 \\u2028/零宽/RTL 覆盖与隔离符/孤立代理项/组合符：键与落库索引同源、重记合并、召回不崩；\\u2028-only 干净拒绝', () => {
  const cases = [
    ['U+2028 夹在正文', 'R8\u2028段落意图'],
    ['零宽字符-only', '\u200b\u200d\u200c\ufeff'],
    ['RTL 覆盖 + bidi 隔离', '\u202eR8 \u2068مرحبا\u2069 意图\u202c'],
    ['孤立高代理', '\ud800R8 意图'],
    ['孤立低代理', 'R8 意图\udc00'],
    ['组合附加符', 'e\u0301\u0302\u0303R8 意图'],
  ]
  const problems = []
  cases.forEach(([label, intent], index) => {
    const agent = newAgent(`weird-${index}`)
    agent.type({ action: 'create', name: '测试迭代' })
    const typeId = typeByName(agent.dir, '测试迭代').id
    const action = `R8 怪字符动作 ${index + 1}`
    const key = taskKeyOf(intent, action)
    const first = agent.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
    const second = agent.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
    const rows = visibleRows(agent.dir)
    const row = rows.find((item) => item.id === first.id)
    let recallError = null
    try {
      agent.recall({ intent, limit: 3 })
    } catch (error) {
      recallError = error
    }
    const storedIntent = row === undefined ? null : String(row.intent)
    const intentStored = row !== undefined && storedIntent === String(intent).trim()
    const keySameSource = row !== undefined && taskKeyHash(row.intent, row.action) === key
    const indexOk = key !== '' && String(indexOf(agent.dir, key) || '') === String(typeId)
    const merged = second.action === 'updated' && second.id === first.id && second.hits === 2
    const noLoneSurrogateAdded = row !== undefined && (label.startsWith('孤立') || (!LONE_SURROGATE.test(String(row.intent)) && !LONE_SURROGATE.test(String(row.action))))
    if (!(key !== '' && intentStored && keySameSource && indexOk && merged && noLoneSurrogateAdded && recallError === null)) {
      problems.push(`「${label}」→ 键=${key === '' ? '(空)' : `${key.slice(0, 8)}…`} 落库=${intentStored} 键同源=${keySameSource} 索引=${indexOk} 合并=${merged} 代理项检查=${noLoneSurrogateAdded} 召回=${recallError ? `抛错：${recallError.message}` : 'ok'}`)
    }
    if (rows.length !== 1) problems.push(`「${label}」：重记后应只有 1 条（实测 ${rows.length}）`)
  })
  assert.deepEqual(problems, [], `特殊字符 intent 必须键/落库/索引同源且不崩：\n${problems.join('\n')}`)

  // U+2028-only：trim 后为空 → 明确拒绝，不留残行、不改已有库。
  const trimAgent = newAgent('trim-empty')
  trimAgent.type({ action: 'create', name: '测试迭代' })
  const before = fs.readFileSync(manifestFile(trimAgent.dir))
  let rejected = null
  try {
    trimAgent.record({ intent: '\u2028\u2029 \u2028', action: 'R8 空意图动作', outcome: 'success', typeName: '测试迭代' })
  } catch (error) {
    rejected = error
  }
  assert.ok(rejected !== null, 'U+2028-only intent 必须明确拒绝')
  assert.match(String(rejected.message), /不能只有空白或控制字符/, `U+2028-only 的错误应说清楚（0.23.1 起文案为「不能只有空白或控制字符」，实测：${String(rejected.message).slice(0, 60)}）`)
  assert.equal(visibleRows(trimAgent.dir).length, 0, 'U+2028-only 拒绝后不能留残行')
  assert.deepEqual(fs.readFileSync(manifestFile(trimAgent.dir)), before, '拒绝后 manifest 一个字节都不能改')
  let recallRejected = null
  try {
    trimAgent.recall({ intent: '\u2028\u2029', limit: 3 })
  } catch (error) {
    recallRejected = error
  }
  assert.ok(recallRejected !== null, 'U+2028-only 的召回应明确拒绝而不是静默返回空结果')
  assert.match(String(recallRejected.message), /需要 intent/, `空意图召回的错误应说清楚（实测：${String(recallRejected.message).slice(0, 60)}）`)
  const afterReject = trimAgent.record({ intent: 'R8 空意图后正常', action: 'R8 正常动作', outcome: 'success', typeName: '测试迭代' })
  assert.equal(afterReject.action, 'added', '拒绝一次坏输入后正常写入必须还能工作')
  assert.equal(visibleRows(trimAgent.dir).length, 1, '拒绝后正常写入应落 1 行')

  const keys = Object.keys(readManifest(trimAgent.dir).taskIndex || {})
  assert.ok(keys.every((key) => /^[0-9a-f]{16}$/.test(key)), '索引键必须都是 16 位十六进制')
  console.log(`       ⑤ 实测：${cases.length} 种特殊字符 intent 均重记 hits=2、键与落库/索引同源、召回不崩；U+2028-only 记录/召回均被明确拒绝（${String(rejected.message).slice(0, 20)}…）、库 0 行且 manifest 未改，随后正常写入成功`)
})

// ⑥ 10 万码点 action / intent + 2000 码点边界
await check('⑥ 10 万码点 action（国旗/肤色/组合符）与 10 万码点 intent：截到 2000/500 码点、键同源、不劈代理对；恰好 2000 不截、2001 才截', () => {
  const boundary = 'a'.repeat(1999) + '😀'
  const oneOver = 'a'.repeat(1999) + '😀😀'
  const cases = [
    { label: '国旗对', action: '🇨🇳'.repeat(50000), intent: 'R8 国旗截断' },
    { label: '肤色修饰', action: '👍🏽'.repeat(50000), intent: 'R8 肤色截断' },
    { label: '组合符', action: 'a\u0301'.repeat(50000), intent: 'R8 组合符截断' },
    { label: '恰好 2000 码点（不截）', action: boundary, intent: 'R8 精确两千', exact: 2000 },
    { label: '2001 码点（才截）', action: oneOver, intent: 'R8 两千零一', exact: 2001 },
  ]
  const problems = []
  for (const item of cases) {
    const agent = newAgent(`huge-${item.label.replace(/[^\w]/g, '_')}`)
    agent.type({ action: 'create', name: '测试迭代' })
    const typeId = typeByName(agent.dir, '测试迭代').id
    const out = agent.record({ intent: item.intent, action: item.action, outcome: 'success', typeName: '测试迭代' })
    const row = visibleRows(agent.dir).find((entry) => entry.id === out.id)
    assert.ok(row, `${item.label}：应落库`)
    const points = Array.from(String(row.action))
    const key = taskKeyOf(item.intent, item.action)
    const indexOk = String(indexOf(agent.dir, key) || '') === String(typeId)
    const lone = LONE_SURROGATE.test(String(row.action))
    const keySame = taskKeyHash(row.intent, row.action) === key
    if (item.exact === undefined) {
      if (points.length !== 2000) problems.push(`${item.label}：落库 ${points.length} 码点（期望 2000）`)
      if (points[points.length - 1] !== '…') problems.push(`${item.label}：截断应以 … 收尾（末尾=${points.slice(-2).join('')}）`)
    } else if (item.exact === 2000) {
      if (String(row.action) !== item.action) problems.push(`${item.label}：恰好 2000 码点不应截断（落库 ${points.length} 码点）`)
    } else {
      if (points.length !== 2000) problems.push(`${item.label}：落库 ${points.length} 码点（期望 2000）`)
      if (points[points.length - 1] !== '…') problems.push(`${item.label}：2001 码点必须截断并以 … 收尾`)
      if (points[points.length - 2] !== 'a') problems.push(`${item.label}：截断应切在第 1999 个 ASCII 后、不劈末位 emoji（实测末两位=${points.slice(-2).join('|')}）`)
    }
    if (lone) problems.push(`${item.label}：截断留下孤立代理项`)
    if (!keySame) problems.push(`${item.label}：落库值的键与入参键不同源`)
    if (!indexOk) problems.push(`${item.label}：索引键不同源`)
    // 截断过的 action：追加 TAIL 仍落回同一 2000 码点前缀 → 命中同一条。
    // 恰好 2000 码点没截断：追加 TAIL 会变成一个不同做法（近似取代），改用「原样重记」验合并。
    const again = agent.record({
      intent: item.intent,
      action: item.exact === 2000 ? item.action : `${item.action}TAIL`,
      outcome: 'success',
      typeName: '测试迭代',
    })
    if (again.action !== 'updated' || again.id !== out.id || again.hits !== 2) {
      problems.push(`${item.label}：重记未命中同一条（${again.action}/hits=${again.hits}）`)
    }
  }

  // 10 万码点 intent（action 正常）：截到 500 码点。
  const intentAgent = newAgent('huge-intent')
  intentAgent.type({ action: 'create', name: '测试迭代' })
  const hugeIntent = 'a'.repeat(499) + '😀'.repeat(50000)
  const hugeOut = intentAgent.record({ intent: hugeIntent, action: 'R8 大意图动作', outcome: 'success', typeName: '测试迭代' })
  const hugeRow = visibleRows(intentAgent.dir).find((entry) => entry.id === hugeOut.id)
  const intentPoints = Array.from(String(hugeRow.intent))
  const hugeKey = taskKeyOf(hugeIntent, 'R8 大意图动作')
  if (intentPoints.length !== 500) problems.push(`10 万码点 intent：落库 ${intentPoints.length} 码点（期望 500）`)
  if (intentPoints[intentPoints.length - 1] !== '…') problems.push('10 万码点 intent：截断应以 … 收尾')
  if (LONE_SURROGATE.test(String(hugeRow.intent))) problems.push('10 万码点 intent：截断留下孤立代理项')
  if (taskKeyHash(hugeRow.intent, hugeRow.action) !== hugeKey) problems.push('10 万码点 intent：键与落库不同源')

  assert.deepEqual(problems, [], `10 万码点字段必须按码点截断且键同源：\n${problems.join('\n')}`)
  console.log('       ⑥ 实测：国旗/肤色/组合符 3 种 10 万码点 action → 均 2000 码点、…收尾、无孤立代理；恰好 2000 不截、2001 截到 1999+…；10 万码点 intent → 500 码点；全部重记 hits=2、键同源')
})

// ⑦ 类型删除后的悬挂 / 幽灵计数
await check('⑦ 类型按 id 删除后旧条仍在：重复删/未分类重记/显式给已删名重建 → 无悬挂、list 与可见行一致、索引不引用已删类型', () => {
  const problems = []
  const agent = newAgent('deleted-type')
  agent.type({ action: 'create', name: '临时R8甲' })
  const first = agent.record({ intent: 'R8 删类型意图甲', action: 'R8 删类型动作甲', outcome: 'success', typeName: '临时R8甲' })
  agent.record({ intent: 'R8 删类型意图乙', action: 'R8 删类型动作乙', outcome: 'success', typeName: '临时R8甲' })
  agent.record({ intent: 'R8 删类型意图丙', action: 'R8 删类型动作丙', outcome: 'success', typeName: '临时R8甲' })
  const deletedType = typeByName(agent.dir, '临时R8甲')
  assert.ok(deletedType, '7 前置：临时R8甲应存在')
  const removed = agent.type({ action: 'delete', name: deletedType.id })
  if (removed.moved !== 3) problems.push(`7a 按 id 删除应改挂 3 条（实测 ${removed.moved}）`)
  if (typeByName(agent.dir, '临时R8甲') !== undefined) problems.push('7a 删除后类型声明必须消失')

  const afterDelete = visibleRows(agent.dir)
  if (afterDelete.length !== 3) problems.push(`7a 删除后旧条 ${afterDelete.length} 行（期望 3）`)
  if (!afterDelete.every((row) => row.typeName === '未分类')) problems.push('7a 删除后旧条应全部改挂未分类')
  const listAfterDelete = agent.type({ action: 'list' })
  const sumAfterDelete = listAfterDelete.types.reduce((sum, type) => sum + Number(type.count || 0), 0)
  if (listAfterDelete.types.some((type) => type.name === '临时R8甲')) problems.push('7a list 仍出现已删类型（幽灵）')
  if (sumAfterDelete !== afterDelete.length) problems.push(`7a list 合计 ${sumAfterDelete} ≠ 可见 ${afterDelete.length} 行`)
  if (Number(readManifest(agent.dir).stats.visible) !== 3) problems.push('7a stats.visible 应为 3')
  if (danglingTypeIds(agent.dir).length > 0) problems.push('7a 分片行仍引用已删 typeId')
  if (danglingIndexValues(agent.dir).length > 0) problems.push(`7a 索引仍引用已删类型：${danglingIndexValues(agent.dir).join(',')}`)
  if (bucketStats(agent.dir).some((bucket) => bucket.typeId === deletedType.id)) problems.push('7a 已删类型仍有登记的分片桶')

  // 7b 重复删：明确报没有这个类型，库一个字节都不改。
  const beforeSecondDelete = fs.readFileSync(manifestFile(agent.dir))
  let secondDeleteError = null
  try {
    agent.type({ action: 'delete', name: '临时R8甲' })
  } catch (error) {
    secondDeleteError = error
  }
  if (secondDeleteError === null) problems.push('7b 重复删同一个类型必须明确报错')
  else if (!/没有这个类型/.test(String(secondDeleteError.message))) problems.push(`7b 重复删的错误应是「没有这个类型」（实测 ${String(secondDeleteError.message).slice(0, 60)}）`)
  if (Buffer.compare(fs.readFileSync(manifestFile(agent.dir)), beforeSecondDelete) !== 0) problems.push('7b 重复删失败后 manifest 不能改')

  // 7c 不带 typeName 重记：命中旧条、停在未分类、不悬挂。
  const untyped = agent.record({ intent: 'R8 删类型意图甲', action: 'R8 删类型动作甲', outcome: 'success' })
  if (untyped.action !== 'updated' || untyped.id !== first.id || untyped.hits !== 2) problems.push(`7c 不带类型重记：action=${untyped.action} 同 id=${untyped.id === first.id} hits=${untyped.hits}`)
  if (untyped.typeName !== '未分类') problems.push(`7c 已删类型不能复活，回执类型=${untyped.typeName}`)
  if (!String(untyped.typeWarning || '').includes('未分类')) problems.push('7c 回执应带未分类提示')
  if (String(indexOf(agent.dir, taskKeyOf('R8 删类型意图甲', 'R8 删类型动作甲'))) !== 'ty_other') problems.push('7c 索引应指向未分类 ty_other')
  const afterUntyped = consistency(agent.dir)
  if (afterUntyped.rows !== 3 || afterUntyped.unique !== 3 || afterUntyped.visible !== 3) problems.push(`7c 重记后 ${afterUntyped.rows} 行/唯一 ${afterUntyped.unique}/visible ${afterUntyped.visible}（期望 3/3/3）`)
  if (afterUntyped.danglingRows.length > 0 || afterUntyped.danglingIndex.length > 0) problems.push('7c 重记后出现悬挂 typeId/索引值')

  // 7d 显式给已删类型名重记：按名重建类型并就地改挂（不新增行），不悬挂、不幽灵计数。
  const explicit = agent.record({ intent: 'R8 删类型意图乙', action: 'R8 删类型动作乙', outcome: 'success', typeName: '临时R8甲' })
  const recreated = typeByName(agent.dir, '临时R8甲')
  const afterExplicit = consistency(agent.dir)
  if (explicit.action !== 'updated' || explicit.hits !== 2) problems.push(`7d 显式重记：action=${explicit.action} hits=${explicit.hits}`)
  if (explicit.typeName !== '临时R8甲' || recreated === undefined) problems.push(`7d 显式给已删类型名应重建该类型，回执类型=${explicit.typeName}`)
  if (afterExplicit.rows !== 3 || afterExplicit.unique !== 3 || afterExplicit.visible !== 3) problems.push(`7d 显式重记后 ${afterExplicit.rows} 行/唯一 ${afterExplicit.unique}/visible ${afterExplicit.visible}（期望 3/3/3）`)
  if (afterExplicit.danglingRows.length > 0 || afterExplicit.danglingIndex.length > 0) problems.push(`7d 出现悬挂：行=${afterExplicit.danglingRows.join(',')} 索引=${afterExplicit.danglingIndex.join(',')}`)
  const listAfterExplicit = agent.type({ action: 'list' })
  const sumAfterExplicit = listAfterExplicit.types.reduce((sum, type) => sum + Number(type.count || 0), 0)
  const uniqueNames = new Set(listAfterExplicit.types.map((type) => type.name))
  if (sumAfterExplicit !== afterExplicit.rows) problems.push(`7d list 合计 ${sumAfterExplicit} ≠ ${afterExplicit.rows} 行`)
  if (uniqueNames.size !== listAfterExplicit.types.length) problems.push('7d list 出现同名重复项（幽灵计数）')
  if (String(indexOf(agent.dir, taskKeyOf('R8 删类型意图乙', 'R8 删类型动作乙'))) !== String(recreated.id)) problems.push('7d 索引应指向重建后的类型')

  // 7e 删空类型：moved=0，list 不新增/不留空条目。
  agent.type({ action: 'create', name: '临时R8空' })
  const removedEmpty = agent.type({ action: 'delete', name: '临时R8空' })
  if (removedEmpty.moved !== 0) problems.push(`7e 删空类型 moved=${removedEmpty.moved}（期望 0）`)
  const listAfterEmpty = agent.type({ action: 'list' })
  if (listAfterEmpty.types.some((type) => type.name === '临时R8空')) problems.push('7e 删空类型后 list 仍留空条目')

  assert.deepEqual(problems, [], `类型删除后的悬挂/计数必须自洽：\n${problems.join('\n')}`)
  console.log(`       ⑦ 实测：按 id 删 moved=${removed.moved}、旧条 3 行改挂未分类、list 合计 ${sumAfterDelete}；重复删明确报错且 manifest 未改；不带类型重记 hits=${untyped.hits}/未分类；显式给已删名 → 重建「${explicit.typeName}」就地改挂（3 行、list 合计 ${sumAfterExplicit}）；删空类型 moved=${removedEmpty.moved}`)
})

// ⑧ usage.jsonl 轮转 + 当前文件半行注入
await check('⑧ usage.jsonl 轮转（maxBytes=1024）：shadow 可读、正常态每行合法 JSON；当前文件半行注入后 readUsage 不崩、只返回合法行，继续轮转后 .1 收敛为合法 JSON', () => {
  const agent = newAgent('usage-rotate', { tagShadow: true, usageLogMaxBytes: 1024 })
  for (let index = 1; index <= 3; index += 1) {
    agent.record({ intent: `R8 用法意图 ${index}`, action: `R8 用法动作 ${index}`, outcome: 'success', typeName: '测试迭代' })
  }
  for (let index = 0; index < 45; index += 1) agent.recall({ intent: `R8 用法召回意图 ${index}`, limit: 3 })

  const usageFile = path.join(agent.dir, 'usage.jsonl')
  const rotatedFile = `${usageFile}.1`
  assert.ok(fs.existsSync(usageFile), '当前 usage.jsonl 应存在')
  assert.ok(fs.existsSync(rotatedFile), 'maxBytes=1024 + 45 次召回后应触发轮转（usage.jsonl.1 应存在）')

  const parseFile = (file) => {
    const text = fs.readFileSync(file, 'utf8')
    assert.ok(text.endsWith('\n'), `${path.basename(file)} 正常轮转后必须以换行结尾（不能留半行）`)
    const lines = text.split('\n').filter((line) => line.trim() !== '')
    const parsed = []
    for (const line of lines) parsed.push(JSON.parse(line))
    return { lines: lines.length, parsed, bytes: fs.statSync(file).size }
  }
  const current = parseFile(usageFile)
  const rotated = parseFile(rotatedFile)
  assert.ok(rotated.lines > 0, '轮转文件不能是空壳')
  const shadowOf = (rows) => rows.filter((row) => row && typeof row.shadow === 'object' && row.shadow !== null)
  const rotatedShadow = shadowOf(rotated.parsed)
  const currentShadow = shadowOf(current.parsed)
  assert.ok(rotatedShadow.length >= 1, '轮转文件里必须仍能读到 shadow 行')
  assert.ok(currentShadow.length >= 1, '当前文件里必须仍能读到 shadow 行')
  for (const row of [...rotatedShadow, ...currentShadow]) {
    assert.ok(Array.isArray(row.shadow.tagTop), 'shadow.tagTop 必须是数组')
    assert.ok(Array.isArray(row.shadow.typeTop), 'shadow.typeTop 必须是数组')
    assert.equal(typeof row.shadow.overlapAt5, 'number', 'shadow.overlapAt5 必须是数字')
    assert.ok(Array.isArray(row.ids), 'usage 行应保留 ids')
  }
  const usage = readUsage(agent.dir, 500)
  assert.ok(usage.length > 0, 'readUsage 应能读回轮转后的行')
  assert.ok(usage.every((row) => row && typeof row.tool === 'string'), 'readUsage 的每一行都必须是合法 JSON 对象')
  assert.equal(usage[usage.length - 1].tool, 'engram_recall', 'readUsage 最后一行应是最后一次召回')
  assert.ok(shadowOf(usage).length >= 1, 'readUsage 必须能读到 shadow 行')
  for (const file of [usageFile, rotatedFile]) {
    const size = fs.statSync(file).size
    assert.ok(size < 1024 + 2048, `${path.basename(file)} 轮转后不应无限增长（实测 ${size} 字节）`)
  }

  // 当前文件尾部残留一段坏行（模拟崩溃/断电留下的半行，长度足以让下一次召回跨过 maxBytes 触发轮转）
  // → 轮转把坏尾搬进 .1；readUsage 只跳过坏行、不抛错；新召回落到重塑后的当前文件里，必须可读。
  fs.appendFileSync(usageFile, `{"at":"2026-11-17T00:00:00.000Z","tool":"engram_recall","broken":${'x'.repeat(2048)}`)
  let partialError = null
  try {
    agent.recall({ intent: 'R8 半行后召回', limit: 3 })
  } catch (error) {
    partialError = error
  }
  assert.equal(partialError, null, `当前文件有半行时记录不能抛错：${partialError && partialError.message}`)
  let partialReadError = null
  let afterPartial = null
  try {
    afterPartial = readUsage(agent.dir, 500)
  } catch (error) {
    partialReadError = error
  }
  assert.equal(partialReadError, null, `半行后 readUsage 不能抛错：${partialReadError && partialReadError.message}`)
  assert.ok(afterPartial.length >= 1, '半行后仍应读回合法行')
  assert.ok(afterPartial.every((row) => row && typeof row.tool === 'string'), '半行后 readUsage 不能返回坏行')
  assert.equal(afterPartial[afterPartial.length - 1].tool, 'engram_recall', '半行后最后一行仍应是召回')
  assert.match(String(afterPartial[afterPartial.length - 1].intent || ''), /半行后召回/, '半行后新写入的召回必须可读（不能被坏行吞掉）')
  assert.ok(shadowOf(afterPartial).length >= 1, '半行后 shadow 行仍可读')

  // 继续召回直到再次轮转：.1 必须被覆盖成合法文件（不残留半行），体积仍受控。
  for (let index = 0; index < 20; index += 1) agent.recall({ intent: `R8 轮转后继续召回 ${index}`, limit: 3 })
  const afterCurrent = parseFile(usageFile)
  const afterRotated = parseFile(rotatedFile)
  assert.ok(afterRotated.lines > 0, '再次轮转后 .1 不能是空壳')
  assert.ok(afterRotated.parsed.every((row) => row && typeof row.tool === 'string'), '再次轮转后 .1 必须全是合法行')
  const afterUsage = readUsage(agent.dir, 500)
  assert.equal(afterUsage[afterUsage.length - 1].tool, 'engram_recall', '再次轮转后最后一行仍是召回')
  assert.ok(afterUsage.every((row) => row && typeof row.tool === 'string'), '再次轮转后 readUsage 不能返回坏行')
  assert.ok(shadowOf(afterUsage).length >= 1, '再次轮转后 shadow 行仍可读')
  const afterSizes = [fs.statSync(usageFile).size, fs.statSync(rotatedFile).size]
  assert.ok(afterSizes.every((size) => size < 1024 + 2048), `连续轮转后两个文件都不应无限增长（实测 ${afterSizes.join(' / ')} 字节）`)

  console.log(`       ⑧ 实测：正常态 usage.jsonl=${current.lines} 行/${current.bytes} 字节（shadow ${currentShadow.length}）、.1=${rotated.lines} 行/${rotated.bytes} 字节（shadow ${rotatedShadow.length}），全部 JSON 可解析；当前文件注入半行后再召回 → readUsage 读回 ${afterPartial.length} 行、最后一行是新召回、坏行被跳过；继续 20 次召回后 .1=${afterRotated.lines} 行/当前 ${afterCurrent.lines} 行均合法、体积 ${afterSizes.join('/')} 字节`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
