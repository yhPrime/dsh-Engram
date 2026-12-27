// plan: M3b request-card token accounting. Pure, bounded, in-memory only.
// The default estimator is a deterministic preflight estimate, never a provider token bill.
export const RECALL_BUDGET_VERSION = 'semantic-card-budget-v1';
export const SEMANTIC_CARD_LIFECYCLE_VERSION = 'semantic-card-lifecycle-v1';
export const PREFLIGHT_TOKENIZER_ID = 'preflight-v1';
export const PREFLIGHT_CONSERVATIVE_TOKENIZER_ID = 'preflight-conservative-v1';
export const RECALL_TOKEN_PROFILES = Object.freeze({
  PREFLIGHT: 'preflight-v1',
  PREFLIGHT_CONSERVATIVE: 'preflight-conservative-v1',
});
export const RECALL_BUDGET_DEFAULTS = Object.freeze({
  autoNewPerStep: 300,
  autoNewPerStepCards: 2,
  autoNewPerTurn: 800,
  autoNewPerTurnCards: 6,
  requestTotalEngram: 900,
  explicitReadPerTurn: 1600,
  maxSessions: 128,
});

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function positiveInteger(value, field) {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(field + ' must be a positive integer');
  return value;
}

export function resolveRecallBudget(overrides) {
  if (overrides === undefined) return RECALL_BUDGET_DEFAULTS;
  if (!isPlainObject(overrides)) throw new TypeError('recallBudget must be a plain object');
  for (const key of Object.keys(overrides)) {
    if (!Object.hasOwn(RECALL_BUDGET_DEFAULTS, key)) throw new TypeError('unknown recallBudget field: ' + key);
  }
  const resolved = {};
  for (const key of Object.keys(RECALL_BUDGET_DEFAULTS)) {
    resolved[key] = overrides[key] === undefined ? RECALL_BUDGET_DEFAULTS[key] : positiveInteger(overrides[key], key);
  }
  return Object.freeze(resolved);
}

// Deterministic preflight estimate only: CJK/fullwidth code points count ~1, others ~0.25.
// This is not a provider tokenizer and must never be reported as an actual token bill.
export function defaultPreflightTokenizer(text) {
  if (text === undefined || text === null) return 0;
  const value = String(text);
  if (value.length === 0) return 0;
  let units = 0;
  for (const char of value) {
    const cp = char.codePointAt(0);
    const wide = (cp >= 0x2e80 && cp <= 0x9fff)
      || (cp >= 0xac00 && cp <= 0xd7af)
      || (cp >= 0xf900 && cp <= 0xfaff)
      || (cp >= 0xfe30 && cp <= 0xfe4f)
      || (cp >= 0xff00 && cp <= 0xffef)
      || (cp >= 0x1f000 && cp <= 0x1faff)
      || (cp >= 0x20000 && cp <= 0x2fa1f);
    units += wide ? 1 : 0.25;
  }
  return Math.ceil(units);
}

