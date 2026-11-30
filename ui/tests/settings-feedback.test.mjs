/**
 * 设置页点击反馈契约（0.48.1）：动作按钮必须给可见反馈——
 * 按钮文案（…中）、导航下方状态行、右下角 toast；不许再出现「点了没反应」。
 * Run: node ui/tests/settings-feedback.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')

let passed = 0
let failed = 0
const check = (name, fn) => {
  try {
    fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log('       ' + (error && error.stack ? error.stack : error))
  }
}

const settings = read('client/75-settings.js')
const helpers = read('client/20-helpers.js')
const api = read('ui/api-settings.js')
const gitSync = read('kernel/git-sync.js')
const built = read('client.js')

check('每个动作都走 begin/endBusy，不再有裸 setBusy(true)', () => {
  assert.ok(settings.includes('const begin = (label) =>'), '缺少 begin')
  assert.ok(settings.includes('const endBusy = () =>'), '缺少 endBusy')
  const naked = settings.split('\n').filter((line) => line.includes('setBusy(true)') && !line.includes('const begin'))
  assert.equal(naked.length, 0, '还有动作没走 begin：' + naked.join(' | '))
  const begins = (settings.match(/begin\(/gu) || []).length
  const ends = (settings.match(/endBusy\(\)/gu) || []).length
  assert.ok(begins >= 10, 'begin 只用了 ' + begins + ' 处')
  assert.ok(ends >= begins - 1, 'endBusy 少于 begin（有分支会永远卡在忙碌）')
})

check('结果横幅在导航正下方，带 role=status', () => {
  const globalIdx = settings.indexOf("notice !== '' ? h(Banner, { role: 'status' }, notice) : null")
  const scrollIdx = settings.indexOf("h('div', { className: 'eng-scroll eng-stack' },")
  assert.ok(globalIdx !== -1, '全局状态行缺失')
  assert.ok(scrollIdx !== -1, '滚动区缺失')
  assert.ok(globalIdx < scrollIdx, '全局状态行必须在滚动区之前')
  assert.ok(settings.includes("busyLabel !== '' ? h(Banner, { role: 'status' }, busyLabel) : null"), '缺「进行中」状态行')
  assert.ok(settings.includes("syncNotice ? h(Banner, { role: 'status' }, syncNotice) : null"), '同步结果不在按钮下方')
  assert.ok(settings.includes("ghNotice ? h(Banner, { role: 'status' }, ghNotice) : null"), '账号结果不在按钮下方')
  assert.equal(settings.includes("notice ? h(Banner, null, notice) : null"), false, '旧的页脚通知还在')
})

check('每个动作按钮都有「…中」文案', () => {
  for (const busy of ['同步中…', '拉取中…', '检查中…', '断开中…', '连接中…', '保存中…']) {
    assert.ok(settings.includes("'" + busy + "'"), '缺「' + busy + '」文案')
  }
  assert.ok((settings.match(/'aria-busy'/gu) || []).length >= 4, '同步四键缺 aria-busy')
})

check('提示变化会同步弹 toast（右下角），不用滚到页脚', () => {
  assert.ok(settings.includes('toast(message, pattern.test(message)'), '状态变化没弹 toast')
  assert.ok(read('client/90-console.js').includes("'eng-toast'"), 'toast 宿主没监听')
})

check('检查远端：真 fetch，并把联网结果写进状态文案', () => {
  assert.ok(api.includes('gitStatus(dataDir, config, { fetch: true })'), '路由没要求 fetch')
  assert.ok(gitSync.includes('options.fetch === true'), 'gitStatus 没实现 fetch')
  assert.ok(gitSync.includes("'fetch', '--prune', 'origin', branch"), '没有真的 git fetch')
  assert.ok(settings.includes('result.fetched'), '客户端没用 fetched')
  assert.ok(settings.includes('result.fetchError'), '客户端没用 fetchError')
})

check('请求有超时，不再无限转圈', () => {
  assert.ok(helpers.includes('AbortController'), '缺 AbortController')
  assert.ok(helpers.includes('请求超时'), '缺超时提示')
  assert.ok(helpers.includes('timeoutMs'), '缺 timeoutMs')
})

check('构建产物与源码同步（client.js 里也有反馈层）', () => {
  for (const marker of ['const begin = (label) =>', "notice !== '' ? h(Banner, { role: 'status' }, notice) : null", '请求超时']) {
    assert.ok(built.includes(marker), 'client.js 缺：' + marker)
  }
})

console.log('\n' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exit(1)
