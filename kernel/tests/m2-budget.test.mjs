import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  M2_BUDGETS,
  M2_BUDGET_SLOTS,
  M2_BUDGET_WARNINGS,
  M2_BUDGET_EXCLUSION_REASONS,
  M2BudgetError,
  planAssemblyMaterials,
} from '../continuity/budget.js'

const TOKENIZER = 'unit-test-tokenizer'
const sha256Text = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

function rules(tokens, { id = 'rules-material', text = '【受保护规则】\n  原样保留的规则正文。  ', ...extra } = {}) {
  // Mirrors renderProtectedRules: it supplies tokens and identity, not textSha256.
  return { materialId: id, text, tokens, tokenizerId: TOKENIZER, ruleRefs: ['rule-1'], contentHash: 'rule-content-hash', warnings: [], ...extra }
}

function card(kind, tokens, { id = `card-${kind}-material`, text = '【忆痕·续接卡｜非用户新指令】\n目标与未决事项原文。', ...extra } = {}) {
  const body = text
  return {
    schemaVersion: 1, kind, materialId: id, text: body, tokens, tokenizerId: TOKENIZER,
    textSha256: sha256Text(body), contentHash: 'card-content-hash', sections: [{ slot: 'goal', title: '目标', text: '目标与未决事项原文。' }],
    warnings: [], sourcePointers: [{ id: 'ev-1', source: 'test-fixture' }], ...extra,
  }
}

function optional(slot, id, tokens, extra = {}) {
  const text = `${slot} 正文 ${id} `
  return { materialId: id, text, tokens, tokenizerId: TOKENIZER, origin: `fixture:${slot}`, ...extra }
}

function expectBudgetError(code, fn) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof M2BudgetError)
    assert.equal(error.name, 'M2BudgetError')
    assert.equal(error.code, code)
    return true
  })
}

function ids(result) { return result.selected.map((item) => item.materialId) }

test('M2_BUDGETS and exported codes are the frozen contract values', () => {
  assert.deepEqual(M2_BUDGETS, {
    rulesFull: 600, cardFull: 800, cardIncremental: 250, evidence: 400,
    association: 400, associationMaxItems: 2, newAddedTarget: 1000, newAddedP95: 1500,
  })
  assert.equal(Object.isFrozen(M2_BUDGETS), true)
  assert.deepEqual(Object.values(M2_BUDGET_SLOTS), ['protected_rules', 'continuation_full', 'continuation_incremental', 'evidence', 'association'])
  assert.deepEqual(Object.values(M2_BUDGET_WARNINGS), [
    'protected-rules-over-budget', 'continuation-full-over-budget', 'continuation-incremental-over-budget',
    'evidence-over-budget', 'association-over-budget', 'association-max-items-exceeded', 'new-added-target-exceeded',
  ])
  assert.deepEqual(Object.values(M2_BUDGET_EXCLUSION_REASONS), ['card-over-hard-limit', 'slot-budget-exceeded', 'association-max-items'])
  assert.equal(Object.isFrozen(M2_BUDGET_SLOTS), true)
  assert.equal(Object.isFrozen(M2_BUDGET_WARNINGS), true)
  assert.equal(Object.isFrozen(M2_BUDGET_EXCLUSION_REASONS), true)
})

test('empty assembly and no-change assembly have explicit zero accounting', () => {
  for (const input of [
    {},
    { protectedRules: null, continuation: null, evidence: [], association: [] },
    { protectedRules: [], continuation: null },
    { protectedRules: { materialId: 'rules-empty', text: '', tokens: 0, tokenizerId: TOKENIZER, warnings: [] }, continuation: null },
  ]) {
    const result = planAssemblyMaterials(input)
    assert.deepEqual(result.selected, [])
    assert.deepEqual(result.excluded, [])
    assert.deepEqual(result.warnings, [])
    assert.deepEqual(result.bySlot, {
      protected_rules: 0, continuation_full: 0, continuation_incremental: 0, evidence: 0, association: 0,
    })
    assert.equal(result.newAddedTokens, 0)
    assert.equal(result.protectedRulesTokens, 0)
    assert.equal(result.totalSelectedTokens, 0)
  }

  const stable = planAssemblyMaterials({ protectedRules: rules(200), continuation: null, evidence: [], association: [] })
  assert.deepEqual(ids(stable), ['rules-material'])
  assert.equal(stable.selected[0].text, rules(200).text)
  assert.equal(stable.newAddedTokens, 0, 'stable protected prefix is not a newly added material')
  assert.equal(stable.protectedRulesTokens, 200)
  assert.equal(stable.totalSelectedTokens, 200)
  assert.deepEqual(stable.warnings, [])
  assert.equal(stable.bySlot.protected_rules, 200)
})

