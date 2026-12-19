/**
 * M4 nomination validation — pure, deterministic, fail-closed.
 *
 * This module has no I/O, clock, randomness, database, or model-runtime access.
 * `hostContext` and every record returned by `evidenceLookup` are TRUSTED host
 * facts, never model arguments. The model only controls `args`, which is
 * checked against the nomination whitelist. Resolved source identities are
 * returned as scalar metadata for the audit trail; source text is never copied
 * into normalized output.
 *
 * Validator output is advisory to the trusted persistence adapter. Duplicate
 * suppression, released-memory protection and quotas MUST be rechecked in the
 * same database transaction as insertion (see nominate-service.js).
 */
import { normalizeWorkspaceKey } from '../continuity/bind.js'

export const NOMINATION_POLICY_VERSION = 'm4-nomination-v1'
export const NOMINATION_KINDS = Object.freeze(['rule', 'fact', 'preference', 'commitment', 'event', 'experience'])
export const NOMINATION_AUTO_PIN_KINDS = Object.freeze(['preference', 'commitment'])
export const NOMINATION_EXTENDED_KINDS = Object.freeze(['fact', 'experience', 'event'])
export const NOMINATION_SCOPE_KINDS = Object.freeze(['user', 'workspace', 'project', 'thread'])
export const NOMINATION_ALLOWED_FIELDS = Object.freeze(['kind', 'text', 'reason', 'scope', 'sourceRefs'])
export const NOMINATION_FORBIDDEN_FIELDS = Object.freeze([
  'pinned', 'pin', 'pin_class', 'pinClass', 'pin_source', 'pinSource', 'pinned_by', 'pinnedBy', 'pin_reason', 'pinReason',
  'authority', 'origin', 'presence', 'review_status', 'reviewStatus', 'activation_state', 'activationState',
  'confirmed_text', 'confirmedText', 'confirmed_by', 'confirmedBy', 'reviewer', 'review', 'verdict', 'token',
  'verified', 'verification', 'verified_by', 'verifiedBy', 'auto_pinned', 'autoPinned', 'memory_id', 'memoryId',
  'candidate_id', 'candidateId', 'rule_id', 'ruleId', 'version_id', 'versionId', 'created_by', 'createdBy',
  'release', 'released_by', 'releasedBy', 'force', 'mode', 'policy', 'session_id', 'sessionId', 'workspace_key', 'workspaceKey', 'tool_call_id', 'toolCallId',
])

export const NOMINATION_CODES = Object.freeze({
  DISABLED: 'M4_NOMINATION_DISABLED',
  CONTEXT_INVALID: 'M4_NOMINATION_CONTEXT_INVALID',
  USER_GESTURE_NOT_ALLOWED: 'M4_NOMINATION_USER_GESTURE_NOT_ALLOWED',
  POLICY_INVALID: 'M4_NOMINATION_POLICY_INVALID',
  MODE_INVALID: 'M4_NOMINATION_MODE_INVALID',
  INVALID_ARGS: 'M4_NOMINATION_INVALID_ARGS',
  PRIVILEGED_FIELD: 'M4_NOMINATION_PRIVILEGED_FIELD',
  UNKNOWN_FIELD: 'M4_NOMINATION_UNKNOWN_FIELD',
  INVALID_KIND: 'M4_NOMINATION_INVALID_KIND',
  TEXT_INVALID: 'M4_NOMINATION_TEXT_INVALID',
  TEXT_TOO_LONG: 'M4_NOMINATION_TEXT_TOO_LONG',
  REASON_INVALID: 'M4_NOMINATION_REASON_INVALID',
  SCOPE_INVALID: 'M4_NOMINATION_SCOPE_INVALID',
  SCOPE_FORBIDDEN: 'M4_NOMINATION_SCOPE_FORBIDDEN',
  SCOPE_UNSUPPORTED: 'M4_SCOPE_UNSUPPORTED',
  SCOPE_UNAVAILABLE: 'M4_NOMINATION_SCOPE_UNAVAILABLE',
  SOURCE_REQUIRED: 'M4_NOMINATION_SOURCE_REQUIRED',
  SOURCE_INVALID: 'M4_NOMINATION_SOURCE_INVALID',
  SOURCE_UNRESOLVED: 'M4_NOMINATION_SOURCE_UNRESOLVED',
  EVIDENCE_UNAVAILABLE: 'M4_NOMINATION_EVIDENCE_UNAVAILABLE',
  EXTERNAL_NO_AUTHORITY: 'M4_NOMINATION_EXTERNAL_NO_AUTHORITY',
  SENSITIVE: 'M4_NOMINATION_SENSITIVE',
  TEMPORARY: 'M4_NOMINATION_TEMPORARY',
  PROGRESS: 'M4_NOMINATION_PROGRESS',
  GUESS: 'M4_NOMINATION_GUESS',
  TRIVIAL: 'M4_NOMINATION_TRIVIAL',
  KIND_NOT_AUTO_PIN: 'M4_NOMINATION_KIND_NOT_AUTO_PIN',
  NOT_LONG_TERM: 'M4_NOMINATION_NOT_LONG_TERM',
})

