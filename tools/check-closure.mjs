#!/usr/bin/env node
/**
 * 打包闭包检查（0.52.0 B-13）。
 *
 * 0.49.0 事故：发布包缺 ui/platform.mjs，整个插件不激活，而当时的包装检查只做
 * 「构建清单 → package.json#files」单向反查，发现不了「代码里 import 了包内不存在的文件」。
 * 这里补上另一半：
 *   ① 静态扫包内所有 .js/.mjs 的相对 import/require/export-from，解析结果不在包内即 FAIL 点名；
 *   ② 从入口（index.js / client.js / tools/*.mjs）做 import 图 BFS，报告不可达文件；
 *      注意：unreachable 只作参考。0.50 B-14 起可选模块用 import('./' + name + '.js') 懒加载，
 *      扫描器解析不了模板拼接的动态 specifier，kernel/index.js、auto-record.js、passive-recall.js、
 *      credential-helper.mjs 会稳定出现在 unreachable 里，不代表漏打包（构建清单与复制阶段仍会硬失败）。
 *   ③ 开发仓里存在、package.json#files 声明了、但本次构建没进包的，也算 FAIL。
 * 输出机器可读、最多 3 行；可单独运行，也由 build-release 在 staging 阶段与 npm test 调用。
 *
 * Run:
 *   node tools/check-closure.mjs [包根目录]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = path.resolve(HERE, '..')
const SKIP_DIRS = new Set(['.git', 'node_modules', '_tmp', 'archive'])

export function normalizeRel(rel) {
  return String(rel).replace(/\\/g, '/')
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
}

export function matchesPattern(pattern, rel) {
  if (typeof pattern !== 'string' || pattern === '') return false
  if (pattern === rel) return true
  if (!pattern.includes('*')) return false
  const segments = pattern.split('/').map(function (segment) {
    if (segment === '**') return '.*'
    return segment.split('*').map(escapeRegExp).join('[^/]*')
  })
  return new RegExp('^' + segments.join('/') + '$').test(rel)
}

function walk(dir, prefix, out) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    return
  }
  for (const entry of entries) {
    const rel = prefix === '' ? entry.name : prefix + '/' + entry.name
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(path.join(dir, entry.name), rel, out)
    } else if (entry.isFile()) {
      out.push(rel)
    }
  }
}

export function expandPackageFiles(root, patterns) {
  const list = []
  walk(path.resolve(root), '', list)
  const picked = list.filter(function (rel) {
    return patterns.some(function (pattern) { return matchesPattern(pattern, rel) })
  })
  if (patterns.indexOf('package.json') === -1 && list.indexOf('package.json') !== -1) picked.push('package.json')
  return Array.from(new Set(picked.map(normalizeRel))).sort()
}

const SPEC_PATTERNS = [
  /\bimport\s+(?:[^'"()]*?\sfrom\s*)?['"]([^'"]+)['"]/g,
  /\bexport\s+(?:\*|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
]

export function relativeSpecifiersOf(text) {
  const found = []
  const seen = new Set()
  for (const pattern of SPEC_PATTERNS) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(text)) !== null) {
      const spec = match[1]
      if (!spec.startsWith('./') && !spec.startsWith('../')) continue
      const line = text.slice(0, match.index).split('\n').length
      const key = line + '|' + spec
      if (seen.has(key)) continue
      seen.add(key)
      found.push({ spec: spec, line: line })
    }
  }
  found.sort(function (left, right) { return left.line - right.line })
  return found
}

const SUFFIXES = ['', '.js', '.mjs', '.cjs', '/index.js', '/index.mjs', '/index.cjs']

export function resolveSpecifier(root, fromRel, spec) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(normalizeRel(fromRel)), spec))
  for (const suffix of SUFFIXES) {
    const rel = base + suffix
    if (rel.startsWith('..')) continue
    if (fs.existsSync(path.join(root, ...rel.split('/')))) return { target: rel, onDisk: true }
  }
  return { target: base, onDisk: false }
}

export function checkClosure(options) {
  const opts = options || {}
  const root = path.resolve(opts.root || DEFAULT_ROOT)
  const patterns = Array.isArray(opts.patterns) ? opts.patterns : readPatterns(root)
  const files = Array.isArray(opts.files) ? opts.files.map(normalizeRel) : expandPackageFiles(root, patterns)
  const fileSet = new Set(files.slice().sort())
  const read = typeof opts.readFile === 'function'
    ? opts.readFile
    : function (rel) { return fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8') }

  const edges = new Map()
  const missing = []
  const notPackaged = []
  let modules = 0
  let edgeCount = 0
  for (const rel of Array.from(fileSet)) {
    if (!/\.(?:js|mjs|cjs)$/u.test(rel)) continue
    modules += 1
    let text
    try {
      text = read(rel)
    } catch (error) {
      missing.push({ from: rel, spec: rel, line: 0, reason: 'unreadable' })
      continue
    }
    const targets = []
    for (const item of relativeSpecifiersOf(text)) {
      const resolved = resolveSpecifier(root, rel, item.spec)
      if (!resolved.onDisk) {
        missing.push({ from: rel, spec: item.spec, line: item.line, reason: 'missing' })
        continue
      }
      const target = normalizeRel(resolved.target)
      if (!fileSet.has(target)) {
        notPackaged.push({ from: rel, spec: item.spec, line: item.line, target: target })
        continue
      }
      targets.push(target)
    }
    edgeCount += targets.length
    edges.set(rel, targets)
  }

  const roots = (Array.isArray(opts.roots) && opts.roots.length > 0
    ? opts.roots.map(normalizeRel)
    : readExports(root).concat(files.filter(function (rel) {
        return rel === 'index.js' || rel === 'client.js' || /^tools\/[^/]+\.mjs$/u.test(rel)
      }))).filter(function (rel) { return fileSet.has(rel) })

  const reachable = new Set()
  const queue = roots.slice()
  while (queue.length > 0) {
    const rel = queue.shift()
    if (reachable.has(rel)) continue
    reachable.add(rel)
    const next = edges.get(rel) || []
    for (const target of next) {
      if (!reachable.has(target)) queue.push(target)
    }
  }
  const unreachable = files.filter(function (rel) {
    return /\.(?:js|mjs|cjs)$/u.test(rel) && !reachable.has(rel)
  })

  return {
    ok: missing.length === 0 && notPackaged.length === 0,
    root: root,
    files: fileSet.size,
    modules: modules,
    edges: edgeCount,
    roots: roots,
    reachable: reachable.size,
    missing: missing,
    notPackaged: notPackaged,
    unreachable: unreachable,
  }
}

function readExports(root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    const out = []
    const visit = function (value) {
      if (typeof value === 'string') {
        if (value.startsWith('./')) out.push(normalizeRel(value.slice(2)))
        return
      }
      if (value && typeof value === 'object') {
        for (const key of Object.keys(value)) visit(value[key])
      }
    }
    visit(pkg.exports)
    return out
  } catch (error) {
    return []
  }
}

function readPatterns(root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    return Array.isArray(pkg.files) ? pkg.files : []
  } catch (error) {
    return []
  }
}

function describe(item) {
  const where = item.from + (item.line > 0 ? ':' + item.line : '')
  if (item.reason === 'unreadable') return where + ' (unreadable)'
  if (item.target) return where + ' -> ' + item.spec + ' (' + item.target + ' 未进包)'
  return where + ' -> ' + item.spec + ' (不存在)'
}

export function formatReport(result) {
  const problems = result.missing.length + result.notPackaged.length
  const head = 'closure ' + (result.ok ? 'ok' : 'FAIL') + ' files=' + result.files + ' edges=' + result.edges
    + ' unreachable=' + result.unreachable.length + ' missing=' + result.missing.length
    + ' notInPackage=' + result.notPackaged.length
  const lines = [head]
  if (problems > 0) {
    const items = []
    for (const item of result.missing) items.push(describe(item))
    for (const item of result.notPackaged) items.push(describe(item))
    const shown = items.slice(0, 4)
    lines.push('closure detail: ' + shown.join('; ') + (items.length > shown.length ? '; …共 ' + items.length + ' 项' : ''))
  }
  if (result.unreachable.length > 0) {
    const shown = result.unreachable.slice(0, 8)
    lines.push('closure unreachable: ' + shown.join(', ') + (result.unreachable.length > shown.length ? ' …共 ' + result.unreachable.length + ' 个' : ''))
  }
  return lines
}

export function main(argv) {
  const args = Array.isArray(argv) ? argv.slice() : process.argv.slice(2)
  let root = DEFAULT_ROOT
  for (const arg of args) {
    if (arg === '-h' || arg === '--help') {
      console.log('用法: node tools/check-closure.mjs [包根目录]')
      console.log('  检查包内相对 import/require 是否闭合、入口可达性与 package.json#files 声明一致性。')
      return 0
    }
    if (String(arg).startsWith('-')) {
      console.error('check-closure: 未知参数 ' + arg)
      return 2
    }
    root = path.resolve(String(arg))
  }
  const result = checkClosure({ root: root })
  for (const line of formatReport(result)) console.log(line)
  return result.ok ? 0 : 1
}

const entryHref = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
if (import.meta.url === entryHref) {
  process.exitCode = main(process.argv.slice(2))
}
