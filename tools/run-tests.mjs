#!/usr/bin/env node
/**
 * 统一测试 runner：按 tools/test-suites.json 分层执行 *.test.mjs。
 *
 *   node tools/run-tests.mjs                 当前契约 current 全部（kernel → ui → tools → channel）
 *   node tools/run-tests.mjs --area kernel   只跑 current.kernel（同理 ui / tools / channel）
 *   node tools/run-tests.mjs legacy          历史回归 legacy 全部
 *   node tools/run-tests.mjs release         发布验收 = current + 客户端一致性 + 发布安全 + 打包冒烟
 *   node tools/run-tests.mjs --list           只列将运行的文件，不执行（stdout 一行一个路径）
 *   node tools/run-tests.mjs --check          校验清单：文件存在、无重复、无未分类、合计与磁盘一致
 *
 * 只用 Node 内置模块；逐文件顺序执行（process.execPath），遇第一个失败即停；
 * 结尾固定打印「实际运行 / 通过 / 失败 / 未运行」。--check 以磁盘实际 *.test.mjs 为准，
 * 不信任清单里写死的数字：新增测试文件必须先登记，否则 --check 报「未分类」。
 */

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MANIFEST_PATH = path.join(ROOT, 'tools', 'test-suites.json')
const AREAS = ['kernel', 'ui', 'tools', 'channel']
const MODES = ['current', 'legacy', 'release']
const SKIP_DIRS = new Set(['.git', 'node_modules', '_tmp'])
const RELEASE_LABEL = 'release（current + 客户端一致性 + 发布安全 + 打包冒烟）'

function die(message) {
  console.error('run-tests: ' + message)
  process.exit(2)
}

function normalize(file) {
  return String(file).replace(/\\/g, '/')
}

/** 磁盘上实际的全部 *.test.mjs（仓库相对路径，正斜杠，排序） */
function walkTestFiles() {
  const found = []
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) visit(path.join(dir, entry.name))
      } else if (entry.isFile() && entry.name.endsWith('.test.mjs')) {
        found.push(normalize(path.relative(ROOT, path.join(dir, entry.name))))
      }
    }
  }
  visit(ROOT)
  return found.sort()
}

function readManifest() {
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
  } catch (error) {
    die('清单不可用：' + normalize(path.relative(ROOT, MANIFEST_PATH)) + '：' + (error && error.message ? error.message : error))
  }
  const readGroup = (key) => {
    const group = raw[key]
    if (!group || typeof group !== 'object' || Array.isArray(group)) die('清单缺少 ' + key + ' 分组')
    for (const area of AREAS) {
      if (!Array.isArray(group[area])) die('清单 ' + key + '.' + area + ' 必须是数组')
    }
    return group
  }
  const current = readGroup('current')
  const legacy = readGroup('legacy')
  if (!Array.isArray(raw.excluded)) die('清单 excluded 必须是数组')
  const release = raw.release && Array.isArray(raw.release.include) ? raw.release.include : []
  return { current, legacy, excluded: raw.excluded, release: { include: release } }
}

/** 清单里登记的条目（保留来源信息，便于报错） */
function entriesOf(manifest) {
  const entries = []
  for (const group of ['current', 'legacy']) {
    for (const area of AREAS) {
      for (const file of manifest[group][area]) entries.push({ file: normalize(file), where: group + '.' + area })
    }
  }
  for (const item of manifest.excluded) {
    entries.push({ file: item && item.file ? normalize(item.file) : '', where: 'excluded', reason: item && item.reason })
  }
  return entries
}

function countGroup(manifest, group) {
  return AREAS.reduce((sum, area) => sum + manifest[group][area].length, 0)
}

function checkManifest(manifest) {
  const problems = []
  const onDisk = walkTestFiles()
  const diskSet = new Set(onDisk)
  const owner = new Map()
  const entries = entriesOf(manifest)

  for (const entry of entries) {
    if (!entry.file) {
      problems.push(entry.where + ': 存在空路径')
      continue
    }
    if (path.isAbsolute(entry.file) || entry.file.split('/').includes('..')) {
      problems.push(entry.where + ': 只接受仓库相对路径（不能绝对路径或含 ..）：' + entry.file)
    }
    if (!diskSet.has(entry.file)) problems.push(entry.where + ': 文件不存在：' + entry.file)
    if (owner.has(entry.file)) problems.push('重复登记：' + entry.file + '（' + owner.get(entry.file) + ' 与 ' + entry.where + '）')
    else owner.set(entry.file, entry.where)
  }

  for (const item of manifest.excluded) {
    if (!item || typeof item.file !== 'string' || !String(item.reason || '').trim()) {
      problems.push('excluded: 每条必须写 file 与 reason：' + JSON.stringify(item))
    }
  }

  for (const file of manifest.release.include) {
    const normalized = normalize(file)
    if (!diskSet.has(normalized)) problems.push('release.include: 文件不存在：' + normalized)
    else if (!owner.has(normalized)) problems.push('release.include: 未登记在 current / legacy：' + normalized)
  }

  const unclassified = onDisk.filter((file) => !owner.has(file))
  if (unclassified.length) {
    const head = unclassified.slice(0, 8).join('、')
    problems.push('未分类测试 ' + unclassified.length + ' 个：' + head + (unclassified.length > 8 ? ' …' : ''))
  }

  const counts = {
    onDisk: onDisk.length,
    current: countGroup(manifest, 'current'),
    legacy: countGroup(manifest, 'legacy'),
    excluded: manifest.excluded.length
  }
  counts.total = counts.current + counts.legacy + counts.excluded
  if (counts.total !== counts.onDisk) {
    problems.push('合计 ' + counts.total + ' ≠ 磁盘实际 ' + counts.onDisk + '（current ' + counts.current + ' + legacy ' + counts.legacy + ' + excluded ' + counts.excluded + '）')
  }
  return { problems, counts }
}