// M6-2: opt-in conservative model for the preflight fallback only. The single measured
// signed-ref sample was real 22 vs preflight 17 (22/17 = 1.2941); the factor is rounded up
// to one decimal (13/10 = 1.3) and applied only to signed-ref-shaped text. It is NOT a
// calibrated upper bound and never a provider bill. Other text classes get coefficient 1;
// no factor is invented for unmeasured classes.
export const PREFLIGHT_CALIBRATION_GAPS = Object.freeze([
  Object.freeze({ id: 'preflight.signed-ref-coefficient', status: 'uncalibrated', calibrated: false, class: 'signed-ref', sampleCount: 1, evidence: 'real22/preflight17=22/17=1.2941', appliedFactor: '13/10' }),
  Object.freeze({ id: 'preflight.other-dense-text-classes', status: 'uncalibrated', calibrated: false, class: 'other', sampleCount: 0, appliedFactor: '1', note: 'no factor invented; raw preflight remains non-bound' }),
  Object.freeze({ id: 'preflight.provider-bill', status: 'not-run', calibrated: false, note: 'preflight profiles are estimates, never provider token bills' }),
]);
export const PREFLIGHT_CONSERVATIVE_CALIBRATION = Object.freeze({
  profile: RECALL_TOKEN_PROFILES.PREFLIGHT_CONSERVATIVE,
  basisTokenizerId: PREFLIGHT_TOKENIZER_ID,
  status: 'uncalibrated',
  calibrated: false,
  signedRefCoefficient: Object.freeze({ numerator: 13, denominator: 10, roundedFrom: '22/17' }),
  evidence: Object.freeze({ sample: 'signed-ref', samples: 1, realTokens: 22, preflightTokens: 17, ratio: '22/17', approxUnderestimationPercent: 29.4 }),
  gaps: PREFLIGHT_CALIBRATION_GAPS,
});
const SIGNED_REF_SHAPE = /(?:^|\s)v1\.[A-Za-z0-9_<>-]+\.[A-Za-z0-9_<>-]+(?=\s|$)/u;
export function isSignedRefText(text) {
  if (text === undefined || text === null) return false;
  return SIGNED_REF_SHAPE.test(String(text));
}
export function normalizeRecallTokenProfile(value) {
  if (value === undefined) return RECALL_TOKEN_PROFILES.PREFLIGHT;
  return value === RECALL_TOKEN_PROFILES.PREFLIGHT || value === RECALL_TOKEN_PROFILES.PREFLIGHT_CONSERVATIVE ? value : null;
}
export function conservativePreflightTokenizer(text) {
  const raw = defaultPreflightTokenizer(text);
  if (raw === 0 || !isSignedRefText(text)) return raw;
  return Math.ceil((raw * 13) / 10);
}

function cleanIdentifier(value, field, max) {
  if (typeof value !== 'string' || value.trim().length === 0 || [...value.trim()].length > max || /[\u0000-\u001F\u007F]/.test(value)) {
    throw new TypeError(field + ' must be a non-empty control-free string up to ' + max + ' characters');
  }
  return value.trim();
}

function cleanEpoch(value) {
  if (value === undefined) return '0';
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('contextEpoch must be a non-negative safe integer or non-empty string');
    return String(value);
  }
  if (typeof value !== 'string' || value.trim().length === 0 || [...value.trim()].length > 128 || /[\u0000-\u001F\u007F]/.test(value)) {
    throw new TypeError('contextEpoch must be a non-negative safe integer or non-empty control-free string up to 128 characters');
  }
  return value.trim();
}

// Audit context is host-supplied out of band; model/tool arguments must never select a budget scope.
export function normalizeAuditContext(context) {
  if (!isPlainObject(context)) throw new TypeError('audit context must be a plain object with sessionId');
  for (const key of Object.keys(context)) {
    if (!['sessionId', 'turnId', 'contextEpoch'].includes(key)) throw new TypeError('unknown audit context field: ' + key);
  }
  const sessionId = cleanIdentifier(context.sessionId, 'sessionId', 256);
  const turnId = context.turnId === undefined ? 'session-turn' : cleanIdentifier(context.turnId, 'turnId', 256);
  const contextEpoch = cleanEpoch(context.contextEpoch);
  return Object.freeze({ sessionId, turnId, contextEpoch });
}

export function materialKeyOf(context, item) {
  return [context.sessionId, context.contextEpoch, item.materialKind, item.nodeId, String(item.revision)].join('\u0000');
}

function emptyTurn() {
  return { autoTokens: 0, autoCards: 0, explicitTokens: 0 };
}

// In-memory metadata only: card/material identities and counters, never prompt bodies or ref tokens.
export class RecallBudgetLedger {
  #limits;
  #sessions = new Map();
  #messageOwner = new Map();
  #lastCardById = new Map();

  constructor(limits) {
    this.#limits = limits;
  }