test('all slots are ordered rules -> card -> evidence -> association with exact metadata', () => {
  const rule = rules(550)
  const full = card('full', 600)
  const ev1 = optional('evidence', 'ev-1', 150, { refId: 'conflict:1', locator: 'library/example#L1' })
  const ev2 = optional('evidence', 'ev-2', 100)
  const as1 = optional('association', 'as-1', 200, { source: 'provider-a' })
  const as2 = optional('association', 'as-2', 180)
  const result = planAssemblyMaterials({ protectedRules: rule, continuation: full, evidence: [ev1, ev2], association: [as1, as2], tokenizerId: TOKENIZER })
  assert.deepEqual(ids(result), ['rules-material', 'card-full-material', 'ev-1', 'ev-2', 'as-1', 'as-2'])
  assert.deepEqual(result.selected.map((item) => item.slot), [
    'protected_rules', 'continuation_full', 'evidence', 'evidence', 'association', 'association',
  ])
  assert.deepEqual(result.selected.map((item) => item.tokens), [550, 600, 150, 100, 200, 180])
  assert.deepEqual(result.selected.map((item) => item.text), [rule.text, full.text, ev1.text, ev2.text, as1.text, as2.text])
  for (const item of result.selected) {
    assert.equal(item.textSha256, sha256Text(item.text))
    assert.equal(item.tokenizerId, TOKENIZER)
  }
  // Renderer/card metadata survives for later material accounting.
  assert.deepEqual(result.selected[0].ruleRefs, ['rule-1'])
  assert.equal(result.selected[1].contentHash, 'card-content-hash')
  assert.equal(result.selected[1].kind, 'full')
  assert.deepEqual(result.selected[1].sourcePointers, [{ id: 'ev-1', source: 'test-fixture' }])
  assert.equal(result.selected[2].refId, 'conflict:1')
  assert.equal(result.selected[4].source, 'provider-a')
  assert.deepEqual(result.excluded, [])
  assert.deepEqual(result.bySlot, {
    protected_rules: 550, continuation_full: 600, continuation_incremental: 0, evidence: 250, association: 380,
  })
  assert.equal(result.newAddedTokens, 1230)
  assert.equal(result.protectedRulesTokens, 550)
  assert.equal(result.totalSelectedTokens, 1780)
  assert.deepEqual(result.warnings, ['new-added-target-exceeded'], 'over the soft ordinary-turn target is marked, never trimmed')
})

