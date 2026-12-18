import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BIND_RULE_VERSION,
  BIND_RULES,
  BIND_CONFLICT_FIELDS,
  BIND_EVIDENCE_SOURCES,
  BIND_SELECTION_REASONS,
  normalizeWorkspaceKey,
  decideBinding,
  validateExplicitSelection,
} from '../continuity/bind.js'

const BS = String.fromCharCode(92)
const WS = 'C:' + BS + 'Work' + BS + 'Engram'
const WS_CANON = 'c:/Work/Engram'
const OTHER_WS = 'D:' + BS + 'Other'
const SESSION = 'session-a'
const R = BIND_RULES

function thread(threadId, overrides = {}) {
  return {
    threadId,
    title: 'Title ' + threadId,
    workspaceKey: WS,
    status: 'open',
    resumable: true,
    hasUnfinishedWork: true,
    exclusiveSessionId: null,
    ...overrides,
  }
}

function base(overrides = {}) {
  return {
    workspaceKey: WS,
    sessionId: SESSION,
    eligibleOpenThreads: [],
    ...overrides,
  }
}

function omit(object, key) {
  const copy = { ...object }
  delete copy[key]
  return copy
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const key of Object.keys(value)) deepFreeze(value[key])
  return value
}

function assertShape(result, expectedAction) {
  assert.equal(result.action, expectedAction)
  assert.equal(result.ruleVersion, BIND_RULE_VERSION)
  assert.ok(Object.values(R).includes(result.ruleId), 'ruleId must be from the exported stable rule table')
  assert.equal(typeof result.reason, 'string')
  assert.ok(result.reason.length > 0)
  assert.ok(Array.isArray(result.candidates))
  assert.ok(Array.isArray(result.excluded))
  if (expectedAction === 'bind' || expectedAction === 'existing') {
    assert.equal(typeof result.threadId, 'string')
    assert.deepEqual(result.candidates, [])
    assert.ok(!result.excluded.some((entry) => entry.threadId === result.threadId), 'selected thread is not excluded')
  } else {
    assert.ok(!Object.prototype.hasOwnProperty.call(result, 'threadId'))
  }
  const candidateIds = result.candidates.map((entry) => entry.threadId)
  assert.deepEqual(candidateIds, [...candidateIds].sort())
  assert.equal(new Set(candidateIds).size, candidateIds.length)
  for (const candidate of result.candidates) {
    assert.deepEqual(Object.keys(candidate).filter((key) => !['threadId', 'title'].includes(key)), [])
    if ('title' in candidate) assert.ok(typeof candidate.title === 'string' && candidate.title.length > 0)
  }
  for (const entry of result.excluded) {
    assert.ok(entry.threadId === null || typeof entry.threadId === 'string')
    assert.equal(typeof entry.reason, 'string')
    assert.ok(entry.reason.length > 0)
  }
  assert.ok(Array.isArray(result.evidence), 'decision must expose structured evidence for transaction audit')
  for (const item of result.evidence) {
    assert.ok(item !== null && typeof item === 'object' && !Array.isArray(item))
    assert.ok(BIND_EVIDENCE_SOURCES.includes(item.source), 'evidence source must be a stable source code')
    if ('threadId' in item) assert.equal(typeof item.threadId, 'string')
    if ('threadIds' in item) {
      assert.ok(Array.isArray(item.threadIds))
      assert.deepEqual(item.threadIds, [...item.threadIds].sort())
      assert.equal(new Set(item.threadIds).size, item.threadIds.length)
    }
    assert.deepEqual(Object.keys(item).sort(), ('threadIds' in item ? ['source', 'threadIds'] : ('threadId' in item ? ['source', 'threadId'] : ['source'])).sort())
  }
  if (expectedAction === 'bind' || expectedAction === 'existing') {
    assert.ok(result.evidence.some((item) => item.threadId === result.threadId), 'a binding must carry evidence for the selected thread')
  }
}

function excludedMap(result) {
  const map = new Map()
  for (const entry of result.excluded) {
    const key = entry.threadId === null ? '<null>' : entry.threadId
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(entry.reason)
  }
  return map
}

test('M2-BIND-01 workspace normalization is deterministic and preserves non-drive case', () => {
  assert.equal(normalizeWorkspaceKey('  C:' + BS + BS + 'Work' + BS + BS + 'Engram' + BS + '  '), WS_CANON)
  assert.equal(normalizeWorkspaceKey('C:' + BS + BS + 'Work////Engram///'), WS_CANON)
  assert.equal(normalizeWorkspaceKey('c:/Work/Engram/'), WS_CANON)
  assert.equal(normalizeWorkspaceKey('C:' + BS + 'work' + BS + 'Engram'), 'c:/work/Engram')
  assert.notEqual(normalizeWorkspaceKey('C:/Work/Engram'), normalizeWorkspaceKey('C:/work/Engram'))
  assert.equal(normalizeWorkspaceKey('ws_OpAqUE'), 'ws_OpAqUE')
  assert.notEqual(normalizeWorkspaceKey('ws_Case'), normalizeWorkspaceKey('ws_case'))
  assert.equal(normalizeWorkspaceKey('/'), '/')
  assert.equal(normalizeWorkspaceKey('///'), '/')
  assert.equal(normalizeWorkspaceKey('/a///'), '/a')
  assert.equal(normalizeWorkspaceKey('C:' + BS + BS), 'c:/')
  assert.equal(normalizeWorkspaceKey('c:/'), 'c:/')
  for (const bad of [undefined, null, 1, {}, [], '', '   ']) assert.equal(normalizeWorkspaceKey(bad), '')
})

test('M2-BIND-02 equivalent path spellings are one domain; cross-domain same title is excluded', () => {
  const local = thread('local', { workspaceKey: 'c:/Work/Engram//' })
  const foreign = thread('foreign', { workspaceKey: OTHER_WS, title: 'Title local' })
  const input = deepFreeze(base({
    workspaceKey: '  C:' + BS + BS + 'Work' + BS + 'Engram' + BS + ' ',
    currentUserFact: { genericContinuation: true },
    eligibleOpenThreads: [foreign, local],
  }))
  const decision = decideBinding(input)
  assertShape(decision, 'bind')
  assert.equal(decision.threadId, 'local')
  assert.equal(decision.ruleId, R.GENERIC_UNIQUE)
  assert.deepEqual(decision.excluded, [{ threadId: 'foreign', reason: 'workspace-mismatch' }])

  const onlyForeign = decideBinding(base({
    workspaceKey: 'C:/Work/Engram',
    currentUserFact: { genericContinuation: true },
    eligibleOpenThreads: [thread('f1', { workspaceKey: 'C:/work/Engram', title: 'Title local' })],
  }))
  assertShape(onlyForeign, 'none')
  assert.equal(onlyForeign.ruleId, R.NONE_GENERIC_NO_ELIGIBLE)
  assert.deepEqual(onlyForeign.excluded, [{ threadId: 'f1', reason: 'workspace-mismatch' }])
})

test('M2-BIND-03 live existing binding wins first for either active marker and ignores conflicts/other candidates', () => {
  const markers = [{ active: true }, { status: 'active' }, { active: true, status: 'active' }, { status: ' Active ' }]
  for (const marker of markers) {
    for (const conflictField of BIND_CONFLICT_FIELDS) {
      const input = deepFreeze(base({
        existingBinding: { ...marker, threadId: 'bound', workspaceKey: 'C:/Work/Engram/', sessionId: ' ' + SESSION + ' ' },
        currentUserFact: { [conflictField]: true, genericContinuation: true, explicitThreadId: 'other' },
        resumeFact: { verified: true, threadId: 'other' },
        eligibleOpenThreads: [thread('other', { exclusiveSessionId: 'someone-else' }), thread('bound', { exclusiveSessionId: SESSION })],
      }))
      const decision = decideBinding(input)
      assertShape(decision, 'existing')
      assert.equal(decision.threadId, 'bound')
      assert.equal(decision.ruleId, R.EXISTING_ACTIVE)
      assert.deepEqual(decision.excluded.map((entry) => entry.threadId), ['other'])
      assert.equal(decision.excluded[0].reason, 'exclusive-by-another-session')
    }
  }
})

test('M2-BIND-04 existing active binding uses existing even when conflict flags are present on other ordered candidates', () => {
  const input = deepFreeze(base({
    existingBinding: { active: true, threadId: 'bound', workspaceKey: WS, sessionId: SESSION },
    currentUserFact: { newGoal: true, newTask: true, correction: true, negatesContinuation: true },
    eligibleOpenThreads: [thread('a'), thread('z'), thread('bound')],
  }))
  const decision = decideBinding(input)
  assertShape(decision, 'existing')
  assert.equal(decision.threadId, 'bound')
  assert.deepEqual(decision.excluded, [
    { threadId: 'a', reason: 'existing-binding-active' },
    { threadId: 'z', reason: 'existing-binding-active' },
  ])
})

