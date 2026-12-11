import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_BOUNDARY_THRESHOLD,
  contentBigrams,
  detectBoundary,
  heuristicBoundary,
  overlapCoefficient,
} from '../consolidate/boundary.js'

const previousMath = '我们在讨论数学题，主要涉及函数、方程和图像。'

const explicitBoundaries = [
  '换个话题，今天晚餐吃什么',
  '另外，周末的天气怎么样',
  '接下来，我们聊聊机器人比赛',
  '对了，你记得带充电器吗',
  '回到刚才说的旅行计划',
  '顺便问一下，机票订好了吗',
  '再问一个，图书馆几点关门',
  '最后，说一下明天的安排',
  '我们聊聊你最近看的电影',
  '换个话题，家里的猫还好吗',
  '另外，那本书你读完了吗',
  '接下来是英语作业，单词背了吗',
  '对了，明天记得带雨伞',
  '回到正题，预算还差多少',
  '顺便说一下，快递到了',
  '再问一句，你几点回家',
  '总结一下，今天先到这',
  '我们聊聊下周的比赛',
  '另外，晚饭要不要加个菜',
  '接下来，检查一下机器人电池',
]

const implicitBoundaries = [
  '今天的晚餐是番茄炒蛋。',
  '周末可能下雨，记得带伞。',
  '机器人比赛改到下周了。',
  '图书馆今天闭馆。',
  '电影票已经买好了。',
]

const clearContinuations = [
  '这道数学题的函数部分还可以用方程来解，先画图像。',
  '数学题里的函数和方程需要先画图像，再求交点。',
  '我们继续看这道数学题，函数、方程和图像都要用上。',
  '这道题的方程和函数图像可以帮助理解。',
  '数学题的函数图像和方程解法是下一步重点。',
  '接着刚才的数学题，函数和方程的步骤要写清楚。',
  '这道数学题还需要用函数图像验证方程的解。',
  '函数和方程是这道数学题的核心，图像也要画。',
  '我们再看数学题里的函数和方程，先列式再画图。',
  '数学题的方程解完以后，用函数图像检查一遍。',
  '这道数学题的函数部分和方程部分都要复习。',
  '继续讨论数学题：函数、方程、图像三者关系。',
  '数学题的函数图像画好后，方程的解就清楚了。',
  '这道题的函数和方程都不难，图像是关键。',
  '我们回到数学题，函数和方程的步骤再讲一遍。',
  '数学题里的函数和方程需要配套的图像。',
  '这道数学题先用方程，再用函数图像验证。',
  '函数图像和方程解法是这道数学题的重点。',
  '接着讲数学题，函数和方程都要写完整。',
  '数学题的函数与方程部分，图像不能少。',
]

const cueContinuations = [
  '另外，这个函数的方程还要注意定义域。',
  '接下来，这道数学题的函数图像也要画出来。',
  '对了，这道题的方程解完还要用函数验证。',
  '再问一句，这个函数的方程是不是还有别的解。',
  '顺便说一下，数学题里的函数和方程要对应。',
]

const cases = [
  ...explicitBoundaries.map((currentText) => ({ previousText: previousMath, currentText, expected: true, tag: 'explicit' })),
  ...implicitBoundaries.map((currentText) => ({ previousText: previousMath, currentText, expected: true, tag: 'implicit' })),
  ...clearContinuations.map((currentText) => ({ previousText: previousMath, currentText, expected: false, tag: 'continuation' })),
  ...cueContinuations.map((currentText) => ({ previousText: previousMath, currentText, expected: false, tag: 'cue-continuation' })),
]

test('50 段合成夹具的边界判断准确率 >= 80%', async () => {
  assert.equal(cases.length, 50)
  let correct = 0
  const misses = []
  for (const item of cases) {
    const result = await detectBoundary({
      previousText: item.previousText,
      currentText: item.currentText,
      threshold: DEFAULT_BOUNDARY_THRESHOLD,
    })
    const predicted = result.boundary
    if (predicted === item.expected) correct += 1
    else misses.push({ tag: item.tag, expected: item.expected, score: result.score, reasons: result.reasons, text: item.currentText })
  }
  const accuracy = correct / cases.length
  console.log('boundary synthetic accuracy=' + accuracy.toFixed(3) + ' (' + correct + '/' + cases.length + ') misses=' + JSON.stringify(misses))
  assert.ok(accuracy >= 0.8, 'accuracy should be at least 80%, got ' + accuracy)
})

test('句首提示、重叠系数与起始段', () => {
  const start = heuristicBoundary({ previousText: '', currentText: '第一句' })
  assert.equal(start.score, 1)
  assert.deepEqual(start.reasons, ['start'])
  const empty = heuristicBoundary({ previousText: '上一句', currentText: '   ' })
  assert.equal(empty.score, 0)
  const cue = heuristicBoundary({ previousText: previousMath, currentText: '另外，周末去爬山吗' })
  assert.ok(cue.reasons.includes('cue'))
  assert.ok(cue.score >= DEFAULT_BOUNDARY_THRESHOLD)
  const same = heuristicBoundary({ previousText: '函数和方程是数学题的核心', currentText: '函数和方程是数学题的重点' })
  assert.ok(same.score < DEFAULT_BOUNDARY_THRESHOLD)
  assert.ok(overlapCoefficient(contentBigrams('abc def'), contentBigrams('abc def')) > 0.9)
})

test('LLM 打分可用时覆盖启发式，异常时降级', async () => {
  const upgraded = await detectBoundary({
    previousText: '我们在讨论数学题',
    currentText: '这道题继续讲函数',
    llmScore: async () => ({ score: 0.92 }),
  })
  assert.equal(upgraded.source, 'llm')
  assert.equal(upgraded.degraded, false)
  assert.equal(upgraded.boundary, true)

  const degraded = await detectBoundary({
    previousText: '我们在讨论数学题',
    currentText: '这道题继续讲函数',
    llmScore: async () => { throw new Error('model offline') },
  })
  assert.equal(degraded.source, 'heuristic')
  assert.equal(degraded.degraded, true)
  assert.match(degraded.error, /model offline/)
  assert.equal(degraded.boundary, false)
})