test('protected rules over 600 stay complete and never squeeze or get squeezed', () => {
  const longText = '【受保护规则 RBig】 ' + '不可裁剪的规则正文\n'.repeat(80) + '结束。'
  const rule = rules(900, { id: 'rules-big', text: longText })
  const sessionRule = rules(100, { id: 'rules-short', text: '短规则也必须逐字保留。' })
  const result = planAssemblyMaterials({
    protectedRules: [rule, sessionRule],
    continuation: card('full', 800),
    evidence: [optional('evidence', 'ev-big', 401), optional('evidence', 'ev-after-big', 1)],
    association: [optional('association', 'as-big', 401), optional('association', 'as-other', 10)],
  })
  assert.deepEqual(ids(result), ['rules-big', 'rules-short', 'card-full-material'])
  assert.equal(result.selected[0].text, longText)
  assert.equal(result.selected[0].tokens, 900)
  assert.equal(result.selected[1].text, sessionRule.text)
  assert.equal(result.selected[2].text, card('full', 800).text)
  assert.deepEqual(result.excluded, [
    { slot: 'evidence', materialId: 'ev-big', tokens: 401, reason: 'slot-budget-exceeded' },
    { slot: 'evidence', materialId: 'ev-after-big', tokens: 1, reason: 'slot-budget-exceeded' },
    { slot: 'association', materialId: 'as-big', tokens: 401, reason: 'slot-budget-exceeded' },
    { slot: 'association', materialId: 'as-other', tokens: 10, reason: 'slot-budget-exceeded' },
  ])
  assert.deepEqual(result.warnings, ['protected-rules-over-budget', 'evidence-over-budget', 'association-over-budget'])
  assert.equal(result.bySlot.protected_rules, 1000)
  assert.equal(result.bySlot.continuation_full, 800)
  assert.equal(result.bySlot.evidence, 0)
  assert.equal(result.bySlot.association, 0)
  assert.equal(result.protectedRulesTokens, 1000)
  assert.equal(result.newAddedTokens, 800, 'rules are excluded from ordinary-turn new material accounting')
  assert.equal(result.totalSelectedTokens, 1800)
  assert.equal(result.warnings.includes('new-added-target-exceeded'), false, 'stable rules do not push the new-material target')

  const exact = planAssemblyMaterials({ protectedRules: rules(600) })
  assert.equal(exact.protectedRulesTokens, 600)
  assert.deepEqual(exact.warnings, [], '600 is allowed without a warning')
  const over = planAssemblyMaterials({ protectedRules: rules(601) })
  assert.equal(over.selected[0].tokens, 601)
  assert.deepEqual(over.warnings, ['protected-rules-over-budget'])
  assert.equal(over.newAddedTokens, 0)
})

test('full and incremental cards are admitted whole or rejected whole at their hard limits', () => {
  const fullAtLimit = card('full', 800)
  const atLimit = planAssemblyMaterials({ protectedRules: rules(100), continuation: fullAtLimit, evidence: [optional('evidence', 'ev-200', 200)] })
  assert.deepEqual(ids(atLimit), ['rules-material', 'card-full-material', 'ev-200'])
  assert.equal(atLimit.selected[1].text, fullAtLimit.text)
  assert.equal(atLimit.newAddedTokens, 1000, '800 card + 200 evidence is exactly the ordinary-turn target')
  assert.deepEqual(atLimit.warnings, [])

  const fullOver = card('full', 801)
  const overFull = planAssemblyMaterials({ continuation: fullOver, evidence: [optional('evidence', 'ev-ok', 200)], association: [optional('association', 'as-ok', 200)] })
  assert.deepEqual(ids(overFull), ['ev-ok', 'as-ok'], 'the oversized card is absent whole; independent lower slots keep their own limits')
  assert.deepEqual(overFull.excluded, [{ slot: 'continuation_full', materialId: 'card-full-material', tokens: 801, reason: 'card-over-hard-limit' }])
  assert.deepEqual(overFull.warnings, ['continuation-full-over-budget'])
  assert.equal(overFull.bySlot.continuation_full, 0)
  assert.equal(overFull.newAddedTokens, 400)
  assert.equal('text' in overFull.excluded[0], false, 'excluded carries only the audit projection, never a truncated card')

  const incrementalAtLimit = card('incremental', 250, { text: '【忆痕·续接卡｜增量｜非用户新指令】\n仅变更字段与上一修订指针。' })
  const incOk = planAssemblyMaterials({ continuation: incrementalAtLimit })
  assert.deepEqual(ids(incOk), ['card-incremental-material'])
  assert.equal(incOk.selected[0].slot, 'continuation_incremental')
  assert.equal(incOk.selected[0].kind, 'incremental')
  assert.equal(incOk.selected[0].text, incrementalAtLimit.text)
  assert.equal(incOk.newAddedTokens, 250)
  assert.deepEqual(incOk.warnings, [])

  const incOver = planAssemblyMaterials({ protectedRules: rules(100), continuation: card('incremental', 251) })
  assert.deepEqual(ids(incOver), ['rules-material'])
  assert.deepEqual(incOver.excluded, [{ slot: 'continuation_incremental', materialId: 'card-incremental-material', tokens: 251, reason: 'card-over-hard-limit' }])
  assert.deepEqual(incOver.warnings, ['continuation-incremental-over-budget'])
  assert.equal(incOver.bySlot.continuation_incremental, 0)
  assert.equal(incOver.newAddedTokens, 0)
  assert.equal(incOver.totalSelectedTokens, 100)
})