test('M2-BIND-05 inactive, other-session and other-workspace bindings are not inherited', () => {
  const activeOtherSession = decideBinding(base({
    existingBinding: { active: true, threadId: 'bound', workspaceKey: WS_CANON, sessionId: 'session-b' },
    currentUserFact: { genericContinuation: true },
    eligibleOpenThreads: [thread('bound', { exclusiveSessionId: 'session-b' }), thread('mine')],
  }))
  assertShape(activeOtherSession, 'bind')
  assert.equal(activeOtherSession.threadId, 'mine')
  assert.equal(activeOtherSession.ruleId, R.GENERIC_UNIQUE)
  assert.deepEqual(activeOtherSession.excluded.map((entry) => entry.reason), ['exclusive-by-another-session'])

  const activeOtherWorkspace = decideBinding(base({
    existingBinding: { status: 'active', threadId: 'bound', workspaceKey: OTHER_WS, sessionId: SESSION },
    currentUserFact: { genericContinuation: true },
    eligibleOpenThreads: [thread('bound', { workspaceKey: OTHER_WS }), thread('mine')],
  }))
  assertShape(activeOtherWorkspace, 'bind')
  assert.equal(activeOtherWorkspace.threadId, 'mine')
  assert.equal(activeOtherWorkspace.ruleId, R.GENERIC_UNIQUE)
  assert.deepEqual(activeOtherWorkspace.excluded.map((entry) => entry.reason), ['workspace-mismatch'])

  for (const stale of [
    { active: false, threadId: 'mine', workspaceKey: WS_CANON, sessionId: SESSION },
    { status: 'released', threadId: 'mine', workspaceKey: WS_CANON, sessionId: SESSION },
    null,
  ]) {
    const decision = decideBinding(base({
      existingBinding: stale,
      currentUserFact: { genericContinuation: true },
      eligibleOpenThreads: [thread('mine')],
    }))
    assertShape(decision, 'bind')
    assert.equal(decision.threadId, 'mine')
    assert.equal(decision.ruleId, R.GENERIC_UNIQUE)
  }
})

test('M2-BIND-06 live existing binding never substitutes an alternative when its target is not hard eligible', () => {
  const cases = [
    { name: 'missing from list', target: null, reason: null },
    { name: 'archived marker', target: thread('a', { archived: true }), reason: 'thread-archived' },
    { name: 'not open status', target: thread('a', { status: 'closed' }), reason: 'not-open' },
    { name: 'resumable false', target: thread('a', { resumable: false }), reason: 'not-resumable' },
    { name: 'unfinished false', target: thread('a', { hasUnfinishedWork: false }), reason: 'not-unfinished' },
    { name: 'exclusive other', target: thread('a', { exclusiveSessionId: 'session-b' }), reason: 'exclusive-by-another-session' },
    { name: 'other workspace', target: thread('a', { workspaceKey: OTHER_WS }), reason: 'workspace-mismatch' },
  ]
  for (const item of cases) {
    const list = item.target === null ? [thread('b')] : [item.target, thread('b')]
    const input = deepFreeze(base({
      existingBinding: { active: true, threadId: 'a', workspaceKey: WS_CANON, sessionId: SESSION },
      currentUserFact: { genericContinuation: true, explicitThreadId: 'b' },
      resumeFact: { verified: true, threadId: 'b' },
      eligibleOpenThreads: list,
    }))
    const decision = decideBinding(input)
    assertShape(decision, 'none')
    assert.equal(decision.ruleId, R.NONE_EXISTING_TARGET_INELIGIBLE, item.name)
    const excluded = excludedMap(decision)
    if (item.reason !== null) assert.deepEqual(excluded.get('a'), [item.reason], item.name)
    assert.deepEqual(excluded.get('b'), ['existing-binding-active'], item.name)
    assert.ok(!decision.excluded.some((entry) => entry.threadId === 'b' && entry.reason === 'another-thread-selected'))
  }

  const duplicate = decideBinding(base({
    existingBinding: { status: 'active', threadId: 'a', workspaceKey: WS_CANON, sessionId: SESSION },
    currentUserFact: { genericContinuation: true },
    eligibleOpenThreads: [thread('a'), thread('a', { title: 'Dup' }), thread('b')],
  }))
  assertShape(duplicate, 'none')
  assert.equal(duplicate.ruleId, R.NONE_EXISTING_TARGET_INELIGIBLE)
  assert.deepEqual(duplicate.excluded, [
    { threadId: 'a', reason: 'duplicate-thread-id' },
    { threadId: 'a', reason: 'duplicate-thread-id' },
    { threadId: 'b', reason: 'existing-binding-active' },
  ])
})

test('M2-BIND-07 malformed or contradictory existing binding markers fail closed', () => {
  const malformed = [
    { active: true, status: 'released', threadId: 'bound', workspaceKey: WS_CANON, sessionId: SESSION },
    { active: false, status: 'active', threadId: 'bound', workspaceKey: WS_CANON, sessionId: SESSION },
    { active: 'true', status: 'active', threadId: 'bound', workspaceKey: WS_CANON, sessionId: SESSION },
    { active: true, status: 'active', threadId: ' ', workspaceKey: WS_CANON, sessionId: SESSION },
    { status: 'active', threadId: 'bound', workspaceKey: '   ', sessionId: SESSION },
    { status: 'active', threadId: 'bound', workspaceKey: WS_CANON, sessionId: 7 },
  ]
  for (const existingBinding of malformed) {
    const decision = decideBinding(base({
      existingBinding,
      currentUserFact: { genericContinuation: true },
      eligibleOpenThreads: [thread('bound'), thread('other')],
    }))
    assertShape(decision, 'none')
    assert.equal(decision.ruleId, R.NONE_EXISTING_TARGET_INELIGIBLE)
    assert.equal(decision.reason, 'existing-binding-malformed')
    assert.deepEqual(decision.excluded, [
      { threadId: 'bound', reason: 'existing-binding-active' },
      { threadId: 'other', reason: 'existing-binding-active' },
    ])
  }
})

