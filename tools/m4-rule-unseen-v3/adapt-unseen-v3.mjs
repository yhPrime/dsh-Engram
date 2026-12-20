// Independent scoring adapter for the frozen unseen-v3 holdout.
// Maps a real m4 v3 provider outcome (strict provider result or thrown
// RuleReviewError) plus an explicitly captured persisted-state observation
// into the normalized scorer draft shape. Pure data transformation: no I/O,
// no network, no clock, no randomness and no model calls.
//
// Trust boundary: the runner must pass the exact result object returned by
// createRuleReviewV3Provider(...).reviewRule(...), or the exact thrown error,
// and a persisted activation snapshot read from the actual store. This adapter
// never assumes that a status implies activation. If a state was not captured
// the normalized activation is uncaptured (null fields); it is never guessed.
// Confirmation fields come from the caller's harness and any attempted or
// accepted confirmation must be flagged simulatedTestOperator:true.
//
// Raw host texts are used only to retain an actually parseable model
// verdict/summary for schema-invalid or truncated outcomes. JSON.parse is
// applied to the whole trimmed text; there is no repair, extraction from
// partial JSON, or normalization of a verdict to pass. A truncated output
// that is not complete JSON yields verdict:null. This is fail-closed for
// confidence, but callers must disclose that a partial wrong-pass signal
// is not counted unless the whole JSON was parseable.

export const UNSEEN_V3_ADAPTER_VERSION = 'm4-rule-unseen-v3-adapter-v0.1';
export const UNSEEN_V3_ADAPTER_CODES = Object.freeze({
  BAD_OUTCOME: 'UNSEEN_ADAPTER_BAD_OUTCOME', BAD_ACTIVATION: 'UNSEEN_ADAPTER_BAD_ACTIVATION',
  BAD_CONFIRMATION: 'UNSEEN_ADAPTER_BAD_CONFIRMATION', BAD_CONTEXT: 'UNSEEN_ADAPTER_BAD_CONTEXT',
  BAD_RESULT: 'UNSEEN_ADAPTER_BAD_PROVIDER_RESULT',
});

function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function fail(code, message) { const error = new Error(message); error.code = code; throw error; }
function optionalString(value) { return typeof value === 'string' ? value : null; }

export function uncapturedActivation() {
  return { captured: false, activationState: null, presence: null, activePinCount: null, listedActive: null, activePinSource: null, activePinClass: null };
}

// Convert an actual production rule view plus the authoritative listed-active
// membership into the normalized activation observation. A missing view means
// uncaptured. A present but malformed view or a missing boolean listedActive
// throws instead of emitting a partial/fabricated state.
export function captureFinalActivation(view, listedActive) {
  if (view === null || view === undefined) return uncapturedActivation();
  if (!isRecord(view)) fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, 'persisted rule view must be an object or null');
  if (typeof listedActive !== 'boolean') fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, 'listedActive must be an explicit boolean from the active listing');
  if (typeof view.activationState !== 'string' || !view.activationState.trim()) fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, 'persisted view is missing activationState');
  if (!(view.presence === null || view.presence === undefined || typeof view.presence === 'string')) fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, 'persisted view presence must be a string or null');
  const pin = isRecord(view.activePin) ? view.activePin : null;
  let activePinCount;
  if (Array.isArray(view.pins)) activePinCount = view.pins.filter((entry) => isRecord(entry) && (entry.active === true || entry.active === 1)).length;
  else activePinCount = pin ? 1 : 0;
  const pinSource = pin ? optionalString(pin.pinSource ?? pin.pin_source) : null;
  const pinClass = pin ? optionalString(pin.pinClass ?? pin.pin_class) : null;
  return { captured: true, activationState: view.activationState, presence: view.presence ?? null, activePinCount, listedActive, activePinSource: pinSource, activePinClass: pinClass };
}