  get sessionCount() { return this.#sessions.size; }

  #session(sessionId, create) {
    let session = this.#sessions.get(sessionId);
    if (!session) {
      if (!create) return null;
      if (this.#sessions.size >= this.#limits.maxSessions) {
        const oldest = this.#sessions.keys().next().value;
        if (oldest !== undefined) {
          const evicted = this.#sessions.get(oldest);
          this.#sessions.delete(oldest);
          for (const record of evicted.cards) {
            for (const messageId of record.messageIds) if (this.#messageOwner.get(messageId) === record) this.#messageOwner.delete(messageId);
            if (this.#lastCardById.get(record.cardId) === record) this.#lastCardById.delete(record.cardId);
          }
        }
      }
      session = { epochs: new Map(), cards: new Set() };
      this.#sessions.set(sessionId, session);
    } else if (create) {
      // Refresh insertion order so the session cap evicts the least recently used scope.
      this.#sessions.delete(sessionId);
      this.#sessions.set(sessionId, session);
    }
    return session;
  }

  #epoch(session, contextEpoch, create) {
    let epoch = session.epochs.get(contextEpoch);
    if (!epoch) {
      if (!create) return null;
      epoch = { observed: new Set(), retainedTokens: 0, explicitTokens: 0, turns: new Map(), trialObserved: new Set(), trialCards: 0, trialTokens: 0 };
      session.epochs.set(contextEpoch, epoch);
    }
    return epoch;
  }

  #turn(epoch, turnId, create) {
    let turn = epoch.turns.get(turnId);
    if (!turn) {
      if (!create) return null;
      turn = emptyTurn();
      epoch.turns.set(turnId, turn);
    }
    return turn;
  }

  isObserved(context, item) {
    const session = this.#sessions.get(context.sessionId);
    if (!session) return false;
    const epoch = session.epochs.get(context.contextEpoch);
    return Boolean(epoch && epoch.observed.has(materialKeyOf(context, item)));
  }

  chargeAuto(context, { tokens, items }) {
    if (!Number.isSafeInteger(tokens) || tokens < 0) throw new TypeError('auto token charge must be a non-negative safe integer');
    if (!Array.isArray(items) || items.length === 0) throw new TypeError('auto token charge needs at least one material item');
    const limits = this.#limits;
    const existingSession = this.#sessions.get(context.sessionId) ?? null;
    const existingEpoch = existingSession ? existingSession.epochs.get(context.contextEpoch) ?? null : null;
    const existingTurn = existingEpoch ? existingEpoch.turns.get(context.turnId) ?? null : null;
    const retained = existingEpoch ? existingEpoch.retainedTokens : 0;
    const turnTokens = existingTurn ? existingTurn.autoTokens : 0;
    const turnCards = existingTurn ? existingTurn.autoCards : 0;
    let failure = null;
    if (tokens > limits.autoNewPerStep) {
      failure = { limit: 'autoNewPerStep', budget: limits.autoNewPerStep, used: 0, needed: tokens };
    } else if (turnTokens + tokens > limits.autoNewPerTurn) {
      failure = { limit: 'autoNewPerTurn', budget: limits.autoNewPerTurn, used: turnTokens, needed: turnTokens + tokens };
    } else if (turnCards + 1 > limits.autoNewPerTurnCards) {
      failure = { limit: 'autoNewPerTurnCards', budget: limits.autoNewPerTurnCards, used: turnCards, needed: turnCards + 1 };
    } else if (retained + tokens > limits.requestTotalEngram) {
      failure = { limit: 'requestTotalEngram', budget: limits.requestTotalEngram, used: retained, needed: retained + tokens };
    }
    if (failure !== null) return Object.freeze({ ok: false, reason: 'budget_exhausted', ...failure });

    const session = this.#session(context.sessionId, true);
    const epoch = this.#epoch(session, context.contextEpoch, true);
    const turn = this.#turn(epoch, context.turnId, true);
    turn.autoTokens += tokens;
    turn.autoCards += 1;
    epoch.retainedTokens += tokens;
    for (const item of items) epoch.observed.add(materialKeyOf(context, item));
    return Object.freeze({
      ok: true, tokens, retainedTokens: epoch.retainedTokens,
      turnTokens: turn.autoTokens, turnCards: turn.autoCards,
    });
  }