test('M2-BIND-08 hard eligibility rejects malformed/terminal/other-workspace/non-boolean records with explicit reasons', () => {
  const cases = [
    { name: 'non-object record', list: [null], excluded: [{ threadId: null, reason: 'invalid-thread-record' }] },
    { name: 'missing id', list: [omit(thread('x'), 'threadId')], excluded: [{ threadId: null, reason: 'missing-thread-id' }] },
    { name: 'whitespace id', list: [thread('  ')], excluded: [{ threadId: null, reason: 'missing-thread-id' }] },
    { name: 'duplicate id', list: [thread('x'), thread('x', { title: 'Dup' })], excluded: [{ threadId: 'x', reason: 'duplicate-thread-id' }, { threadId: 'x', reason: 'duplicate-thread-id' }] },
    { name: 'missing workspace', list: [omit(thread('x'), 'workspaceKey')], excluded: [{ threadId: 'x', reason: 'missing-thread-workspace' }] },
    { name: 'non-string workspace', list: [thread('x', { workspaceKey: 1 })], excluded: [{ threadId: 'x', reason: 'missing-thread-workspace' }] },
    { name: 'blank workspace', list: [thread('x', { workspaceKey: '   ' })], excluded: [{ threadId: 'x', reason: 'missing-thread-workspace' }] },
    { name: 'other workspace', list: [thread('x', { workspaceKey: OTHER_WS })], excluded: [{ threadId: 'x', reason: 'workspace-mismatch' }] },
    { name: 'workspace case differs', list: [thread('x', { workspaceKey: 'c:/work/Engram' })], excluded: [{ threadId: 'x', reason: 'workspace-mismatch' }] },
    { name: 'deleted flag', list: [thread('x', { deleted: true })], excluded: [{ threadId: 'x', reason: 'thread-deleted' }] },
    { name: 'isDeleted flag', list: [thread('x', { isDeleted: true })], excluded: [{ threadId: 'x', reason: 'thread-deleted' }] },
    { name: 'deletedAt', list: [thread('x', { deletedAt: '2026-01-01T00:00:00Z' })], excluded: [{ threadId: 'x', reason: 'thread-deleted' }] },
    { name: 'archived flag', list: [thread('x', { archived: true })], excluded: [{ threadId: 'x', reason: 'thread-archived' }] },
    { name: 'isArchived flag', list: [thread('x', { isArchived: true })], excluded: [{ threadId: 'x', reason: 'thread-archived' }] },
    { name: 'archivedAt', list: [thread('x', { archivedAt: 0 })], excluded: [{ threadId: 'x', reason: 'thread-archived' }] },
    { name: 'status archived', list: [thread('x', { status: 'archived' })], excluded: [{ threadId: 'x', reason: 'not-open' }] },
    { name: 'status closed', list: [thread('x', { status: 'closed' })], excluded: [{ threadId: 'x', reason: 'not-open' }] },
    { name: 'status missing', list: [omit(thread('x'), 'status')], excluded: [{ threadId: 'x', reason: 'not-open' }] },
    { name: 'status wrong type', list: [thread('x', { status: 1 })], excluded: [{ threadId: 'x', reason: 'not-open' }] },
    { name: 'resumable false', list: [thread('x', { resumable: false })], excluded: [{ threadId: 'x', reason: 'not-resumable' }] },
    { name: 'resumable missing', list: [omit(thread('x'), 'resumable')], excluded: [{ threadId: 'x', reason: 'not-resumable' }] },
    { name: 'resumable truthy number', list: [thread('x', { resumable: 1 })], excluded: [{ threadId: 'x', reason: 'not-resumable' }] },
    { name: 'resumable truthy string', list: [thread('x', { resumable: 'true' })], excluded: [{ threadId: 'x', reason: 'not-resumable' }] },
    { name: 'unfinished false', list: [thread('x', { hasUnfinishedWork: false })], excluded: [{ threadId: 'x', reason: 'not-unfinished' }] },
    { name: 'unfinished missing', list: [omit(thread('x'), 'hasUnfinishedWork')], excluded: [{ threadId: 'x', reason: 'not-unfinished' }] },
    { name: 'unfinished truthy number', list: [thread('x', { hasUnfinishedWork: 1 })], excluded: [{ threadId: 'x', reason: 'not-unfinished' }] },
    { name: 'unfinished truthy string', list: [thread('x', { hasUnfinishedWork: 'true' })], excluded: [{ threadId: 'x', reason: 'not-unfinished' }] },
    { name: 'exclusive invalid type', list: [thread('x', { exclusiveSessionId: 123 })], excluded: [{ threadId: 'x', reason: 'invalid-exclusive-session' }] },
    { name: 'exclusive other', list: [thread('x', { exclusiveSessionId: 'session-b' })], excluded: [{ threadId: 'x', reason: 'exclusive-by-another-session' }] },
    { name: 'exclusive other padded', list: [thread('x', { exclusiveSessionId: '  session-b  ' })], excluded: [{ threadId: 'x', reason: 'exclusive-by-another-session' }] },
  ]
  for (const item of cases) {
    for (const userFact of [{ genericContinuation: true }, { explicitThreadId: 'x' }, {}]) {
      const input = deepFreeze(base({ currentUserFact: userFact, eligibleOpenThreads: item.list }))
      const decision = decideBinding(input)
      assertShape(decision, 'none')
      assert.deepEqual(decision.excluded, item.excluded, item.name)
      assert.deepEqual(decision.candidates, [], item.name)
    }
  }
})

test('M2-BIND-09 strict true flags and only own/free exclusive window qualify', () => {
  for (const exclusiveSessionId of [undefined, null, '', '   ', SESSION, '  ' + SESSION + '  ']) {
    const decision = decideBinding(base({
      currentUserFact: { genericContinuation: true },
      eligibleOpenThreads: [thread('only', { exclusiveSessionId, deleted: false, archived: false, deletedAt: null, archivedAt: null, status: ' OPEN ' })],
    }))
    assertShape(decision, 'bind')
    assert.equal(decision.threadId, 'only')
    assert.equal(decision.ruleId, R.GENERIC_UNIQUE, String(exclusiveSessionId))
  }
})

test('M2-BIND-10 generic continuation binds only the single hard-eligible thread; all ineligible reasons are audited', () => {
  const threads = [
    thread('z-exclusive', { exclusiveSessionId: 'session-b' }),
    thread('y-unfinished', { hasUnfinishedWork: false }),
    thread('x-not-resumable', { resumable: false }),
    thread('w-archived', { archived: true }),
    thread('v-not-open', { status: 'closed' }),
    thread('u-foreign', { workspaceKey: OTHER_WS }),
    thread('m-no-ready', { hasUnfinishedWork: undefined }),
    thread('c-resumable-string', { resumable: 'true' }),
    thread('b-ready'),
  ]
  const input = deepFreeze(base({ currentUserFact: { genericContinuation: true }, eligibleOpenThreads: threads }))
  const decision = decideBinding(input)
  assertShape(decision, 'bind')
  assert.equal(decision.threadId, 'b-ready')
  assert.equal(decision.ruleId, R.GENERIC_UNIQUE)
  assert.equal(decision.candidates.length, 0)
  assert.deepEqual(decision.excluded, [
    { threadId: 'c-resumable-string', reason: 'not-resumable' },
    { threadId: 'm-no-ready', reason: 'not-unfinished' },
    { threadId: 'u-foreign', reason: 'workspace-mismatch' },
    { threadId: 'v-not-open', reason: 'not-open' },
    { threadId: 'w-archived', reason: 'thread-archived' },
    { threadId: 'x-not-resumable', reason: 'not-resumable' },
    { threadId: 'y-unfinished', reason: 'not-unfinished' },
    { threadId: 'z-exclusive', reason: 'exclusive-by-another-session' },
  ])
})

test('M2-BIND-11 generic continuation with zero hard-eligible threads binds none and never lists candidates', () => {
  const decision = decideBinding(base({
    currentUserFact: { genericContinuation: true },
    eligibleOpenThreads: [
      thread('e-exclusive', { exclusiveSessionId: 'session-b' }),
      thread('d-unfinished', { hasUnfinishedWork: false }),
      thread('c-resumable', { resumable: false }),
      thread('b-closed', { status: 'closed' }),
    ],
  }))
  assertShape(decision, 'none')
  assert.equal(decision.ruleId, R.NONE_GENERIC_NO_ELIGIBLE)
  assert.deepEqual(decision.candidates, [])
  assert.deepEqual(decision.excluded, [
    { threadId: 'b-closed', reason: 'not-open' },
    { threadId: 'c-resumable', reason: 'not-resumable' },
    { threadId: 'd-unfinished', reason: 'not-unfinished' },
    { threadId: 'e-exclusive', reason: 'exclusive-by-another-session' },
  ])
})

test('M2-BIND-12 multiple hard-eligible threads always produce a sorted candidate list, never a guessed top-one', () => {
  const ineligible = thread('z-held', { exclusiveSessionId: 'session-b' })
  const eligible = [
    thread('t2', { title: '  Second  ', updatedAt: '2026-12-19T00:00:00Z', score: 999 }),
    thread('t10', { title: undefined }),
    thread('A', { title: '' }),
    thread('a', { title: 'lower a' }),
  ]
  const expectedCandidates = [
    { threadId: 'A' },
    { threadId: 'a', title: 'lower a' },
    { threadId: 't10' },
    { threadId: 't2', title: 'Second' },
  ]
  const expectedExcluded = [{ threadId: 'z-held', reason: 'exclusive-by-another-session' }]
  const orders = [[0, 1, 2, 3], [3, 2, 1, 0], [1, 3, 0, 2], [2, 0, 3, 1]]
  for (const order of orders) {
    const list = [...order.map((index) => eligible[index]), ineligible]
    const withGeneric = decideBinding(base({ currentUserFact: { genericContinuation: true }, eligibleOpenThreads: list }))
    assertShape(withGeneric, 'candidates')
    assert.equal(withGeneric.ruleId, R.CANDIDATES_MULTIPLE)
    assert.deepEqual(withGeneric.candidates, expectedCandidates)
    assert.deepEqual(withGeneric.excluded, expectedExcluded)

    const withoutGeneric = decideBinding(base({ currentUserFact: { genericContinuation: false }, eligibleOpenThreads: list }))
    assertShape(withoutGeneric, 'candidates')
    assert.equal(withoutGeneric.ruleId, R.CANDIDATES_MULTIPLE)
    assert.notEqual(withoutGeneric.reason, withGeneric.reason)
    assert.deepEqual(withoutGeneric.candidates, expectedCandidates)
    assert.deepEqual(withoutGeneric.excluded, expectedExcluded)
  }
})

