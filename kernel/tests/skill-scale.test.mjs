#!/usr/bin/env node
// M5 acceptance test - skill scale (10 -> 1000 skills).
//
// Invariants under test:
//   I1  at most one skill card is injected per round, and every card is <= 240 chars
//   I2  the slim hint never contains skill information (no slug, no "技能")
//   I3  SKILL.md bodies never appear in a graph-recall payload
//   I5  the slim hint's character count does not change when the library grows 10 -> 1000
//   Recall hits: a graph-recalled card slug must be inside the legacy matchSkill top-5
//                baseline for the same query.
//
// Skills are a procedural payload on theme nodes and are recalled through the graph;
// the hint is expected to be completely independent of the skill library.
//
// Fixtures live in os.tmpdir() mkdtemp directories and are removed at exit.
// Run from the repository root:  node kernel/tests/skill-scale.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readStore, writeStore, renderHint } from '../store.js'
import { listSkills } from '../skill-registry.js'
import { matchSkill } from '../skills.js'
import { graphRecallSync } from '../retrieval-graph/graph-recall.js'
import { openGraphStore } from '../graph/graph-store.js'

const RUNS = 5
const CARD_MAX_CHARS = 240
const CARD_THEME_SCORE = 0.28
const HINT_MAX_CHARS = 1400
const SLIM_BUDGET = 160
const FILLER = '批量整理杂项资料与核对条目编号。'

const TOPICS = [
  { slug: 'topic-01', phrase: '课件插页' },
  { slug: 'topic-02', phrase: '镜像舞蹈' },
  { slug: 'topic-03', phrase: '字幕压制' },
  { slug: 'topic-04', phrase: '端口扫描' },
  { slug: 'topic-05', phrase: '字体嵌入' },
  { slug: 'topic-06', phrase: '数据回填' },
  { slug: 'topic-07', phrase: '权限审计' },
  { slug: 'topic-08', phrase: '版本回滚' },
  { slug: 'topic-09', phrase: '日志归档' },
  { slug: 'topic-10', phrase: '证书轮换' },
]

let passed = 0
let failed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (error) {
    const message = error && error.message ? error.message : String(error)
    failed += 1
    failures.push({ name: name, message: message })
    console.log('  FAIL ' + name + ' :: ' + message)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function writeSkill(dataDir, slug, name, description, triggers) {
  const skillDir = path.join(dataDir, 'skills', slug)
  fs.mkdirSync(skillDir, { recursive: true })
  const marker = 'BODY_MARKER_' + slug
  const body = marker + '\n\n' +
    ('这是 ' + slug + ' 的 SKILL.md 正文，只在显式展开时才应出现。\n'.repeat(12)) +
    '\n## 步骤\n\n1. 展开后才应看到这一步。\n'
  const frontmatter = '---\nname: ' + name + '\ndescription: ' + description + '\n---\n\n'
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), frontmatter + body, 'utf8')
  const meta = {
    typeName: '测试',
    triggers: triggers,
    context: triggers,
    confidence: { uses: 3, helped: 3, hurt: 0 },
    derivedFrom: ['ex_1'],
  }
  fs.writeFileSync(path.join(skillDir, 'skill.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8')
}

function publishTheme(graph, slug, title, oneLiner, trigger, conf) {
  graph.putNode({
    nodeId: 'theme_' + slug,
    granularity: 'theme',
    kind: 'type',
    title: title,
    cSum: title,
    attributes: {
      procedural: [{
        slug: slug,
        oneLiner: oneLiner,
        trigger: trigger,
        env: { models: [], tools: [], environment: '' },
        conf: conf,
        variantOf: null,
        evidence: { experienceIds: ['ex_1'], eventIds: [] },
      }],
    },
    idempotencyKey: 'theme:' + slug,
    actor: 'm5-skill-scale-test',
  })
}