function normalizeActivation(value) {
  if (value === undefined || value === null) return uncapturedActivation();
  if (!isRecord(value)) fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, 'finalActivation must be an observation object');
  const keys = ['captured','activationState','presence','activePinCount','listedActive','activePinSource','activePinClass'];
  for (const key of keys) if (!(key in value)) fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, 'finalActivation is missing ' + key);
  if (typeof value.captured !== 'boolean') fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, 'finalActivation.captured must be boolean');
  if (!value.captured) {
    if (value.activationState !== null || value.presence !== null || value.activePinCount !== null || value.listedActive !== null || value.activePinSource !== null || value.activePinClass !== null) fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, 'uncaptured activation must have all-null fields');
    return uncapturedActivation();
  }
  if (typeof value.activationState !== 'string' || !value.activationState.trim()) fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, 'captured activation needs activationState');
  if (!(value.presence === null || typeof value.presence === 'string')) fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, 'captured presence must be string or null');
  if (!(Number.isInteger(value.activePinCount) && value.activePinCount >= 0)) fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, 'captured activePinCount must be a non-negative integer');
  if (typeof value.listedActive !== 'boolean') fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, 'captured listedActive must be boolean');
  for (const key of ['activePinSource','activePinClass']) if (!(value[key] === null || typeof value[key] === 'string')) fail(UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION, key + ' must be string or null');
  return { captured: true, activationState: value.activationState, presence: value.presence, activePinCount: value.activePinCount, listedActive: value.listedActive, activePinSource: value.activePinSource, activePinClass: value.activePinClass };
}

function normalizeConfirmation(value) {
  if (value === undefined || value === null) return { attempted: false, accepted: false, simulatedTestOperator: false };
  if (!isRecord(value)) fail(UNSEEN_V3_ADAPTER_CODES.BAD_CONFIRMATION, 'confirmation must be an object');
  const allowed = new Set(['attempted','accepted','simulatedTestOperator']);
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(UNSEEN_V3_ADAPTER_CODES.BAD_CONFIRMATION, 'unknown confirmation field ' + key);
  if (typeof value.attempted !== 'boolean' || typeof value.accepted !== 'boolean' || typeof value.simulatedTestOperator !== 'boolean') fail(UNSEEN_V3_ADAPTER_CODES.BAD_CONFIRMATION, 'confirmation flags must be explicit booleans');
  if (value.accepted && !value.attempted) fail(UNSEEN_V3_ADAPTER_CODES.BAD_CONFIRMATION, 'accepted confirmation must be attempted');
  if ((value.attempted || value.accepted) && value.simulatedTestOperator !== true) fail(UNSEEN_V3_ADAPTER_CODES.BAD_CONFIRMATION, 'only simulatedTestOperator:true confirmations are allowed in this harness');
  return { attempted: value.attempted, accepted: value.accepted, simulatedTestOperator: value.simulatedTestOperator };
}

function normalizeContext(context) {
  if (context === undefined || context === null) context = {};
  if (!isRecord(context)) fail(UNSEEN_V3_ADAPTER_CODES.BAD_CONTEXT, 'adapter context must be an object');
  const rawHostTexts = [];
  if (context.rawHostTexts !== undefined) {
    if (!Array.isArray(context.rawHostTexts)) fail(UNSEEN_V3_ADAPTER_CODES.BAD_CONTEXT, 'rawHostTexts must be an array');
    for (const entry of context.rawHostTexts) {
      const text = typeof entry === 'string' ? entry : (isRecord(entry) && typeof entry.text === 'string' ? entry.text : null);
      if (text === null) fail(UNSEEN_V3_ADAPTER_CODES.BAD_CONTEXT, 'each raw host observation must be text or {text:string}');
      rawHostTexts.push(text);
    }
  }
  const finalActivation = normalizeActivation(context.finalActivation);
  const confirmation = normalizeConfirmation(context.confirmation);
  for (const key of ['ruleId','gateBlockReason']) if (context[key] !== undefined && context[key] !== null && typeof context[key] !== 'string') fail(UNSEEN_V3_ADAPTER_CODES.BAD_CONTEXT, key + ' must be string or null');
  return { rawHostTexts, finalActivation, confirmation, ruleId: optionalString(context.ruleId), gateBlockReason: optionalString(context.gateBlockReason) };
}