test('M2-BIND-13 a single eligible thread is never bound without high-confidence evidence, including new-goal cases', () => {
  for (const currentUserFact of [{}, { genericContinuation: false }, { genericContinuation: 'true' }, { genericContinuation: 1 }, { score: 100, top1: true }]) {
    const decision = decideBinding(base({ currentUserFact, eligibleOpenThreads: [thread('only', { score: 0.99, updatedAt: 'now' })] }))
    assertShape(decision, 'none')
    assert.equal(decision.ruleId, R.NONE_NO_EVIDENCE)
    assert.deepEqual(decision.candidates, [])
    assert.deepEqual(decision.excluded, [{ threadId: 'only', reason: 'no-high-confidence-binding-evidence' }])
  }
  for (const conflictField of BIND_CONFLICT_FIELDS) {
    for (const genericContinuation of [undefined, true]) {
      const userFact = { [conflictField]: true }
      if (genericContinuation !== undefined) userFact.genericContinuation = genericContinuation
      const decision = decideBinding(base({ currentUserFact: userFact, eligibleOpenThreads: [thread('only')] }))
      assertShape(decision, 'none')
      assert.equal(decision.ruleId, R.NONE_CONFLICT, conflictField)
      assert.deepEqual(decision.candidates, [])
      assert.deepEqual(decision.excluded, [{ threadId: 'only', reason: 'user-conflict-blocks-auto-binding' }])
    }
  }
  for (const conflictField of BIND_CONFLICT_FIELDS) {
    const decision = decideBinding(base({
      currentUserFact: { [conflictField]: true, genericContinuation: true },
      eligibleOpenThreads: [thread('a'), thread('b')],
    }))
    assertShape(decision, 'none')
    assert.equal(decision.ruleId, R.NONE_CONFLICT)
    assert.deepEqual(decision.candidates, [])
  }
})

test('M2-BIND-14 official resume evidence must be verified===true and is unique/scoped', () => {
  for (const verified of [undefined, false, null, 'true', 1, {}]) {
    const resumeFact = verified === undefined ? { threadId: 'b' } : { verified, threadId: 'b' }
    const decision = decideBinding(base({ resumeFact, eligibleOpenThreads: [thread('a'), thread('b')] }))
    assertShape(decision, 'candidates')
    assert.equal(decision.ruleId, R.CANDIDATES_MULTIPLE)
    assert.ok(!Object.prototype.hasOwnProperty.call(decision, 'threadId'))
  }
  for (const badFact of [{ verified: true }, { verified: true, threadId: '' }, { verified: true, threadId: '   ' }, { verified: true, threadId: 7 }, { verified: true, threadId: 'b', workspaceKey: OTHER_WS }, { verified: true, threadId: 'b', workspaceKey: '   ' }]) {
    const decision = decideBinding(base({ resumeFact: badFact, eligibleOpenThreads: [thread('a'), thread('b')] }))
    assertShape(decision, 'none')
    assert.equal(decision.ruleId, R.NONE_RESUME_INVALID)
    assert.deepEqual(decision.candidates, [])
    assert.deepEqual(decision.excluded, [
      { threadId: 'a', reason: 'resume-evidence-invalid' },
      { threadId: 'b', reason: 'resume-evidence-invalid' },
    ])
  }
  const equivalent = decideBinding(base({
    resumeFact: { verified: true, threadId: ' b ', workspaceKey: 'C:' + BS + BS + 'Work' + BS + 'Engram' + BS },
    eligibleOpenThreads: [thread('a'), thread('b'), thread('c')],
  }))
  assertShape(equivalent, 'bind')
  assert.equal(equivalent.threadId, 'b')
  assert.equal(equivalent.ruleId, R.VERIFIED_RESUME)
  assert.deepEqual(equivalent.excluded, [
    { threadId: 'a', reason: 'another-thread-selected' },
    { threadId: 'c', reason: 'another-thread-selected' },
  ])
})

test('M2-BIND-15 verified resume target must itself be hard eligible; without a direct pointer it never falls through', () => {
  const cases = [
    { name: 'missing', target: null, reason: null },
    { name: 'archived flag', target: thread('a', { archived: true }), reason: 'thread-archived' },
    { name: 'closed', target: thread('a', { status: 'closed' }), reason: 'not-open' },
    { name: 'not resumable', target: thread('a', { resumable: false }), reason: 'not-resumable' },
    { name: 'no unfinished work', target: thread('a', { hasUnfinishedWork: false }), reason: 'not-unfinished' },
    { name: 'exclusive other', target: thread('a', { exclusiveSessionId: 'session-b' }), reason: 'exclusive-by-another-session' },
    { name: 'other workspace', target: thread('a', { workspaceKey: OTHER_WS }), reason: 'workspace-mismatch' },
  ]
  for (const item of cases) {
    const list = item.target === null ? [thread('b')] : [thread('b'), item.target]
    const decision = decideBinding(base({
      resumeFact: { verified: true, threadId: 'a' },
      currentUserFact: { genericContinuation: true },
      eligibleOpenThreads: list,
    }))
    assertShape(decision, 'none')
    assert.equal(decision.ruleId, R.NONE_RESUME_TARGET_INELIGIBLE, item.name)
    assert.deepEqual(decision.candidates, [])
    const excluded = excludedMap(decision)
    if (item.reason !== null) assert.deepEqual(excluded.get('a'), [item.reason], item.name)
    assert.deepEqual(excluded.get('b'), ['resume-target-not-in-pointer-eligible-set'], item.name)
    assert.deepEqual(decision.evidence, [], item.name)
  }

  // A verified event naming an unusable/out-of-scope target is not a valid
  // competing authority. With no valid official target a direct user pointer
  // still binds; correction never vetoes that direct pointer. An ambiguous
  // official name never gets guessed and never suppresses the valid pointer.
  for (const item of cases) {
    for (const correction of [undefined, false, true]) {
      const list = item.target === null ? [thread('b')] : [thread('b'), item.target]
      const decision = decideBinding(base({
        resumeFact: { verified: true, threadId: 'a' },
        currentUserFact: { explicitThreadId: 'b', genericContinuation: true, ...(correction === undefined ? {} : { correction }) },
        eligibleOpenThreads: list,
      }))
      assertShape(decision, 'bind', item.name)
      assert.equal(decision.threadId, 'b', item.name)
      assert.equal(decision.ruleId, R.EXPLICIT_THREAD, item.name)
      assert.deepEqual(decision.candidates, [], item.name)
      assert.deepEqual(decision.evidence, [{ source: 'explicitThreadId', threadId: 'b' }], item.name)
    }
  }
  const emptyOfficial = decideBinding(base({
    resumeFact: { verified: true, threadId: '   ' },
    currentUserFact: { explicitThreadId: 'b' },
    eligibleOpenThreads: [thread('a'), thread('b')],
  }))
  assertShape(emptyOfficial, 'bind')
  assert.equal(emptyOfficial.threadId, 'b')
  assert.deepEqual(emptyOfficial.evidence, [{ source: 'explicitThreadId', threadId: 'b' }])
  const duplicateOfficial = decideBinding(base({
    resumeFact: { verified: true, threadId: 'a' },
    currentUserFact: { resumeToken: 'tok-b' },
    eligibleOpenThreads: [thread('a'), thread('a'), thread('b', { resumeToken: 'tok-b' })],
  }))
  assertShape(duplicateOfficial, 'bind')
  assert.equal(duplicateOfficial.threadId, 'b')
  assert.equal(duplicateOfficial.ruleId, R.RESUME_TOKEN)
  assert.deepEqual(duplicateOfficial.evidence, [{ source: 'resumeToken', threadId: 'b' }])
})

