/**
 * M2 continuation binding decision — pure, deterministic, no I/O.
 *
 * This module never reads the database, clock, random source, scores or host state.
 * The adapter supplies already-classified structured facts; this module never parses
 * natural language or titles to infer intent. Persisting a decision, loading the
 * authoritative candidate rows and re-checking them inside the write transaction
 * belong to the ledger. validateExplicitSelection only guards membership in a
 * candidate list and context shape; it is not a substitute for that transaction.
 */

export const BIND_RULE_VERSION = 'm2-bind-v1'

/** Stable rule identifiers recorded with binding decisions. */
export const BIND_RULES = Object.freeze({
  EXISTING_ACTIVE: 'R10-EXISTING-ACTIVE',
  VERIFIED_RESUME: 'R10-BIND-VERIFIED-RESUME',
  EXPLICIT_THREAD: 'R10-BIND-EXPLICIT-THREAD-ID',
  RESUME_TOKEN: 'R10-BIND-RESUME-TOKEN',
  GENERIC_UNIQUE: 'R10-BIND-GENERIC-CONTINUATION-UNIQUE',
  CANDIDATES_MULTIPLE: 'R10-CANDIDATES-MULTIPLE-HARD-ELIGIBLE',
  CANDIDATES_AMBIGUOUS_TOKEN: 'R10-CANDIDATES-AMBIGUOUS-RESUME-TOKEN',
  NONE_INVALID_CONTEXT: 'R10-NONE-INVALID-CONTEXT',
  NONE_INVALID_INPUT: 'R10-NONE-INVALID-INPUT',
  NONE_EXISTING_TARGET_INELIGIBLE: 'R10-NONE-EXISTING-TARGET-INELIGIBLE',
  NONE_RESUME_INVALID: 'R10-NONE-RESUME-FACT-INVALID',
  NONE_RESUME_TARGET_INELIGIBLE: 'R10-NONE-RESUME-TARGET-INELIGIBLE',
  NONE_USER_POINTER_INVALID: 'R10-NONE-USER-POINTER-INVALID',
  NONE_USER_POINTER_CONFLICT: 'R10-NONE-USER-POINTERS-CONFLICT',
  NONE_USER_POINTER_TARGET_INELIGIBLE: 'R10-NONE-USER-POINTER-TARGET-INELIGIBLE',
  NONE_CONFLICT: 'R10-NONE-USER-CONFLICT',
  NONE_GENERIC_NO_ELIGIBLE: 'R10-NONE-GENERIC-NO-ELIGIBLE',
  NONE_NO_EVIDENCE: 'R10-NONE-NO-HIGH-CONFIDENCE-EVIDENCE',
  NONE_NO_ELIGIBLE: 'R10-NONE-NO-HARD-ELIGIBLE-THREAD',
  CONFLICTING_AUTHORITIES: 'R10-NONE-CONFLICTING-RESUME-AUTHORITIES',
})

/** Only these explicit, structured facts may veto an unbound automatic choice. */
export const BIND_CONFLICT_FIELDS = Object.freeze([
  'newGoal',
  'newTask',
  'correction',
  'negatesContinuation',
])

/** Structured audit evidence attached to decisions; never free-form user text. */
export const BIND_EVIDENCE_SOURCES = Object.freeze([
  'existingBinding',
  'verifiedResume',
  'explicitThreadId',
  'resumeToken',
  'genericContinuation',
])

/** Reason codes returned by validateExplicitSelection on failure. */
export const BIND_SELECTION_REASONS = Object.freeze({
  INVALID_ARGUMENTS: 'invalid-arguments',
  INVALID_WORKSPACE: 'invalid-workspace-key',
  INVALID_SESSION: 'invalid-session-id',
  INVALID_CANDIDATE_LIST: 'invalid-candidate-list',
  EMPTY_CANDIDATE_LIST: 'empty-candidate-list',
  DUPLICATE_CANDIDATE: 'duplicate-candidate-thread-id',
  INVALID_SELECTED: 'invalid-selected-thread-id',
  NOT_A_CANDIDATE: 'selected-thread-not-in-candidates',
})

/**
 * Syntactic workspace-key normalization frozen for M2 persistence and this module.
 * Opaque keys are not hashed. Trim, backslash -> slash, collapse repeated slashes,
 * drop trailing slash except root, lowercase only an ASCII drive letter. All other
 * case is significant. Empty/non-string values become '' and never qualify.
 */
