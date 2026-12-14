/**
 * 发布构建安全测试（0.44.1 P0-B / 计划书 §5.5）。
 *
 * 全部在 os.tmpdir() 里造假发布仓；绝不读写真实发布仓 .release。
 * 每个拒绝用例都带 sentinel，断言守卫失败时目标目录字节级不变。
 * Run: node tools/tests/build-release-safety.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  BuildError,
  MANIFEST_NAME,
  assertDefaultTargetShape,
  assertReleaseRoot,
  buildRelease,
  checkPackaging,
  collectSources,
  parseArgs,
  resolveReleaseTarget,
} from '../build-release.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const devRoot = path.join(here, '..', '..')
const script = path.join(devRoot, 'tools', 'build-release.mjs')
const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-build-safety-'))

// DSH 沙箱不允许子进程创建管道；把 stdout/stderr 接到临时文件再读回来。
let capturedRun = 0
function runCaptured(command, args, options = {}) {
  capturedRun += 1
  const outFile = path.join(workRoot, 'captured-' + capturedRun + '.out')
  const errFile = path.join(workRoot, 'captured-' + capturedRun + '.err')
  const outFd = fs.openSync(outFile, 'w')
  const errFd = fs.openSync(errFile, 'w')
  let result
  try {
    result = spawnSync(command, args, { ...options, stdio: ['ignore', outFd, errFd] })
  } finally {
    fs.closeSync(outFd)
    fs.closeSync(errFd)
  }
  return {
    status: result.status,
    signal: result.signal,
    error: result.error,
    stdout: fs.readFileSync(outFile, 'utf8'),
    stderr: fs.readFileSync(errFile, 'utf8'),
  }
}
const stagingBase = path.join(workRoot, 'staging')

let passed = 0
let failed = 0
let skipped = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    const detail = error && error.stack ? error.stack.split('\n').slice(0, 4).join('\n       ') : String(error)
    console.log('       ' + detail)
  }
}

function skip(name, reason) {
  skipped += 1
  console.log('  SKIP ' + name + ' — ' + reason)
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
}

function makeRelease(name) {
  const root = fs.mkdtempSync(path.join(workRoot, 'release-'))
  writeJson(path.join(root, 'package.json'), { name: name || 'dsh-engram', version: '0.0.0' })
  return root
}

function seedUserFiles(root) {
  fs.writeFileSync(path.join(root, 'SENTINEL.txt'), 'do not touch this file')
  fs.writeFileSync(path.join(root, 'RELEASES.md'), 'KEEP: release notes stub')
  fs.writeFileSync(path.join(root, 'dsh-engram-0.1.0.tgz'), Buffer.from('fake-tarball'))
  fs.writeFileSync(path.join(root, '.gitignore'), '# user owned ignore rules\n')
  fs.mkdirSync(path.join(root, 'user', 'empty'), { recursive: true })
  fs.writeFileSync(path.join(root, 'user', 'notes.md'), 'user notes')
}

function snapshot(root) {
  const out = {}
  function walk(dir, prefix) {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      out[prefix || '.'] = 'missing'
      return
    }
    entries.sort(function (left, right) { return left.name < right.name ? -1 : left.name > right.name ? 1 : 0 })
    for (const entry of entries) {
      const rel = prefix ? prefix + '/' + entry.name : entry.name
      const abs = path.join(dir, entry.name)
      const stat = fs.lstatSync(abs)
      if (stat.isSymbolicLink()) out[rel] = 'link:' + fs.readlinkSync(abs)
      else if (stat.isDirectory()) {
        out[rel] = 'dir'
        walk(abs, rel)
      } else {
        out[rel] = 'file:' + sha256(abs)
      }
    }
  }
  walk(root, '')
  return out
}

function assertSameSnapshot(before, after, label) {
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort(), label + '：文件集合发生变化')
  for (const key of Object.keys(before)) assert.equal(after[key], before[key], label + '：' + key + ' 内容发生变化')
}

function reject(fn, pattern) {
  const regex = pattern instanceof RegExp ? pattern : new RegExp(String(pattern))
  assert.throws(fn, function (error) {
    return error instanceof BuildError && regex.test(error.message)
  })
}

const gitProbe = runCaptured('git', ['--version'])

try {
  check('命令行契约：默认 dry-run，--apply 才写，未知参数非零失败', () => {
    assert.deepEqual(parseArgs([]), { apply: false, dryRun: true, help: false, target: null })
    assert.equal(parseArgs(['--apply']).apply, true)
    assert.equal(parseArgs(['--dry-run']).apply, false)
    assert.equal(parseArgs([workRoot, '--apply']).target, workRoot)
    assert.equal(parseArgs(['--help']).help, true)
    reject(() => parseArgs(['--bogus']), /未知参数/)
    reject(() => parseArgs(['first', 'second']), /只接受一个/)
    reject(() => parseArgs(['--apply', '--dry-run']), /不能同时/)
  })

  check('默认目标固定为开发仓内的 .release 工作树', () => {
    const fakeDev = path.join(workRoot, 'fake-parent', 'dev-repo')
    assert.equal(resolveReleaseTarget(fakeDev, undefined), path.join(fakeDev, '.release'))
    assert.equal(resolveReleaseTarget(fakeDev, path.join(workRoot, 'custom')), path.join(workRoot, 'custom'))
    assert.doesNotThrow(() => assertDefaultTargetShape(fakeDev, path.join(fakeDev, '.release')))
    reject(() => assertDefaultTargetShape(fakeDev, path.join(fakeDev, '..', 'dsh-Engram')), /开发仓内的 \.release/)
    reject(() => assertDefaultTargetShape(fakeDev, path.join(workRoot, 'elsewhere')), /开发仓内的 \.release/)
  })

  check('身份守卫：错误 name / 缺 package.json / 不存在 / 文件 / 根 / home / devRoot / 父目录 全拒绝且零改动', () => {
    const badName = makeRelease('not-dsh-engram')
    seedUserFiles(badName)
    const beforeBad = snapshot(badName)
    reject(() => assertReleaseRoot(badName, devRoot), /dsh-engram/)
    assertSameSnapshot(beforeBad, snapshot(badName), '错误 package name 目标')

    const noPkg = fs.mkdtempSync(path.join(workRoot, 'release-'))
    seedUserFiles(noPkg)
    const beforeNoPkg = snapshot(noPkg)
    reject(() => assertReleaseRoot(noPkg, devRoot), /package.json/)
    assertSameSnapshot(beforeNoPkg, snapshot(noPkg), '缺 package.json 目标')

    const missing = path.join(workRoot, 'does-not-exist-' + Date.now())
    reject(() => assertReleaseRoot(missing, devRoot), /不存在/)

    const fileTarget = path.join(workRoot, 'plain-file.txt')
    fs.writeFileSync(fileTarget, 'file target')
    reject(() => assertReleaseRoot(fileTarget, devRoot), /不是目录/)

    reject(() => assertReleaseRoot(path.parse(workRoot).root, devRoot), /文件系统根/)
    reject(() => assertReleaseRoot(os.homedir(), devRoot), /用户主目录/)
    reject(() => assertReleaseRoot(devRoot, devRoot), /开发仓本身/)
    reject(() => assertReleaseRoot(path.dirname(devRoot), devRoot), /直接父目录/)

    const anchor = fs.mkdtempSync(path.join(workRoot, 'anchor-'))
    const nestedDev = path.join(anchor, 'deep', 'dev-repo')
    fs.mkdirSync(nestedDev, { recursive: true })
    const inside = path.join(nestedDev, 'build-output')
    fs.mkdirSync(inside)
    writeJson(path.join(inside, 'package.json'), { name: 'dsh-engram', version: '0.0.0' })
    reject(() => assertReleaseRoot(inside, nestedDev), /开发仓内部/)
    reject(() => assertReleaseRoot(path.join(anchor, 'deep'), nestedDev), /直接父目录|上级目录/)
  })

  check('身份守卫：有 .git 时必须等于该仓工作树根', () => {
    if (gitProbe.status !== 0) {
      skip('身份守卫：有 .git 时必须等于该仓工作树根', '当前环境没有可用的 git')
      return
    }
    const repo = makeRelease('dsh-engram')
    const init = runCaptured('git', ['-C', repo, 'init', '-q'])
    if (init.status !== 0) {
      skip('身份守卫：有 .git 时必须等于该仓工作树根', 'git init 失败：' + (init.stderr || '').trim())
      return
    }
    assert.doesNotThrow(() => assertReleaseRoot(repo, devRoot))

    const nested = path.join(repo, 'nested')
    fs.mkdirSync(nested)
    writeJson(path.join(nested, 'package.json'), { name: 'dsh-engram', version: '0.0.0' })
    reject(() => assertReleaseRoot(nested, devRoot), /工作树根/)

    const broken = makeRelease('dsh-engram')
    fs.writeFileSync(path.join(broken, '.git'), 'gitdir: nowhere')
    reject(() => assertReleaseRoot(broken, devRoot), /工作树根/)
  })

  check('单仓双线：仅放行 devRoot/.release 这一个嵌套工作树，其它内部路径仍拒绝', () => {
    if (gitProbe.status !== 0) {
      skip('单仓双线：仅放行 devRoot/.release 这一个嵌套工作树', '当前环境没有可用的 git')
      return
    }
    const tempDev = path.join(workRoot, 'single-repo-dev')
    fs.mkdirSync(tempDev, { recursive: true })
    const identity = ['-c', 'user.email=test@example.com', '-c', 'user.name=test']
    const init = runCaptured('git', ['-C', tempDev, 'init', '-q'])
    if (init.status !== 0) {
      skip('单仓双线：仅放行 devRoot/.release 这一个嵌套工作树', 'git init 失败：' + (init.stderr || '').trim())
      return
    }
    const commit = runCaptured('git', ['-C', tempDev, ...identity, 'commit', '--allow-empty', '-q', '-m', 'init'])
    assert.equal(commit.status, 0, '临时开发仓提交失败：' + (commit.stderr || '').trim())
    const add = runCaptured('git', ['-C', tempDev, 'worktree', 'add', '.release', '-b', 'release-line'])
    assert.equal(add.status, 0, '临时嵌套 worktree 创建失败：' + (add.stderr || '').trim())
    const nestedRelease = path.join(tempDev, '.release')
    writeJson(path.join(nestedRelease, 'package.json'), { name: 'dsh-engram', version: '0.0.0' })
    assert.doesNotThrow(() => assertReleaseRoot(nestedRelease, tempDev))
    const otherInside = path.join(tempDev, '_tmp', 'not-release')
    fs.mkdirSync(otherInside, { recursive: true })
    writeJson(path.join(otherInside, 'package.json'), { name: 'dsh-engram', version: '0.0.0' })
    reject(() => assertReleaseRoot(otherInside, tempDev), /开发仓内部/)
    const plain = path.join(tempDev, 'plain-root')
    fs.mkdirSync(plain, { recursive: true })
    writeJson(path.join(plain, 'package.json'), { name: 'dsh-engram', version: '0.0.0' })
    reject(() => assertReleaseRoot(plain, tempDev), /开发仓内部/)
  })

  check('身份守卫：链接/junction 根被拒绝', () => {
    const real = makeRelease('dsh-engram')
    fs.writeFileSync(path.join(real, 'SENTINEL.txt'), 'keep')
    const link = path.join(workRoot, 'link-root-' + Date.now())
    try {
      fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      skip('身份守卫：链接/junction 根被拒绝', '当前环境无法创建链接（' + error.code + '）')
      return
    }
    const before = snapshot(real)
    reject(() => assertReleaseRoot(link, devRoot), /符号链接/)
    assertSameSnapshot(before, snapshot(real), '链接根指向的真实目录')
  })

  check('dry-run 零改动：不写文件、不建清单、不覆盖 package.json', () => {
    const root = makeRelease('dsh-engram')
    seedUserFiles(root)
    const before = snapshot(root)
    const result = buildRelease({ devRoot: devRoot, releaseRoot: root, apply: false, stagingBase: stagingBase })
    assertSameSnapshot(before, snapshot(root), 'dry-run 目标仓')
    assert.equal(result.mode, 'dry-run')
    assert.ok(result.added.length > 0, 'dry-run 应列出待新增文件')
    assert.equal(result.deleted.length, 0)
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version, '0.0.0')
    assert.ok(!fs.existsSync(path.join(root, MANIFEST_NAME)))
    assert.equal(result.packaging.ok, true)
    assert.deepEqual(result.packaging.missing, [])
  })

  let bundleRoot = null
  check('apply：未知文件 / RELEASES.md / tgz / 自有 .gitignore 保留，产物与源片逐字节一致', () => {
    const root = makeRelease('dsh-engram')
    seedUserFiles(root)
    const before = snapshot(root)
    const result = buildRelease({ devRoot: devRoot, releaseRoot: root, apply: true, stagingBase: stagingBase })
    bundleRoot = root
    assert.equal(result.mode, 'apply')
    assert.equal(result.deleted.length, 0)
    assert.equal(result.written.length, result.counts.managed)
    assert.ok(result.manifestWritten)

    assert.equal(fs.readFileSync(path.join(root, 'SENTINEL.txt'), 'utf8'), 'do not touch this file')
    assert.equal(fs.readFileSync(path.join(root, 'RELEASES.md'), 'utf8'), 'KEEP: release notes stub')
    assert.equal(sha256(path.join(root, 'dsh-engram-0.1.0.tgz')), before['dsh-engram-0.1.0.tgz'].slice(5))
    assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), '# user owned ignore rules\n')
    assert.ok(fs.existsSync(path.join(root, 'user', 'empty')), '未知空目录应保留')
    assert.equal(fs.readFileSync(path.join(root, 'user', 'notes.md'), 'utf8'), 'user notes')
    assert.ok(result.preservedProtected.includes('RELEASES.md'))
    assert.ok(result.preservedProtected.includes('.gitignore'))
    assert.ok(result.preservedProtected.includes('dsh-engram-0.1.0.tgz'))
    assert.ok(result.preservedUnknown.includes('SENTINEL.txt'))
    assert.ok(result.preservedUnknown.includes('user/notes.md'))

    const devPkg = JSON.parse(fs.readFileSync(path.join(devRoot, 'package.json'), 'utf8'))
    const releasePkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    assert.equal(releasePkg.name, 'dsh-engram')
    assert.equal(releasePkg.version, devPkg.version)
    assert.deepEqual(releasePkg.dsh, devPkg.dsh)
    assert.deepEqual(releasePkg.exports, devPkg.exports)
    assert.deepEqual(releasePkg.files, devPkg.files)
    assert.equal(releasePkg.main, './index.js')
    assert.deepEqual(releasePkg.peerDependencies, devPkg.peerDependencies)

    const sources = collectSources(devRoot)
    const packaging = checkPackaging(sources.entries, releasePkg)
    assert.equal(packaging.ok, true, '发布仓 package.json#files 覆盖不了：' + packaging.missing.join(', '))
    for (const entry of sources.entries) {
      const built = path.join(root, ...entry.rel.split('/'))
      assert.ok(fs.existsSync(built), '缺少产物：' + entry.rel)
      if (Object.prototype.hasOwnProperty.call(entry, 'content')) {
        assert.deepEqual(fs.readFileSync(built), entry.content, '生成内容不一致：' + entry.rel)
      } else {
        assert.equal(sha256(built), sha256(entry.from), '与开发仓源片不一致：' + entry.rel)
      }
    }

    const manifest = JSON.parse(fs.readFileSync(path.join(root, MANIFEST_NAME), 'utf8'))
    assert.deepEqual(Object.keys(manifest.files).sort(), sources.entries.map((entry) => entry.rel).sort(), '清单未覆盖全部受管文件')
    assert.ok(manifest.files['client.js'], '清单缺 client.js hash')
    assert.ok(manifest.dirs.includes('kernel'))
    assert.ok(manifest.dirs.includes('ui/locale'))
  })

  check('只清理上一份清单拥有、本次不再生成的过期产物', () => {
    assert.ok(bundleRoot, '前置 apply 未成功')
    const root = bundleRoot
    const manifestPath = path.join(root, MANIFEST_NAME)
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    const staleRel = 'kernel/legacy-stale.js'
    fs.writeFileSync(path.join(root, 'kernel', 'legacy-stale.js'), 'stale build output')
    manifest.files[staleRel] = crypto.createHash('sha256').update('stale build output').digest('hex')
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
    fs.writeFileSync(path.join(root, 'kernel', 'user-added.js'), 'user file')
    const sentinel = fs.readFileSync(path.join(root, 'SENTINEL.txt'), 'utf8')

    const result = buildRelease({ devRoot: devRoot, releaseRoot: root, apply: true, stagingBase: stagingBase })
    assert.deepEqual(result.deleted, [staleRel])
    assert.ok(!fs.existsSync(path.join(root, staleRel)), '过期产物应被删除')
    assert.equal(fs.readFileSync(path.join(root, 'kernel', 'user-added.js'), 'utf8'), 'user file')
    assert.equal(fs.readFileSync(path.join(root, 'SENTINEL.txt'), 'utf8'), sentinel)
    assert.equal(result.counts.added, 0)
    assert.equal(result.counts.overwritten, 0)
    assert.equal(result.counts.unchanged, result.counts.managed)

    const manifestAfter = fs.readFileSync(manifestPath, 'utf8')
    const third = buildRelease({ devRoot: devRoot, releaseRoot: root, apply: true, stagingBase: stagingBase })
    assert.equal(third.deleted.length, 0)
    assert.equal(third.written.length, 0)
    assert.equal(fs.readFileSync(manifestPath, 'utf8'), manifestAfter, '连续两次 apply 的清单应一致')
  })

  check('损坏/越界清单 fail-closed：不删除目标仓以外的文件', () => {
    const root = makeRelease('dsh-engram')
    buildRelease({ devRoot: devRoot, releaseRoot: root, apply: true, stagingBase: stagingBase })
    const outside = path.join(workRoot, 'outside-victim.txt')
    fs.writeFileSync(outside, 'outside')
    const manifestPath = path.join(root, MANIFEST_NAME)
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    manifest.files['../outside-victim.txt'] = 'deadbeef'
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
    const result = buildRelease({ devRoot: devRoot, releaseRoot: root, apply: true, stagingBase: stagingBase })
    assert.ok(fs.existsSync(outside), '越界清单不得删除外部文件')
    assert.equal(fs.readFileSync(outside, 'utf8'), 'outside')
    assert.equal(result.deleted.length, 0)
    assert.ok(result.warnings.some((warning) => warning.includes('清单')), '应给出清单警告')
  })

  check('junction 不被跟进：过期文件不删外部、受管路径遇 junction 拒绝写入', () => {
    const external = fs.mkdtempSync(path.join(workRoot, 'external-'))
    fs.mkdirSync(path.join(external, 'nested'), { recursive: true })
    fs.writeFileSync(path.join(external, 'nested', 'victim.txt'), 'external victim')
    const root = makeRelease('dsh-engram')
    buildRelease({ devRoot: devRoot, releaseRoot: root, apply: true, stagingBase: stagingBase })
    const link = path.join(root, 'link-out')
    try {
      fs.symlinkSync(external, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      skip('junction 不被跟进：过期文件不删外部、受管路径遇 junction 拒绝写入', '当前环境无法创建 junction/dir symlink（' + error.code + '）')
      return
    }
    const manifestPath = path.join(root, MANIFEST_NAME)
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    manifest.files['link-out/nested/victim.txt'] = 'deadbeef'
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
    const result = buildRelease({ devRoot: devRoot, releaseRoot: root, apply: true, stagingBase: stagingBase })
    assert.equal(fs.readFileSync(path.join(external, 'nested', 'victim.txt'), 'utf8'), 'external victim')
    assert.ok(result.skippedDeletes.some((item) => item.rel === 'link-out/nested/victim.txt'), '应记录跳过删除')
    assert.ok(fs.existsSync(link), 'junction 本身应保留')

    const root2 = makeRelease('dsh-engram')
    const externalKernel = fs.mkdtempSync(path.join(workRoot, 'external-kernel-'))
    try {
      fs.symlinkSync(externalKernel, path.join(root2, 'kernel'), process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      skip('受管路径在 junction 后面时拒绝写入', '当前环境无法创建 junction/dir symlink（' + error.code + '）')
      return
    }
    const before = snapshot(root2)
    reject(() => buildRelease({ devRoot: devRoot, releaseRoot: root2, apply: true, stagingBase: stagingBase }), /符号链接|junction/)
    assertSameSnapshot(before, snapshot(root2), 'junction 写入被拒后的目标仓')
    assert.deepEqual(fs.readdirSync(externalKernel), [], '外部目录不应被写入')
  })

  check('CLI：未知参数/错误目标非零退出且零改动；合法 dry-run 零改动', () => {
    const badArg = runCaptured(process.execPath, [script, '--bogus'], { cwd: devRoot })
    assert.equal(badArg.status, 1)
    assert.ok((badArg.stderr || '').includes('未知参数'), 'stderr 应说明未知参数')

    const bad = makeRelease('not-dsh-engram')
    fs.writeFileSync(path.join(bad, 'SENTINEL.txt'), 'keep')
    const beforeBad = snapshot(bad)
    const badRun = runCaptured(process.execPath, [script, bad], { cwd: devRoot })
    assert.equal(badRun.status, 1)
    assert.ok((badRun.stderr || '').includes('dsh-engram'), 'stderr 应说明目标身份不匹配')
    assertSameSnapshot(beforeBad, snapshot(bad), 'CLI 错误目标')

    const good = makeRelease('dsh-engram')
    fs.writeFileSync(path.join(good, 'SENTINEL.txt'), 'keep')
    const beforeGood = snapshot(good)
    const dry = runCaptured(process.execPath, [script, good], { cwd: devRoot })
    assert.equal(dry.status, 0, dry.stderr)
    assert.ok((dry.stdout || '').includes('[dry-run]'), 'CLI 默认应是 dry-run')
    assert.ok((dry.stdout || '').includes('preserved unknown files'))
    assertSameSnapshot(beforeGood, snapshot(good), 'CLI dry-run')
  })
} finally {
  fs.rmSync(workRoot, { recursive: true, force: true })
}

console.log('\n' + passed + ' passed, ' + failed + ' failed, ' + skipped + ' skipped')
process.exitCode = failed > 0 ? 1 : 0
