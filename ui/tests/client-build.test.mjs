/**
 * client/ 源片 → client.js 拼接契约测试。
 *
 * 规则：client/ 下每个源片首行是 `/* module: <name> *\/`，构建只剥这一行，其余字节原样拼接。
 * 这里在内存里按 manifest 顺序拼接，断言与仓库里的 client.js 逐字节一致；不写任何临时文件、
 * 不调用构建脚本（--check 行为在别处验证）。
 *
 * Run: node ui/tests/client-build.test.mjs
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')
const clientDir = path.join(root, 'client')
const manifestPath = path.join(clientDir, 'manifest.json')
const productPath = path.join(root, 'client.js')
const HEADER_PREFIX = '/* module: '
const HEADER_SUFFIX = ' */'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

/** 按构建规则剥掉首行标记；返回 { header, body }。 */
function stripHeader(buffer, file) {
  const prefix = Buffer.from(HEADER_PREFIX, 'utf8')
  assert.ok(buffer.subarray(0, prefix.length).equals(prefix), `${file}: 首行不是 "${HEADER_PREFIX}"`)
  const lineEnd = buffer.indexOf(0x0a)
  assert.notEqual(lineEnd, -1, `${file}: 首行标记后没有换行`)
  const header = buffer.subarray(0, lineEnd).toString('utf8')
  assert.ok(header.endsWith(HEADER_SUFFIX), `${file}: 首行标记形状不对：${JSON.stringify(header)}`)
  return { header, body: buffer.subarray(lineEnd + 1) }
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
const product = fs.readFileSync(productPath)

check('manifest 是 client/manifest.json，条目含 name / file / lines', () => {
  assert.equal(manifest.module, 'dsh-engram')
  assert.equal(manifest.source, 'client.js')
  assert.equal(manifest.headerPrefix, HEADER_PREFIX)
  assert.ok(Array.isArray(manifest.modules) && manifest.modules.length > 0, 'modules 不能为空')
  for (const entry of manifest.modules) {
    assert.equal(typeof entry.name, 'string')
    assert.equal(typeof entry.file, 'string')
    assert.equal(entry.file, `client/${entry.name}.js`)
    assert.ok(Array.isArray(entry.lines) && entry.lines.length === 2, `${entry.name}: lines 必须是 [start, end]`)
    assert.ok(Number.isInteger(entry.lines[0]) && Number.isInteger(entry.lines[1]))
  }
})

check('manifest 无重复：模块名、文件路径都不重复', () => {
  const names = manifest.modules.map((entry) => entry.name)
  const files = manifest.modules.map((entry) => entry.file)
  assert.equal(new Set(names).size, names.length, `模块名重复：${names.filter((n, i) => names.indexOf(n) !== i)}`)
  assert.equal(new Set(files).size, files.length, `文件路径重复：${files.filter((f, i) => files.indexOf(f) !== i)}`)
})

check('manifest 无缺失文件：列出的都在，client/ 下的 .js 也都被列出', () => {
  for (const entry of manifest.modules) {
    assert.ok(fs.existsSync(path.join(root, entry.file)), `manifest 列了但文件不存在：${entry.file}`)
  }
  const onDisk = fs.readdirSync(clientDir)
    .filter((name) => name.endsWith('.js'))
    .map((name) => `client/${name}`)
    .sort()
  const listed = manifest.modules.map((entry) => entry.file).sort()
  assert.deepEqual(onDisk, listed, 'client/ 下的 .js 与 manifest 列出的文件不一致（有文件没登记）')
})

check('manifest 行区间从第 1 行起连续覆盖，无空洞/重叠', () => {
  let expected = 1
  for (const entry of manifest.modules) {
    assert.equal(entry.lines[0], expected, `${entry.name}: 起点应为 ${expected}，实际 ${entry.lines[0]}`)
    assert.ok(entry.lines[1] >= entry.lines[0], `${entry.name}: 区间为空`)
    expected = entry.lines[1] + 1
  }
  const totalLines = product.toString('utf8').split('\n').length - 1
  assert.equal(expected - 1, totalLines, `切片覆盖 ${expected - 1} 行，产物有 ${totalLines} 行`)
})

check('每个源片首行标记与模块名一致，且标记只出现在首行', () => {
  const prefix = Buffer.from(HEADER_PREFIX, 'utf8')
  for (const entry of manifest.modules) {
    const raw = fs.readFileSync(path.join(root, entry.file))
    const { header, body } = stripHeader(raw, entry.file)
    assert.equal(header, `${HEADER_PREFIX}${entry.name}${HEADER_SUFFIX}`, `${entry.file}: 标记与 manifest 模块名不符`)
    assert.match(entry.name, /^[0-9]{2}-[a-z0-9-]+$/u, `${entry.name}: 模块名应为 "NN-语义名"`)
    assert.equal(body.indexOf(prefix), -1, `${entry.file}: 正文里还有 module 标记（剥一行不够）`)
    assert.equal(body.length, raw.length - Buffer.byteLength(header, 'utf8') - 1, `${entry.file}: 剥法不是「只去掉首行」`)
  }
})

check('按 manifest 顺序在内存里拼接，与 client.js 逐字节一致', () => {
  const pieces = manifest.modules.map((entry) => stripHeader(fs.readFileSync(path.join(root, entry.file)), entry.file).body)
  const assembled = Buffer.concat(pieces)
  assert.equal(assembled.length, product.length, `字节长度不同：拼接 ${assembled.length}，产物 ${product.length}`)
  assert.equal(sha256(assembled), sha256(product), 'sha256 不同：client.js 与源片拼接结果不一致')
  if (!assembled.equals(product)) {
    let index = 0
    while (index < assembled.length && assembled[index] === product[index]) index += 1
    assert.fail(`bytes differ at ${index}`)
  }
})

check('构建脚本零依赖，且 package.json 只挂一条 build:client', () => {
  const scriptPath = path.join(root, 'tools', 'build-client.mjs')
  const script = fs.readFileSync(scriptPath, 'utf8')
  const imports = [...script.matchAll(/^import\s.+?from\s+['"]([^'"]+)['"]/gmu)].map((match) => match[1])
  assert.ok(imports.length > 0, '没读到 import，检查脚本写法')
  for (const specifier of imports) {
    assert.ok(specifier.startsWith('node:'), `构建脚本只允许 node: 内置模块，发现依赖：${specifier}`)
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.equal(pkg.scripts['build:client'], 'node tools/build-client.mjs')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