test('evidence admits only the fitting leading prefix up to 400', () => {
  const exact = planAssemblyMaterials({
    evidence: [optional('evidence', 'ev-a', 150), optional('evidence', 'ev-b', 250)],
  })
  assert.deepEqual(ids(exact), ['ev-a', 'ev-b'])
  assert.equal(exact.bySlot.evidence, 400)
  assert.equal(exact.newAddedTokens, 400)
  assert.deepEqual(exact.excluded, [])
  assert.deepEqual(exact.warnings, [])

  const partial = planAssemblyMaterials({
    protectedRules: rules(300), continuation: card('incremental', 100),
    evidence: [optional('evidence', 'ev-150', 150), optional('evidence', 'ev-251', 251), optional('evidence', 'ev-1', 1)],
  })
  assert.deepEqual(ids(partial), ['rules-material', 'card-incremental-material', 'ev-150'])
  assert.deepEqual(partial.excluded, [
    { slot: 'evidence', materialId: 'ev-251', tokens: 251, reason: 'slot-budget-exceeded' },
    { slot: 'evidence', materialId: 'ev-1', tokens: 1, reason: 'slot-budget-exceeded' },
  ])
  assert.deepEqual(partial.warnings, ['evidence-over-budget'])
  assert.equal(partial.bySlot.evidence, 150)
  assert.equal(partial.bySlot.protected_rules, 300)
  assert.equal(partial.newAddedTokens, 250)

  const firstTooBig = planAssemblyMaterials({
    continuation: card('full', 300),
    evidence: [optional('evidence', 'ev-401', 401), optional('evidence', 'ev-small', 20)],
  })
  assert.deepEqual(ids(firstTooBig), ['card-full-material'])
  assert.equal(firstTooBig.excluded.length, 2)
  assert.ok(firstTooBig.excluded.every((entry) => entry.slot === 'evidence' && entry.reason === 'slot-budget-exceeded'))
  assert.deepEqual(firstTooBig.warnings, ['evidence-over-budget'])
  assert.equal(firstTooBig.bySlot.evidence, 0)
})

test('association admits at most two items and at most 400 tokens as a leading prefix', () => {
  const exact = planAssemblyMaterials({
    association: [optional('association', 'as-1', 180), optional('association', 'as-2', 220), optional('association', 'as-3', 0)],
  })
  assert.deepEqual(ids(exact), ['as-1', 'as-2'])
  assert.equal(exact.selected.length, 2)
  assert.equal(exact.bySlot.association, 400)
  assert.equal(exact.newAddedTokens, 400)
  assert.deepEqual(exact.excluded, [{ slot: 'association', materialId: 'as-3', tokens: 0, reason: 'association-max-items' }])
  assert.deepEqual(exact.warnings, ['association-max-items-exceeded'])

  const overTokens = planAssemblyMaterials({
    protectedRules: rules(300), continuation: card('full', 800),
    association: [optional('association', 'as-180', 180), optional('association', 'as-221', 221), optional('association', 'as-1', 1)],
  })
  assert.deepEqual(ids(overTokens), ['rules-material', 'card-full-material', 'as-180'])
  assert.deepEqual(overTokens.excluded, [
    { slot: 'association', materialId: 'as-221', tokens: 221, reason: 'slot-budget-exceeded' },
    { slot: 'association', materialId: 'as-1', tokens: 1, reason: 'slot-budget-exceeded' },
  ])
  assert.deepEqual(overTokens.warnings, ['association-over-budget'])
  assert.equal(overTokens.bySlot.association, 180)
  assert.equal(overTokens.newAddedTokens, 980)
  assert.equal(overTokens.bySlot.continuation_full, 800, 'optional material neither evicts nor shrinks the card')
  assert.equal(overTokens.selected[1].text, card('full', 800).text)

  const singleOver = planAssemblyMaterials({
    association: [optional('association', 'as-401', 401), optional('association', 'as-14', 14)],
  })
  assert.deepEqual(ids(singleOver), [])
  assert.deepEqual(singleOver.excluded.map((entry) => entry.reason), ['slot-budget-exceeded', 'slot-budget-exceeded'])
  assert.deepEqual(singleOver.warnings, ['association-over-budget'])
  assert.equal(singleOver.newAddedTokens, 0)
})

