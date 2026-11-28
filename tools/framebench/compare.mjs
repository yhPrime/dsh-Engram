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
      cpu: res.cpuPerFrame,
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
  dev: Object.fromEntries(['frame', 'p90', 'cpu', 'appP50', 'appP95', 'nodes', 'edges', 'project'].map((key) => [key, r2(median(pick(key, 'dev')))])),
  rel: Object.fromEntries(['frame', 'p90', 'cpu', 'appP50', 'appP95', 'nodes', 'edges', 'project'].map((key) => [key, r2(median(pick(key, 'rel')))])),
  rounds: perRound.map((row) => ({
    round: row.round,
    devFrame: r2(row.dev.frame),
    relFrame: r2(row.rel.frame),
    devNodes: r2(row.dev.nodes),
    relNodes: r2(row.rel.nodes),
    devCpu: r2(row.dev.cpu),
    relCpu: r2(row.rel.cpu),
  })),
}
result.deltaPercent = {
  frame: pct(result.dev.frame, result.rel.frame),
  cpu: pct(result.dev.cpu, result.rel.cpu),
  appP50: pct(result.dev.appP50, result.rel.appP50),
  appP95: pct(result.dev.appP95, result.rel.appP95),
  nodes: pct(result.dev.nodes, result.rel.nodes),
  edges: pct(result.dev.edges, result.rel.edges),
  project: pct(result.dev.project, result.rel.project),
}
const KEYS = ['frame', 'p90', 'cpu', 'appP50', 'appP95', 'nodes', 'edges', 'project']
const paired = Object.fromEntries(KEYS.map((key) => [key, perRound.map((row) => pct(row.dev[key], row.rel[key]))]))

// 成对差值的百分位 bootstrap 95% 置信区间：只回答「交替 A/B 下 dev 是否稳定更快」，
// 不做跨机器外推（假 canvas 无光栅化，绝对毫秒不可比）。
const mulberry32 = (seed) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const bootstrapCI = (list, seed = 20261128, iters = 4000) => {
  const clean = list.filter((value) => value !== null && Number.isFinite(value))
  if (clean.length < 3) return null
  const rand = mulberry32(seed)
  const medians = []
  for (let i = 0; i < iters; i += 1) {
    const sample = []
    for (let j = 0; j < clean.length; j += 1) sample.push(clean[Math.floor(rand() * clean.length)])
    medians.push(median(sample))
  }
  medians.sort((a, b) => a - b)
  const at = (q) => medians[Math.min(medians.length - 1, Math.max(0, Math.round(q * (medians.length - 1))))]
  return [r2(at(0.025)), r2(at(0.975))]
}
result.paired = Object.fromEntries(KEYS.map((key) => {
  const list = paired[key]
  const clean = list.filter((value) => value !== null && Number.isFinite(value))
  return [key, {
    median: r2(median(clean)),
    ci95: bootstrapCI(clean),
    devFasterRounds: clean.filter((value) => value < 0).length,
    rounds: clean.length,
  }]
}))
result.pairedMedian = { frame: r2(median(paired.frame)), nodes: r2(median(paired.nodes)) }
console.log(JSON.stringify(result, null, 2))
