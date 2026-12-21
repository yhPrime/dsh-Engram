/**
 * M2 assembly budget planner (pure).
 *
 * This module only accounts already-rendered materials. It never reads a
 * database, clock, environment or random source, and it never tokenizes,
 * rewrites, summarizes or truncates material text. Callers supply token
 * counts produced with one tokenizer identity; this planner enforces whole
 * material admission and the frozen ordering:
 *
 *   protected_rules > continuation card > evidence > association
 *
 * Rules over their normal target stay complete (explicit warning). A card over
 * its hard limit is rejected whole. Evidence and association are optional
 * leading-prefix slots: once the next material does not fit, that material and
 * everything after it in that slot are excluded with an auditable reason.
 * protected_rules are the stable prefix and are not counted as newly added;
 * newAddedTokens is card + evidence + association selected this call.
 */
import { createHash } from 'node:crypto'

export const M2_BUDGETS = Object.freeze({
  rulesFull: 600,
  cardFull: 800,
  cardIncremental: 250,
  evidence: 400,
  association: 400,
  associationMaxItems: 2,
  newAddedTarget: 1000,
  newAddedP95: 1500,
})

export const M2_BUDGET_SLOTS = Object.freeze({
  protectedRules: 'protected_rules',
  continuationFull: 'continuation_full',
  continuationIncremental: 'continuation_incremental',
  evidence: 'evidence',
  association: 'association',
})

export const M2_BUDGET_WARNINGS = Object.freeze({
  protectedRulesOverBudget: 'protected-rules-over-budget',
  continuationFullOverBudget: 'continuation-full-over-budget',
  continuationIncrementalOverBudget: 'continuation-incremental-over-budget',
  evidenceOverBudget: 'evidence-over-budget',
  associationOverBudget: 'association-over-budget',
  associationMaxItemsExceeded: 'association-max-items-exceeded',
  newAddedTargetExceeded: 'new-added-target-exceeded',
})

export const M2_BUDGET_EXCLUSION_REASONS = Object.freeze({
  cardOverHardLimit: 'card-over-hard-limit',
  slotBudgetExceeded: 'slot-budget-exceeded',
  associationMaxItems: 'association-max-items',
})

