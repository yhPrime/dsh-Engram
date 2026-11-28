#!/usr/bin/env node
/**
 * 逐像素 diff：用真 Skia 画布（@napi-rs/canvas）分别渲染 dev 与基线两份 client.js，
 * 比较主画布像素，输出差异统计并落 PNG。
 *
 * 这是「零观感」的像素级证据（opdiff 只能证明调用序列一致，这个证明输出一致），
 * 也是 P2 精灵化这类「换绘制路径」改动的自动门槛：改完先跑它，差异超出预期就不合。
 *
 * 用法：
 *   node tools/framebench/pixel-diff.mjs [--frames 3] [--dev ../../client.js]
 *        [--rel <基线 client.js>] [--out _tmp/pixdiff] [--warmup 60]
 *
 * 依赖 @napi-rs/canvas 只在本地 _tmp/canvas-harness 安装（不进仓库依赖）；
 * 找不到时可用 ENG_CANVAS_MODULE 指向其目录。基线可用 --rel 或 ENGRAM_BASELINE 覆盖，
 * 默认取已装 desktop profile 的 0.46.0 client.js。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runFrameBench } from './frame-bench.mjs'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const arg = (name, fallback) => {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}
const DEV = path.resolve(ROOT, arg('dev', 'client.js'))
const REL = path.resolve(arg('rel', process.env.ENGRAM_BASELINE || 'C:/Users/yh/.dsh/profiles/desktop/node_modules/dsh-engram/client.js'))
const FRAMES = Number(arg('frames', '3'))
const WARMUP = Number(arg('warmup', '60'))
const OUT = path.resolve(ROOT, arg('out', '_tmp/pixdiff'))

const loadCanvasModule = () => {
  const require = createRequire(fileURLToPath(import.meta.url))
  const candidates = []
  if (process.env.ENG_CANVAS_MODULE) candidates.push(process.env.ENG_CANVAS_MODULE)
  candidates.push(path.join(ROOT, '_tmp', 'canvas-harness', 'node_modules', '@napi-rs', 'canvas'))
  candidates.push('@napi-rs/canvas')
  for (const candidate of candidates) {
    try {
      const module = require(candidate)
      if (module && typeof module.createCanvas === 'function') return module
    } catch {}
  }
  throw new Error('找不到 @napi-rs/canvas：先 cd _tmp/canvas-harness && npm i @napi-rs/canvas，或用 ENG_CANVAS_MODULE 指定目录')
}

const diffPixels = (a, b) => {
  if (a.width !== b.width || a.height !== b.height) {
    return { sizeMismatch: true, dev: [a.width, a.height], rel: [b.width, b.height] }
  }
  const width = a.width
  const height = a.height
  const count = width * height
  const da = a.data
  const db = b.data
  let changed = 0
  let maxDelta = 0
  let sumDelta = 0
  let minX = Infinity
  let minY = Infinity
  let maxX = -1
  let maxY = -1
  for (let index = 0, p = 0; index < count; index += 1, p += 4) {
    const delta = Math.max(
      Math.abs(da[p] - db[p]),
      Math.abs(da[p + 1] - db[p + 1]),
      Math.abs(da[p + 2] - db[p + 2]),
      Math.abs(da[p + 3] - db[p + 3]),
    )
    if (delta === 0) continue
    changed += 1
    sumDelta += delta
    if (delta > maxDelta) maxDelta = delta
    const x = index % width
    const y = (index / width) | 0
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return {
    sizeMismatch: false,
    size: [width, height],
    pixels: count,
    changed,
    changedPercent: Math.round((changed / count) * 10000) / 100,
    maxDelta,
    meanDeltaOnChanged: changed ? Math.round((sumDelta / changed) * 100) / 100 : 0,
    bbox: changed ? [minX, minY, maxX, maxY] : null,
  }
}

/** 差异热图：黑底，差异像素标品红（方便人眼定位是哪一类图元变了）+ 32px 网格统计。 */
const writeDiffImage = (canvasModule, a, b, outPath) => {
  const width = a.width
  const height = a.height
  const canvas = canvasModule.createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  const image = ctx.createImageData(width, height)
  const data = image.data
  const blocks = new Map()
  let maxDelta = 0
  for (let index = 0, p = 0; index < width * height; index += 1, p += 4) {
    const delta = Math.max(
      Math.abs(a.data[p] - b.data[p]),
      Math.abs(a.data[p + 1] - b.data[p + 1]),
      Math.abs(a.data[p + 2] - b.data[p + 2]),
      Math.abs(a.data[p + 3] - b.data[p + 3]),
    )
    if (delta > 0) {
      if (delta > maxDelta) maxDelta = delta
      data[p] = 255; data[p + 1] = 0; data[p + 2] = 255; data[p + 3] = 255
      const key = (((index / width) | 0) >> 5) + ':' + ((index % width) >> 5)
      blocks.set(key, (blocks.get(key) || 0) + 1)
    } else {
      data[p] = 0; data[p + 1] = 0; data[p + 2] = 0; data[p + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  fs.writeFileSync(outPath, canvas.toBuffer('image/png'))
  const top = [...blocks.entries()]
    .sort((l, r) => r[1] - l[1])
    .slice(0, 12)
    .map(([key, count]) => {
      const [by, bx] = key.split(':').map(Number)
      return { block: [bx * 32, by * 32], changed: count }
    })
  return { path: outPath, maxDelta, topBlocks: top }
}

const render = async (clientPath, name, canvasModule, outDir) => {
  const result = await runFrameBench({
    clientPath,
    frames: FRAMES,
    warmup: WARMUP,
    instrument: false,
    realCanvas: canvasModule,
    pinClock: true,
  })
  const main = result.canvases && result.canvases[0]
  if (!main) throw new Error(name + ': 没有拿到真画布（client 可能没挂载）')
  const pixels = main.pixels()
  const png = main.toPNG()
  fs.mkdirSync(outDir, { recursive: true })
  const pngPath = path.join(outDir, name + '.png')
  fs.writeFileSync(pngPath, png)
  return { client: clientPath, bytes: result.bytes, renders: result.renders, frameMs: result.frameMs, appP50: result.appP50, nodes: result.nodes, edges: result.edges, width: main.width, height: main.height, png: pngPath, pixels }
}

const canvasModule = loadCanvasModule()
console.log('dev:', DEV)
console.log('rel:', REL)
const dev = await render(DEV, 'dev', canvasModule, OUT)
const rel = await render(REL, 'rel', canvasModule, OUT)
const diff = diffPixels(dev.pixels, rel.pixels)
const diffImage = diff.sizeMismatch
  ? null
  : writeDiffImage(canvasModule, dev.pixels, rel.pixels, path.join(OUT, 'diff.png'))
const summary = {
  frames: FRAMES,
  warmup: WARMUP,
  canvas: [dev.width, dev.height],
  dev: { bytes: dev.bytes, frameMs: dev.frameMs, appP50: dev.appP50, nodes: dev.nodes, edges: dev.edges, png: dev.png },
  rel: { bytes: rel.bytes, frameMs: rel.frameMs, appP50: rel.appP50, nodes: rel.nodes, edges: rel.edges, png: rel.png },
  diff,
  diffImage,
  verdict: diff.sizeMismatch ? 'SIZE-MISMATCH' : diff.changed === 0 ? 'PIXEL-IDENTICAL' : 'PIXEL-DIFF',
}
console.log(JSON.stringify(summary, null, 2))