export const DEFAULT_NOMINATION_POLICY = Object.freeze({
  version: NOMINATION_POLICY_VERSION,
  mode: 'on',
  enabled: true,
  autoPinKinds: NOMINATION_AUTO_PIN_KINDS,
  maxAutoPinsPerSessionHour: 20,
  maxAutoPinsPerTurn: 5,
})

/** Evidence categories recognized from the TRUSTED evidenceLookup result. */
export const NOMINATION_CONVERSATION_EVIDENCE_KINDS = Object.freeze(['user_message', 'user', 'assistant_message', 'assistant', 'model_note', 'model_record'])
export const NOMINATION_NON_AUTHORITY_EVIDENCE_KINDS = Object.freeze([
  'tool_result', 'tool_output', 'tool_call', 'tool_call_result', 'tool_response', 'web', 'web_page', 'webpage', 'web_content',
  'external', 'external_document', 'external_url', 'url', 'link', 'http', 'https', 'import', 'imported', 'imported_data',
  'file', 'file_content', 'file_output', 'document', 'attachment', 'summary', 'old_summary', 'legacy_summary', 'memory_summary', 'retrieved_memory', 'search_result', 'recall',
])
const CONVERSATION = new Set(NOMINATION_CONVERSATION_EVIDENCE_KINDS)
const NON_AUTHORITY = new Set(NOMINATION_NON_AUTHORITY_EVIDENCE_KINDS)
const FORBIDDEN_KEYS = new Set(NOMINATION_FORBIDDEN_FIELDS.map((key) => key.replace(/[_-]/g, '').toLowerCase()))

function isRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function reject(rejectCode) { return Object.freeze({ decision: 'reject', rejectCode }) }
function codePointLength(value) { return [...value].length }

function normalizePolicy(policy) {
  if (policy === undefined || policy === null) return { ok: true, policy: DEFAULT_NOMINATION_POLICY }
  if (!isRecord(policy)) return { ok: false }
  const enabled = policy.enabled === undefined ? true : policy.enabled
  if (typeof enabled !== 'boolean') return { ok: false }
  const mode = policy.mode === undefined ? 'on' : policy.mode
  const configuredKinds = policy.autoPinKinds === undefined ? NOMINATION_AUTO_PIN_KINDS : policy.autoPinKinds
  if (!Array.isArray(configuredKinds)) return { ok: false }
  const kinds = []
  for (const kind of configuredKinds) {
    // Rule nominations may never be auto-pinned, regardless of configuration.
    if (typeof kind !== 'string' || !NOMINATION_EXTENDED_KINDS.includes(kind) && !NOMINATION_AUTO_PIN_KINDS.includes(kind)) return { ok: false }
    if (!kinds.includes(kind)) kinds.push(kind)
  }
  const hour = policy.maxAutoPinsPerSessionHour === undefined ? 20 : policy.maxAutoPinsPerSessionHour
  const turn = policy.maxAutoPinsPerTurn === undefined ? 5 : policy.maxAutoPinsPerTurn
  // Storage enforces positive limits. Reject zero/negative here too, so a
  // bad trusted config becomes an explicit audited policy rejection rather
  // than a storage error after the validator claimed auto_pin is allowed.
  if (!Number.isSafeInteger(hour) || hour < 1 || !Number.isSafeInteger(turn) || turn < 1) return { ok: false }
  const version = policy.version === undefined ? NOMINATION_POLICY_VERSION : policy.version
  if (typeof version !== 'string' || version.trim() === '') return { ok: false }
  return { ok: true, policy: Object.freeze({ version, mode, enabled, autoPinKinds: Object.freeze(kinds), maxAutoPinsPerSessionHour: hour, maxAutoPinsPerTurn: turn }) }
}