test('M2-BIND-16 hard conflicts block verified resume and generic; correction never vetoes official or direct binding', () => {
  const officialBlockers = ['newGoal', 'newTask', 'negatesContinuation']
  for (const conflictField of officialBlockers) {
    const decision = decideBinding(base({
      resumeFact: { verified: true, threadId: 'a' },
      currentUserFact: { [conflictField]: true, genericContinuation: true },
      eligibleOpenThreads: [thread('a'), thread('b')],
    }))
    assertShape(decision, 'none')
    assert.equal(decision.ruleId, R.NONE_CONFLICT, conflictField)
    assert.deepEqual(decision.candidates, [])
    assert.deepEqual(decision.excluded, [
      { threadId: 'a', reason: 'user-conflict-blocks-auto-binding' },
      { threadId: 'b', reason: 'user-conflict-blocks-auto-binding' },
    ])
  }
  // Correction is not a veto of verified official resume: it asks the ledger to
  // revise the same thread, not to discard the official resume fact.
  for (const currentUserFact of [{ correction: true }, { correction: true, genericContinuation: true }]) {
    const officialCorrection = decideBinding(base({
      resumeFact: { verified: true, threadId: 'a' },
      currentUserFact,
      eligibleOpenThreads: [thread('a'), thread('b')],
    }))
    assertShape(officialCorrection, 'bind')
    assert.equal(officialCorrection.threadId, 'a')
    assert.equal(officialCorrection.ruleId, R.VERIFIED_RESUME)
    assert.deepEqual(officialCorrection.candidates, [])
    assert.deepEqual(officialCorrection.evidence, [{ source: 'verifiedResume', threadId: 'a' }])
    assert.deepEqual(officialCorrection.excluded, [{ threadId: 'b', reason: 'another-thread-selected' }])
  }
  // Correction still blocks an unbound generic continuation with no official fact.
  const genericCorrection = decideBinding(base({
    currentUserFact: { correction: true, genericContinuation: true },
    eligibleOpenThreads: [thread('a')],
  }))
  assertShape(genericCorrection, 'none')
  assert.equal(genericCorrection.ruleId, R.NONE_CONFLICT)
  assert.deepEqual(genericCorrection.excluded, [{ threadId: 'a', reason: 'user-conflict-blocks-auto-binding' }])
  // No valid official target: correction neither revives generic nor masks the real reason.
  const invalidOfficialCorrection = decideBinding(base({
    resumeFact: { verified: true, threadId: 'missing' },
    currentUserFact: { correction: true, genericContinuation: true },
    eligibleOpenThreads: [thread('a')],
  }))
  assertShape(invalidOfficialCorrection, 'none')
  assert.equal(invalidOfficialCorrection.ruleId, R.NONE_RESUME_TARGET_INELIGIBLE)
  const malformedOfficialCorrection = decideBinding(base({
    resumeFact: { verified: true, threadId: '   ' },
    currentUserFact: { correction: true, genericContinuation: true },
    eligibleOpenThreads: [thread('a')],
  }))
  assertShape(malformedOfficialCorrection, 'none')
  assert.equal(malformedOfficialCorrection.ruleId, R.NONE_RESUME_INVALID)
  const correctionExplicit = decideBinding(base({
    resumeFact: { verified: true, threadId: 'a' },
    currentUserFact: { correction: true, explicitThreadId: 'b' },
    eligibleOpenThreads: [thread('a'), thread('b')],
  }))
  assertShape(correctionExplicit, 'none')
  assert.equal(correctionExplicit.ruleId, R.CONFLICTING_AUTHORITIES)
  assert.equal(correctionExplicit.reason, 'conflicting-resume-authorities')
  assert.deepEqual(correctionExplicit.evidence, [
    { source: 'verifiedResume', threadId: 'a' },
    { source: 'explicitThreadId', threadId: 'b' },
  ])
  assert.deepEqual(correctionExplicit.excluded, [
    { threadId: 'a', reason: 'conflicting-resume-authorities' },
    { threadId: 'b', reason: 'conflicting-resume-authorities' },
  ])

  const correctionToken = decideBinding(base({
    resumeFact: { verified: true, threadId: 'a' },
    currentUserFact: { correction: true, resumeToken: 'token-b' },
    eligibleOpenThreads: [thread('a'), thread('b', { resumeToken: 'token-b' })],
  }))
  assertShape(correctionToken, 'none')
  assert.equal(correctionToken.ruleId, R.CONFLICTING_AUTHORITIES)
  assert.deepEqual(correctionToken.evidence, [
    { source: 'verifiedResume', threadId: 'a' },
    { source: 'resumeToken', threadId: 'b' },
  ])

  // Correction is not itself a second positive authority. Without a valid
  // official target it does not veto the user's direct pointer.
  const directOnly = decideBinding(base({
    resumeFact: { verified: false, threadId: 'a' },
    currentUserFact: { correction: true, explicitThreadId: 'b' },
    eligibleOpenThreads: [thread('a'), thread('b')],
  }))
  assertShape(directOnly, 'bind')
  assert.equal(directOnly.threadId, 'b')
  assert.equal(directOnly.ruleId, R.EXPLICIT_THREAD)
  assert.deepEqual(directOnly.evidence, [{ source: 'explicitThreadId', threadId: 'b' }])
})

test('M2-BIND-17 explicitThreadId binds only the exact unique hard-eligible thread and correction does not veto it', () => {
  for (const correction of [undefined, false, true]) {
    const currentUserFact = { explicitThreadId: ' b ', ...(correction === undefined ? {} : { correction }) }
    const decision = decideBinding(base({
      resumeFact: { verified: false, threadId: 'a' },
      currentUserFact,
      eligibleOpenThreads: [thread('a'), thread('c'), thread('b')],
    }))
    assertShape(decision, 'bind')
    assert.equal(decision.threadId, 'b')
    assert.equal(decision.ruleId, R.EXPLICIT_THREAD)
    assert.deepEqual(decision.excluded, [
      { threadId: 'a', reason: 'another-thread-selected' },
      { threadId: 'c', reason: 'another-thread-selected' },
    ])
  }
  for (const conflictField of ['newGoal', 'newTask', 'negatesContinuation']) {
    const decision = decideBinding(base({
      currentUserFact: { [conflictField]: true, explicitThreadId: 'b' },
      eligibleOpenThreads: [thread('a'), thread('b')],
    }))
    assertShape(decision, 'none')
    assert.equal(decision.ruleId, R.NONE_CONFLICT)
    assert.deepEqual(decision.candidates, [])
  }
  const caseMismatch = decideBinding(base({ currentUserFact: { explicitThreadId: 'b' }, eligibleOpenThreads: [thread('B'), thread('a')] }))
  assertShape(caseMismatch, 'none')
  assert.equal(caseMismatch.ruleId, R.NONE_USER_POINTER_TARGET_INELIGIBLE)
  assert.deepEqual(caseMismatch.candidates, [])
})

test('M2-BIND-18 explicitThreadId never binds a missing/ineligible target or guesses another, even with the same title', () => {
  const cases = [
    { name: 'missing', target: null, reason: null },
    { name: 'archived', target: thread('a', { archived: true }), reason: 'thread-archived' },
    { name: 'closed', target: thread('a', { status: 'closed' }), reason: 'not-open' },
    { name: 'not resumable', target: thread('a', { resumable: false }), reason: 'not-resumable' },
    { name: 'not unfinished', target: thread('a', { hasUnfinishedWork: false }), reason: 'not-unfinished' },
    { name: 'exclusive other', target: thread('a', { exclusiveSessionId: 'session-b' }), reason: 'exclusive-by-another-session' },
    { name: 'foreign workspace', target: thread('a', { workspaceKey: OTHER_WS }), reason: 'workspace-mismatch' },
  ]
  for (const item of cases) {
    const list = item.target === null ? [thread('b', { title: 'Same title' }), thread('c', { title: 'Same title' })] : [item.target, thread('b', { title: 'Same title' })]
    const decision = decideBinding(base({
      currentUserFact: { explicitThreadId: 'a', genericContinuation: true },
      eligibleOpenThreads: list,
    }))
    assertShape(decision, 'none')
    assert.equal(decision.ruleId, R.NONE_USER_POINTER_TARGET_INELIGIBLE, item.name)
    assert.deepEqual(decision.candidates, [])
    const excluded = excludedMap(decision)
    if (item.reason !== null) assert.deepEqual(excluded.get('a'), [item.reason], item.name)
    assert.deepEqual(excluded.get('b'), ['user-pointer-target-not-hard-eligible'], item.name)
    if (item.target === null) assert.deepEqual(excluded.get('c'), ['user-pointer-target-not-hard-eligible'], item.name)
  }
})

test('M2-BIND-19 malformed explicit pointers fail closed; null is absence', () => {
  for (const explicitThreadId of ['', '   ', 7, false, ['a']]) {
    const decision = decideBinding(base({ currentUserFact: { explicitThreadId, genericContinuation: true }, eligibleOpenThreads: [thread('a')] }))
    assertShape(decision, 'none')
    assert.equal(decision.ruleId, R.NONE_USER_POINTER_INVALID)
    assert.deepEqual(decision.excluded, [{ threadId: 'a', reason: 'user-pointer-invalid' }])
  }
  const absent = decideBinding(base({ currentUserFact: { explicitThreadId: null, genericContinuation: true }, eligibleOpenThreads: [thread('a')] }))
  assertShape(absent, 'bind')
  assert.equal(absent.ruleId, R.GENERIC_UNIQUE)
  assert.equal(absent.threadId, 'a')
})