export class M2BudgetError extends Error {
  constructor(code, message, details = undefined) {
    super(message)
    this.name = 'M2BudgetError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

function fail(code, message, details) {
  throw new M2BudgetError(code, message, details)
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function resolveBudgets(overrides) {
  if (overrides === undefined) return M2_BUDGETS
  if (!isPlainObject(overrides)) fail('BUDGET_INVALID_BUDGETS', 'budgets must be a plain object')
  for (const key of Object.keys(overrides)) {
    if (!Object.prototype.hasOwnProperty.call(M2_BUDGETS, key)) {
      fail('BUDGET_INVALID_BUDGETS', `unknown budget key: ${key}`, { key })
    }
  }
  const resolved = { ...M2_BUDGETS, ...overrides }
  for (const key of Object.keys(M2_BUDGETS)) {
    if (!Number.isInteger(resolved[key]) || resolved[key] < 0) {
      fail('BUDGET_INVALID_BUDGETS', `budget ${key} must be a non-negative integer`, { key })
    }
  }
  return resolved
}

function parseMaterial(raw, { slot, index, allowEmpty = false }) {
  if (!isPlainObject(raw)) {
    fail('BUDGET_INVALID_INPUT', `${slot}[${index}] must be a plain object`, { slot, index })
  }
  if (typeof raw.text !== 'string') {
    fail('BUDGET_INVALID_INPUT', `${slot}[${index}].text must be a string`, { slot, index })
  }
  if (!Number.isInteger(raw.tokens) || raw.tokens < 0) {
    fail('BUDGET_INVALID_INPUT', `${slot}[${index}].tokens must be a non-negative integer`, { slot, index })
  }
  if (raw.materialId !== undefined && !isNonEmptyString(raw.materialId)) {
    fail('BUDGET_INVALID_INPUT', `${slot}[${index}].materialId must be a non-empty string when supplied`, { slot, index })
  }
  if (raw.tokenizerId !== undefined && !isNonEmptyString(raw.tokenizerId)) {
    fail('BUDGET_INVALID_INPUT', `${slot}[${index}].tokenizerId must be a non-empty string when supplied`, { slot, index })
  }
  if (raw.textSha256 !== undefined && typeof raw.textSha256 !== 'string') {
    fail('BUDGET_INVALID_INPUT', `${slot}[${index}].textSha256 must be a string when supplied`, { slot, index })
  }
  if (raw.text.length === 0) {
    if (allowEmpty && raw.tokens === 0) return null
    fail('BUDGET_INVALID_INPUT', `${slot}[${index}] must contain non-empty text with its token count`, { slot, index })
  }
  const textSha256 = sha256Text(raw.text)
  if (raw.textSha256 !== undefined && raw.textSha256 !== textSha256) {
    fail('BUDGET_TEXT_HASH_MISMATCH', `${slot}[${index}].textSha256 does not match the rendered text`, { slot, index })
  }
  const materialId = raw.materialId ?? `m2-${slot}-${textSha256.slice(0, 32)}`
  const material = {
    ...raw,
    slot,
    materialId,
    tokens: raw.tokens,
    text: raw.text,
    textSha256,
  }
  return material
}

function parseList(value, { slot, allowUndefined = true }) {
  if (value === undefined && allowUndefined) return []
  if (!Array.isArray(value)) fail('BUDGET_INVALID_INPUT', `${slot} must be an array`, { slot })
  return value.map((raw, index) => parseMaterial(raw, { slot, index })).filter(Boolean)
}

/**
 * Plan whole rendered materials for one assembly call.
 *
 * @param {object} input
 * @param {object|object[]|null} [input.protectedRules] output of renderProtectedRules
 *   (or a list of already rendered rule materials); empty rules with 0 tokens are ignored
 * @param {object|null} [input.continuation] rendered continuation card; null means no changed card
 * @param {object[]} [input.evidence] already-approved on-demand evidence materials, in priority order
 * @param {object[]} [input.association] already-gated optional association materials, in priority order
 * @param {string} [input.tokenizerId] identity for all supplied token counts
 * @param {object} [input.budgets] non-negative integer overrides merged over M2_BUDGETS
 */
export function planAssemblyMaterials(input = {}) {
  if (!isPlainObject(input)) fail('BUDGET_INVALID_INPUT', 'planAssemblyMaterials input must be a plain object')
  const { protectedRules, continuation, evidence, association, tokenizerId, budgets } = input
  if (tokenizerId !== undefined && !isNonEmptyString(tokenizerId)) {
    fail('BUDGET_INVALID_INPUT', 'tokenizerId must be a non-empty string when supplied', { field: 'tokenizerId' })
  }
  const limits = resolveBudgets(budgets)

  const rulesInput = protectedRules === undefined || protectedRules === null
    ? []
    : (Array.isArray(protectedRules) ? protectedRules : [protectedRules])
  const ruleCandidates = []
  for (let index = 0; index < rulesInput.length; index += 1) {
    const material = parseMaterial(rulesInput[index], {
      slot: M2_BUDGET_SLOTS.protectedRules, index, allowEmpty: true,
    })
    if (material !== null) ruleCandidates.push(material)
  }
  const evidenceCandidates = parseList(evidence, { slot: M2_BUDGET_SLOTS.evidence })
  const associationCandidates = parseList(association, { slot: M2_BUDGET_SLOTS.association })

  let card = null
  if (continuation !== undefined && continuation !== null) {
    if (!isPlainObject(continuation)) {
      fail('BUDGET_INVALID_INPUT', 'continuation must be a rendered material object or null')
    }
    if (continuation.kind !== 'full' && continuation.kind !== 'incremental') {
      fail('BUDGET_INVALID_INPUT', 'continuation.kind must be full or incremental', { field: 'kind' })
    }
    const slot = continuation.kind === 'full'
      ? M2_BUDGET_SLOTS.continuationFull
      : M2_BUDGET_SLOTS.continuationIncremental
    card = parseMaterial(continuation, { slot, index: 0 })
  }

  const all = [
    ...ruleCandidates,
    ...(card === null ? [] : [card]),
    ...evidenceCandidates,
    ...associationCandidates,
  ]
  const declaredTokenizerIds = new Set(
    all.map((material) => material.tokenizerId).filter((id) => id !== undefined),
  )
  if (declaredTokenizerIds.size > 1) {
    fail('BUDGET_TOKENIZER_MISMATCH', 'materials declare different tokenizer identities', {
      tokenizerIds: [...declaredTokenizerIds].sort(),
    })
  }
  const materialTokenizerId = declaredTokenizerIds.size === 1 ? [...declaredTokenizerIds][0] : undefined
  if (tokenizerId !== undefined && materialTokenizerId !== undefined && tokenizerId !== materialTokenizerId) {
    fail('BUDGET_TOKENIZER_MISMATCH', 'tokenizerId does not match the tokenizer identity declared by a material', {
      tokenizerId, materialTokenizerId,
    })
  }
  const effectiveTokenizerId = tokenizerId ?? materialTokenizerId ?? 'preflight'
  const seenMaterialIds = new Set()
  for (const material of all) {
    if (material.tokenizerId === undefined) material.tokenizerId = effectiveTokenizerId
    else if (material.tokenizerId !== effectiveTokenizerId) {
      fail('BUDGET_TOKENIZER_MISMATCH', 'material tokenizer identity differs from the plan tokenizer', {
        slot: material.slot, materialId: material.materialId,
      })
    }
    if (seenMaterialIds.has(material.materialId)) {
      fail('BUDGET_DUPLICATE_MATERIAL_ID', `duplicate materialId: ${material.materialId}`, {
        materialId: material.materialId,
      })
    }
    seenMaterialIds.add(material.materialId)
  }

  const selected = []
  const excluded = []
  const warnings = []
  const bySlot = {
    [M2_BUDGET_SLOTS.protectedRules]: 0,
    [M2_BUDGET_SLOTS.continuationFull]: 0,
    [M2_BUDGET_SLOTS.continuationIncremental]: 0,
    [M2_BUDGET_SLOTS.evidence]: 0,
    [M2_BUDGET_SLOTS.association]: 0,
  }
  const warn = (code) => { if (!warnings.includes(code)) warnings.push(code) }
  const admit = (material) => {
    selected.push({ ...material })
    bySlot[material.slot] += material.tokens
  }
  const reject = (material, reason) => {
    excluded.push({ slot: material.slot, materialId: material.materialId, tokens: material.tokens, reason })
  }

  // 1. Stable protected prefix: always complete, even over its normal target.
  for (const rule of ruleCandidates) admit(rule)
  const protectedRulesTokens = bySlot[M2_BUDGET_SLOTS.protectedRules]
  if (protectedRulesTokens > limits.rulesFull) warn(M2_BUDGET_WARNINGS.protectedRulesOverBudget)

  let newAddedTokens = 0
  // 2. Work card: whole or not at all; no field is ever trimmed.
  if (card !== null) {
    const isFull = card.slot === M2_BUDGET_SLOTS.continuationFull
    const hardLimit = isFull ? limits.cardFull : limits.cardIncremental
    if (card.tokens > hardLimit) {
      warn(isFull
        ? M2_BUDGET_WARNINGS.continuationFullOverBudget
        : M2_BUDGET_WARNINGS.continuationIncrementalOverBudget)
      reject(card, M2_BUDGET_EXCLUSION_REASONS.cardOverHardLimit)
    } else {
      admit(card)
      newAddedTokens += card.tokens
    }
  }

  // 3. On-demand evidence: priority-ordered leading prefix of whole items.
  let evidenceRemaining = limits.evidence
  let evidenceClosed = false
  for (const material of evidenceCandidates) {
    if (!evidenceClosed && material.tokens <= evidenceRemaining) {
      admit(material)
      evidenceRemaining -= material.tokens
      newAddedTokens += material.tokens
    } else {
      evidenceClosed = true
      reject(material, M2_BUDGET_EXCLUSION_REASONS.slotBudgetExceeded)
      warn(M2_BUDGET_WARNINGS.evidenceOverBudget)
    }
  }

  // 4. Optional association: leading prefix bounded by both items and tokens.
  let associationRemaining = limits.association
  let associationCount = 0
  let associationBudgetClosed = false
  for (const material of associationCandidates) {
    if (associationCount >= limits.associationMaxItems) {
      reject(material, M2_BUDGET_EXCLUSION_REASONS.associationMaxItems)
      warn(M2_BUDGET_WARNINGS.associationMaxItemsExceeded)
    } else if (!associationBudgetClosed && material.tokens <= associationRemaining) {
      admit(material)
      associationRemaining -= material.tokens
      associationCount += 1
      newAddedTokens += material.tokens
    } else {
      associationBudgetClosed = true
      reject(material, M2_BUDGET_EXCLUSION_REASONS.slotBudgetExceeded)
      warn(M2_BUDGET_WARNINGS.associationOverBudget)
    }
  }

  if (newAddedTokens > limits.newAddedTarget) warn(M2_BUDGET_WARNINGS.newAddedTargetExceeded)
  return {
    selected,
    excluded,
    warnings,
    bySlot,
    newAddedTokens,
    protectedRulesTokens,
    totalSelectedTokens: protectedRulesTokens + newAddedTokens,
  }
}