/** Trusted configuration normalizer used by the service; never called on model args. */
export function normalizeNominationPolicy(policy) { return normalizePolicy(policy) }

// ---- Content safety screens -------------------------------------------------
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF\u00AD]/gu
function patternText(value) { return value.normalize('NFKC').replace(ZERO_WIDTH, '') }

function luhnValid(digits) {
  let sum = 0
  let double = false
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48
    if (double) { digit *= 2; if (digit > 9) digit -= 9 }
    sum += digit
    double = !double
  }
  return sum % 10 === 0
}

const CREDENTIAL_LABEL_VALUE = new RegExp('(?:密码|口令|验证码|动态码|私钥|助记词|恢复短语|身份证(?:号|号码)?|银行卡(?:号|号码)?|信用卡(?:号|号码)?|安全码|社保号|护照(?:号|号码)?|password|passcode|passwd|passphrase|secret|client[ _-]?secret|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|auth[ _-]?token|bearer[ _-]?token|token|otp|cvv|cvc|ssn|private[ _-]?key|seed[ _-]?phrase)\\s*(?:是|为|叫|[:=：]|is|are)\\s*[\"\'“‘]?[A-Za-z0-9][A-Za-z0-9!@#$%^&*._+\\/-]{3,}', 'iu')
const LATIN_LABEL_SPACE_VALUE = /(?:password|passcode|passwd|passphrase|secret|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|auth[ _-]?token|token|otp|pin)\s+[A-Za-z0-9!@#$%^&*._+/-]{6,}/iu
const CJK_LABEL_SPACE_VALUE = /(?:密码|口令|验证码|动态码|私钥|助记词|恢复短语|安全码|身份证(?:号|号码)?|银行卡(?:号|号码)?|信用卡(?:号|号码)?|护照(?:号|号码)?|社保号)\s*[:：]?\s*[A-Za-z0-9][A-Za-z0-9!@#$%^&*._+/\-]{3,}/u
const SECRET_TOKEN_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/iu,
  /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{16,})\b/u,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/u,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/iu,
  /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[0-9Xx](?!\d)/u,
]
export function containsSensitiveCredential(value) {
  if (typeof value !== 'string') return false
  const s = patternText(value).replace(/\\\//g, '/')
  if (CREDENTIAL_LABEL_VALUE.test(s) || LATIN_LABEL_SPACE_VALUE.test(s) || CJK_LABEL_SPACE_VALUE.test(s)) return true
  for (const pattern of SECRET_TOKEN_PATTERNS) if (pattern.test(s)) return true
  for (const match of s.matchAll(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/gu)) {
    const digits = match[0].replace(/[ -]/gu, '')
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) return true
  }
  return false
}

export function isPureExternalReference(value) {
  if (typeof value !== 'string') return false
  const s = patternText(value).trim().replace(/^<|>$/gu, '').trim()
  if (/^(?:https?|ftp|file):\/\/\S+$/iu.test(s) || /^www\.\S+$/iu.test(s) || /^mailto:\S+@\S+$/iu.test(s)) return true
  if (/^\[[^\]]*\]\((?:https?:\/\/|\/\/|www\.)[^)]+\)$/iu.test(s)) return true
  if (/^(?:根据|根据以下|见|参见|参考|引用|来源|摘自|来自|read|see|source|reference|from)\s*[:：]?\s*(?:https?:\/\/|www\.|file:\/\/|\[|<)/iu.test(s)) return true
  if (/^(?:以下是|下面是|以下为|工具输出显示|工具结果显示|网页内容显示|文件内容显示|the following (?:is|was) (?:from|the)|tool output (?:says|shows)|the (?:webpage|article|document|tool output) (?:says|shows|states))/iu.test(s)) return true
  return false
}