function buildFixture(skillCount) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m5-skill-scale-' + skillCount + '-'))
  const graph = openGraphStore({ root: path.join(dataDir, 'gam') })
  try {
    for (const topic of TOPICS) {
      const phrase = topic.phrase
      writeSkill(dataDir, topic.slug, phrase, '给' + phrase + '场景用的流程，先做' + phrase + '。', [phrase])
      publishTheme(graph, topic.slug, phrase, phrase + '的操作流程。', phrase, 0.6)
      if (skillCount > TOPICS.length) {
        // Two near-miss siblings per topic. They enter the legacy top-5 baseline but rank
        // below the dedicated skill, so the baseline check is non-trivial at 1000 skills.
        const nearA = topic.slug + '-near-a'
        const nearB = topic.slug + '-near-b'
        writeSkill(dataDir, nearA, phrase.slice(0, 3) + '指南', phrase.slice(0, 3) + '的整理流程。', [phrase.slice(0, 3)])
        publishTheme(graph, nearA, phrase.slice(0, 3) + '指南', phrase.slice(0, 3) + '的操作流程。', phrase.slice(0, 3), 0.5)
        writeSkill(dataDir, nearB, phrase.slice(0, 2) + '模板', phrase.slice(0, 2) + '的整理流程。', [phrase.slice(0, 2)])
        publishTheme(graph, nearB, phrase.slice(0, 2) + '模板', phrase.slice(0, 2) + '的操作流程。', phrase.slice(0, 2), 0.5)
      }
    }
    for (let i = TOPICS.length * 3; i < skillCount; i += 1) {
      const slug = 'distractor-' + String(i).padStart(4, '0')
      writeSkill(dataDir, slug, '通用条目' + i, FILLER, ['条目整理'])
      publishTheme(graph, slug, '批量整理杂项' + i, '通用条目整理流程。', '条目整理', 0.5)
    }
  } finally {
    graph.close()
  }
  const store = readStore(dataDir)
  store.experiences.push({
    id: 'ex_1',
    intent: '测试',
    action: '测试',
    outcome: 'success',
    G: 0.5,
    GOutcome: 0.5,
    ts: '2026-11-01T00:00:00.000Z',
    verdict: 'decided',
    hits: 1,
  })
  writeStore(dataDir, store)
  return dataDir
}

// Legacy baseline: matchSkill exposes only the single best skill, so the top-5 is
// reconstructed by repeatedly removing the winner (same query, same skill list).
function legacyTop5(skills, query, k) {
  const size = typeof k === 'number' ? k : 5
  let pool = skills.slice()
  const picked = []
  for (let i = 0; i < size; i += 1) {
    const hit = matchSkill(pool, query)
    if (!hit || !hit.skill) break
    const slug = hit.skill.slug || hit.skill.id
    if (!slug || picked.includes(slug)) break
    picked.push(slug)
    pool = pool.filter((candidate) => (candidate.slug || candidate.id) !== slug)
  }
  return picked
}

function measure(dataDir) {
  const skills = listSkills(dataDir)
  const slugs = skills.map((skill) => skill.slug || skill.id)
  const hintRuns = []
  for (let run = 0; run < RUNS; run += 1) {
    hintRuns.push(renderHint({ dataDir: dataDir, hintMode: 'slim', hintSkills: true }, HINT_MAX_CHARS))
  }
  const baselines = []
  const samples = []
  for (const topic of TOPICS) {
    const query = topic.phrase + '怎么做'
    baselines.push({ query: query, slugs: legacyTop5(skills, query, 5) })
    for (let run = 0; run < RUNS; run += 1) {
      let payload = null
      let error = null
      try {
        payload = graphRecallSync({
          dataDir: dataDir,
          intent: query,
          limit: 3,
          memoryLimit: 3,
          skillCard: {
            chars: CARD_MAX_CHARS,
            max: 1,
            themeScore: CARD_THEME_SCORE,
            currentEnv: {},
          },
        })
      } catch (caught) {
        error = caught
      }
      samples.push({
        query: query,
        run: run,
        error: error,
        cards: payload && payload.skillCard ? [].concat(payload.skillCard) : [],
        payloadText: payload ? JSON.stringify(payload) : '',
      })
    }
  }
  return { dataDir: dataDir, skills: skills, slugs: slugs, hintRuns: hintRuns, baselines: baselines, samples: samples }
}