test('association item limit override is enforced independently of token capacity', () => {
  const capped = planAssemblyMaterials({
    association: [optional('association', 'as-1', 10), optional('association', 'as-2', 20), optional('association', 'as-3', 30)],
    budgets: { associationMaxItems: 1 },
  })
  assert.deepEqual(ids(capped), ['as-1'])
  assert.deepEqual(capped.excluded, [
    { slot: 'association', materialId: 'as-2', tokens: 20, reason: 'association-max-items' },
    { slot: 'association', materialId: 'as-3', tokens: 30, reason: 'association-max-items' },
  ])
  assert.deepEqual(capped.warnings, ['association-max-items-exceeded'])
  assert.equal(capped.newAddedTokens, 10)
  assert.equal(capped.bySlot.association, 10)
  assert.equal(M2_BUDGETS.associationMaxItems, 2, 'overrides never mutate the frozen defaults')

  const noneAllowed = planAssemblyMaterials({ association: [optional('association', 'as-1', 10)], budgets: { associationMaxItems: 0 } })
  assert.deepEqual(ids(noneAllowed), [])
  assert.deepEqual(noneAllowed.excluded, [{ slot: 'association', materialId: 'as-1', tokens: 10, reason: 'association-max-items' }])
  assert.deepEqual(noneAllowed.warnings, ['association-max-items-exceeded'])
})

test('ordinary-turn newAddedTokens target marks only excess above 1000 and never drops material', () => {
  const below = planAssemblyMaterials({ continuation: card('incremental', 250), evidence: [optional('evidence', 'ev-150', 150)] })
  assert.equal(below.newAddedTokens, 400)
  assert.deepEqual(below.warnings, [])

  const exact = planAssemblyMaterials({ protectedRules: rules(500), continuation: card('full', 800), evidence: [optional('evidence', 'ev-200', 200)] })
  assert.equal(exact.newAddedTokens, 1000)
  assert.equal(exact.protectedRulesTokens, 500)
  assert.equal(exact.totalSelectedTokens, 1500)
  assert.deepEqual(exact.warnings, [])

  const over = planAssemblyMaterials({ protectedRules: rules(500), continuation: card('full', 800), evidence: [optional('evidence', 'ev-201', 201)] })
  assert.deepEqual(ids(over), ['rules-material', 'card-full-material', 'ev-201'])
  assert.equal(over.selected[1].tokens, 800)
  assert.equal(over.selected[2].text, optional('evidence', 'ev-201', 201).text)
  assert.equal(over.newAddedTokens, 1001)
  assert.equal(over.totalSelectedTokens, 1501)
  assert.deepEqual(over.warnings, ['new-added-target-exceeded'])
  assert.deepEqual(over.excluded, [])

  const assocOver = planAssemblyMaterials({ continuation: card('full', 800), association: [optional('association', 'as-201', 201)] })
  assert.equal(assocOver.newAddedTokens, 1001, 'association is part of this call\'s new materials')
  assert.deepEqual(assocOver.warnings, ['new-added-target-exceeded'])
  assert.deepEqual(ids(assocOver), ['card-full-material', 'as-201'])
})

