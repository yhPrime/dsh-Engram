#!/usr/bin/env node
/**
 * 零依赖拼接构建：client/manifest.json + client/<name>.js → client.js（产物，勿手改）。
 *
 *   node tools/build-client.mjs           按 manifest 顺序拼接并写回 client.js
 *   node tools/build-client.mjs --check   只在内存里比对；不一致打印第一处差异并退出 1
 *
 * 每个源片首行是 `/* module: <name> *\/` 标记，拼接时只剥这一行；其余字节原样搬。
 * 只搬移、不改内容，所以产物必须与拆分前逐字节一致（见 ui/tests/client-build.test.mjs）。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MANIFEST_PATH = path.join(ROOT, 'client', 'manifest.json')
const OUTPUT_PATH = path.join(ROOT, 'client.js')
const HEADER_PREFIX = '/* module: '
const HEADER_SUFFIX = ' */'
const LF = 0x0a

function stripModuleHeader(buffer, file) {
  if (!buffer.subarray(0, HEADER_PREFIX.length).equals(Buffer.from(HEADER_PREFIX, 'utf8'))) {
    throw new Error(`${file}: 首行缺少 "${HEADER_PREFIX}" 标记`)
  }
  const lineEnd = buffer.indexOf(LF)
  if (lineEnd === -1) throw new Error(`${file}: 首行标记后没有换行`)
  const header = buffer.subarray(0, lineEnd).toString('utf8')
  if (!header.endsWith(HEADER_SUFFIX)) throw new Error(`${file}: 首行标记形状不对：${JSON.stringify(header)}`)
  return buffer.subarray(lineEnd + 1)
}

function readManifest() {
  if (!fs.existsSync(MANIFEST_PATH)) throw new Error(`找不到 ${path.relative(ROOT, MANIFEST_PATH)}`)
  let manifest = null
  try {
    manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
  } catch (error) {
    throw new Error(`manifest 解析失败：${path.relative(ROOT, MANIFEST_PATH)}：${error && error.message ? error.message : error}`)
  }
  if (!Array.isArray(manifest.modules) || manifest.modules.length === 0) {
    throw new Error('manifest.modules 为空')
  }
  const seenNames = new Set()
  const seenFiles = new Set()
  for (const entry of manifest.modules) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.file !== 'string') {
      throw new Error('manifest.modules 条目必须含 name / file')
    }
    if (seenNames.has(entry.name)) throw new Error(`manifest 里模块名重复：${entry.name}`)
    if (seenFiles.has(entry.file)) throw new Error(`manifest 里文件重复：${entry.file}`)
    seenNames.add(entry.name)
    seenFiles.add(entry.file)
  }
  return manifest
}

function assemble(manifest) {
  const pieces = []
  for (const entry of manifest.modules) {
    const filePath = path.join(ROOT, entry.file)
    if (!fs.existsSync(filePath)) throw new Error(`源片缺失：${entry.file}`)
    const raw = fs.readFileSync(filePath)
    pieces.push(stripModuleHeader(raw, entry.file))
  }
  return { buffer: Buffer.concat(pieces), count: manifest.modules.length }
}

/** 按源片实际内容重算每片在产物里的行区间（起始行连续、无空洞）。 */
function computeLineRanges(manifest) {
  const ranges = []
  let start = 1
  for (const entry of manifest.modules) {
    const raw = fs.readFileSync(path.join(ROOT, entry.file))
    const content = stripModuleHeader(raw, entry.file)
    let lines = 0
    for (const byte of content) if (byte === LF) lines += 1
    ranges.push([start, start + lines - 1])
    start += lines
  }
  return ranges
}

function writeManifest(manifest) {
  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`)
}

function locate(buffer, index) {
  let line = 1
  let lineStart = 0
  for (let i = 0; i < index; i += 1) {
    if (buffer[i] === LF) {
      line += 1
      lineStart = i + 1
    }
  }
  return { line, column: index - lineStart + 1 }
}

function firstDiff(expected, actual) {
  const max = Math.max(expected.length, actual.length)
  for (let i = 0; i < max; i += 1) {
    if (expected[i] !== actual[i]) return i
  }
  return -1
}

function describe(buffer, index) {
  if (index < 0 || index >= buffer.length) return '<文件末尾之后>'
  const start = Math.max(0, index - 30)
  const end = Math.min(buffer.length, index + 30)
  const { line, column } = locate(buffer, index)
  const text = buffer.subarray(start, end).toString('utf8').replace(/\n/gu, '\\n')
  return `第 ${line} 行第 ${column} 列（字节 ${index}，0x${buffer[index].toString(16).padStart(2, '0')}）上下文：${JSON.stringify(text)}`
}

function main(argv) {
  const checkOnly = argv.includes('--check')
  const unknown = argv.filter((arg) => !arg.startsWith('--') || (arg !== '--check' && arg !== '--'))
  if (unknown.length > 0) {
    console.error(`未知参数：${unknown.join(' ')}（只支持 --check）`)
    return 1
  }
  const manifest = readManifest()
  const { buffer: assembled, count } = assemble(manifest)
  const ranges = computeLineRanges(manifest)
  const staleLines = manifest.modules.some((entry, index) => !Array.isArray(entry.lines) || entry.lines[0] !== ranges[index][0] || entry.lines[1] !== ranges[index][1])
  if (!checkOnly && staleLines) {
    manifest.modules.forEach((entry, index) => { entry.lines = ranges[index] })
    writeManifest(manifest)
  }
  const digest = crypto.createHash('sha256').update(assembled).digest('hex')
  if (!checkOnly) {
    const previous = fs.existsSync(OUTPUT_PATH) ? fs.readFileSync(OUTPUT_PATH) : null
    fs.writeFileSync(OUTPUT_PATH, assembled)
    const note = previous && previous.equals(assembled) ? '内容未变' : previous ? '已更新' : '已生成'
    console.log(`拼接 ${count} 个源片 → client.js：${assembled.length} 字节，sha256 ${digest}（${note}）`)
    return 0
  }
  if (!fs.existsSync(OUTPUT_PATH)) {
    console.error(`不一致：client.js 不存在；按 client/ 源片应为 ${assembled.length} 字节，sha256 ${digest}`)
    return 1
  }
  const actual = fs.readFileSync(OUTPUT_PATH)
  const index = firstDiff(assembled, actual)
  if (index === -1) {
    console.log(`一致：client.js 与 client/ 源片逐字节相同（${assembled.length} 字节，${count} 个源片，sha256 ${digest}）`)
    if (staleLines) {
      console.error('manifest.lines 与源片行数不一致：先跑 npm run build:client 让它重算行区间')
      return 1
    }
    return 0
  }
  console.error('不一致：client.js 与 client/ 源片拼接结果不同')
  console.error(`  拼接结果 ${assembled.length} 字节，sha256 ${digest}`)
  console.error(`  client.js ${actual.length} 字节，sha256 ${crypto.createHash('sha256').update(actual).digest('hex')}`)
  console.error(`  第一处差异：${describe(assembled, index)}`)
  console.error(`  当前文件该字节：${index < actual.length ? `0x${actual[index].toString(16).padStart(2, '0')}` : '<文件更短>'}`)
  return 1
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  // 源片缺失/清单损坏这类可预期错误只打一行，不甩栈。
  console.error(`构建失败：${error && error.message ? error.message : error}`)
  process.exitCode = 1
}