function percentile(values, p) {
  const sorted = values.slice().sort((a, b) => a - b)
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

function cardChars(card) {
  if (typeof card.chars === 'number') return card.chars
  return typeof card.text === 'string' ? card.text.length : 0
}

function summarize(tier) {
  const hintChars = tier.hintRuns.map((text) => text.length)
  const perRound = tier.samples.map((sample) => sample.cards.reduce((sum, card) => sum + cardChars(card), 0))
  const allCards = []
  for (const sample of tier.samples) for (const card of sample.cards) allCards.push(card)
  const matchedQueries = tier.baselines.filter((baseline) => {
    const cards = []
    for (const sample of tier.samples) {
      if (sample.query !== baseline.query) continue
      for (const card of sample.cards) cards.push(card)
    }
    if (cards.length !== RUNS) return false
    return cards.every((card) => baseline.slugs.includes(card.slug))
  }).length
  return {
    hintChars: hintChars,
    hintMin: Math.min.apply(null, hintChars),
    hintMax: Math.max.apply(null, hintChars),
    injectionP50: percentile(perRound, 50),
    injectionP95: percentile(perRound, 95),
    injectionMax: Math.max.apply(null, perRound),
    cardMaxChars: allCards.length ? Math.max.apply(null, allCards.map(cardChars)) : 0,
    cardsPerRoundMax: Math.max.apply(null, tier.samples.map((sample) => sample.cards.length)),
    matchedQueries: matchedQueries,
    totalQueries: tier.baselines.length,
    baselineSizes: tier.baselines.map((baseline) => baseline.slugs.length),
  }
}

function tierPairs(tier10, tier1000) {
  return [['10', tier10], ['1000', tier1000]]
}

function assertMembership(tier, label) {
  assert(tier.baselines.length === TOPICS.length,
    label + ' 档查询数 ' + tier.baselines.length + ' != ' + TOPICS.length)
  for (const baseline of tier.baselines) {
    assert(baseline.slugs.length > 0,
      label + ' 档查询 "' + baseline.query + '" 的旧 matchSkill top-5 基线为空')
    const samples = tier.samples.filter((sample) => sample.query === baseline.query)
    assert(samples.length === RUNS,
      label + ' 档查询 "' + baseline.query + '" 运行次数 ' + samples.length + ' != ' + RUNS)
    for (const sample of samples) {
      assert(sample.error === null,
        label + ' 档查询 "' + baseline.query + '" 第 ' + (sample.run + 1) + ' 轮召回抛错: ' + (sample.error && sample.error.message))
      assert(sample.cards.length === 1,
        label + ' 档查询 "' + baseline.query + '" 第 ' + (sample.run + 1) + ' 轮出卡 ' + sample.cards.length + ' 张')
      const slug = sample.cards[0].slug
      assert(baseline.slugs.includes(slug),
        label + ' 档查询 "' + baseline.query + '" 图召回 ' + slug + ' 不在基线 [' + baseline.slugs.join(', ') + ']')
    }
  }
}

function runChecks(tier10, tier1000) {
  check('夹具：10 档恰好 10 个技能', function () {
    assert(tier10.skills.length === 10, '实际 ' + tier10.skills.length + ' 个')
  })

  check('夹具：1000 档恰好 1000 个技能', function () {
    assert(tier1000.skills.length === 1000, '实际 ' + tier1000.skills.length + ' 个')
  })

  check('I5：renderHint(slim) 在每档 5 次运行中字符数恒定', function () {
    for (const pair of tierPairs(tier10, tier1000)) {
      const label = pair[0]
      const tier = pair[1]
      const lengths = tier.hintRuns.map((text) => text.length)
      for (const length of lengths) {
        assert(length === lengths[0], label + ' 档 5 次运行字符数不一致: ' + lengths.join(', '))
      }
    }
  })

  check('I2/I5：提示段字符数不随技能数从 10 涨到 1000 变化', function () {
    const ten = tier10.hintRuns[0].length
    const thousand = tier1000.hintRuns[0].length
    assert(ten === thousand, '10 档 ' + ten + ' 字符，1000 档 ' + thousand + ' 字符')
  })

  check('I5：slim 提示段不超过 ' + SLIM_BUDGET + ' 字符预算', function () {
    for (const pair of tierPairs(tier10, tier1000)) {
      const label = pair[0]
      const tier = pair[1]
      for (const text of tier.hintRuns) {
        assert(text.length <= SLIM_BUDGET, label + ' 档提示段 ' + text.length + ' 字符')
      }
    }
  })

  check('I2：提示段不含任何技能 slug，也不含"技能"字样', function () {
    for (const pair of tierPairs(tier10, tier1000)) {
      const label = pair[0]
      const tier = pair[1]
      for (const text of tier.hintRuns) {
        assert(!text.includes('技能'), label + ' 档提示段出现"技能": ' + text)
        for (const slug of tier.slugs) {
          assert(!text.includes(slug), label + ' 档提示段出现技能 slug: ' + slug)
        }
      }
    }
  })

  check('I1：每轮注入的技能卡不超过 1 张', function () {
    for (const pair of tierPairs(tier10, tier1000)) {
      const label = pair[0]
      const tier = pair[1]
      for (const sample of tier.samples) {
        assert(sample.error === null,
          label + ' 档查询 "' + sample.query + '" 第 ' + (sample.run + 1) + ' 轮召回抛错: ' + (sample.error && sample.error.message))
        assert(sample.cards.length <= 1,
          label + ' 档查询 "' + sample.query + '" 注入了 ' + sample.cards.length + ' 张卡')
      }
    }
  })

  check('I1：10 个目标查询在每档每轮都召回出恰好 1 张技能卡', function () {
    for (const pair of tierPairs(tier10, tier1000)) {
      const label = pair[0]
      const tier = pair[1]
      for (const sample of tier.samples) {
        assert(sample.cards.length === 1,
          label + ' 档查询 "' + sample.query + '" 第 ' + (sample.run + 1) + ' 轮出卡 ' + sample.cards.length + ' 张')
      }
    }
  })

  check('I1：每张注入的技能卡不超过 ' + CARD_MAX_CHARS + ' 字符', function () {
    for (const pair of tierPairs(tier10, tier1000)) {
      const label = pair[0]
      const tier = pair[1]
      for (const sample of tier.samples) {
        for (const card of sample.cards) {
          assert(cardChars(card) > 0, label + ' 档查询 "' + sample.query + '" 卡片字符数为 0')
          assert(cardChars(card) <= CARD_MAX_CHARS,
            label + ' 档查询 "' + sample.query + '" 卡片 chars=' + cardChars(card))
          assert(typeof card.text === 'string' && card.text.length > 0 && card.text.length <= CARD_MAX_CHARS,
            label + ' 档查询 "' + sample.query + '" 卡片 text 长度 ' + (card.text ? card.text.length : 'n/a'))
        }
      }
    }
  })

  check('I3：SKILL.md 正文不进入召回 payload', function () {
    for (const pair of tierPairs(tier10, tier1000)) {
      const label = pair[0]
      const tier = pair[1]
      for (const sample of tier.samples) {
        if (sample.payloadText) {
          assert(!sample.payloadText.includes('BODY_MARKER'),
            label + ' 档查询 "' + sample.query + '" payload 含 SKILL.md 正文标记')
          assert(!sample.payloadText.includes('## 步骤'),
            label + ' 档查询 "' + sample.query + '" payload 含 SKILL.md 正文标题')
        }
        for (const card of sample.cards) {
          assert(!('body' in card), label + ' 档查询 "' + sample.query + '" 卡片带 body 字段')
          assert(!String(card.text).includes('BODY_MARKER'),
            label + ' 档查询 "' + sample.query + '" 卡片文本含 SKILL.md 正文标记')
        }
      }
    }
  })

  check('召回命中：10 档图召回卡 slug 全部落在旧 matchSkill top-5 基线', function () {
    assertMembership(tier10, '10')
  })

  check('召回命中：1000 档图召回卡 slug 全部落在旧 matchSkill top-5 基线', function () {
    assertMembership(tier1000, '1000')
  })
}

const dataDirs = []
try {
  const dir10 = buildFixture(10)
  dataDirs.push(dir10)
  const dir1000 = buildFixture(1000)
  dataDirs.push(dir1000)

  const tier10 = measure(dir10)
  const tier1000 = measure(dir1000)

  runChecks(tier10, tier1000)

  const summary = { tier10: summarize(tier10), tier1000: summarize(tier1000) }
  console.log('')
  console.log('M5 SUMMARY ' + JSON.stringify(summary))
  if (failures.length > 0) {
    for (const failure of failures) console.log('M5 FAILED: ' + failure.name + ' :: ' + failure.message)
  }
  console.log('M5 RESULT passed=' + passed + ' failed=' + failed)
  process.exitCode = failed === 0 ? 0 : 1
} finally {
  for (const dir of dataDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch (ignored) {
      // best-effort cleanup of the temp fixture
    }
  }
}