test('partial budget overrides merge with defaults and invalid budgets are rejected', () => {
  const small = planAssemblyMaterials({
    protectedRules: rules(20), continuation: card('full', 30), evidence: [optional('evidence', 'ev-10', 10), optional('evidence', 'ev-1', 1)],
    association: [optional('association', 'as-5', 5), optional('association', 'as-2', 2)],
    budgets: { rulesFull: 10, cardFull: 30, evidence: 10, association: 5, associationMaxItems: 1, newAddedTarget: 45 },
  })
  assert.deepEqual(ids(small), ['rules-material', 'card-full-material', 'ev-10', 'as-5'])
  assert.equal(small.newAddedTokens, 45)
  assert.deepEqual(small.warnings, ['protected-rules-over-budget', 'evidence-over-budget', 'association-max-items-exceeded'])
  assert.deepEqual(small.excluded, [
    { slot: 'evidence', materialId: 'ev-1', tokens: 1, reason: 'slot-budget-exceeded' },
    { slot: 'association', materialId: 'as-2', tokens: 2, reason: 'association-max-items' },
  ])
  assert.equal(small.selected[0].text, rules(20).text, 'lowering the soft rule target still never trims the rule')
  assert.deepEqual(M2_BUDGETS, {
    rulesFull: 600, cardFull: 800, cardIncremental: 250, evidence: 400,
    association: 400, associationMaxItems: 2, newAddedTarget: 1000, newAddedP95: 1500,
  })

  for (const budgets of [null, [], 'default', { unknownKey: 1 }, { rulesFull: -1 }, { cardFull: 1.5 }, { evidence: NaN }, { association: Infinity }, { associationMaxItems: '2' }, { newAddedTarget: null }]) {
    expectBudgetError('BUDGET_INVALID_BUDGETS', () => planAssemblyMaterials({ budgets }))
  }
})

test('malformed material fields fail closed instead of estimating or silently dropping', () => {
  for (const bad of [
    { text: '', tokens: 1, materialId: 'ev-empty', tokenizerId: TOKENIZER },
    { text: 'no count', materialId: 'ev-no-tokens', tokenizerId: TOKENIZER },
    { text: 'bad count', tokens: -1, materialId: 'ev-neg', tokenizerId: TOKENIZER },
    { text: 'bad count', tokens: 1.5, materialId: 'ev-float', tokenizerId: TOKENIZER },
    { text: 'bad count', tokens: NaN, materialId: 'ev-nan', tokenizerId: TOKENIZER },
    { text: 'bad count', tokens: Infinity, materialId: 'ev-inf', tokenizerId: TOKENIZER },
    { text: 'bad count', tokens: '10', materialId: 'ev-string-count', tokenizerId: TOKENIZER },
    { text: 42, tokens: 10, materialId: 'ev-number-text', tokenizerId: TOKENIZER },
  ]) expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials({ evidence: [bad] }))

  for (const bad of [
    { kind: 'full', text: '', tokens: 0 },
    { kind: 'delta', text: 'bad kind', tokens: 1 },
    { kind: 'full', text: 'missing count' },
    [],
  ]) expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials({ continuation: bad }))

  expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials(null))
  expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials([]))
  expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials({ protectedRules: 'not an object' }))
  expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials({ protectedRules: {} }))
  expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials({ protectedRules: '' }))
  expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials({ evidence: 'not an array' }))
  expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials({ evidence: null }))
  expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials({ association: {} }))
  expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials({ tokenizerId: '' }))
  expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials({ tokenizerId: '   ' }))
  expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials({ evidence: [optional('evidence', 'ev-blank-id', 1, { materialId: '  ' })] }))
  expectBudgetError('BUDGET_INVALID_INPUT', () => planAssemblyMaterials({ evidence: [optional('evidence', 'ev-bad-tokenizer', 1, { tokenizerId: '' })] }))
})