function reportCheck(manifest) {
  const { problems, counts } = checkManifest(manifest)
  const areaLine = (group) => AREAS.map((area) => area + ' ' + manifest[group][area].length).join(' / ')
  console.log('清单：' + normalize(path.relative(ROOT, MANIFEST_PATH)))
  console.log('磁盘实际 *.test.mjs：' + counts.onDisk)
  console.log('current：' + counts.current + '（' + areaLine('current') + '）')
  console.log('legacy：' + counts.legacy + '（' + areaLine('legacy') + '）')
  console.log('excluded：' + counts.excluded)
  console.log('合计：' + counts.total)
  if (problems.length) {
    for (const problem of problems) console.error('- ' + problem)
    console.error('检查未通过：' + problems.length + ' 个问题')
    process.exit(1)
  }
  console.log('OK：无重复、无未分类、无缺失，合计与磁盘一致')
}

function currentFiles(manifest, area) {
  const areas = area ? [area] : AREAS
  return areas.flatMap((key) => manifest.current[key].map(normalize))
}

function legacyFiles(manifest) {
  return AREAS.flatMap((area) => manifest.legacy[area].map(normalize))
}

function releaseFiles(manifest) {
  const files = currentFiles(manifest, null)
  const seen = new Set(files)
  for (const file of manifest.release.include) {
    const normalized = normalize(file)
    if (!seen.has(normalized)) {
      seen.add(normalized)
      files.push(normalized)
    }
  }
  return files
}

function runFiles(files, label) {
  if (files.length === 0) {
    console.log('没有要运行的文件：' + label)
    return 0
  }
  console.log('运行 ' + label + '：' + files.length + ' 个文件（顺序执行，遇失败停止）')
  const startedAt = Date.now()
  let passed = 0
  let failure = null

  for (let index = 0; index < files.length; index += 1) {
    const file = files[index]
    const fileStartedAt = Date.now()
    const result = spawnSync(process.execPath, [path.join(ROOT, file)], { cwd: ROOT, stdio: 'inherit' })
    const cost = Date.now() - fileStartedAt
    if (result.error || result.status !== 0) {
      failure = { file, index }
      const why = result.error ? '无法启动：' + result.error.message : '退出码 ' + result.status
      console.error('FAILED [' + (index + 1) + '/' + files.length + '] ' + file + '（' + why + '，' + cost + 'ms）')
      break
    }
    passed += 1
    console.log('ok [' + passed + '/' + files.length + '] ' + file + '（' + cost + 'ms）')
  }

  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log('')
  console.log('—— 汇总：' + label + ' ——')
  console.log('实际运行：' + (passed + (failure ? 1 : 0)) + ' / ' + files.length)
  console.log('通过：' + passed + '，失败：' + (failure ? 1 : 0) + '，未运行：' + (failure ? files.length - failure.index - 1 : 0))
  console.log('用时：' + seconds + 's')
  if (failure) {
    console.error('首个失败：' + failure.file + '（第 ' + (failure.index + 1) + ' 个）')
    return 1
  }
  return 0
}

function main(argv) {
  let listOnly = false
  let checkOnly = false
  let area = null
  let mode = 'current'

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--list') {
      listOnly = true
    } else if (arg === '--check') {
      checkOnly = true
    } else if (arg === '--area') {
      index += 1
      if (index >= argv.length) die('--area 需要参数：' + AREAS.join(' | '))
      area = argv[index]
      if (!AREAS.includes(area)) die('未知领域：' + area + '；可用：' + AREAS.join(' | '))
    } else if (MODES.includes(arg)) {
      mode = arg
    } else {
      die('未知参数：' + arg + '；用法：node tools/run-tests.mjs [current|legacy|release] [--area ' + AREAS.join('|') + '] [--list] [--check]')
    }
  }

  if (area && mode !== 'current') die('--area 只作用于 current；legacy / release 不接受 --area')

  const manifest = readManifest()
  if (checkOnly) {
    reportCheck(manifest)
    return 0
  }

  const files = mode === 'legacy' ? legacyFiles(manifest) : mode === 'release' ? releaseFiles(manifest) : currentFiles(manifest, area)
  const label = mode === 'legacy' ? 'legacy 全部' : mode === 'release' ? RELEASE_LABEL : area ? 'current.' + area : 'current 全部'

  if (listOnly) {
    for (const file of files) console.log(file)
    return 0
  }
  return runFiles(files, label)
}

process.exitCode = main(process.argv.slice(2))