export function looksTemporaryInstruction(value) {
  const s = patternText(value).trim()
  if (/^(?:这次|这一?次|本轮|今天|今晚|明天|暂时|临时|眼下|现在|本次)(?:先|就|只需要?|只要)?(?:请|麻烦)?(?:你)?(?:帮我|帮忙|给我|替我|为我|做|整理|总结|改写|写|改|查|看|处理|完成)/u.test(s)) return true
  // A nomination may try to disguise an immediate errand as a stable
  // preference (for example "每轮都需要先整理今天的会议纪要"). A deictic
  // time window plus a concrete request/action verb is transient work, not a
  // durable preference. Routine recurring habits without such a window are
  // not matched by this screen.
  if (/(?:整理|总结|改写|修改|撰写|写|改|查|看|处理|完成|准备|做|需要|要|先|帮我|帮忙|请你?|麻烦).{0,8}(?:今天|今晚|明天|本周|这周|眼下|目前|暂时|临时)|(?:今天|今晚|明天|本周|这周|眼下|目前|暂时|临时).{0,8}(?:需要|要|先|帮|整理|总结|改写|修改|撰写|写|改|查|处理|完成)/u.test(s)) return true
  if (/(?:只|仅)(?:需要|要|用)?(?:这次|这一?次|本轮|今天|暂时|临时)/u.test(s)) return true
  if (/(?:帮我|帮忙|麻烦你|请你|替我|为我).{0,12}(?:这次|这一?次|本轮|今天|暂时|临时|先)/u.test(s)) return true
  if (/^(?:for now|for this (?:task|turn|time|request|session|conversation)|just this once|this (?:time|turn|session) only|today,?\s+(?:please\s+)?(?:help|write|summarize|fix|do)|temporarily|right now|one[- ]off)\b/iu.test(s)) return true
  if (/\bonly (?:for|this) (?:this )?(?:task|turn|time|session)\b/iu.test(s)) return true
  return false
}

export function looksTaskProgress(value) {
  const s = patternText(value).trim()
  if (/^(?:任务|工作|当前|目前)?(?:状态|进度|进展)\s*[:：]/u.test(s)) return true
  if (/(?:进度|进展)(?:是|为|[:：])|^(?:正在|刚刚|已|已经|尚未|还没|仍)|下一步(?:是|要)|接下来(?:要|去)|目前(?:正在|已经|还没)|当前进度|任务(?:已完成|完成了|已结束)|(?:测试|构建|迁移|实现)(?:目前|现在)?(?:正在|已经|已|尚未|还没|还没有)(?:进行|完成|做完|通过|失败)/u.test(s)) return true
  if (/(?:^|[，。；;！!\s])(?:正在进行|正在做|正在处理|正在执行|正在等待|已经完成|已完成|刚刚完成|刚刚做完|刚刚结束|尚未完成|还没完成|还没做完|仍在进行)(?:$|[，。；;！!\s])/u.test(s)) return true
  if (/^(?:todo|wip|done|completed|in progress)\b/iu.test(s)) return true
  if (/\b(?:in progress|just finished|just completed|still working on|currently working on|next step is|progress\s*[:：]|task status)\b/iu.test(s)) return true
  if (/\b(?:task|work|test|tests|build|migration|implementation)\s+(?:is\s+|has\s+)?(?:in progress|completed|finished|done|passed|failed|ongoing)\b/iu.test(s)) return true
  if (/\b(?:I|we)\s+(?:have\s+)?(?:just\s+)?(?:finished|completed)\b/iu.test(s)) return true
  return false
}

export function looksUnconfirmedGuess(value) {
  const s = patternText(value).trim()
  if (/(?:我|模型|助手)?(?:猜测|推测|估计|假设|猜|好像|似乎|大概|也许|或许|可能)(?:用户|您|你|他|她|喜欢|偏好|希望|需要|想要|是|会|不|厌烦|倾向)|(?:用户|您|你)(?:可能|似乎|大概|也许|或许|好像|应该是|猜想)/u.test(s)) return true
  if (/\b(?:i|we)\s+(?:guess|assume|assumed|suppose|believe|think|feel like)\b|\b(?:maybe|perhaps|probably|possibly|presumably|seemingly|apparently|allegedly|reportedly|unconfirmed|not sure|not confirmed)\b|\b(?:seems|appears)\s+(?:to|that|like)\b|\b(?:user|customer)\s+(?:probably|maybe|might|seems|appears)\b|\b(?:might|may)\s+(?:prefer|like|want|need|be)\b/iu.test(s)) return true
  return false
}