test('M2-BIND-20 resumeToken resolves only a unique non-empty token from resumeToken or resumeTokens', () => {
  const direct = decideBinding(base({
    currentUserFact: { resumeToken: ' tok-A ' },
    eligibleOpenThreads: [
      thread('other1', { resumeToken: 'tok-B' }),
      thread('target', { resumeToken: 'tok-A' }),
      thread('other2', { resumeTokens: ['tok-C'] }),
    ],
  }))
  assertShape(direct, 'bind')
  assert.equal(direct.threadId, 'target')
  assert.equal(direct.ruleId, R.RESUME_TOKEN)
  assert.deepEqual(direct.excluded, [
    { threadId: 'other1', reason: 'another-thread-selected' },
    { threadId: 'other2', reason: 'another-thread-selected' },
  ])

  const listed = decideBinding(base({
    currentUserFact: { resumeToken: 'tok-B' },
    eligibleOpenThreads: [thread('target', { resumeTokens: ['ignored', ' tok-B ', 'tok-B'] }), thread('other', { resumeToken: 'tok-X' })],
  }))
  assertShape(listed, 'bind')
  assert.equal(listed.threadId, 'target')
  assert.equal(listed.ruleId, R.RESUME_TOKEN)

  const bothFieldsSameThread = decideBinding(base({
    currentUserFact: { resumeToken: 'same' },
    eligibleOpenThreads: [thread('target', { resumeToken: 'same', resumeTokens: ['same', 'same'] }), thread('other', { resumeToken: 'else' })],
  }))
  assertShape(bothFieldsSameThread, 'bind')
  assert.equal(bothFieldsSameThread.threadId, 'target')

  const caseSensitive = decideBinding(base({
    currentUserFact: { resumeToken: 'TOK-A' },
    eligibleOpenThreads: [thread('target', { resumeToken: 'tok-A' }), thread('other')],
  }))
  assertShape(caseSensitive, 'none')
  assert.equal(caseSensitive.ruleId, R.NONE_USER_POINTER_TARGET_INELIGIBLE)
  assert.deepEqual(caseSensitive.candidates, [])

  for (const resumeToken of ['', '   ', 7, false, ['tok']]) {
    const invalid = decideBinding(base({ currentUserFact: { resumeToken, genericContinuation: true }, eligibleOpenThreads: [thread('a')] }))
    assertShape(invalid, 'none')
    assert.equal(invalid.ruleId, R.NONE_USER_POINTER_INVALID)
    assert.deepEqual(invalid.candidates, [])
  }
})

test('M2-BIND-21 ambiguous resumeToken yields matching legal candidates only and never binds', () => {
  const decision = decideBinding(base({
    currentUserFact: { resumeToken: ' shared ' },
    eligibleOpenThreads: [
      thread('d-closed', { status: 'closed', resumeToken: 'shared' }),
      thread('c-other', { resumeToken: 'different' }),
      thread('b-list', { resumeTokens: ['shared', 'x'] }),
      thread('a-direct', { resumeToken: 'shared' }),
    ],
  }))
  assertShape(decision, 'candidates')
  assert.equal(decision.ruleId, R.CANDIDATES_AMBIGUOUS_TOKEN)
  assert.deepEqual(decision.candidates, [
    { threadId: 'a-direct', title: 'Title a-direct' },
    { threadId: 'b-list', title: 'Title b-list' },
  ])
  assert.deepEqual(decision.excluded, [
    { threadId: 'c-other', reason: 'token-does-not-identify-one-thread' },
    { threadId: 'd-closed', reason: 'not-open' },
  ])

  const oneLegalButReused = decideBinding(base({
    currentUserFact: { resumeToken: 'reused' },
    eligibleOpenThreads: [thread('a-live', { resumeToken: 'reused' }), thread('z-archived', { status: 'archived', resumeToken: 'reused' })],
  }))
  assertShape(oneLegalButReused, 'candidates')
  assert.equal(oneLegalButReused.ruleId, R.CANDIDATES_AMBIGUOUS_TOKEN)
  assert.deepEqual(oneLegalButReused.candidates, [{ threadId: 'a-live', title: 'Title a-live' }])
  assert.deepEqual(oneLegalButReused.excluded, [{ threadId: 'z-archived', reason: 'not-open' }])

  const noLegal = decideBinding(base({
    currentUserFact: { resumeToken: 'reused', genericContinuation: true },
    eligibleOpenThreads: [thread('a-archived', { archived: true, resumeToken: 'reused' }), thread('b-archived', { archived: true, resumeToken: 'reused' }), thread('c-other')],
  }))
  assertShape(noLegal, 'none')
  assert.equal(noLegal.ruleId, R.NONE_USER_POINTER_TARGET_INELIGIBLE)
  assert.deepEqual(noLegal.candidates, [])
})

test('M2-BIND-22 explicitThreadId and resumeToken together must agree; token ambiguity is never short-circuited', () => {
  const agree = decideBinding(base({
    currentUserFact: { explicitThreadId: 'a', resumeToken: 'tok-a' },
    eligibleOpenThreads: [thread('a', { resumeToken: 'tok-a' }), thread('b')],
  }))
  assertShape(agree, 'bind')
  assert.equal(agree.threadId, 'a')
  assert.equal(agree.ruleId, R.EXPLICIT_THREAD)
  assert.deepEqual(agree.excluded, [{ threadId: 'b', reason: 'another-thread-selected' }])

  const disagree = decideBinding(base({
    currentUserFact: { explicitThreadId: 'a', resumeToken: 'tok-b' },
    eligibleOpenThreads: [thread('a', { resumeToken: 'tok-a' }), thread('b', { resumeToken: 'tok-b' })],
  }))
  assertShape(disagree, 'none')
  assert.equal(disagree.ruleId, R.NONE_USER_POINTER_CONFLICT)
  assert.deepEqual(disagree.candidates, [])
  assert.deepEqual(disagree.excluded, [
    { threadId: 'a', reason: 'user-pointers-conflict' },
    { threadId: 'b', reason: 'user-pointers-conflict' },
  ])

  const unknownToken = decideBinding(base({
    currentUserFact: { explicitThreadId: 'a', resumeToken: 'missing' },
    eligibleOpenThreads: [thread('a'), thread('b')],
  }))
  assertShape(unknownToken, 'none')
  assert.equal(unknownToken.ruleId, R.NONE_USER_POINTER_CONFLICT)
  assert.deepEqual(unknownToken.candidates, [])

  const ambiguousIncludingExplicit = decideBinding(base({
    currentUserFact: { explicitThreadId: 'a', resumeToken: 'shared' },
    eligibleOpenThreads: [thread('a', { resumeToken: 'shared' }), thread('b', { resumeTokens: ['shared'] }), thread('c')],
  }))
  assertShape(ambiguousIncludingExplicit, 'candidates')
  assert.equal(ambiguousIncludingExplicit.ruleId, R.CANDIDATES_AMBIGUOUS_TOKEN)
  assert.deepEqual(ambiguousIncludingExplicit.candidates, [
    { threadId: 'a', title: 'Title a' },
    { threadId: 'b', title: 'Title b' },
  ])
  assert.deepEqual(ambiguousIncludingExplicit.excluded, [{ threadId: 'c', reason: 'token-does-not-identify-one-thread' }])

  const invalidOne = decideBinding(base({
    currentUserFact: { explicitThreadId: '   ', resumeToken: 'tok-a' },
    eligibleOpenThreads: [thread('a', { resumeToken: 'tok-a' })],
  }))
  assertShape(invalidOne, 'none')
  assert.equal(invalidOne.ruleId, R.NONE_USER_POINTER_INVALID)
})

test('M2-BIND-23 malformed top-level inputs fail closed with a well-formed decision and no throw', () => {
  for (const input of [null, [], 'x', 1]) {
    const decision = decideBinding(input)
    assertShape(decision, 'none')
    assert.equal(decision.ruleId, R.NONE_INVALID_INPUT)
    assert.deepEqual(decision.candidates, [])
    assert.deepEqual(decision.excluded, [])
  }
  for (const input of [{}, { workspaceKey: WS }, { workspaceKey: '', sessionId: SESSION }, { workspaceKey: WS, sessionId: '  ' }, { workspaceKey: 1, sessionId: SESSION }]) {
    const decision = decideBinding(input)
    assertShape(decision, 'none')
    assert.equal(decision.ruleId, R.NONE_INVALID_CONTEXT)
  }
  const badThreads = decideBinding(base({ eligibleOpenThreads: null }))
  assertShape(badThreads, 'none')
  assert.equal(badThreads.ruleId, R.NONE_INVALID_INPUT)
  const objThreads = decideBinding(base({ eligibleOpenThreads: {} }))
  assertShape(objThreads, 'none')
  assert.equal(objThreads.ruleId, R.NONE_INVALID_INPUT)
  const badFact = decideBinding(base({ currentUserFact: ['genericContinuation'], eligibleOpenThreads: [thread('a')] }))
  assertShape(badFact, 'none')
  assert.equal(badFact.ruleId, R.NONE_INVALID_INPUT)
  assert.deepEqual(badFact.excluded, [{ threadId: 'a', reason: 'user-fact-invalid' }])
})