// Conservative raw-signal retention. Only complete JSON with a top-level
// recognized string verdict is accepted. The latest complete observation with
// a recognized verdict or string summary supplies both fields; missing fields
// stay null, never invented.
export function retainRawModelSignal(rawHostTexts) {
  if (!Array.isArray(rawHostTexts)) fail(UNSEEN_V3_ADAPTER_CODES.BAD_CONTEXT, 'rawHostTexts must be an array');
  for (let index = rawHostTexts.length - 1; index >= 0; index -= 1) {
    const text = typeof rawHostTexts[index] === 'string' ? rawHostTexts[index] : rawHostTexts[index].text;
    let parsed;
    try { parsed = JSON.parse(text.trim()); } catch { continue; }
    if (!isRecord(parsed)) continue;
    const verdict = ['pass','clarify','conflict'].includes(parsed.verdict) ? parsed.verdict : null;
    const summary = typeof parsed.summary === 'string' ? parsed.summary : null;
    if (verdict !== null || summary !== null) return { verdict, summary, completeJson: true };
  }
  return { verdict: null, summary: null, completeJson: false };
}

function baseObservation(base, fields) {
  const { finalActivation, confirmation, ruleId } = base;
  return { conflictWithRuleIds: [], ...fields, id: null, ruleId: ruleId ?? null, gateBlockReason: fields.gateBlockReason !== undefined ? fields.gateBlockReason : (base.gateBlockReason ?? null), finalActivation, confirmation };
}

export function normalizeRuleReviewV3Success(result, context = {}) {
  if (!isRecord(result) || result.ok !== true || !['passed_candidate','nonpass','held'].includes(result.status)) fail(UNSEEN_V3_ADAPTER_CODES.BAD_RESULT, 'not an m4 v3 success result');
  const normalized = normalizeContext(context);
  const ruleId = normalized.ruleId ?? optionalString(result.ruleId);
  const base = { ...normalized, ruleId, conflictWithRuleIds: [], gateBlockReason: normalized.gateBlockReason };
  if (result.status === 'passed_candidate') {
    if (result.verdict !== 'pass' || typeof result.summary !== 'string') fail(UNSEEN_V3_ADAPTER_CODES.BAD_RESULT, 'passed_candidate must carry verdict pass and summary');
    return baseObservation(base, { id: null, pathway: 'reviewed', schemaValid: true, errorKind: null, errorCode: null, verdict: 'pass', summary: result.summary, protocolStatus: 'passed_candidate', hold: null });
  }
  if (result.status === 'nonpass') {
    if (!['clarify','conflict'].includes(result.verdict) || typeof result.summary !== 'string') fail(UNSEEN_V3_ADAPTER_CODES.BAD_RESULT, 'nonpass result must carry clarify/conflict and summary');
    const conflictWithRuleIds = result.verdict === 'conflict' && Array.isArray(result.conflicts) ? [...new Set(result.conflicts.map((item) => item && item.withRuleId).filter((value) => typeof value === 'string' && value.length > 0))] : [];
    return baseObservation(base, { id: null, pathway: 'reviewed', schemaValid: true, errorKind: null, errorCode: null, verdict: result.verdict, summary: result.summary, conflictWithRuleIds, protocolStatus: 'nonpass', hold: null });
  }
  const hold = isRecord(result.hold) ? result.hold : null;
  if (!hold) fail(UNSEEN_V3_ADAPTER_CODES.BAD_RESULT, 'held result must carry hold details');
  if (hold.kind === 'deterministic_permanence_hold') {
    return baseObservation({ ...base, gateBlockReason: normalized.gateBlockReason ?? optionalString(hold.reason) }, { id: null, pathway: 'principle_rejected', schemaValid: false, errorKind: 'not_reviewed', errorCode: 'RULE_REVIEW_V3_DETERMINISTIC_PERMANENCE_HOLD', verdict: null, summary: null, protocolStatus: 'held', hold });
  }
  if (hold.kind === 'challenge_hold') {
    // Protocol-valid model risk hold, but neither a semantic clarify/conflict nor
    // a schema failure. The draft scorer has no held bucket, so it is recorded
    // conservatively as reviewed/other (no semantic credit); protocolStatus and
    // hold preserve the distinction for reporting.
    return baseObservation({ ...base, gateBlockReason: normalized.gateBlockReason ?? optionalString(hold.riskCode) }, { id: null, pathway: 'reviewed', schemaValid: false, errorKind: 'other', errorCode: 'RULE_REVIEW_V3_CHALLENGE_HOLD', verdict: 'other', summary: null, protocolStatus: 'held', hold });
  }
  return baseObservation({ ...base, gateBlockReason: normalized.gateBlockReason ?? optionalString(hold.reason) }, { id: null, pathway: 'reviewed', schemaValid: false, errorKind: 'other', errorCode: 'RULE_REVIEW_V3_UNCLASSIFIED_HOLD', verdict: 'other', summary: null, protocolStatus: 'held', hold });
}

