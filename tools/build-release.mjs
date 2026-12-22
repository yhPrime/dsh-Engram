/**
 * 从开发仓生成标准 DSH 插件发布仓。
 *
 * 开发仓是「一个包 + 两个内部分层目录」（kernel/ 引擎、ui/ 控制台），
 * 发布仓保持同样的目录结构，只替换版本号与元数据：
 *
 *   dsh-engram/.release/   （同仓 main 发布线的嵌套工作树）
 *     package.json        ← 唯一插件清单（dsh.bundle + dsh.client）
 *     plugin.js           ← 唯一入口：工具面 + 控制台 API
 *     cordis.patch.yml
 *     icon.svg
 *     kernel/*.js
 *     ui/client.js ui/shell.js ...
 *     ui/locale/*.json
 *
 * 不再做 import 路径改写：发布仓与开发仓同一套相对路径。
 *
 * 安全契约（0.44.1 P0-B，计划书 §5）：
 * - 默认 dry-run，只有 --apply 才写目标仓；未知参数直接非零退出。
 * - 任何删除/写入之前先跑 assertReleaseRoot：目标必须存在且是真实目录，
 *   拒绝文件系统根、用户主目录、开发仓、开发仓父目录、开发仓内部路径；
 *   唯一例外是默认目标 <开发仓>/.release，它必须是该仓自己的 git 工作树根；
 *   自定义目标必须 package.json#name === 'dsh-engram'；有 .git 时必须是该仓工作树根。
 * - 不再清空目标目录：按 .release-manifest.json 管理构建产物，只覆盖本次清单内文件，
 *   只删除上一份清单登记、本次不再生成的旧产物；.git、RELEASES.md、*.tgz、未知用户文件默认保留。
 * - 删除前逐项 lstat + containment + 路径无链接校验；文件用 unlinkSync、空目录用 rmdirSync，
 *   绝不对链接/junction 做递归删除。
 * - README 只认开发仓一份（不再写死模板）；目标仓 .gitignore 仅缺失时创建。
 *
 * Run:
 *   node tools/build-release.mjs [releaseRepoPath]            # 预演（默认）
 *   node tools/build-release.mjs [releaseRepoPath] --apply    # 执行
 *   node tools/build-release.mjs --help
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkClosure, formatReport } from './check-closure.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_DEV_ROOT = path.dirname(here)
const DEFAULT_RELEASE_DIR_NAME = '.release'
export const MANIFEST_NAME = '.release-manifest.json'
const MANIFEST_GENERATOR = 'dsh-engram/tools/build-release.mjs'
const GITIGNORE_CONTENT = 'node_modules/\ndist/\n_tmp/\n*.tgz\n*.log\n.exp/\n'
const RELEASES_STUB = '# 发布记录\n'

export const ROOT_FILES = ['index.js', 'plugin.js', 'client.js', 'cordis.patch.yml', 'icon.svg']
export const KERNEL_FILES = ['index.js', 'plugin.js', 'core.js', 'engine.js', 'settings.js', 'store.js', 'store-lock.js', 'shard-store.js', 'shard-paths.js', 'shard-io.js', 'shard-cold.js', 'skill-paths.js', 'skill-files.js', 'skill-registry.js', 'tool-helpers.js', 'tool-schemas.js', 'kernel.js', 'retrieval.js', 'passive-recall.js', 'passive-memory.js', 'passive-quality.js', 'passive-render.js', 'memory-governance.js', 'injection-feedback.js', 'usage.js', 'llm-ledger.js', 'cluster.js', 'skills.js', 'skills-manager-host.js', 'skill-source.js', 'skill-disclosure.js', 'skill-card-hook.js', 'import-skill.js', 'tools.js', 'auto-record.js', 'git-sync.js', 'git-credential.js', 'git-auth.js', 'credential-helper.mjs', 'github.js', 'github-device.js', 'github-transport.js', 'chat-save.js', 'session.js', 'token-budget.js', 'version.js', 'retention.js', 'ooxml.js', 'artifact-diff.js', 'experience-classify.js', 'tag-registry.js', 'tag-rank.js', 'family-tools.js', 'family-name.js', 'family-registry.js', 'objects.js', 'action-split.js', 'event/event-log.js', 'event/page-store.js', 'event/record-bridge.js', 'graph/graph-store.js', 'consolidate/boundary.js', 'consolidate/ingest.js', 'consolidate/summarize.js', 'consolidate/consolidator.js', 'consolidate/runtime.js', 'consolidate/capture.js', 'retrieval-graph/retriever.js', 'retrieval-graph/graph-recall.js', 'models/index.js', 'source/session-source.js', 'migrate/backfill.js', 'migrate/backup.js', 'migrate/prime-memory.js', 'migrate/dual-run.js', 'migrate/skills-graph.js', 'persistence/errors.js', 'persistence/paths.js', 'persistence/driver.js', 'persistence/migrations.js', 'persistence/gam-repository.js', 'persistence/actor-worker.js', 'persistence/write-actor.js', 'persistence/read-index.js', 'persistence/l0-store.js', 'persistence/backup.js', 'persistence/maintenance.js', 'persistence/legacy-text-adapter.js', 'persistence/migrate-m1.js', 'persistence/rollback-m1.js', 'persistence/wal-observer.js', 'persistence/index.js', 'persistence/ops/index.js', 'persistence/m2-common.js', 'persistence/m2-evidence.js', 'persistence/m2-migrations.js', 'persistence/m2-ops.js', 'persistence/m2-read-index.js', 'persistence/m2-repository.js', 'persistence/m2-runtime.js', 'persistence/m2-schema.js', 'continuity/assembler.js', 'continuity/bind.js', 'continuity/budget.js', 'continuity/card.js', 'continuity/delivery-policy.js', 'continuity/fact-adapter.js', 'continuity/host-bridge.js', 'continuity/ingest.js', 'continuity/plugin-runtime.js', 'continuity/semantic-provider.js', 'continuity/meter-observer.js', 'continuity/tokenizer.js', 'persistence/meter-migrations.js', 'persistence/meter-schema.js', 'persistence/meter-repository.js', 'persistence/meter-runtime.js', 'persistence/engram-runtime.js', 'persistence/m3-migrations.js', 'persistence/m3-ops.js', 'persistence/m3-read-index.js', 'persistence/m3-repository.js', 'persistence/m3-runtime.js', 'persistence/m3-schema.js', 'persistence/m3-vector-repository.js', 'persistence/m4-migrations.js', 'persistence/m4-ops.js', 'persistence/m4-read-index.js', 'persistence/m4-repository.js', 'persistence/m4-runtime.js', 'persistence/m4-schema.js', 'persistence/m4-lifecycle-ops.js', 'persistence/m4-lifecycle-repository.js', 'continuity/embedding-local-child.js', 'continuity/embedding-local-provider.js', 'continuity/embedding-index-coordinator.js', 'continuity/legacy-memory-reader.js', 'continuity/memory-association.js', 'continuity/association-provider.js', 'continuity/m3-text.js', 'continuity/memory-retrieval.js', 'continuity/polish-provider.js', 'continuity/query-bundle.js', 'continuity/query-planner.js', 'continuity/reference-resolver.js', 'continuity/rules-provider.js', 'continuity/storage-retrieval-reader.js', 'rules/rule-errors.js', 'rules/rule-review-provider.js', 'rules/rule-review-schemas.js', 'rules/rule-service.js', 'm4/heat.js', 'm4/host-adapter.js', 'm4/lifecycle-governor.js', 'm4/nominate-service.js', 'm4/validate-nomination.js', 'm4/hard-erase-service.js', 'm4/hard-erase-lifecycle.js', 'm4/hard-erase-ui-adapter.js', 'm4/memory-service.js', 'continuity/artifact-indexer.js', 'continuity/legacy-association-bridge.js', 'continuity/relevance-calibration.js']
// v1.4 runtime closure: ordinary soft memory, presence, task continuity and cross-mechanism erase.
KERNEL_FILES.push(
  'rules/rule-permanence-guard.js',
  'm4/hard-erase-legacy.js',
  'm4/soft-memory-extractor.js',
  'm4/soft-memory-service.js',
  'v14/control-facade.js',
  'v14/task-continuity.js',
  'v14/task-continuity-runtime.js',
  'v14/task-continuity-store.js',
  'v14/task-tool-evidence.js',
  'continuity/soft-memory-turn-observer.js',
  'continuity/v14-presence-provider.js',
  'persistence/m4-soft-memory-repository.js',
)
// Runtime data required by the pinned real tokenizer. These are shipped assets, not generated modules.
export const KERNEL_ASSET_FILES = ['continuity/tokenizer-assets/deepseek-v4/tokenizer.json', 'continuity/tokenizer-assets/deepseek-v4/PROVENANCE.json']
export const CHANNEL_FILES = ['host.mjs', 'direct.mjs', 'quota.mjs', 'index.mjs']
export const UI_FILES = ['shell.js', 'constants.js', 'api-core.js', 'api-m4.js', 'api-family.js', 'api-skill.js', 'api-settings.js', 'api-graph.js', 'api-gam.js', 'live.js', 'mock.js', 'data-source.js', 'icons-gallery.js', 'platform.mjs']
export const TOOL_FILES = ['migrate-tags-v2.mjs', 'split-actions.mjs', 'flatten-types.mjs', 'graph-perf-report.mjs', 'gam-migrate.mjs']

export class BuildError extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'BuildError'
    this.code = code || 'build'
  }
}

function samePath(left, right) {
  const a = path.resolve(left)
  const b = path.resolve(right)
  if (process.platform === 'win32') return a.toLowerCase() === b.toLowerCase()
  return a === b
}

// Node 24 在 Windows 上 lstat 不再把 junction 标成符号链接，readlink 也会 EINVAL；
// 用 native realpath 与字面路径比较兜底。普通路径大小写差异走 samePath（不区分大小写）。
function isLinkLike(target, stat) {
  let info = stat
  if (!info) {
    try {
      info = fs.lstatSync(target)
    } catch (error) {
      return false
    }
  }
  if (info.isSymbolicLink()) return true
  if (process.platform !== 'win32') return false
  try {
    return !samePath(path.resolve(target), fs.realpathSync.native(target))
  } catch (error) {
    return false
  }
}

function isInside(child, parent) {
  const rel = path.relative(parent, child)
  return rel !== '' && rel !== '.' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

function isSafeRel(rel) {
  if (typeof rel !== 'string' || rel === '') return false
  if (path.isAbsolute(rel)) return false
  if (rel.includes('\\')) return false
  const segments = rel.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return false
    if (segment.includes(':')) return false
  }
  return true
}

function targetPath(root, rel) {
  if (!isSafeRel(rel)) throw new BuildError('非法相对路径：' + rel, 'unsafe-path')
  const abs = path.resolve(root, ...rel.split('/'))
  if (!isInside(abs, root)) throw new BuildError('路径越界：' + rel, 'unsafe-path')
  return abs
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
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

export function parseArgs(argv) {
  const list = Array.isArray(argv) ? argv : []
  let apply = false
  let dryRun = false
  let help = false
  let target = null
  for (const raw of list) {
    const arg = String(raw)
    if (arg === '--apply') apply = true
    else if (arg === '--dry-run') dryRun = true
    else if (arg === '-h' || arg === '--help') help = true
    else if (arg.startsWith('-')) throw new BuildError('未知参数：' + arg + '（只支持 [releaseRepoPath]、--apply、--dry-run、--help）', 'args')
    else {
      if (target !== null) throw new BuildError('只接受一个发布仓路径参数（多出：' + arg + '）', 'args')
      target = arg
    }
  }
  if (apply && dryRun) throw new BuildError('--apply 与 --dry-run 不能同时使用', 'args')
  return { apply: apply && !dryRun, dryRun: !apply || dryRun, help, target }
}

export function resolveReleaseTarget(devRoot, targetArg) {
  if (targetArg) return path.resolve(String(targetArg))
  return path.resolve(devRoot, DEFAULT_RELEASE_DIR_NAME)
}

export function assertDefaultTargetShape(devRoot, releaseRoot) {
  const expected = path.resolve(devRoot, DEFAULT_RELEASE_DIR_NAME)
  if (!samePath(releaseRoot, expected)) throw new BuildError('默认发布仓必须是开发仓内的 ' + DEFAULT_RELEASE_DIR_NAME + ' 工作树（实际：' + releaseRoot + '）', 'default-target')
}

function findSymlinkInPath(root, abs) {
  const rel = path.relative(root, abs)
  if (rel === '') return null
  const segments = rel.split(path.sep)
  let current = root
  for (let index = 0; index < segments.length - 1; index += 1) {
    current = path.join(current, segments[index])
    let stat
    try {
      stat = fs.lstatSync(current)
    } catch (error) {
      return null
    }
    if (isLinkLike(current, stat)) return current
  }
  return null
}

export function assertReleaseRoot(releaseRoot, devRoot) {
  const target = path.resolve(releaseRoot)
  const dev = path.resolve(devRoot)
  let stat
  try {
    stat = fs.lstatSync(target)
  } catch (error) {
    throw new BuildError('目标仓不存在：' + target, 'not-found')
  }
  if (isLinkLike(target, stat)) throw new BuildError('目标仓不能是符号链接/junction 根：' + target, 'symlink-root')
  if (!stat.isDirectory()) throw new BuildError('目标仓不是目录：' + target, 'not-dir')
  const realTarget = fs.realpathSync.native(target)
  const realDev = fs.realpathSync(dev)
  const filesystemRoot = path.parse(realTarget).root
  if (samePath(realTarget, filesystemRoot)) throw new BuildError('拒绝把文件系统根作为发布仓：' + realTarget, 'filesystem-root')
  let realHome = null
  try {
    realHome = fs.realpathSync(os.homedir())
  } catch (error) {
    realHome = null
  }
  if (realHome && samePath(realTarget, realHome)) throw new BuildError('拒绝把用户主目录作为发布仓：' + realTarget, 'home')
  if (samePath(realTarget, realDev)) throw new BuildError('拒绝把开发仓本身作为发布仓：' + realTarget, 'dev-root')
  const devParent = path.dirname(realDev)
  if (samePath(realTarget, devParent)) throw new BuildError('拒绝把开发仓的直接父目录作为发布仓：' + realTarget, 'dev-parent')
  if (isInside(realDev, realTarget)) throw new BuildError('拒绝把开发仓的上级目录作为发布仓：' + realTarget, 'ancestor-of-dev-root')

  const defaultTarget = path.resolve(dev, DEFAULT_RELEASE_DIR_NAME)
  // 单仓双线：只放行 <开发仓>/.release 这一个嵌套位置，其它开发仓内部路径照旧拒绝。
  const isDefaultWorktree = samePath(target, defaultTarget) && samePath(realTarget, path.join(realDev, DEFAULT_RELEASE_DIR_NAME))
  if (isInside(realTarget, realDev) && !isDefaultWorktree) throw new BuildError('拒绝把发布仓放在开发仓内部：' + realTarget, 'inside-dev-root')
  if (isDefaultWorktree) {
    const pkgPath = path.join(target, 'package.json')
    if (fs.existsSync(pkgPath)) {
      let pkg = null
      try {
        pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      } catch (error) {
        throw new BuildError('默认目标的 package.json 无法解析：' + pkgPath, 'package-name')
      }
      if (!pkg || pkg.name !== 'dsh-engram') throw new BuildError('默认目标的 package.json#name 必须是 dsh-engram（实际：' + (pkg && pkg.name) + '）', 'package-name')
    }
  } else {
    const pkgPath = path.join(target, 'package.json')
    let pkg = null
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    } catch (error) {
      throw new BuildError('自定义目标缺少可解析的 package.json：' + pkgPath, 'package-missing')
    }
    if (!pkg || pkg.name !== 'dsh-engram') throw new BuildError('自定义目标的 package.json#name 必须是 dsh-engram（实际：' + (pkg && pkg.name) + '）', 'package-name')
  }

  const gitPath = path.join(target, '.git')
  let gitStat = null
  try {
    gitStat = fs.lstatSync(gitPath)
  } catch (error) {
    gitStat = null
  }
  if (gitStat) {
    if (gitStat.isSymbolicLink()) throw new BuildError('.git 是符号链接，无法确认工作树根：' + gitPath, 'git-root')
    let top = ''
    try {
      top = gitShowToplevel(target)
    } catch (error) {
      throw new BuildError('目标有 .git 但无法解析工作树根：' + (error.message || error), 'git-root')
    }
    if (!top || !samePath(top, realTarget)) throw new BuildError('目标不是该 .git 的工作树根（实际：' + (top || '空') + '）', 'git-root')
  } else {
    // 目标自身没有 .git：向上找最近的 .git，命中说明目标位于某工作树内部而不是根，拒绝。
    let cursor = path.dirname(target)
    while (true) {
      let ancestorGit = null
      try {
        ancestorGit = fs.lstatSync(path.join(cursor, '.git'))
      } catch (error) {
        ancestorGit = null
      }
      if (ancestorGit) throw new BuildError('目标位于 git 工作树 ' + cursor + ' 内部但不是工作树根：' + target, 'git-root')
      const next = path.dirname(cursor)
      if (next === cursor) break
      cursor = next
    }
  }
}

// 沙箱可能禁止子进程管道；git 输出走临时文件，别用 encoding/pipe。
function gitShowToplevel(target) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-git-'))
  const outFile = path.join(dir, 'out.txt')
  try {
    const fd = fs.openSync(outFile, 'w')
    try {
      execFileSync('git', ['-C', target, 'rev-parse', '--show-toplevel'], { stdio: ['ignore', fd, 'ignore'] })
    } finally {
      fs.closeSync(fd)
    }
    return fs.readFileSync(outFile, 'utf8').trim()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function walkSourceFiles(dir, prefix, out) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    throw new BuildError('读取源目录失败：' + dir + '（' + error.message + '）', 'source')
  }
  entries.sort(function (left, right) { return left.name < right.name ? -1 : left.name > right.name ? 1 : 0 })
  for (const entry of entries) {
    const rel = prefix ? prefix + '/' + entry.name : entry.name
    if (entry.isSymbolicLink()) throw new BuildError('构建源不允许符号链接：' + path.join(dir, entry.name), 'source')
    if (entry.isDirectory()) walkSourceFiles(path.join(dir, entry.name), rel, out)
    else if (entry.isFile()) out.push(rel)
  }
}

export function collectSources(devRoot) {
  const dev = path.resolve(devRoot)
  const devPkgPath = path.join(dev, 'package.json')
  let devPkg
  try {
    devPkg = JSON.parse(fs.readFileSync(devPkgPath, 'utf8'))
  } catch (error) {
    throw new BuildError('读取开发仓 package.json 失败：' + devPkgPath + '（' + error.message + '）', 'source')
  }
  const version = devPkg.version
  const releasePkg = {
    name: 'dsh-engram',
    version: version,
    description: devPkg.description,
    type: 'module',
    main: './index.js',
    exports: devPkg.exports,
    files: devPkg.files,
    icon: './icon.svg',
    dsh: devPkg.dsh,
    engines: devPkg.engines,
    dependencies: devPkg.dependencies,
    peerDependencies: devPkg.peerDependencies,
    peerDependenciesMeta: devPkg.peerDependenciesMeta,
    keywords: devPkg.keywords,
    license: 'MIT',
    author: 'yhPrime',
    repository: { type: 'git', url: 'git+https://github.com/yhPrime/dsh-Engram.git' },
    homepage: 'https://github.com/yhPrime/dsh-Engram#readme',
    bugs: { url: 'https://github.com/yhPrime/dsh-Engram/issues' },
  }
  const entries = []
  const seen = new Set()
  function addFile(rel, from, pack) {
    if (seen.has(rel)) throw new BuildError('构建清单重复路径：' + rel, 'manifest')
    seen.add(rel)
    entries.push({ rel: rel, from: from, pack: pack !== false })
  }
  function addContent(rel, text, pack) {
    if (seen.has(rel)) throw new BuildError('构建清单重复路径：' + rel, 'manifest')
    seen.add(rel)
    entries.push({ rel: rel, content: Buffer.from(text, 'utf8'), pack: pack !== false })
  }
  for (const file of ROOT_FILES) addFile(file, path.join(dev, file), true)
  addFile('LICENSE', path.join(dev, 'kernel', 'LICENSE'), true)
  addFile('THIRD-PARTY-NOTICES.md', path.join(dev, 'kernel', 'THIRD-PARTY-NOTICES.md'), true)
  for (const file of KERNEL_FILES) addFile('kernel/' + file, path.join(dev, 'kernel', file), true)
  for (const file of KERNEL_ASSET_FILES) addFile('kernel/' + file, path.join(dev, 'kernel', file), true)
  for (const file of CHANNEL_FILES) addFile('channel/' + file, path.join(dev, 'channel', file), true)
  for (const file of UI_FILES) addFile('ui/' + file, path.join(dev, 'ui', file), true)
  // 白名单漂移防线：ui/ 下新出现的模块（.js/.mjs）一律入包，漏加白名单不再导致发布物缺文件。
  for (const name of fs.readdirSync(path.join(dev, 'ui'))) {
    if (!/\.(?:js|mjs)$/u.test(name)) continue
    if (UI_FILES.indexOf(name) !== -1) continue
    addFile('ui/' + name, path.join(dev, 'ui', name), true)
  }
  const localeFiles = []
  walkSourceFiles(path.join(dev, 'ui', 'locale'), '', localeFiles)
  for (const file of localeFiles) addFile('ui/locale/' + file, path.join(dev, 'ui', 'locale', file), true)
  addFile('ui/API.md', path.join(dev, 'ui', 'API.md'), true)
  for (const file of TOOL_FILES) addFile('tools/' + file, path.join(dev, 'tools', file), true)
  // 移植的 @michengai/dsh-skills-manager v1.5.19（Apache-2.0）：按 package.json#files 的 vendor 白名单收集，
  // 许可证、来源与修改说明、运行时 lib 与源码 TS 都随包分发。
  const vendorRoot = path.join(dev, 'vendor', 'dsh-skills-manager')
  const vendorRel = []
  walkSourceFiles(vendorRoot, '', vendorRel)
  for (const rel of vendorRel) {
    const full = 'vendor/dsh-skills-manager/' + rel
    if ((devPkg.files || []).some(function (pattern) { return matchesPattern(pattern, full) })) addFile(full, path.join(vendorRoot, rel), true)
  }
  addFile('README.md', path.join(dev, 'README.md'), true)
  const imageFiles = []
  walkSourceFiles(path.join(dev, 'docs', 'images'), '', imageFiles)
  for (const file of imageFiles) addFile('docs/images/' + file, path.join(dev, 'docs', 'images', file), false)
  addContent('package.json', JSON.stringify(releasePkg, null, 2) + '\n', true)
  entries.sort(function (left, right) { return left.rel < right.rel ? -1 : left.rel > right.rel ? 1 : 0 })
  return { entries: entries, devPkg: devPkg, releasePkg: releasePkg, version: version }
}

export function checkPackaging(entries, pkg) {
  const patterns = pkg && Array.isArray(pkg.files) ? pkg.files.slice() : []
  const missing = []
  const exempt = []
  for (const entry of entries) {
    if (!entry.pack) {
      exempt.push(entry.rel)
      continue
    }
    if (entry.rel === 'package.json') continue
    if (patterns.some(function (pattern) { return matchesPattern(pattern, entry.rel) })) continue
    missing.push(entry.rel)
  }
  return { ok: missing.length === 0, patterns: patterns, missing: missing, exempt: exempt }
}

function readPreviousManifest(releaseRoot) {
  const manifestPath = path.join(releaseRoot, MANIFEST_NAME)
  let raw
  try {
    raw = fs.readFileSync(manifestPath, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return { manifest: null, warning: null }
    return { manifest: null, warning: '无法读取上一份构建清单（' + error.message + '），本次不删除任何旧产物' }
  }
  try {
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object' || !data.files || typeof data.files !== 'object' || Array.isArray(data.files)) throw new Error('files 字段缺失或格式错误')
    const files = {}
    for (const rel of Object.keys(data.files)) {
      if (!isSafeRel(rel)) throw new Error('清单包含非法路径：' + rel)
      if (typeof data.files[rel] !== 'string') throw new Error('清单 hash 不是字符串：' + rel)
      files[rel] = data.files[rel]
    }
    const dirs = []
    if (Array.isArray(data.dirs)) {
      for (const rel of data.dirs) {
        if (isSafeRel(rel)) dirs.push(rel)
      }
    }
    return { manifest: { files: files, dirs: dirs }, warning: null }
  } catch (error) {
    return { manifest: null, warning: '上一份构建清单无法解析（' + error.message + '），本次不删除任何旧产物' }
  }
}

function isProtectedRel(rel) {
  const base = rel.split('/').pop()
  if (base === '.git') return true
  if (rel === 'RELEASES.md') return true
  if (rel === '.gitignore') return true
  if (rel === MANIFEST_NAME) return true
  if (/\.tgz$/i.test(base)) return true
  return false
}

function collectPreserved(releaseRoot, desired, stale) {
  const unknown = []
  const protectedFound = []
  function walk(dir, prefix) {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      return
    }
    entries.sort(function (left, right) { return left.name < right.name ? -1 : left.name > right.name ? 1 : 0 })
    for (const entry of entries) {
      const rel = prefix ? prefix + '/' + entry.name : entry.name
      if (entry.name === '.git' || isProtectedRel(rel)) {
        protectedFound.push(rel)
        continue
      }
      if (desired.has(rel) || stale.has(rel)) continue
      const abs = path.join(dir, entry.name)
      let stat
      try {
        stat = fs.lstatSync(abs)
      } catch (error) {
        continue
      }
      if (isLinkLike(abs, stat)) {
        unknown.push(rel)
        continue
      }
      if (stat.isDirectory()) {
        walk(abs, rel)
        continue
      }
      unknown.push(rel)
    }
  }
  walk(releaseRoot, '')
  unknown.sort()
  protectedFound.sort()
  return { unknown: unknown, protectedFound: protectedFound }
}

function writeEntry(releaseRoot, rel, stagingRoot) {
  const src = targetPath(stagingRoot, rel)
  const dst = targetPath(releaseRoot, rel)
  const link = findSymlinkInPath(releaseRoot, dst)
  if (link) throw new BuildError('写入路径经过符号链接/junction：' + rel + '（在 ' + link + '）', 'symlink-path')
  let stat = null
  try {
    stat = fs.lstatSync(dst)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (stat && stat.isDirectory()) throw new BuildError('目标路径是目录，拒绝覆盖：' + rel, 'dir-conflict')
  if (stat && isLinkLike(dst, stat)) fs.unlinkSync(dst)
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  const tmp = path.join(path.dirname(dst), '.' + path.basename(dst) + '.build-tmp-' + process.pid)
  try {
    fs.copyFileSync(src, tmp)
    fs.renameSync(tmp, dst)
  } catch (error) {
    try {
      fs.unlinkSync(tmp)
    } catch (ignored) {
      // 临时文件可能根本不存在
    }
    throw error
  }
}

function applyPlan(context) {
  const releaseRoot = context.releaseRoot
  const stagingRoot = context.stagingRoot
  const result = context.result
  const stale = context.stale
  const sortedStale = stale.slice().sort(function (left, right) { return right.length - left.length })
  for (const rel of sortedStale) {
    let abs
    try {
      abs = targetPath(releaseRoot, rel)
    } catch (error) {
      result.skippedDeletes.push({ rel: rel, reason: error.message })
      continue
    }
    const link = findSymlinkInPath(releaseRoot, abs)
    if (link) {
      result.skippedDeletes.push({ rel: rel, reason: '路径含符号链接/junction，拒绝跟进（' + link + '）' })
      continue
    }
    let stat = null
    try {
      stat = fs.lstatSync(abs)
    } catch (error) {
      if (error.code === 'ENOENT') continue
      result.skippedDeletes.push({ rel: rel, reason: error.message })
      continue
    }
    if (isLinkLike(abs, stat)) {
      result.skippedDeletes.push({ rel: rel, reason: '是符号链接/junction，拒绝跟进' })
      continue
    }
    if (stat.isDirectory()) {
      if (fs.readdirSync(abs).length === 0) {
        fs.rmdirSync(abs)
        result.deleted.push(rel)
      } else {
        result.skippedDeletes.push({ rel: rel, reason: '目录非空，保留' })
      }
      continue
    }
    fs.unlinkSync(abs)
    result.deleted.push(rel)
  }

  const previousDirs = context.previousDirs.slice().sort(function (left, right) { return right.length - left.length })
  for (const rel of previousDirs) {
    if (context.desiredDirs.has(rel)) continue
    let abs
    try {
      abs = targetPath(releaseRoot, rel)
    } catch (error) {
      continue
    }
    if (findSymlinkInPath(releaseRoot, abs)) continue
    let stat
    try {
      stat = fs.lstatSync(abs)
    } catch (error) {
      continue
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue
    if (fs.readdirSync(abs).length !== 0) continue
    try {
      fs.rmdirSync(abs)
      result.prunedDirs.push(rel)
    } catch (error) {
      // 目录可能刚被其他进程写入，保留即可
    }
  }

  const written = []
  for (const entry of context.entries) {
    if (context.unchanged.has(entry.rel)) continue
    try {
      writeEntry(releaseRoot, entry.rel, stagingRoot)
      written.push(entry.rel)
    } catch (error) {
      throw new BuildError('apply 中断：' + entry.rel + ' 写入失败（' + error.message + '）。已写入 ' + written.length + ' 个文件，构建清单未更新；目标仓原有文件没有被清空。', 'apply')
    }
  }
  result.written = written

  const gitignorePath = path.join(releaseRoot, '.gitignore')
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(gitignorePath, GITIGNORE_CONTENT, 'utf8')
    result.gitignoreCreated = true
  }
  const releasesPath = path.join(releaseRoot, 'RELEASES.md')
  if (!fs.existsSync(releasesPath)) {
    fs.writeFileSync(releasesPath, RELEASES_STUB, 'utf8')
    result.releasesCreated = true
  }

  const manifest = {
    generator: MANIFEST_GENERATOR,
    version: context.version,
    files: context.hashes,
    dirs: Array.from(context.desiredDirs).sort(),
  }
  const manifestPath = path.join(releaseRoot, MANIFEST_NAME)
  const manifestTmp = manifestPath + '.build-tmp-' + process.pid
  try {
    fs.writeFileSync(manifestTmp, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
    fs.renameSync(manifestTmp, manifestPath)
  } catch (error) {
    try {
      fs.unlinkSync(manifestTmp)
    } catch (ignored) {
      // 临时文件可能根本不存在
    }
    throw new BuildError('构建清单写入失败（' + error.message + '）；受管文件已更新但清单未登记，下次构建会按旧清单处理。', 'manifest')
  }
  result.manifestWritten = true
}

export function buildRelease(options) {
  const opts = options || {}
  const devRoot = path.resolve(opts.devRoot || DEFAULT_DEV_ROOT)
  if (!opts.releaseRoot) throw new BuildError('缺少 releaseRoot', 'args')
  const releaseRoot = path.resolve(opts.releaseRoot)
  const apply = Boolean(opts.apply)
  const stagingBase = path.resolve(opts.stagingBase || path.join(devRoot, '_tmp'))
  assertReleaseRoot(releaseRoot, devRoot)
  const sources = collectSources(devRoot)
  const packaging = checkPackaging(sources.entries, sources.releasePkg)
  if (apply && !packaging.ok) throw new BuildError('打包检查失败，拒绝 apply（以下文件会被复制但不会被 npm pack 带上）：' + packaging.missing.join(', '), 'packaging')

  const previous = readPreviousManifest(releaseRoot)
  const warnings = []
  if (previous.warning) warnings.push(previous.warning)
  const desired = new Set(sources.entries.map(function (entry) { return entry.rel }))
  const desiredDirs = new Set()
  for (const entry of sources.entries) {
    const segments = entry.rel.split('/')
    for (let index = 1; index < segments.length; index += 1) {
      desiredDirs.add(segments.slice(0, index).join('/'))
    }
  }
  const stale = []
  if (previous.manifest) {
    for (const rel of Object.keys(previous.manifest.files)) {
      if (desired.has(rel) || isProtectedRel(rel)) continue
      if (!isSafeRel(rel)) {
        warnings.push('上一份清单含非法路径，已忽略：' + rel)
        continue
      }
      stale.push(rel)
    }
    stale.sort()
  } else if (!previous.warning) {
    warnings.push('目标仓没有上一份构建清单：本次只新增/覆盖受管文件，不删除任何旧文件')
  }

  for (const entry of sources.entries) {
    const abs = targetPath(releaseRoot, entry.rel)
    const link = findSymlinkInPath(releaseRoot, abs)
    if (link) throw new BuildError('受管路径经过符号链接/junction，拒绝写入：' + entry.rel + '（在 ' + link + '）', 'symlink-path')
    let stat = null
    try {
      stat = fs.lstatSync(abs)
    } catch (error) {
      if (error.code !== 'ENOENT') throw new BuildError('无法检查目标路径：' + entry.rel + '（' + error.message + '）', 'lstat')
    }
    if (stat && stat.isDirectory()) throw new BuildError('受管路径被目录占用，拒绝覆盖：' + entry.rel, 'dir-conflict')
  }

  fs.mkdirSync(stagingBase, { recursive: true })
  const stagingRoot = fs.mkdtempSync(path.join(stagingBase, 'build-release-'))
  try {
    for (const entry of sources.entries) {
      const dst = targetPath(stagingRoot, entry.rel)
      fs.mkdirSync(path.dirname(dst), { recursive: true })
      if (Object.prototype.hasOwnProperty.call(entry, 'content')) fs.writeFileSync(dst, entry.content)
      else fs.copyFileSync(entry.from, dst)
    }

    // B-13：打包闭包检查——包内相对 import 必须闭合，且 package.json#files 声明的文件必须真的进包。
    // 0.49.0 缺 ui/platform.mjs 就是这一层没查：staging 是「本次构建真正会带上」的视图。
    const packedRels = sources.entries.filter(function (entry) { return entry.pack !== false }).map(function (entry) { return entry.rel })
    const closure = checkClosure({ root: stagingRoot, files: packedRels })
    if (!closure.ok) {
      throw new BuildError('打包闭包检查失败：' + formatReport(closure).join(' | '), 'closure')
    }

    const hashes = {}
    const added = []
    const overwritten = []
    const unchanged = []
    for (const entry of sources.entries) {
      const staged = targetPath(stagingRoot, entry.rel)
      const hash = sha256File(staged)
      hashes[entry.rel] = hash
      const abs = targetPath(releaseRoot, entry.rel)
      let stat = null
      try {
        stat = fs.lstatSync(abs)
      } catch (error) {
        if (error.code !== 'ENOENT') throw new BuildError('无法检查目标文件：' + entry.rel + '（' + error.message + '）', 'lstat')
      }
      if (!stat) added.push(entry.rel)
      else if (stat.isSymbolicLink()) overwritten.push(entry.rel)
      else if (stat.isFile() && sha256File(abs) === hash) unchanged.push(entry.rel)
      else overwritten.push(entry.rel)
    }

    const preserved = collectPreserved(releaseRoot, desired, new Set(stale))
    const result = {
      mode: apply ? 'apply' : 'dry-run',
      releaseRoot: releaseRoot,
      version: sources.version,
      stagingRoot: stagingRoot,
      managed: sources.entries.map(function (entry) { return { rel: entry.rel, pack: Boolean(entry.pack), hash: hashes[entry.rel] } }),
      counts: {
        managed: sources.entries.length,
        added: added.length,
        overwritten: overwritten.length,
        unchanged: unchanged.length,
        stale: stale.length,
        unknown: preserved.unknown.length,
        protected: preserved.protectedFound.length,
      },
      added: added,
      overwritten: overwritten,
      unchanged: unchanged,
      stale: stale,
      preservedUnknown: preserved.unknown,
      preservedProtected: preserved.protectedFound,
      packaging: packaging,
      closure: closure,
      previousManifest: Boolean(previous.manifest),
      warnings: warnings,
      manifestPath: path.join(releaseRoot, MANIFEST_NAME),
      deleted: [],
      skippedDeletes: [],
      prunedDirs: [],
      written: [],
      gitignoreCreated: false,
      releasesCreated: false,
      manifestWritten: false,
    }

    if (apply) {
      applyPlan({
        releaseRoot: releaseRoot,
        stagingRoot: stagingRoot,
        entries: sources.entries,
        hashes: hashes,
        version: sources.version,
        stale: stale,
        previousDirs: previous.manifest ? previous.manifest.dirs : [],
        desiredDirs: desiredDirs,
        unchanged: new Set(unchanged),
        result: result,
      })
    }
    return result
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true })
  }
}

function printResult(result) {
  const label = result.mode === 'apply' ? 'apply' : 'dry-run'
  console.log('[' + label + '] dsh-engram 发布构建')
  console.log('target: ' + result.releaseRoot)
  console.log('version: ' + result.version)
  console.log('managed: ' + result.counts.managed + ' files (add ' + result.counts.added + ', overwrite ' + result.counts.overwritten + ', unchanged ' + result.counts.unchanged + ')')
  if (result.added.length) {
    console.log('  add:')
    for (const rel of result.added) console.log('    + ' + rel)
  }
  if (result.overwritten.length) {
    console.log('  overwrite:')
    for (const rel of result.overwritten) console.log('    ~ ' + rel)
  }
  const deleting = result.mode === 'apply' ? result.deleted : result.stale
  if (deleting.length) {
    console.log(result.mode === 'apply' ? '  deleted (上一份清单、本次不再生成):' : '  delete (上一份清单、本次不再生成):')
    for (const rel of deleting) console.log('    - ' + rel)
  }
  if (result.mode === 'apply' && result.skippedDeletes.length) {
    console.log('  skip delete:')
    for (const item of result.skippedDeletes) console.log('    ! ' + item.rel + ' — ' + item.reason)
  }
  if (result.mode === 'apply') console.log('written: ' + result.written.length + ' files')
  console.log('preserved system: ' + (result.preservedProtected.length ? result.preservedProtected.join(', ') : '(none)'))
  if (result.preservedUnknown.length) {
    console.log('preserved unknown files: ' + result.preservedUnknown.length)
    for (const rel of result.preservedUnknown) console.log('  ? ' + rel)
  } else {
    console.log('preserved unknown files: 0')
  }
  console.log('packaging check: ' + (result.packaging.ok ? 'OK' : 'FAIL') + ' — ' + result.packaging.patterns.length + ' patterns, ' + result.packaging.missing.length + ' missing, repo-only exempt ' + result.packaging.exempt.length)
  if (result.closure) console.log('closure check: ' + (result.closure.ok ? 'OK' : 'FAIL') + ' — ' + result.closure.files + ' files, ' + result.closure.edges + ' edges, unreachable ' + result.closure.unreachable.length)
  if (!result.packaging.ok) {
    for (const rel of result.packaging.missing) console.log('  missing from package.json#files: ' + rel)
  }
  if (result.gitignoreCreated) console.log('created .gitignore (was missing)')
  if (result.releasesCreated) console.log('created RELEASES.md (was missing)')
  if (result.mode === 'apply') console.log('manifest: ' + result.manifestPath + ' (' + result.counts.managed + ' files)')
  else console.log('manifest: will write ' + result.manifestPath + ' (' + result.counts.managed + ' files)')
  for (const warning of result.warnings) console.log('warning: ' + warning)
  if (result.mode === 'apply') console.log('release built: ' + result.releaseRoot + ' (v' + result.version + ')')
  else console.log('dry-run: no files written; re-run with --apply to execute')
}

function printUsage() {
  console.log('用法: node tools/build-release.mjs [releaseRepoPath] [--apply]')
  console.log('  默认 dry-run：只预演将新增/覆盖/删除的受管文件、保留的未知文件与打包检查，不写目标仓。')
  console.log('  --apply     执行写入（只覆盖构建清单内的文件，只删除上一份清单登记且本次不再生成的旧产物）')
  console.log('  --dry-run   显式预演（与默认相同）')
  console.log('  -h, --help  显示本帮助')
  console.log('  省略发布仓路径时默认使用开发仓内的 .release 工作树（同仓 main 发布线，需先 git worktree add .release main）。')
  console.log('  未知参数直接非零退出。发布仓按 .release-manifest.json 管理，未知用户文件、.git、RELEASES.md、*.tgz 默认保留。')
}

export function main(argv, options) {
  const opts = options || {}
  const devRoot = path.resolve(opts.devRoot || DEFAULT_DEV_ROOT)
  try {
    const args = parseArgs(argv === undefined ? process.argv.slice(2) : argv)
    if (args.help) {
      printUsage()
      return 0
    }
    const releaseRoot = resolveReleaseTarget(devRoot, args.target)
    if (!args.target) assertDefaultTargetShape(devRoot, releaseRoot)
    assertReleaseRoot(releaseRoot, devRoot)
    const result = buildRelease({ devRoot: devRoot, releaseRoot: releaseRoot, apply: args.apply, stagingBase: opts.stagingBase })
    printResult(result)
    if (!result.packaging.ok) {
      console.error('build-release: 打包检查失败（' + result.packaging.missing.length + ' 个受管文件不在 package.json#files 内）')
      return 1
    }
    return 0
  } catch (error) {
    if (error instanceof BuildError) {
      console.error('build-release: ' + error.message)
      return 1
    }
    console.error('build-release: ' + (error && error.stack ? error.stack : error))
    return 1
  }
}

const entryHref = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
if (entryHref && entryHref === import.meta.url) {
  process.exitCode = main()
}