test('M2-BIND-24 decisions are pure: frozen inputs are unchanged, only strict conflicts count, and no time/score/top1 shortcuts exist', () => {
  const input = deepFreeze(base({
    workspaceKey: WS_CANON + '/',
    existingBinding: null,
    resumeFact: { verified: false, threadId: 'b' },
    currentUserFact: { genericContinuation: true, newGoal: false, newTask: 'true', correction: 1, negatesContinuation: 0 },
    eligibleOpenThreads: [
      thread('hot-recent', { status: 'closed', score: 1000000, updatedAt: '2099-12-31T23:59:59Z', lastUsedAt: '2099-12-31T23:59:59Z' }),
      thread('cold-real', { score: -1, updatedAt: '1970-01-01T00:00:00Z' }),
    ],
  }))
  const before = JSON.stringify(input)
  const first = decideBinding(input)
  const second = decideBinding(input)
  assert.deepEqual(first, second)
  assert.equal(JSON.stringify(input), before)
  assertShape(first, 'bind')
  assert.equal(first.threadId, 'cold-real')
  assert.equal(first.ruleId, R.GENERIC_UNIQUE)
  assert.deepEqual(first.excluded, [{ threadId: 'hot-recent', reason: 'not-open' }])
  assert.ok(Object.isFrozen(input) && Object.isFrozen(input.eligibleOpenThreads) && Object.isFrozen(input.eligibleOpenThreads[0]))
})

test('M2-BIND-25 validateExplicitSelection accepts only exact candidate membership in a valid normalized context', () => {
  const input = deepFreeze({ candidateThreadIds: ['thread-b', 'thread-a'], selectedThreadId: ' thread-a ', workspaceKey: WS, sessionId: ' ' + SESSION + ' ' })
  const result = validateExplicitSelection(input)
  assert.deepEqual(result, { ok: true, threadId: 'thread-a', workspaceKey: WS_CANON, sessionId: SESSION })
  for (const selectedThreadId of ['thread-b', 'thread-a']) {
    assert.equal(validateExplicitSelection({ ...input, selectedThreadId }).ok, true)
  }
  for (const selectedThreadId of ['thread-c', 'thread-A', 'thread', 'thread-a-extra', 'a', '', '   ', 7, null, ['thread-a']]) {
    const rejected = validateExplicitSelection({ ...input, selectedThreadId })
    assert.equal(rejected.ok, false)
    assert.equal(typeof rejected.reason, 'string')
    assert.equal('threadId' in rejected, false)
  }
  assert.deepEqual(validateExplicitSelection({ ...input, selectedThreadId: 'thread-c' }), { ok: false, reason: BIND_SELECTION_REASONS.NOT_A_CANDIDATE })
})

test('M2-BIND-26 validateExplicitSelection rejects malformed/empty/duplicate candidate lists and invalid scope', () => {
  const good = { candidateThreadIds: ['a'], selectedThreadId: 'a', workspaceKey: WS, sessionId: SESSION }
  assert.equal(validateExplicitSelection(good).ok, true)
  const cases = [
    { input: null, reason: BIND_SELECTION_REASONS.INVALID_ARGUMENTS },
    { input: [], reason: BIND_SELECTION_REASONS.INVALID_ARGUMENTS },
    { input: { ...good, candidateThreadIds: [], selectedThreadId: 'a' }, reason: BIND_SELECTION_REASONS.EMPTY_CANDIDATE_LIST },
    { input: { ...good, candidateThreadIds: 'a' }, reason: BIND_SELECTION_REASONS.INVALID_CANDIDATE_LIST },
    { input: { ...good, candidateThreadIds: [null] }, reason: BIND_SELECTION_REASONS.INVALID_CANDIDATE_LIST },
    { input: { ...good, candidateThreadIds: [7] }, reason: BIND_SELECTION_REASONS.INVALID_CANDIDATE_LIST },
    { input: { ...good, candidateThreadIds: ['a', '   '] }, reason: BIND_SELECTION_REASONS.INVALID_CANDIDATE_LIST },
    { input: { ...good, candidateThreadIds: ['a', 'a'] }, reason: BIND_SELECTION_REASONS.DUPLICATE_CANDIDATE },
    { input: { ...good, candidateThreadIds: [' a ', 'a'] }, reason: BIND_SELECTION_REASONS.DUPLICATE_CANDIDATE },
    { input: { ...good, selectedThreadId: 1 }, reason: BIND_SELECTION_REASONS.INVALID_SELECTED },
    { input: { ...good, workspaceKey: '' }, reason: BIND_SELECTION_REASONS.INVALID_WORKSPACE },
    { input: { ...good, workspaceKey: 7 }, reason: BIND_SELECTION_REASONS.INVALID_WORKSPACE },
    { input: { ...good, sessionId: '   ' }, reason: BIND_SELECTION_REASONS.INVALID_SESSION },
    { input: { ...good, sessionId: null }, reason: BIND_SELECTION_REASONS.INVALID_SESSION },
  ]
  for (const item of cases) {
    const result = validateExplicitSelection(item.input)
    assert.deepEqual(result, { ok: false, reason: item.reason })
  }
})

test('M2-BIND-27 decideBinding candidates feed explicit selection; archived/foreign/held threads never become selectable', () => {
  const decision = decideBinding(base({
    currentUserFact: { genericContinuation: true },
    eligibleOpenThreads: [
      thread('b'),
      thread('a'),
      thread('archived', { status: 'archived' }),
      thread('foreign', { workspaceKey: OTHER_WS }),
      thread('held', { exclusiveSessionId: 'session-b' }),
    ],
  }))
  assertShape(decision, 'candidates')
  const candidateThreadIds = decision.candidates.map((candidate) => candidate.threadId)
  assert.deepEqual(candidateThreadIds, ['a', 'b'])
  assert.equal(validateExplicitSelection({ candidateThreadIds, selectedThreadId: 'a', workspaceKey: WS, sessionId: SESSION }).ok, true)
  assert.equal(validateExplicitSelection({ candidateThreadIds, selectedThreadId: 'b', workspaceKey: WS, sessionId: SESSION }).ok, true)
  for (const outsider of ['archived', 'foreign', 'held', 'c']) {
    const rejected = validateExplicitSelection({ candidateThreadIds, selectedThreadId: outsider, workspaceKey: WS, sessionId: SESSION })
    assert.equal(rejected.ok, false)
    assert.equal(rejected.reason, BIND_SELECTION_REASONS.NOT_A_CANDIDATE)
  }
})