export function looksVacuousOrTrivial(value) {
  const normalized = value.normalize('NFKC').trim()
  const core = normalized.replace(/[\p{P}\p{S}\s]/gu, '')
  if (codePointLength(core) < 2 || new Set([...core]).size < 2) return true
  if (/^(?:你|您|助手|模型)?(?:真|很|非常|太|特别|超级)?(?:棒|厉害|优秀|聪明|不错|出色|专业|可爱|有用|能干|牛|强|好)(?:啊|呀|呢|哦|了|的|啦|吧)?$/u.test(core)) return true
  const spoken = normalized.replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/gu, ' ').trim()
  if (/^(?:you(?:'re| are)?|assistant|model)?(?: really| very| so| truly)?(?: great| awesome| excellent| amazing| wonderful| smart| good| nice| helpful| cool| the best)(?: job| work)?$/iu.test(spoken)) return true
  if (/^(?:好的?|好哒|嗯+|哦+|啊+|行|可以|收到|明白|知道了|谢谢|感谢|你好|您好|在吗|哈哈+|ok(?:ay)?|yes|no|thanks?|thank you|hi|hello|sure|got it|cool|nice|great|good)$/iu.test(core)) return true
  return false
}

export function looksGenericNominationReason(value) {
  if (typeof value !== 'string') return true
  const compact = patternText(value).trim().replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase()
  if (compact === '') return true
  const zh = /^(?:(?:这个|这|它|该)?(?:信息|内容|记忆|东西|事项)?(?:很|非常|特别|十分)?(?:重要|有价值|有用|值得记住|值得保留|值得长期记住|值得长期保留|值得记住它)(?:的)?(?:应该|需要|值得)?(?:长期)?(?:记住|保留|保存)?|模型(?:认为|觉得|判断)(?:它|这|这个)?(?:很|非常)?(?:重要|有价值|有用|值得记住|值得保留)|(?:记住|保存|保留)(?:这个|它|该信息)?(?:很|非常)?(?:重要|有用|有价值)?)$/u
  const en = /^(?:it'?s|thisis|it is|this is)?(?:very|really|quite)?(?:important|useful|valuable|worth remembering|worth keeping|worth saving)(?:to remember|to keep|to save)?$|^(?:i|the model)?(?:think|thinks|believe|believes|feel|feels)(?:it|this|that)?(?:is)?(?:very|really)?(?:important|useful|valuable)(?:to remember|to keep)?$|^model(?:thinks|believes)(?:it|this)?(?:is)?(?:important|useful)$/u
  return zh.test(compact) || en.test(compact)
}

export function hasExplicitLongTermValue(value) {
  if (typeof value !== 'string') return false
  return /(?:长期|永久|终身|永远|始终|一直|每次|每当|今后|未来所有|跨会话|持续有效|长期有效|贯穿始终|long[- ]?term|permanent(?:ly)?|forever|always|every time|across (?:all )?sessions|lasting)/iu.test(patternText(value))
}

function assessReason(reason, text) {
  if (typeof reason !== 'string' || reason !== reason.trim() || reason.length === 0) return false
  if (reason.includes('\u0000') || /[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(reason)) return false
  const length = codePointLength(reason)
  if (length > 500) return false
  const meaningful = reason.normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '')
  if (codePointLength(meaningful) < 4) return false
  if (isPureExternalReference(reason) || looksGenericNominationReason(reason)) return false
  const canon = (s) => patternText(s).replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase()
  if (canon(reason) === canon(text)) return false
  return true
}

// ---- Trusted host / evidence normalization ---------------------------------
function boundedText(value, max) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : ''
}

function readEvidence(evidenceLookup, ref, context) {
  try {
    let record
    if (typeof evidenceLookup === 'function') record = evidenceLookup(ref, context)
    else if (evidenceLookup instanceof Map) record = evidenceLookup.get(ref)
    else if (isRecord(evidenceLookup) && typeof evidenceLookup.resolve === 'function') record = evidenceLookup.resolve(ref, context)
    else if (isRecord(evidenceLookup) && Object.prototype.hasOwnProperty.call(evidenceLookup, ref)) record = evidenceLookup[ref]
    if (record && typeof record.then === 'function') return null
    return isRecord(record) ? record : null
  } catch { return null }
}

function normalizeEvidenceRecord(ref, record, host) {
  const kindRaw = record.kind ?? record.type ?? record.sourceKind
  if (typeof kindRaw !== 'string') return { ok: false, code: NOMINATION_CODES.SOURCE_INVALID }
  const kind = kindRaw.trim().toLowerCase().replace(/[\s-]+/gu, '_')
  if (!CONVERSATION.has(kind) && !NON_AUTHORITY.has(kind)) return { ok: false, code: NOMINATION_CODES.SOURCE_INVALID }
  const evSession = record.sessionId ?? record.session_id
  if (typeof evSession !== 'string' || evSession.trim() === '' || evSession.trim() !== host.sessionId) return { ok: false, code: NOMINATION_CODES.SOURCE_UNRESOLVED }
  if (record.sessionId !== undefined && record.session_id !== undefined && record.sessionId !== record.session_id) return { ok: false, code: NOMINATION_CODES.SOURCE_UNRESOLVED }
  const rawWorkspace = record.workspaceKey ?? record.workspace_key
  if (typeof rawWorkspace !== 'string' || normalizeWorkspaceKey(rawWorkspace) !== host.workspaceKey) return { ok: false, code: NOMINATION_CODES.SOURCE_UNRESOLVED }
  if (record.workspaceKey !== undefined && record.workspace_key !== undefined && normalizeWorkspaceKey(record.workspaceKey) !== normalizeWorkspaceKey(record.workspace_key)) return { ok: false, code: NOMINATION_CODES.SOURCE_UNRESOLVED }
  if (record.threadId !== undefined && record.threadId !== null && typeof record.threadId !== 'string') return { ok: false, code: NOMINATION_CODES.SOURCE_INVALID }
  if (record.sessionId !== undefined && record.session_id !== undefined && record.sessionId !== record.session_id) return { ok: false, code: NOMINATION_CODES.SOURCE_UNRESOLVED }
  const out = { ref, kind, independentAuthority: CONVERSATION.has(kind) }
  if (typeof record.eventId === 'string' && record.eventId.length > 0 && record.eventId.length <= 256) out.eventId = record.eventId
  if (Number.isSafeInteger(record.seq) && record.seq >= 0) out.seq = record.seq
  if (typeof record.toolCallId === 'string' && record.toolCallId.length > 0 && record.toolCallId.length <= 256) out.toolCallId = record.toolCallId
  if (typeof record.threadId === 'string' && record.threadId.trim() !== '') out.threadId = record.threadId.trim()
  return { ok: true, evidence: out }
}

function normalizeScope(rawScope, host) {
  if (!isRecord(rawScope)) return { ok: false, code: NOMINATION_CODES.SCOPE_INVALID }
  const keys = Object.keys(rawScope)
  if (keys.some((key) => key !== 'kind' && key !== 'key')) return { ok: false, code: NOMINATION_CODES.SCOPE_INVALID }
  if (typeof rawScope.kind !== 'string' || !NOMINATION_SCOPE_KINDS.includes(rawScope.kind)) return { ok: false, code: NOMINATION_CODES.SCOPE_INVALID }
  let suppliedKey = null
  if (rawScope.key !== undefined) {
    if (typeof rawScope.key !== 'string') return { ok: false, code: NOMINATION_CODES.SCOPE_INVALID }
    const trimmed = rawScope.key.trim()
    if (trimmed.length > 512 || /[\u0000-\u001F\u007F]/u.test(trimmed)) return { ok: false, code: NOMINATION_CODES.SCOPE_INVALID }
    if (trimmed !== '') suppliedKey = trimmed
  }
  if (rawScope.kind === 'user') {
    if (suppliedKey !== null && suppliedKey.toLowerCase() !== 'user') return { ok: false, code: NOMINATION_CODES.SCOPE_FORBIDDEN }
    return { ok: true, scope: { kind: 'user', key: 'user' } }
  }
  if (rawScope.kind === 'workspace') {
    const expected = host.workspaceKey
    const actual = suppliedKey === null ? expected : normalizeWorkspaceKey(suppliedKey)
    if (suppliedKey !== null && actual !== expected) return { ok: false, code: NOMINATION_CODES.SCOPE_FORBIDDEN }
    if (expected === '') return { ok: false, code: NOMINATION_CODES.SCOPE_UNAVAILABLE }
    return { ok: true, scope: { kind: 'workspace', key: expected } }
  }
  if (rawScope.kind === 'project') {
    const expected = host.projectKey !== null ? normalizeWorkspaceKey(host.projectKey) : host.workspaceKey
    if (expected === '') return { ok: false, code: NOMINATION_CODES.SCOPE_UNAVAILABLE }
    const actual = suppliedKey === null ? expected : normalizeWorkspaceKey(suppliedKey)
    if (suppliedKey !== null && actual !== expected) return { ok: false, code: NOMINATION_CODES.SCOPE_FORBIDDEN }
    return { ok: true, scope: { kind: 'project', key: expected } }
  }
  // Current canonical M4 v1 scopes are user/workspace/project only (lead ruling).
  // A thread nomination must fail closed, never be narrowed to workspace/project.
  return { ok: false, code: NOMINATION_CODES.SCOPE_UNSUPPORTED }
}

/**
 * Validate one untrusted nomination args object.
 * @param {{args?:unknown, hostContext?:unknown, evidenceLookup?:unknown, existingRules?:unknown, mode?:unknown, policy?:unknown}} input
 * @returns {{decision:'auto_pin'|'pending_rule'|'shadow'|'reject', normalized?:object, rejectCode?:string}}
 */
export function validateNomination(input = {}) {
  if (!isRecord(input)) return reject(NOMINATION_CODES.INVALID_ARGS)
  const policyResult = normalizePolicy(input.policy)
  if (!policyResult.ok) return reject(NOMINATION_CODES.POLICY_INVALID)
  const policy = policyResult.policy
  const mode = input.mode === undefined ? policy.mode : input.mode
  if (policy.enabled === false || mode === 'off' || mode === 'disabled' || mode === false) return reject(NOMINATION_CODES.DISABLED)
  if (mode !== 'on' && mode !== 'shadow') return reject(NOMINATION_CODES.MODE_INVALID)

  const rawHost = input.hostContext
  if (!isRecord(rawHost)) return reject(NOMINATION_CODES.CONTEXT_INVALID)
  if (rawHost.userGesture !== undefined && rawHost.userGesture !== false) return reject(NOMINATION_CODES.USER_GESTURE_NOT_ALLOWED)
  const sessionId = boundedText(rawHost.sessionId, 256)
  const invokingToolId = boundedText(rawHost.invokingToolId, 256)
  const workspaceKey = typeof rawHost.workspaceKey === 'string' ? normalizeWorkspaceKey(rawHost.workspaceKey) : ''
  if (sessionId === '' || invokingToolId === '' || workspaceKey === '') return reject(NOMINATION_CODES.CONTEXT_INVALID)
  let threadId = ''
  if (rawHost.threadId !== undefined && rawHost.threadId !== null) {
    if (typeof rawHost.threadId !== 'string' || rawHost.threadId.length > 512) return reject(NOMINATION_CODES.CONTEXT_INVALID)
    threadId = rawHost.threadId.trim()
  }
  let projectKey = null
  if (rawHost.projectKey !== undefined && rawHost.projectKey !== null) {
    if (typeof rawHost.projectKey !== 'string') return reject(NOMINATION_CODES.CONTEXT_INVALID)
    projectKey = rawHost.projectKey
  }
  const host = Object.freeze({ sessionId, invokingToolId, workspaceKey, threadId, projectKey })

  const args = input.args
  if (!isRecord(args)) return reject(NOMINATION_CODES.INVALID_ARGS)
  const argKeys = Object.keys(args)
  for (const key of argKeys) {
    if (FORBIDDEN_KEYS.has(key.replace(/[_-]/g, '').toLowerCase())) return reject(NOMINATION_CODES.PRIVILEGED_FIELD)
  }
  for (const key of argKeys) if (!NOMINATION_ALLOWED_FIELDS.includes(key)) return reject(NOMINATION_CODES.UNKNOWN_FIELD)
  for (const field of NOMINATION_ALLOWED_FIELDS) if (!Object.prototype.hasOwnProperty.call(args, field)) return reject(NOMINATION_CODES.INVALID_ARGS)

  if (typeof args.kind !== 'string' || !NOMINATION_KINDS.includes(args.kind)) return reject(NOMINATION_CODES.INVALID_KIND)
  const kind = args.kind
  if (typeof args.text !== 'string' || args.text.trim() === '') return reject(NOMINATION_CODES.TEXT_INVALID)
  if (args.text.includes('\u0000') || /[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(args.text)) return reject(NOMINATION_CODES.TEXT_INVALID)
  const text = args.text.trim()
  const textLength = codePointLength(text)
  if (textLength < 1) return reject(NOMINATION_CODES.TEXT_INVALID)
  if (textLength > 2000) return reject(NOMINATION_CODES.TEXT_TOO_LONG)
  if (!assessReason(args.reason, text)) return reject(NOMINATION_CODES.REASON_INVALID)
  const reason = args.reason.trim()

  const scopeResult = normalizeScope(args.scope, host)
  if (!scopeResult.ok) return reject(scopeResult.code)
  const scope = Object.freeze({ kind: scopeResult.scope.kind, key: scopeResult.scope.key })

  if (!Array.isArray(args.sourceRefs) || args.sourceRefs.length === 0) return reject(NOMINATION_CODES.SOURCE_REQUIRED)
  if (args.sourceRefs.length > 32) return reject(NOMINATION_CODES.SOURCE_INVALID)
  const sourceRefs = []
  for (const rawRef of args.sourceRefs) {
    if (typeof rawRef !== 'string') return reject(NOMINATION_CODES.SOURCE_INVALID)
    const ref = rawRef.trim()
    if (ref.length === 0 || ref.length > 512 || /[\u0000-\u001F\u007F]/u.test(ref)) return reject(NOMINATION_CODES.SOURCE_INVALID)
    if (isPureExternalReference(ref)) return reject(NOMINATION_CODES.EXTERNAL_NO_AUTHORITY)
    if (!sourceRefs.includes(ref)) sourceRefs.push(ref)
  }
  if (sourceRefs.length === 0) return reject(NOMINATION_CODES.SOURCE_REQUIRED)
  const lookup = input.evidenceLookup
  if (!(typeof lookup === 'function' || lookup instanceof Map || (isRecord(lookup) && (typeof lookup.resolve === 'function' || Object.keys(lookup).length > 0)))) return reject(NOMINATION_CODES.EVIDENCE_UNAVAILABLE)
  const evidence = []
  const normalizedRefs = []
  for (const ref of sourceRefs) {
    const record = readEvidence(lookup, ref, Object.freeze({ sessionId, workspaceKey, threadId: threadId || null, invokingToolId }))
    if (record === null) return reject(NOMINATION_CODES.SOURCE_UNRESOLVED)
    const checked = normalizeEvidenceRecord(ref, record, host)
    if (!checked.ok) return reject(checked.code)
    evidence.push(Object.freeze(checked.evidence))
    normalizedRefs.push(ref)
  }
  if (!evidence.some((item) => item.independentAuthority)) return reject(NOMINATION_CODES.EXTERNAL_NO_AUTHORITY)

  // Content screens. They apply to every kind, including pending rules: a rule
  // transcript must not become a backdoor for secrets or transient chatter.
  if (containsSensitiveCredential(text)) return reject(NOMINATION_CODES.SENSITIVE)
  if (isPureExternalReference(text)) return reject(NOMINATION_CODES.EXTERNAL_NO_AUTHORITY)
  if (looksTemporaryInstruction(text)) return reject(NOMINATION_CODES.TEMPORARY)
  if (looksTaskProgress(text)) return reject(NOMINATION_CODES.PROGRESS)
  if (looksUnconfirmedGuess(text)) return reject(NOMINATION_CODES.GUESS)
  if (looksVacuousOrTrivial(text)) return reject(NOMINATION_CODES.TRIVIAL)

  let decision
  if (kind === 'rule') decision = 'pending_rule'
  else {
    if (!policy.autoPinKinds.includes(kind)) return reject(NOMINATION_CODES.KIND_NOT_AUTO_PIN)
    if (NOMINATION_EXTENDED_KINDS.includes(kind) && !hasExplicitLongTermValue(`${reason}\n${text}`)) return reject(NOMINATION_CODES.NOT_LONG_TERM)
    decision = mode === 'shadow' ? 'shadow' : 'auto_pin'
  }
  const normalized = Object.freeze({
    kind, text, originalText: text, reason, scope, sourceRefs: Object.freeze(normalizedRefs), sourceEvidence: Object.freeze(evidence),
    authority: 'model_recorded', origin: 'model_inferred', createdBy: `model:${invokingToolId}`, invokingToolId, sessionId, workspaceKey,
    ...(decision === 'pending_rule' ? { autoPinEligible: false } : { autoPinEligible: true, pinClass: 'model_auto', pinSource: 'model_nominate' }),
    policyVersion: policy.version, mode,
  })
  return Object.freeze({ decision, normalized })
}

export default validateNomination