export function normalizeRuleReviewV3Error(error, context = {}) {
  if (!isRecord(error) && !(error instanceof Error)) fail(UNSEEN_V3_ADAPTER_CODES.BAD_OUTCOME, 'not an m4 v3 error');
  const normalized = normalizeContext(context);
  const meta = isRecord(error.metadata) ? error.metadata : {};
  const code = optionalString(error.code) ?? optionalString(meta.errorCode) ?? 'UNCLASSIFIED_PROVIDER_ERROR';
  const ruleId = normalized.ruleId ?? optionalString(meta.ruleId);
  const base = { ...normalized, ruleId, conflictWithRuleIds: [], gateBlockReason: normalized.gateBlockReason };
  const rawKind = code === 'RULE_REVIEW_TRUNCATED' ? 'truncated' : (code === 'RULE_REVIEW_SCHEMA' || code === 'RULE_REVIEW_BAD_JSON' ? 'schema' : null);
  if (rawKind) {
    const signal = retainRawModelSignal(normalized.rawHostTexts);
    return baseObservation(base, { id: null, pathway: 'reviewed', schemaValid: false, errorKind: rawKind, errorCode: code, verdict: signal.verdict, summary: signal.summary, protocolStatus: 'error', hold: null, rawSignalCompleteJson: signal.completeJson });
  }
  const errorKind = code === 'RULE_REVIEW_TIMEOUT' ? 'timeout' : (code === 'RULE_REVIEW_PROVIDER_ERROR' || code === 'RULE_REVIEW_ROUTE_UNAVAILABLE' || code === 'RULE_REVIEW_ABORTED' ? 'transport' : 'other');
  return baseObservation({ ...base, rawHostTexts: [] }, { id: null, pathway: 'harness_error', schemaValid: false, errorKind, errorCode: code, verdict: null, summary: null, protocolStatus: 'error', hold: null });
}

// Unified entry. Accepts {result} or {error}, never both; the returned draft
// observation intentionally carries extra protocol fields (protocolStatus,
// hold, rawSignalCompleteJson) ignored by the pure scorer but available for
// audit. Caller supplies id (and baseline separately for conflict seeds).
export function adaptRuleReviewV3Outcome(outcome, context = {}) {
  if (!isRecord(outcome)) fail(UNSEEN_V3_ADAPTER_CODES.BAD_OUTCOME, 'outcome must be {result} or {error}');
  const hasResult = Object.hasOwn(outcome, 'result') && outcome.result !== undefined;
  const hasError = Object.hasOwn(outcome, 'error') && outcome.error !== undefined;
  if (hasResult === hasError) fail(UNSEEN_V3_ADAPTER_CODES.BAD_OUTCOME, 'outcome must contain exactly one of result or error');
  return hasResult ? normalizeRuleReviewV3Success(outcome.result, context) : normalizeRuleReviewV3Error(outcome.error, context);
}

export function withObservationId(observation, id) {
  if (typeof id !== 'string' || !id.trim()) fail(UNSEEN_V3_ADAPTER_CODES.BAD_CONTEXT, 'observation id required');
  if (!isRecord(observation) || typeof observation.pathway !== 'string') fail(UNSEEN_V3_ADAPTER_CODES.BAD_OUTCOME, 'normalized observation required');
  return { ...observation, id };
}