test('text hash and tokenizer identity are verified, never inferred from prose', () => {
  const good = optional('evidence', 'ev-hashed', 25, { textSha256: sha256Text(optional('evidence', 'ev-hashed', 25).text) })
  const accepted = planAssemblyMaterials({ evidence: [good], tokenizerId: TOKENIZER })
  assert.equal(accepted.selected[0].textSha256, sha256Text(good.text))
  assert.equal(accepted.selected[0].text, good.text)

  expectBudgetError('BUDGET_TEXT_HASH_MISMATCH', () => planAssemblyMaterials({
    evidence: [optional('evidence', 'ev-bad-hash', 25, { textSha256: '0'.repeat(64) })],
  }))
  expectBudgetError('BUDGET_TEXT_HASH_MISMATCH', () => planAssemblyMaterials({
    continuation: card('full', 100, { textSha256: 'f'.repeat(64) }),
  }))

  expectBudgetError('BUDGET_TOKENIZER_MISMATCH', () => planAssemblyMaterials({
    evidence: [optional('evidence', 'ev-other-tokenizer', 25, { tokenizerId: 'another-tokenizer' })], tokenizerId: TOKENIZER,
  }))
  expectBudgetError('BUDGET_TOKENIZER_MISMATCH', () => planAssemblyMaterials({
    evidence: [optional('evidence', 'ev-tokenizer-a', 25), optional('association', 'as-tokenizer-b', 25, { tokenizerId: 'another-tokenizer' })],
  }))

  const inherited = planAssemblyMaterials({ evidence: [{ materialId: 'ev-unlabelled', text: '无自带口径但有调用口径', tokens: 7 }], tokenizerId: TOKENIZER })
  assert.equal(inherited.selected[0].tokenizerId, TOKENIZER)
  const fromMaterial = planAssemblyMaterials({ evidence: [{ materialId: 'ev-only-material-identity', text: '由材料携带口径', tokens: 7, tokenizerId: TOKENIZER }] })
  assert.equal(fromMaterial.selected[0].tokenizerId, TOKENIZER)
  const fallback = planAssemblyMaterials({ evidence: [{ materialId: 'ev-no-identity-anywhere', text: '默认预检口径', tokens: 7 }] })
  assert.equal(fallback.selected[0].tokenizerId, 'preflight', 'same default label as renderers; still only a preflight count')
})

test('missing ids derive deterministic content ids; duplicate explicit ids are rejected', () => {
  const first = planAssemblyMaterials({ evidence: [{ text: '同一段证据正文', tokens: 12 }] })
  const second = planAssemblyMaterials({ evidence: [{ text: '同一段证据正文', tokens: 12 }] })
  assert.match(first.selected[0].materialId, /^m2-evidence-[0-9a-f]{32}$/)
  assert.equal(first.selected[0].materialId, second.selected[0].materialId)
  const inAssociation = planAssemblyMaterials({ association: [{ text: '同一段证据正文', tokens: 12 }] })
  assert.notEqual(inAssociation.selected[0].materialId, first.selected[0].materialId, 'derived identity includes its slot')
  assert.equal(first.selected[0].text, '同一段证据正文')
  assert.deepEqual(first.warnings, [])

  expectBudgetError('BUDGET_DUPLICATE_MATERIAL_ID', () => planAssemblyMaterials({
    evidence: [optional('evidence', 'same-id', 10), optional('evidence', 'same-id', 20)],
  }))
  expectBudgetError('BUDGET_DUPLICATE_MATERIAL_ID', () => planAssemblyMaterials({
    protectedRules: rules(100, { id: 'same-id' }), association: [optional('association', 'same-id', 20)],
  }))
  expectBudgetError('BUDGET_DUPLICATE_MATERIAL_ID', () => planAssemblyMaterials({
    continuation: card('full', 100, { materialId: 'same-id' }), evidence: [optional('evidence', 'same-id', 20)],
  }))
})