  chargeExplicitRead(context, tokens) {
    if (!Number.isSafeInteger(tokens) || tokens < 0) throw new TypeError('explicit read token charge must be a non-negative safe integer');
    const existingSession = this.#sessions.get(context.sessionId) ?? null;
    const existingEpoch = existingSession ? existingSession.epochs.get(context.contextEpoch) ?? null : null;
    const existingTurn = existingEpoch ? existingEpoch.turns.get(context.turnId) ?? null : null;
    const used = existingTurn ? existingTurn.explicitTokens : 0;
    const limit = this.#limits.explicitReadPerTurn;
    if (used + tokens > limit) {
      return Object.freeze({
        ok: false, reason: 'budget_exhausted', limit: 'explicitReadPerTurn', budget: limit,
        used, needed: used + tokens,
      });
    }
    const session = this.#session(context.sessionId, true);
    const epoch = this.#epoch(session, context.contextEpoch, true);
    const turn = this.#turn(epoch, context.turnId, true);
    turn.explicitTokens += tokens;
    epoch.explicitTokens += tokens;
    return Object.freeze({ ok: true, tokens, turnTokens: turn.explicitTokens, sessionTokens: epoch.explicitTokens });
  }

  // M7.2c2: trial candidates have an independent budget bucket and observed set. Trial
  // charges never consume or mark the active auto budget/observed accounting.
  isTrialObserved(context, item) {
    const session = this.#sessions.get(context.sessionId);
    if (!session) return false;
    const epoch = session.epochs.get(context.contextEpoch);
    return Boolean(epoch && epoch.trialObserved.has(materialKeyOf(context, item)));
  }

  chargeTrial(context, { tokens, items }, limits) {
    if (!Number.isSafeInteger(tokens) || tokens < 0) throw new TypeError('trial token charge must be a non-negative safe integer');
    if (!Array.isArray(items) || items.length === 0) throw new TypeError('trial token charge needs at least one material item');
    if (!limits || !Number.isSafeInteger(limits.maxCardsPerEpoch) || limits.maxCardsPerEpoch < 1) throw new TypeError('trial limits need maxCardsPerEpoch');
    const existingSession = this.#sessions.get(context.sessionId) ?? null;
    const existingEpoch = existingSession ? existingSession.epochs.get(context.contextEpoch) ?? null : null;
    const used = existingEpoch ? existingEpoch.trialCards : 0;
    if (used + 1 > limits.maxCardsPerEpoch) {
      return Object.freeze({ ok: false, reason: 'budget_exhausted', limit: 'trialCardsPerEpoch', budget: limits.maxCardsPerEpoch, used, needed: used + 1 });
    }
    const session = this.#session(context.sessionId, true);
    const epoch = this.#epoch(session, context.contextEpoch, true);
    epoch.trialCards += 1;
    epoch.trialTokens += tokens;
    for (const item of items) epoch.trialObserved.add(materialKeyOf(context, item));
    return Object.freeze({ ok: true, tokens, cardsThisEpoch: epoch.trialCards, remainingThisEpoch: Math.max(0, limits.maxCardsPerEpoch - epoch.trialCards), tokensThisEpoch: epoch.trialTokens });
  }

