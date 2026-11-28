#!/usr/bin/env node
/**
 * 画法等价性检查（替代截图 diff）：把两个构建的 canvas 调用序列逐条比。
 * 背景暗角是唯一被 P1 换掉的一层（fillRect 径向渐变 → 预渲染 drawImage），
 * 所以每帧从第一个 beginPath 起比对；暗角本身的参数另行人工核对。
 * 用法：node tools/framebench/opdiff.mjs [frames] [--same]
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runFrameBench } from './frame-bench.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const FRAMES = Math.max(1, Math.trunc(Number(process.argv[2]) || 2))
const devBuild = { name: 'dev-0.47', file: path.join(REPO, 'client.js') }
const relBuild = { name: 'rel-0.46.0', file: 'C:/Users/yh/.dsh/profiles/desktop/node_modules/dsh-engram/client.js' }
const BUILDS = process.argv.includes('--same') ? [devBuild, { name: 'dev-again', file: devBuild.file }] : [devBuild, relBuild]

const framesOf = (result, label) => {
  const { ops, marks } = result.record
  const frames = []
  for (let i = 0; i < marks.length; i += 1) {
    const end = i + 1 < marks.length ? marks[i + 1] : ops.length
    frames.push(ops.slice(marks[i], end))
  }
  if (frames.length < FRAMES) throw new Error(label + ' 只录到 ' + frames.length + ' 帧')
  return frames.slice(0, FRAMES)
}
// 渐变对象的「创建/上色」行要丢掉：dev 命中缓存时不重新建（这正是 P1 要的），
// 但 fillStyle=grad[...] 里带着同一条颜色表，能证明画出来的颜色一样。
const NOISE = /^(radial|linear|stop |pattern|measureText)/
// 颜色串里的 alpha 会带出 double 的最后一位（1e-15 级），对像素无影响；
// 统一把文本里的浮点压到 4 位再比。
const squash = (line) => line.replace(/-?\d+\.\d+(e-?\d+)?/g, (match) => {
  const value = Number(match)
  return Number.isFinite(value) ? String(Math.round(value * 1e3) / 1e3) : match
})
const body = (frame) => {
  const index = frame.findIndex((line) => line.startsWith('beginPath('))
  const rest = index < 0 ? frame.slice() : frame.slice(index)
  return rest.filter((line) => !NOISE.test(line)).map(squash)
}

const got = {}
for (const build of BUILDS) {
  got[build.name] = framesOf(await runFrameBench({ clientPath: build.file, instrument: true, record: true, frames: FRAMES, warmup: 60 }), build.name)
}

const [devFrames, relFrames] = [got[BUILDS[0].name], got[BUILDS[1].name]]
const report = []
let identical = 0
for (let i = 0; i < FRAMES; i += 1) {
  const a = body(devFrames[i])
  const b = body(relFrames[i])
  let firstDiff = -1
  const max = Math.max(a.length, b.length)
  for (let k = 0; k < max; k += 1) if (a[k] !== b[k]) { firstDiff = k; break }
  if (firstDiff === -1) identical += 1
  report.push({
    frame: i,
    devOps: a.length,
    relOps: b.length,
    identical: firstDiff === -1,
    firstDiff: firstDiff === -1 ? null : { at: firstDiff, dev: a[firstDiff], rel: b[firstDiff] },
    prefix: { dev: devFrames[i].slice(0, Math.max(0, devFrames[i].length - a.length)), rel: relFrames[i].slice(0, Math.max(0, relFrames[i].length - b.length)) },
  })
}
console.log(JSON.stringify({ frames: FRAMES, identical, report }, null, 2))
