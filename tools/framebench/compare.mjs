#!/usr/bin/env node
/**
 * 两个构建的离线 A/B：交替跑（dev, baseline, dev, baseline...）抵消机器负载漂移，每轮算一次成对差值。
 * 用法：node tools/framebench/compare.mjs [rounds] [--frames 300] [--warmup 300]
 *       [--baseline <旧版 client.js>]（默认取 desktop profile 里已安装的 dsh-engram）
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { runFrameBench } from './frame-bench.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const ROUNDS = Math.max(1, Math.trunc(Number(process.argv[2]) || 6))
const argOf = (name, fallback) => {
  const i = process.argv.indexOf(name)
  const n = i >= 0 ? Number(process.argv[i + 1]) : NaN
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback
}
const FRAMES = argOf('--frames', 300)
const WARMP = argOf('--warmup', 300)

const baselineArg = (() => {
  const i = process.argv.indexOf('--baseline')
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]
  return process.env.ENGRAM_BASELINE || 'C:/Users/yh/.dsh/profiles/desktop/node_modules/dsh-engram/client.js'
})()
if (!fs.existsSync(baselineArg)) {
  console.error('找不到对照构建：' + baselineArg + '（用 --baseline <client.js> 或 ENGRAM_BASELINE 指定已安装的旧版 client.js）')
  process.exit(2)
}
const BUILDS = [
  { name: 'dev-' + (process.env.ENGRAM_DEV_LABEL || 'current'), file: path.join(REPO, 'client.js') },
  { name: 'baseline', file: baselineArg },
]

const median = (list) => {
  const sorted = list.slice().sort((a, b) => a - b)
  if (sorted.length === 0) return null
  return sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
}
const r2 = (value) => (value === null || value === undefined ? null : Math.round(value * 100) / 100)
const pct = (a, b) => (b === null || b === 0 || a === null ? null : Math.round(((a - b) / b) * 1000) / 10)

const perRound = []
const load = []
for (let round = 0; round < ROUNDS; round += 1) {
  load.push(Math.round(os.loadavg()[0] * 100) / 100)
  const order = round % 2 === 0 ? [0, 1] : [1, 0]
  const got = {}
  for (const index of order) {
    const build = BUILDS[index]
    const t0 = performance.now()
    const res = await runFrameBench({ clientPath: build.file, instrument: false, frames: FRAMES, warmup: WARMP })
    got[build.name] = {
      frame: res.frameMs.trimmed,
      p90: res.frameMs.p90,
      appP50: res.appP50,
      appP95: res.appP95,
      nodes: res.phases.nodes,
      edges: res.phases.edges,
      project: res.phases.project,
      wall: Math.round(performance.now() - t0),
    }
  }
  perRound.push({ round, dev: got[BUILDS[0].name], rel: got[BUILDS[1].name] })
}

const pick = (key, side) => perRound.map((row) => row[side][key])
const result = {
  config: { rounds: ROUNDS, frames: FRAMES, warmup: WARMP, loadavg1: load },
  dev: Object.fromEntries(['frame', 'p90', 'appP50', 'appP95', 'nodes', 'edges', 'project'].map((key) => [key, r2(median(pick(key, 'dev')))])),
  rel: Object.fromEntries(['frame', 'p90', 'appP50', 'appP95', 'nodes', 'edges', 'project'].map((key) => [key, r2(median(pick(key, 'rel')))])),
  rounds: perRound.map((row) => ({
    round: row.round,
    devFrame: r2(row.dev.frame),
    relFrame: r2(row.rel.frame),
    devNodes: r2(row.dev.nodes),
    relNodes: r2(row.rel.nodes),
  })),
}
result.deltaPercent = {
  frame: pct(result.dev.frame, result.rel.frame),
  appP50: pct(result.dev.appP50, result.rel.appP50),
  appP95: pct(result.dev.appP95, result.rel.appP95),
  nodes: pct(result.dev.nodes, result.rel.nodes),
  edges: pct(result.dev.edges, result.rel.edges),
  project: pct(result.dev.project, result.rel.project),
}
const pairedFrame = perRound.map((row) => pct(row.dev.frame, row.rel.frame))
const pairedNodes = perRound.map((row) => pct(row.dev.nodes, row.rel.nodes))
result.pairedMedian = { frame: r2(median(pairedFrame)), nodes: r2(median(pairedNodes)) }
console.log(JSON.stringify(result, null, 2))