export function normalizeWorkspaceKey(value) {
  if (typeof value !== 'string') return ''
  let text = value.trim()
  if (text === '') return ''
  text = text.replace(/\\/gu, '/')
  if (/^[A-Z]:/u.test(text)) text = text[0].toLowerCase() + text.slice(1)
  text = text.replace(/\/+/gu, '/')
  if (text.length > 1 && text.endsWith('/')) {
    if (/^[a-z]:\/$/u.test(text)) return text
    while (text.length > 1 && text.endsWith('/')) text = text.slice(0, -1)
  }
  return text
}

function own(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizedId(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function hasTimestamp(record, key) {
  if (!own(record, key)) return false
  const value = record[key]
  return value !== undefined && value !== null && value !== false && value !== ''
}

function isMarked(record, camel, snake) {
  return record[camel] === true || record[snake] === true
}

function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

function sortExcluded(entries) {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => {
      const a = left.entry.threadId === null ? '' : left.entry.threadId
      const b = right.entry.threadId === null ? '' : right.entry.threadId
      const byId = compareStrings(a, b)
      if (byId !== 0) return byId
      const byReason = compareStrings(left.entry.reason, right.entry.reason)
      if (byReason !== 0) return byReason
      return left.index - right.index
    })
    .map(({ entry }) => entry)
}

function decision(action, ruleId, reason, options = {}) {
  const result = { action }
  if (action === 'existing' || action === 'bind') result.threadId = options.threadId
  result.candidates = options.candidates || []
  result.ruleId = ruleId
  result.reason = reason
  result.excluded = sortExcluded(options.excluded || [])
  result.evidence = options.evidence || []
  result.ruleVersion = BIND_RULE_VERSION
  return result
}

function collectResumeTokens(record) {
  const tokens = new Set()
  const add = (value) => {
    if (typeof value !== 'string') return
    const token = value.trim()
    if (token !== '') tokens.add(token)
  }
  if (own(record, 'resumeToken')) add(record.resumeToken)
  if (Array.isArray(record.resumeTokens)) {
    for (const value of record.resumeTokens) add(value)
  }
  return tokens
}

function readExistingBinding(value) {
  if (value === undefined || value === null) return { active: false }
  if (!isRecord(value)) return { active: false }
  const activeFlag = own(value, 'active') ? value.active : undefined
  const status = typeof value.status === 'string' ? value.status.trim().toLowerCase() : ''
  const statusActive = status === 'active'
  const saysActive = activeFlag === true || statusActive
  if (!saysActive) return { active: false }
  const conflicting =
    (activeFlag !== undefined && typeof activeFlag !== 'boolean') ||
    (activeFlag === false && statusActive) ||
    (activeFlag === true && status !== '' && !statusActive)
  return {
    active: true,
    conflicting,
    threadId: normalizedId(value.threadId),
    workspaceKey: normalizeWorkspaceKey(value.workspaceKey),
    sessionId: normalizedId(value.sessionId),
  }
}

function classifyThreads(rawThreads, context, indexByExclusion) {
  const firstPass = rawThreads.map((raw, index) => {
    if (!isRecord(raw)) return { raw: null, index, threadId: '', tokens: new Set() }
    const threadId = normalizedId(raw.threadId)
    return { raw, index, threadId, tokens: threadId === '' ? new Set() : collectResumeTokens(raw) }
  })
  const idCounts = new Map()
  const tokenToIds = new Map()
  for (const item of firstPass) {
    if (item.threadId === '') continue
    idCounts.set(item.threadId, (idCounts.get(item.threadId) || 0) + 1)
    for (const token of item.tokens) {
      if (!tokenToIds.has(token)) tokenToIds.set(token, new Set())
      tokenToIds.get(token).add(item.threadId)
    }
  }
  const records = []
  const byId = new Map()
  for (const item of firstPass) {
    const raw = item.raw
    if (raw === null) {
      records.push({
        index: item.index,
        threadId: null,
        title: '',
        tokens: item.tokens,
        hardEligible: false,
        exclusionReason: 'invalid-thread-record',
      })
      continue
    }
    if (item.threadId === '') {
      records.push({
        index: item.index,
        threadId: null,
        title: '',
        tokens: item.tokens,
        hardEligible: false,
        exclusionReason: 'missing-thread-id',
      })
      continue
    }
    let reason = null
    if ((idCounts.get(item.threadId) || 0) > 1) {
      reason = 'duplicate-thread-id'
    } else {
      const workspaceKey = normalizeWorkspaceKey(raw.workspaceKey)
      if (workspaceKey === '') reason = 'missing-thread-workspace'
      else if (workspaceKey !== context.workspaceKey) reason = 'workspace-mismatch'
      else if (isMarked(raw, 'deleted', 'isDeleted') || hasTimestamp(raw, 'deletedAt') || hasTimestamp(raw, 'deleted_at')) reason = 'thread-deleted'
      else if (isMarked(raw, 'archived', 'isArchived') || hasTimestamp(raw, 'archivedAt') || hasTimestamp(raw, 'archived_at')) reason = 'thread-archived'
      else {
        const status = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : ''
        if (status !== 'open') reason = 'not-open'
        else if (raw.resumable !== true) reason = 'not-resumable'
        else if (raw.hasUnfinishedWork !== true) reason = 'not-unfinished'
        else if (own(raw, 'exclusiveSessionId') && raw.exclusiveSessionId !== undefined && raw.exclusiveSessionId !== null) {
          if (typeof raw.exclusiveSessionId !== 'string') reason = 'invalid-exclusive-session'
          else {
            const exclusive = raw.exclusiveSessionId.trim()
            if (exclusive !== '' && exclusive !== context.sessionId) reason = 'exclusive-by-another-session'
          }
        }
      }
    }
    const title = typeof raw.title === 'string' ? raw.title.trim() : ''
    const record = {
      index: item.index,
      threadId: item.threadId,
      title,
      tokens: item.tokens,
      hardEligible: reason === null,
      exclusionReason: reason,
    }
    records.push(record)
    if (!byId.has(item.threadId)) byId.set(item.threadId, [])
    byId.get(item.threadId).push(record)
    if (reason !== null) indexByExclusion.push(record.index)
  }
  return { records, byId, tokenToIds }
}

function candidatesFrom(records, predicate = null) {
  const candidates = []
  for (const record of records) {
    if (!record.hardEligible) continue
    if (predicate && !predicate(record)) continue
    const candidate = { threadId: record.threadId }
    if (record.title !== '') candidate.title = record.title
    candidates.push(candidate)
  }
  return candidates.sort((left, right) => compareStrings(left.threadId, right.threadId))
}

function excludedFor(records, fallbackReason, options = {}) {
  const skipIds = options.skipIds || new Set()
  const entries = []
  for (const record of records) {
    if (record.threadId !== null && skipIds.has(record.threadId)) continue
    const reason = record.hardEligible ? fallbackReason : record.exclusionReason
    entries.push({ threadId: record.threadId, reason })
  }
  return entries
}

function bindTarget(classified, threadId, ruleId, reason, missingReason, evidence = []) {
  const matches = classified.byId.get(threadId) || []
  const target = matches.length === 1 ? matches[0] : null
  if (target !== null && target.hardEligible) {
    return decision('bind', ruleId, reason, {
      threadId,
      evidence,
      excluded: excludedFor(classified.records, 'another-thread-selected', { skipIds: new Set([threadId]) }),
    })
  }
  return decision('none', missingReason.ruleId, missingReason.reason, {
    excluded: excludedFor(classified.records, missingReason.fallbackReason),
  })
}

function conflictingAuthorities(officialThreadId, classified, directEvidence) {
  return decision('none', BIND_RULES.CONFLICTING_AUTHORITIES, 'conflicting-resume-authorities', {
    evidence: [{ source: 'verifiedResume', threadId: officialThreadId }, ...directEvidence],
    excluded: excludedFor(classified.records, 'conflicting-resume-authorities'),
  })
}

function directUserEvidence(fact, classified) {
  const evidence = []
  const hasExplicit = hasStructuredValue(fact, 'explicitThreadId')
  const hasToken = hasStructuredValue(fact, 'resumeToken')
  const explicitId = hasExplicit ? normalizedId(fact.explicitThreadId) : ''
  const token = hasToken ? normalizedId(fact.resumeToken) : ''
  if (hasExplicit && explicitId !== '') evidence.push({ source: 'explicitThreadId', threadId: explicitId })
  if (hasToken && token !== '') {
    const ids = [...(classified.tokenToIds.get(token) || new Set())].sort(compareStrings)
    if (ids.length === 1) evidence.push({ source: 'resumeToken', threadId: ids[0] })
    else evidence.push({ source: 'resumeToken', threadIds: ids })
  }
  return evidence
}

function readCurrentUserFact(value) {
  if (value === undefined || value === null) return { ok: true, fact: {} }
  if (!isRecord(value)) return { ok: false }
  return { ok: true, fact: value }
}

function hasStructuredValue(fact, key) {
  return own(fact, key) && fact[key] !== undefined && fact[key] !== null
}

/**
 * Decide how an unbound/bound session would bind to an open continuation thread.
 * Never mutates inputs and always returns the same decision shape, including for
 * malformed facts (fail closed to action 'none').
 */
export function decideBinding(input = {}) {
  if (!isRecord(input)) {
    return decision('none', BIND_RULES.NONE_INVALID_INPUT, 'binding-input-must-be-an-object')
  }
  const workspaceKey = normalizeWorkspaceKey(input.workspaceKey)
  const sessionId = normalizedId(input.sessionId)
  if (workspaceKey === '' || sessionId === '') {
    return decision('none', BIND_RULES.NONE_INVALID_CONTEXT, workspaceKey === '' ? 'invalid-workspace-key' : 'invalid-session-id')
  }
  const rawThreadsInput = input.eligibleOpenThreads
  if (rawThreadsInput !== undefined && !Array.isArray(rawThreadsInput)) {
    return decision('none', BIND_RULES.NONE_INVALID_INPUT, 'eligible-open-threads-must-be-an-array')
  }
  const rawThreads = rawThreadsInput === undefined ? [] : rawThreadsInput
  const context = { workspaceKey, sessionId }
  const classified = classifyThreads(rawThreads, context, [])

  // 1. A live binding in this exact session/workspace wins, even when the new turn
  // carries a new-goal/correction signal. Only explicit ledger actions may change it.
  const existing = readExistingBinding(input.existingBinding)
  if (existing.active) {
    if (existing.conflicting || existing.threadId === '' || existing.workspaceKey === '' || existing.sessionId === '') {
      return decision('none', BIND_RULES.NONE_EXISTING_TARGET_INELIGIBLE, 'existing-binding-malformed', {
        excluded: excludedFor(classified.records, 'existing-binding-active'),
      })
    }
    if (existing.workspaceKey === workspaceKey && existing.sessionId === sessionId) {
      const matches = classified.byId.get(existing.threadId) || []
      const target = matches.length === 1 ? matches[0] : null
      if (target !== null && target.hardEligible) {
        return decision('existing', BIND_RULES.EXISTING_ACTIVE, 'existing-binding-active-and-target-hard-eligible', {
          threadId: existing.threadId,
          evidence: [{ source: 'existingBinding', threadId: existing.threadId }],
          excluded: excludedFor(classified.records, 'existing-binding-active', { skipIds: new Set([existing.threadId]) }),
        })
      }
      return decision('none', BIND_RULES.NONE_EXISTING_TARGET_INELIGIBLE, 'existing-binding-target-is-not-hard-eligible', {
        excluded: excludedFor(classified.records, 'existing-binding-active'),
      })
    }
    // A binding owned by another session/workspace is not inherited here.
  }

  const user = readCurrentUserFact(input.currentUserFact)
  if (!user.ok) {
    return decision('none', BIND_RULES.NONE_INVALID_INPUT, 'current-user-fact-must-be-an-object', {
      excluded: excludedFor(classified.records, 'user-fact-invalid'),
    })
  }
  const fact = user.fact
  const conflictFields = BIND_CONFLICT_FIELDS.filter((field) => fact[field] === true)
  const hardConflict = fact.newGoal === true || fact.newTask === true || fact.negatesContinuation === true
  const explicitPresent = hasStructuredValue(fact, 'explicitThreadId')
  const tokenPresent = hasStructuredValue(fact, 'resumeToken')
  const explicitId = explicitPresent ? normalizedId(fact.explicitThreadId) : ''
  const resumeToken = tokenPresent ? normalizedId(fact.resumeToken) : ''

  // newGoal/newTask/negatesContinuation veto every unbound automatic source,
  // including a stale official resume event or a contradictory explicit pointer.
  if (hardConflict) {
    return decision('none', BIND_RULES.NONE_CONFLICT, 'current-user-conflict-blocks-auto-binding', {
      excluded: excludedFor(classified.records, 'user-conflict-blocks-auto-binding'),
    })
  }

  // 2. Official resume evidence is considered only when verified === true. A
  // correction cannot veto a direct user pointer when the official fact is not a
  // valid competing authority. A valid official target and a valid direct pointer
  // are independent high-confidence authorities: they bind only when they agree.
  const resumeFact = input.resumeFact
  if (isRecord(resumeFact) && resumeFact.verified === true) {
    const resumeThreadId = normalizedId(resumeFact.threadId)
    let resumeWorkspaceMismatch = false
    if (own(resumeFact, 'workspaceKey') && resumeFact.workspaceKey !== undefined && resumeFact.workspaceKey !== null) {
      resumeWorkspaceMismatch = normalizeWorkspaceKey(resumeFact.workspaceKey) !== workspaceKey
    }
    const officialLocatesThread = resumeThreadId !== '' && !resumeWorkspaceMismatch
    const officialMatches = officialLocatesThread ? classified.byId.get(resumeThreadId) || [] : []
    const officialTarget = officialMatches.length === 1 ? officialMatches[0] : null
    const officialIsLegal = officialTarget !== null && officialTarget.hardEligible
    const hasDirectPointer = explicitPresent || tokenPresent
    if (officialIsLegal) {
      if (hasDirectPointer) {
        // Evaluate the direct user pointers independently. Malformed pointers are
        // rejected as such; a legal pointer that selects another target conflicts.
        const direct = decideBinding({
          workspaceKey,
          sessionId,
          currentUserFact: fact,
          eligibleOpenThreads: rawThreads,
        })
        if (direct.action === 'bind') {
          if (direct.threadId === resumeThreadId) {
            return decision('bind', BIND_RULES.VERIFIED_RESUME, 'verified-official-resume-and-direct-user-pointer-agree-on-hard-eligible-thread', {
              threadId: resumeThreadId,
              evidence: [{ source: 'verifiedResume', threadId: resumeThreadId }, ...direct.evidence],
              excluded: excludedFor(classified.records, 'another-thread-selected', { skipIds: new Set([resumeThreadId]) }),
            })
          }
          return conflictingAuthorities(resumeThreadId, classified, direct.evidence)
        }
        if (direct.ruleId === BIND_RULES.NONE_USER_POINTER_INVALID) return direct
        return conflictingAuthorities(resumeThreadId, classified, directUserEvidence(fact, classified))
      }
      return decision('bind', BIND_RULES.VERIFIED_RESUME, 'verified-official-resume-matches-unique-hard-eligible-thread', {
        threadId: resumeThreadId,
        evidence: [{ source: 'verifiedResume', threadId: resumeThreadId }],
        excluded: excludedFor(classified.records, 'another-thread-selected', { skipIds: new Set([resumeThreadId]) }),
      })
    }
    // Without a valid competing direct pointer, the official fact is still
    // authoritative negative evidence: never silently downgrade to generic.
    // correction is not a veto here (it only blocks unbound generic continuation).
    if (!hasDirectPointer) {
      if (!officialLocatesThread) {
        return decision('none', BIND_RULES.NONE_RESUME_INVALID, 'resume-fact-missing-verifiable-thread-in-scope', {
          excluded: excludedFor(classified.records, 'resume-evidence-invalid'),
        })
      }
      return decision('none', BIND_RULES.NONE_RESUME_TARGET_INELIGIBLE, 'verified-resume-target-is-not-hard-eligible', {
        excluded: excludedFor(classified.records, 'resume-target-not-in-pointer-eligible-set'),
      })
    }
    // Invalid official evidence is not a legal competing authority. A valid
    // direct user pointer below may still bind (correction never vetoes it).
  }

  // 3. Explicit structured user pointers. Required fields are exact non-empty,
  // trimmed, case-sensitive IDs/tokens. A correction does not veto these pointers.
  if (explicitPresent || tokenPresent) {
    if ((explicitPresent && explicitId === '') || (tokenPresent && resumeToken === '')) {
      return decision('none', BIND_RULES.NONE_USER_POINTER_INVALID, 'current-user-pointer-malformed', {
        excluded: excludedFor(classified.records, 'user-pointer-invalid'),
      })
    }
    if (explicitPresent && tokenPresent) {
      const tokenIds = classified.tokenToIds.get(resumeToken) || new Set()
      if (!tokenIds.has(explicitId)) {
        return decision('none', BIND_RULES.NONE_USER_POINTER_CONFLICT, 'explicit-thread-id-and-resume-token-disagree', {
          excluded: excludedFor(classified.records, 'user-pointers-conflict'),
        })
      }
      if (tokenIds.size > 1) {
        const matching = candidatesFrom(classified.records, (record) => tokenIds.has(record.threadId))
        const skipIds = new Set(matching.map((candidate) => candidate.threadId))
        if (matching.length > 0) {
          return decision('candidates', BIND_RULES.CANDIDATES_AMBIGUOUS_TOKEN, 'resume-token-matches-multiple-threads', {
            candidates: matching,
            excluded: excludedFor(classified.records, 'token-does-not-identify-one-thread', { skipIds }),
          })
        }
      }
      return bindTarget(classified, explicitId, BIND_RULES.EXPLICIT_THREAD, 'explicit-thread-id-matches-unique-hard-eligible-thread', {
        ruleId: BIND_RULES.NONE_USER_POINTER_TARGET_INELIGIBLE,
        reason: 'explicit-thread-id-target-is-not-hard-eligible',
        fallbackReason: 'user-pointer-target-not-hard-eligible',
      }, [
        { source: 'explicitThreadId', threadId: explicitId },
        { source: 'resumeToken', threadId: explicitId },
      ])
    }
    if (explicitPresent) {
      return bindTarget(classified, explicitId, BIND_RULES.EXPLICIT_THREAD, 'explicit-thread-id-matches-unique-hard-eligible-thread', {
        ruleId: BIND_RULES.NONE_USER_POINTER_TARGET_INELIGIBLE,
        reason: 'explicit-thread-id-target-is-not-hard-eligible',
        fallbackReason: 'user-pointer-target-not-hard-eligible',
      }, [{ source: 'explicitThreadId', threadId: explicitId }])
    }
    const tokenIds = classified.tokenToIds.get(resumeToken) || new Set()
    if (tokenIds.size === 0) {
      return decision('none', BIND_RULES.NONE_USER_POINTER_TARGET_INELIGIBLE, 'resume-token-not-found', {
        excluded: excludedFor(classified.records, 'user-pointer-target-not-hard-eligible'),
      })
    }
    if (tokenIds.size > 1) {
      const matching = candidatesFrom(classified.records, (record) => tokenIds.has(record.threadId))
      if (matching.length > 0) {
        const skipIds = new Set(matching.map((candidate) => candidate.threadId))
        return decision('candidates', BIND_RULES.CANDIDATES_AMBIGUOUS_TOKEN, 'resume-token-matches-multiple-threads', {
          candidates: matching,
          excluded: excludedFor(classified.records, 'token-does-not-identify-one-thread', { skipIds }),
        })
      }
      return decision('none', BIND_RULES.NONE_USER_POINTER_TARGET_INELIGIBLE, 'resume-token-matches-no-hard-eligible-thread', {
        excluded: excludedFor(classified.records, 'resume-token-matches-no-hard-eligible-thread'),
      })
    }
    const resumeThreadId = [...tokenIds][0]
    return bindTarget(classified, resumeThreadId, BIND_RULES.RESUME_TOKEN, 'resume-token-matches-unique-hard-eligible-thread', {
      ruleId: BIND_RULES.NONE_USER_POINTER_TARGET_INELIGIBLE,
      reason: 'resume-token-target-is-not-hard-eligible',
      fallbackReason: 'user-pointer-target-not-hard-eligible',
    }, [{ source: 'resumeToken', threadId: resumeThreadId }])
  }

  // 4. Generic continuation binds only when exactly one hard-eligible thread
  // remains and no structured conflict (including correction) is present.
  if (fact.genericContinuation === true) {
    if (conflictFields.length > 0) {
      return decision('none', BIND_RULES.NONE_CONFLICT, 'current-user-conflict-blocks-auto-binding', {
        excluded: excludedFor(classified.records, 'user-conflict-blocks-auto-binding'),
      })
    }
    const eligible = candidatesFrom(classified.records)
    if (eligible.length === 1) {
      return decision('bind', BIND_RULES.GENERIC_UNIQUE, 'single-hard-eligible-thread-with-generic-continuation-and-no-conflict', {
        threadId: eligible[0].threadId,
        evidence: [{ source: 'genericContinuation', threadId: eligible[0].threadId }],
        excluded: excludedFor(classified.records, 'another-thread-selected', { skipIds: new Set([eligible[0].threadId]) }),
      })
    }
    if (eligible.length > 1) {
      const skipIds = new Set(eligible.map((candidate) => candidate.threadId))
      return decision('candidates', BIND_RULES.CANDIDATES_MULTIPLE, 'multiple-hard-eligible-threads-require-explicit-selection', {
        candidates: eligible,
        excluded: excludedFor(classified.records, 'another-thread-selected', { skipIds }),
      })
    }
    return decision('none', BIND_RULES.NONE_GENERIC_NO_ELIGIBLE, 'no-hard-eligible-thread-for-generic-continuation', {
      excluded: excludedFor(classified.records, 'no-hard-eligible-thread'),
    })
  }

  // No explicit pointer and no generic continuation fact: never bind by uniqueness.
  // An explicit correction still blocks returning legacy choices as candidates.
  if (conflictFields.length > 0) {
    return decision('none', BIND_RULES.NONE_CONFLICT, 'current-user-conflict-blocks-auto-binding', {
      excluded: excludedFor(classified.records, 'user-conflict-blocks-auto-binding'),
    })
  }
  const eligible = candidatesFrom(classified.records)
  if (eligible.length > 1) {
    const skipIds = new Set(eligible.map((candidate) => candidate.threadId))
    return decision('candidates', BIND_RULES.CANDIDATES_MULTIPLE, 'multiple-hard-eligible-threads-without-high-confidence-selection', {
      candidates: eligible,
      excluded: excludedFor(classified.records, 'another-thread-selected', { skipIds }),
    })
  }
  if (eligible.length === 1) {
    return decision('none', BIND_RULES.NONE_NO_EVIDENCE, 'no-high-confidence-binding-evidence', {
      excluded: excludedFor(classified.records, 'no-high-confidence-binding-evidence'),
    })
  }
  return decision('none', BIND_RULES.NONE_NO_ELIGIBLE, 'no-hard-eligible-open-thread', {
    excluded: excludedFor(classified.records, 'no-hard-eligible-thread'),
  })
}

/**
 * Guard an explicit selection against the candidate set previously presented.
 * Returns {ok:true,threadId,workspaceKey,sessionId} only for an exact member of a
 * well-formed candidate list in a valid context. The ledger must generate that
 * list from a fresh decision, verify its evidence inside the write transaction,
 * and still treat false as a hard rejection.
 */
export function validateExplicitSelection(input) {
  if (!isRecord(input)) return { ok: false, reason: BIND_SELECTION_REASONS.INVALID_ARGUMENTS }
  const workspaceKey = normalizeWorkspaceKey(input.workspaceKey)
  if (workspaceKey === '') return { ok: false, reason: BIND_SELECTION_REASONS.INVALID_WORKSPACE }
  const sessionId = normalizedId(input.sessionId)
  if (sessionId === '') return { ok: false, reason: BIND_SELECTION_REASONS.INVALID_SESSION }
  if (!Array.isArray(input.candidateThreadIds)) return { ok: false, reason: BIND_SELECTION_REASONS.INVALID_CANDIDATE_LIST }
  if (input.candidateThreadIds.length === 0) return { ok: false, reason: BIND_SELECTION_REASONS.EMPTY_CANDIDATE_LIST }
  const candidates = new Set()
  for (const raw of input.candidateThreadIds) {
    if (typeof raw !== 'string') return { ok: false, reason: BIND_SELECTION_REASONS.INVALID_CANDIDATE_LIST }
    const candidateId = raw.trim()
    if (candidateId === '') return { ok: false, reason: BIND_SELECTION_REASONS.INVALID_CANDIDATE_LIST }
    if (candidates.has(candidateId)) return { ok: false, reason: BIND_SELECTION_REASONS.DUPLICATE_CANDIDATE }
    candidates.add(candidateId)
  }
  if (typeof input.selectedThreadId !== 'string') return { ok: false, reason: BIND_SELECTION_REASONS.INVALID_SELECTED }
  const selected = input.selectedThreadId.trim()
  if (selected === '') return { ok: false, reason: BIND_SELECTION_REASONS.INVALID_SELECTED }
  if (!candidates.has(selected)) return { ok: false, reason: BIND_SELECTION_REASONS.NOT_A_CANDIDATE }
  return { ok: true, threadId: selected, workspaceKey, sessionId }
}