  trialStatus(context, limits) {
    const session = context === undefined ? null : (this.#sessions.get(context.sessionId) ?? null);
    const epoch = context !== undefined && session ? session.epochs.get(context.contextEpoch) ?? null : null;
    const cards = epoch ? epoch.trialCards : 0;
    const tokens = epoch ? epoch.trialTokens : 0;
    const observed = epoch ? epoch.trialObserved.size : 0;
    const maxCardsPerEpoch = limits && Number.isSafeInteger(limits.maxCardsPerEpoch) ? limits.maxCardsPerEpoch : 0;
    return Object.freeze({
      cardsThisEpoch: cards, tokensThisEpoch: tokens, observedMaterials: observed,
      maxCardsPerEpoch, remainingThisEpoch: Math.max(0, maxCardsPerEpoch - cards),
    });
  }

  // M6-3 lifecycle metadata: only identities and monotonic stage flags. It never changes
  // prepared/observed/retained accounting and is discarded with the owning LRU session.
  prepareSemanticCard(context, cardId) {
    if (typeof cardId !== 'string' || cardId.length === 0) return false;
    const session = this.#sessions.get(context.sessionId) ?? null;
    if (!session) return false;
    const record = {
      cardId, sessionId: context.sessionId, contextEpoch: context.contextEpoch, turnId: context.turnId,
      messageIds: new Set(), deliveredMessages: new Set(), adoptedMessages: new Set(), bound: false,
    };
    session.cards.add(record);
    this.#lastCardById.set(cardId, record);
    return true;
  }

  bindSemanticCardMessages(cardId, messageIds) {
    if (typeof cardId !== 'string' || cardId.length === 0 || !Array.isArray(messageIds) || messageIds.length === 0 || messageIds.length > 32) return false;
    const record = this.#lastCardById.get(cardId);
    if (!record) return false;
    const unique = new Set();
    for (const messageId of messageIds) {
      if (typeof messageId !== 'string' || messageId.length === 0 || messageId.length > 512 || /[\u0000-\u001F\u007F]/.test(messageId)) return false;
      unique.add(messageId);
    }
    if (unique.size !== messageIds.length) return false;
    if (record.bound) return record.messageIds.size === unique.size && [...unique].every((id) => record.messageIds.has(id));
    for (const messageId of unique) if (this.#messageOwner.has(messageId)) return false;
    for (const messageId of unique) { record.messageIds.add(messageId); this.#messageOwner.set(messageId, record); }
    record.bound = true;
    return true;
  }

  recordSemanticCardDelivered(messageId) {
    if (typeof messageId !== 'string' || messageId.length === 0) return false;
    const record = this.#messageOwner.get(messageId);
    if (!record || !record.messageIds.has(messageId) || record.deliveredMessages.has(messageId)) return false;
    record.deliveredMessages.add(messageId);
    return true;
  }

  recordSemanticCardAdopted(messageId) {
    if (typeof messageId !== 'string' || messageId.length === 0) return false;
    const record = this.#messageOwner.get(messageId);
    if (!record || !record.messageIds.has(messageId) || record.adoptedMessages.has(messageId)) return false;
    record.adoptedMessages.add(messageId);
    return true;
  }

  lifecycleStatus(context) {
    let preparedCards = 0; let deliveredCards = 0; let adoptedCards = 0; let deliveredMessages = 0; let adoptedMessages = 0;
    for (const session of this.#sessions.values()) {
      for (const record of session.cards) {
        if (context !== undefined && (record.sessionId !== context.sessionId || record.contextEpoch !== context.contextEpoch || record.turnId !== context.turnId)) continue;
        preparedCards += 1;
        if (record.deliveredMessages.size > 0) deliveredCards += 1;
        if (record.adoptedMessages.size > 0) adoptedCards += 1;
        deliveredMessages += record.deliveredMessages.size;
        adoptedMessages += record.adoptedMessages.size;
      }
    }
    return Object.freeze({ version: SEMANTIC_CARD_LIFECYCLE_VERSION, preparedCards, deliveredCards, adoptedCards, deliveredMessages, adoptedMessages });
  }

  status(context) {
    const limits = this.#limits;
    if (context === undefined) return Object.freeze({ sessions: this.sessionCount, limits });
    const session = this.#sessions.get(context.sessionId) ?? null;
    const epoch = session ? session.epochs.get(context.contextEpoch) ?? null : null;
    const turn = epoch ? epoch.turns.get(context.turnId) ?? null : null;
    const retained = epoch ? epoch.retainedTokens : 0;
    const turnAutoTokens = turn ? turn.autoTokens : 0;
    const turnAutoCards = turn ? turn.autoCards : 0;
    const explicitTurn = turn ? turn.explicitTokens : 0;
    const explicitSession = epoch ? epoch.explicitTokens : 0;
    const observed = epoch ? epoch.observed.size : 0;
    return Object.freeze({
      auto: Object.freeze({
        tokensRetained: retained,
        tokensThisTurn: turnAutoTokens,
        cardsThisTurn: turnAutoCards,
        observedMaterials: observed,
        stepLimit: limits.autoNewPerStep,
        remainingTurnTokens: Math.max(0, limits.autoNewPerTurn - turnAutoTokens),
        remainingTurnCards: Math.max(0, limits.autoNewPerTurnCards - turnAutoCards),
        remainingSessionTokens: Math.max(0, limits.requestTotalEngram - retained),
      }),
      explicitRead: Object.freeze({
        tokensThisTurn: explicitTurn,
        remainingThisTurn: Math.max(0, limits.explicitReadPerTurn - explicitTurn),
        tokensSession: explicitSession,
      }),
      totals: Object.freeze({
        autoTokensSession: retained,
        explicitReadTokensSession: explicitSession,
        totalTokensSession: retained + explicitSession,
      }),
    });
  }
}