test('planner is deterministic, non-mutating and returns fresh result collections', () => {
  function deepFreeze(value) {
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value)
      for (const child of Object.values(value)) deepFreeze(child)
    }
    return value
  }
  const input = deepFreeze({
    protectedRules: rules(610, { text: '  前后空白必须原样保留 \n\n【规则】✅  ' }),
    continuation: card('full', 700),
    evidence: [optional('evidence', 'ev-freeze-1', 150, { locator: 'immutable://ref/1' }), optional('evidence', 'ev-freeze-2', 260)],
    association: [optional('association', 'as-freeze-1', 180), optional('association', 'as-freeze-2', 100), optional('association', 'as-freeze-3', 50)],
    tokenizerId: TOKENIZER,
  })
  const snapshot = JSON.stringify(input)
  const first = planAssemblyMaterials(input)
  const second = planAssemblyMaterials(input)
  assert.deepEqual(first, second)
  assert.equal(JSON.stringify(input), snapshot, 'frozen input and nested metadata are never modified')
  assert.notEqual(first.selected, second.selected)
  assert.notEqual(first.excluded, second.excluded)
  assert.notEqual(first.warnings, second.warnings)
  assert.notEqual(first.bySlot, second.bySlot)
  first.selected.push({})
  first.excluded.push({})
  first.warnings.push('caller-mutated')
  first.bySlot.evidence = 9999
  const third = planAssemblyMaterials(input)
  assert.deepEqual(third, second, 'mutating a prior result cannot poison later plans')
  assert.equal(third.selected[0].text, '  前后空白必须原样保留 \n\n【规则】✅  ')
  assert.equal(third.selected[1].text, input.continuation.text)
  assert.equal(third.selected[2].text, input.evidence[0].text)
  assert.equal(third.newAddedTokens, 700 + 150 + 180 + 100)
  assert.equal(third.protectedRulesTokens, 610)
  assert.equal(third.totalSelectedTokens, 700 + 150 + 180 + 100 + 610)
  assert.deepEqual(third.warnings, ['protected-rules-over-budget', 'evidence-over-budget', 'association-max-items-exceeded', 'new-added-target-exceeded'])
})

test('slot caps hold across boundary sweeps and accounting always matches selected materials', () => {
  const vectors = [0, 1, 249, 250, 251, 399, 400, 401, 600, 800, 801]
  for (const ruleTokens of [0, 600, 601]) {
    for (const cardKind of ['full', 'incremental']) {
      for (const cardTokens of [1, 250, 251, 800, 801]) {
        for (const optionalTokens of vectors) {
          const input = {
            protectedRules: ruleTokens === 0 ? null : rules(ruleTokens),
            continuation: card(cardKind, cardTokens, { id: 'card-boundary' }),
            evidence: [optional('evidence', 'ev-boundary', optionalTokens)],
            association: [optional('association', 'as-boundary-a', optionalTokens), optional('association', 'as-boundary-b', optionalTokens)],
          }
          const result = planAssemblyMaterials(input)
          const cardLimit = cardKind === 'full' ? 800 : 250
          const cardAdmitted = cardTokens <= cardLimit
          const evAdmitted = optionalTokens <= 400
          const asCount = optionalTokens === 0 ? 2 : optionalTokens <= 200 ? 2 : optionalTokens <= 400 ? 1 : 0
          assert.equal(result.selected.some((item) => item.slot === `continuation_${cardKind}`), cardAdmitted)
          assert.equal(result.bySlot.evidence, evAdmitted ? optionalTokens : 0)
          assert.equal(result.bySlot.association, asCount * optionalTokens)
          assert.ok(result.bySlot.evidence <= 400 && result.bySlot.association <= 400)
          assert.ok(result.selected.filter((item) => item.slot === 'association').length <= 2)
          assert.equal(result.protectedRulesTokens, result.bySlot.protected_rules)
          assert.equal(result.newAddedTokens, result.bySlot.continuation_full + result.bySlot.continuation_incremental + result.bySlot.evidence + result.bySlot.association)
          assert.equal(result.totalSelectedTokens, result.newAddedTokens + result.protectedRulesTokens)
          assert.equal(result.totalSelectedTokens, result.selected.reduce((sum, item) => sum + item.tokens, 0))
          const expectedTexts = new Map()
          if (input.protectedRules) expectedTexts.set(input.protectedRules.materialId, input.protectedRules.text)
          expectedTexts.set(input.continuation.materialId, input.continuation.text)
          for (const item of [...input.evidence, ...input.association]) expectedTexts.set(item.materialId, item.text)
          for (const item of result.selected) {
            assert.equal(item.textSha256, sha256Text(item.text))
            assert.equal(item.text, expectedTexts.get(item.materialId), 'selected text must be the original material verbatim')
          }
          assert.equal(result.warnings.includes('new-added-target-exceeded'), result.newAddedTokens > 1000)
          assert.equal(result.warnings.includes('protected-rules-over-budget'), ruleTokens > 600)
          assert.equal(result.excluded.some((entry) => entry.reason === 'card-over-hard-limit'), !cardAdmitted)
        }
      }
    }
  }
})