test('M2-BIND-28 multiple high-confidence authorities bind only on agreement; disagreement fails closed with both sides audited', () => {
  const pool = () => [
    thread('a', { resumeToken: 'tok-a' }),
    thread('b', { resumeToken: 'tok-b' }),
    thread('c'),
  ]
  const officialA = { verified: true, threadId: ' a ' }
  const agreements = [
    { name: 'official alone', resumeFact: officialA, fact: {}, evidence: [{ source: 'verifiedResume', threadId: 'a' }] },
    { name: 'official plus correction alone', resumeFact: officialA, fact: { correction: true }, evidence: [{ source: 'verifiedResume', threadId: 'a' }] },
    { name: 'official plus correction and generic still official', resumeFact: officialA, fact: { correction: true, genericContinuation: true }, evidence: [{ source: 'verifiedResume', threadId: 'a' }] },
    { name: 'official plus generic still official', resumeFact: officialA, fact: { genericContinuation: true }, evidence: [{ source: 'verifiedResume', threadId: 'a' }] },
    { name: 'official plus explicit agreement', resumeFact: officialA, fact: { explicitThreadId: ' a ' }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'explicitThreadId', threadId: 'a' }] },
    { name: 'official plus token agreement', resumeFact: officialA, fact: { resumeToken: ' tok-a ' }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'resumeToken', threadId: 'a' }] },
    { name: 'all three agree', resumeFact: officialA, fact: { explicitThreadId: 'a', resumeToken: 'tok-a', genericContinuation: true }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'explicitThreadId', threadId: 'a' }, { source: 'resumeToken', threadId: 'a' }] },
    { name: 'correction plus unanimous direct pointer and official', resumeFact: officialA, fact: { correction: true, explicitThreadId: 'a', resumeToken: 'tok-a' }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'explicitThreadId', threadId: 'a' }, { source: 'resumeToken', threadId: 'a' }] },
    { name: 'null pointer is absent agreement', resumeFact: officialA, fact: { explicitThreadId: null, resumeToken: null }, evidence: [{ source: 'verifiedResume', threadId: 'a' }] },
  ]
  for (const item of agreements) {
    const decision = decideBinding(base({ resumeFact: item.resumeFact, currentUserFact: item.fact, eligibleOpenThreads: pool() }))
    assertShape(decision, 'bind', item.name)
    assert.equal(decision.threadId, 'a', item.name)
    assert.equal(decision.ruleId, R.VERIFIED_RESUME, item.name)
    assert.deepEqual(decision.candidates, [], item.name)
    assert.deepEqual(decision.evidence, item.evidence, item.name)
    assert.deepEqual(decision.excluded, [
      { threadId: 'b', reason: 'another-thread-selected' },
      { threadId: 'c', reason: 'another-thread-selected' },
    ], item.name)
  }

  const disagreements = [
    { name: 'official differs from explicit', fact: { explicitThreadId: 'b' }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'explicitThreadId', threadId: 'b' }] },
    { name: 'official differs from token', fact: { resumeToken: 'tok-b' }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'resumeToken', threadId: 'b' }] },
    { name: 'explicit and token agree on b against official a', fact: { explicitThreadId: 'b', resumeToken: 'tok-b' }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'explicitThreadId', threadId: 'b' }, { source: 'resumeToken', threadId: 'b' }] },
    { name: 'explicit b and token a internally disagree', fact: { explicitThreadId: 'b', resumeToken: 'tok-a' }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'explicitThreadId', threadId: 'b' }, { source: 'resumeToken', threadId: 'a' }] },
    { name: 'explicit a agrees but token b disagrees', fact: { explicitThreadId: 'a', resumeToken: 'tok-b' }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'explicitThreadId', threadId: 'a' }, { source: 'resumeToken', threadId: 'b' }] },
    { name: 'explicit points to unavailable ghost', fact: { explicitThreadId: 'ghost' }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'explicitThreadId', threadId: 'ghost' }] },
    { name: 'unknown token', fact: { resumeToken: 'missing' }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'resumeToken', threadIds: [] }] },
    { name: 'explicit a plus unknown token', fact: { explicitThreadId: 'a', resumeToken: 'missing' }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'explicitThreadId', threadId: 'a' }, { source: 'resumeToken', threadIds: [] }] },
    { name: 'correction does not turn disagreement into agreement', fact: { correction: true, explicitThreadId: 'b' }, evidence: [{ source: 'verifiedResume', threadId: 'a' }, { source: 'explicitThreadId', threadId: 'b' }] },
  ]
  for (const item of disagreements) {
    const decision = decideBinding(base({ resumeFact: officialA, currentUserFact: item.fact, eligibleOpenThreads: pool() }))
    assertShape(decision, 'none', item.name)
    assert.equal(decision.ruleId, R.CONFLICTING_AUTHORITIES, item.name)
    assert.equal(decision.reason, 'conflicting-resume-authorities', item.name)
    assert.deepEqual(decision.candidates, [], item.name)
    assert.deepEqual(decision.evidence, item.evidence, item.name)
    assert.deepEqual(decision.excluded, [
      { threadId: 'a', reason: 'conflicting-resume-authorities' },
      { threadId: 'b', reason: 'conflicting-resume-authorities' },
      { threadId: 'c', reason: 'conflicting-resume-authorities' },
    ], item.name)
  }

  const sharedToken = decideBinding(base({
    resumeFact: officialA,
    currentUserFact: { resumeToken: 'shared' },
    eligibleOpenThreads: [thread('a', { resumeToken: 'shared' }), thread('b', { resumeToken: 'shared' }), thread('c')],
  }))
  assertShape(sharedToken, 'none')
  assert.equal(sharedToken.ruleId, R.CONFLICTING_AUTHORITIES)
  assert.deepEqual(sharedToken.candidates, [])
  assert.deepEqual(sharedToken.evidence, [
    { source: 'verifiedResume', threadId: 'a' },
    { source: 'resumeToken', threadIds: ['a', 'b'] },
  ])

  // Hard "this is something else" facts veto even an otherwise unanimous set.
  for (const conflictField of ['newGoal', 'newTask', 'negatesContinuation']) {
    const decision = decideBinding(base({
      resumeFact: officialA,
      currentUserFact: { [conflictField]: true, explicitThreadId: 'a', resumeToken: 'tok-a', genericContinuation: true },
      eligibleOpenThreads: pool(),
    }))
    assertShape(decision, 'none', conflictField)
    assert.equal(decision.ruleId, R.NONE_CONFLICT, conflictField)
    assert.deepEqual(decision.evidence, [], conflictField)
    assert.deepEqual(decision.excluded, [
      { threadId: 'a', reason: 'user-conflict-blocks-auto-binding' },
      { threadId: 'b', reason: 'user-conflict-blocks-auto-binding' },
      { threadId: 'c', reason: 'user-conflict-blocks-auto-binding' },
    ], conflictField)
  }

  // Malformed direct pointers still fail closed as invalid pointer input; they
  // never satisfy agreement with the official target.
  for (const fact of [{ explicitThreadId: '   ' }, { resumeToken: '' }, { explicitThreadId: 7 }, { resumeToken: ['tok-a'] }]) {
    const decision = decideBinding(base({ resumeFact: officialA, currentUserFact: fact, eligibleOpenThreads: pool() }))
    assertShape(decision, 'none', JSON.stringify(fact))
    assert.equal(decision.ruleId, R.NONE_USER_POINTER_INVALID)
    assert.deepEqual(decision.evidence, [])
    assert.deepEqual(decision.excluded.map((entry) => entry.reason), ['user-pointer-invalid', 'user-pointer-invalid', 'user-pointer-invalid'])
  }

  // Correction is not a positive authority: a sole direct pointer still works.
  const tokenCorrection = decideBinding(base({
    currentUserFact: { correction: true, resumeToken: 'tok-b' },
    eligibleOpenThreads: pool(),
  }))
  assertShape(tokenCorrection, 'bind')
  assert.equal(tokenCorrection.threadId, 'b')
  assert.equal(tokenCorrection.ruleId, R.RESUME_TOKEN)
  assert.deepEqual(tokenCorrection.evidence, [{ source: 'resumeToken', threadId: 'b' }])

  // A valid existing binding is still decided first and never displaced by
  // disagreeing official/user evidence, nor returned for an invalid context.
  const existingB = { active: true, threadId: 'b', workspaceKey: WS, sessionId: SESSION }
  const existingWins = decideBinding(base({
    existingBinding: existingB,
    resumeFact: officialA,
    currentUserFact: { explicitThreadId: 'a', resumeToken: 'tok-a', genericContinuation: true },
    eligibleOpenThreads: pool(),
  }))
  assertShape(existingWins, 'existing')
  assert.equal(existingWins.threadId, 'b')
  assert.equal(existingWins.ruleId, R.EXISTING_ACTIVE)
  assert.deepEqual(existingWins.evidence, [{ source: 'existingBinding', threadId: 'b' }])
  assert.deepEqual(existingWins.excluded, [
    { threadId: 'a', reason: 'existing-binding-active' },
    { threadId: 'c', reason: 'existing-binding-active' },
  ])
  const foreignExisting = decideBinding(base({
    existingBinding: { ...existingB, sessionId: 'session-other' },
    resumeFact: officialA,
    currentUserFact: { explicitThreadId: 'b' },
    eligibleOpenThreads: pool(),
  }))
  assertShape(foreignExisting, 'none')
  assert.equal(foreignExisting.ruleId, R.CONFLICTING_AUTHORITIES)
  assert.deepEqual(foreignExisting.evidence, [
    { source: 'verifiedResume', threadId: 'a' },
    { source: 'explicitThreadId', threadId: 'b' },
  ])
  const inactiveExisting = decideBinding(base({
    existingBinding: { ...existingB, active: false, status: 'inactive', threadId: 'ghost' },
    resumeFact: officialA,
    currentUserFact: { explicitThreadId: 'b' },
    eligibleOpenThreads: pool(),
  }))
  assertShape(inactiveExisting, 'none')
  assert.equal(inactiveExisting.ruleId, R.CONFLICTING_AUTHORITIES)
})
