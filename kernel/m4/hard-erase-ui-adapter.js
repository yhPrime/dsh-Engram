/**
 * m4-hard-erase-ui-adapter
 *
 * Narrow high-level adapter matching ui/api-m4.js hardEraseService:
 *   preview({id,userId}) -> ErasePreview (short-lived, single-use eraseToken)
 *   confirm({id,eraseToken,userId,confirm:true}) -> EraseReceipt
 *
 * Security model:
 * - The operator identity comes ONLY from a factory-bound principal or trusted
 *   in-process getOperatorId resolver. A caller userId is only an equality
 *   assertion. Request-body fields are never authority.
 * - eraseToken is a random capability kept only in process memory (hashed at
 *   rest inside the adapter). It is bound to principal, memory, version,
 *   content hash and scope hash, expires quickly and is single-flight.
 * - preview is read-only and works against the live WAL database. It never
 *   writes files, creates low-level erase requests or releases pins.
 * - confirm delegates ONLY to the user-confirmed low-level hard erase service.
 *   It never auto-releases protection. If the single writer is still active,
 *   confirmation fails closed with M4_UNAVAILABLE and changes nothing.
 * - The host must quiesce/drain and close its active runtime before confirm can
 *   complete; low-level hard erase requires an exclusive offline writer lock.
 * - Errors exposed to the HTTP layer use only UI-known M4_* codes and safe
 *   Chinese messages. Tokens, raw memory text and raw backend diagnostics are
 *   never included in errors.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import crypto from 'node:crypto'
import path from 'node:path'
import { openReadOnly } from '../persistence/driver.js'
import { assertDatabaseSchema } from '../persistence/migrations.js'
import { primaryDbPath } from '../persistence/paths.js'
import { sha256Hex, canonicalJson } from '../event/event-log.js'
import {
  createHardEraseService, HARD_ERASE_CODES, HARD_ERASE_LIMITS, HARD_ERASE_BACKUP_POLICIES,
} from './hard-erase-service.js'

export const HARD_ERASE_UI_VERSION = 'm4-hard-erase-ui-adapter-v1'
export const HARD_ERASE_UI_DEFAULT_TTL_MS = 300000
export const HARD_ERASE_UI_MIN_TTL_MS = 1
export const HARD_ERASE_UI_MAX_TTL_MS = 1800000
export const HARD_ERASE_UI_MAX_OUTSTANDING_TOKENS = 256
export const HARD_ERASE_UI_ORDINARY_KINDS = Object.freeze(['preference', 'commitment', 'fact', 'event', 'experience'])
export const HARD_ERASE_UI_CODES = Object.freeze({
  INVALID_INPUT: 'M4_INVALID_INPUT',
  CONFIRMATION_REQUIRED: 'M4_CONFIRMATION_REQUIRED',
  NOT_FOUND: 'M4_NOT_FOUND',
  ACTOR_FORBIDDEN: 'M4_ACTOR_FORBIDDEN',
  KIND_UNSUPPORTED: 'M4_MEMORY_KIND_UNSUPPORTED',
  HASH_MISMATCH: 'M4_HASH_MISMATCH',
  VERSION_CONFLICT: 'M4_VERSION_CONFLICT',
  RELEASE_NOT_EFFECTIVE: 'M4_RELEASE_NOT_EFFECTIVE',
  UNAVAILABLE: 'M4_UNAVAILABLE',
  STORAGE_ERROR: 'M4_STORAGE_ERROR',
  NOT_MIGRATED: 'M4_NOT_MIGRATED',
  ERASE_NOT_CONFIRMED: 'M4_ERASE_NOT_CONFIRMED',
  UNTRUSTED_ADAPTER: 'M4_MEMORY_UNTRUSTED_ADAPTER',
})

export class HardEraseUiError extends Error {
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'HardEraseUiError'
    this.code = code
    this.exposeMemoryError = true
    this.backendCode = options.backendCode === undefined ? null : options.backendCode
    this.retryable = options.retryable === true
  }
}

const ID_RE = /^[A-Za-z0-9_.:-]{6,160}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const GRANTS = new AsyncLocalStorage()

function uiError(code, message, options = {}) { return new HardEraseUiError(code, message, options) }
function isPlain(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
function clone(value) { return JSON.parse(JSON.stringify(value)) }
function onlyKeys(value, allowed, what) {
  if (!isPlain(value)) throw uiError(HARD_ERASE_UI_CODES.INVALID_INPUT, what + '必须是普通对象。')
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw uiError(HARD_ERASE_UI_CODES.INVALID_INPUT, what + '包含不支持的字段。')
}
function normalizeId(value) {
  if (typeof value !== 'string') throw uiError(HARD_ERASE_UI_CODES.INVALID_INPUT, '需要有效的记忆标识。')
  const id = value.trim()
  if (!ID_RE.test(id)) throw uiError(HARD_ERASE_UI_CODES.INVALID_INPUT, '需要有效的记忆标识。')
  return id
}
function normalizePrincipal(value) {
  if (typeof value !== 'string') throw uiError(HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, '硬擦除适配器尚未配置可信用户身份。')
  let id = value.trim()
  while (id.startsWith('user:')) id = id.slice(5).trim()
  if (!id || id.length > 200 || CONTROL_RE.test(id)) throw uiError(HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, '硬擦除适配器尚未配置可信用户身份。')
  return id
}
function normalizeToken(value) {
  if (typeof value !== 'string') throw uiError(HARD_ERASE_UI_CODES.INVALID_INPUT, '缺少有效的擦除确认令牌，请重新预览。')
  const token = value.trim()
  if (!token || token.length > 4096 || CONTROL_RE.test(token)) throw uiError(HARD_ERASE_UI_CODES.INVALID_INPUT, '缺少有效的擦除确认令牌，请重新预览。')
  return token
}

function mapBackendError(error, stage, retryable) {
  if (error instanceof HardEraseUiError) return error
  const bc = error && typeof error.code === 'string' ? error.code : null
  const opts = { backendCode: bc, retryable: false }
  switch (bc) {
    case HARD_ERASE_CODES.INVALID_INPUT: return uiError(HARD_ERASE_UI_CODES.INVALID_INPUT, '擦除请求无效，本次未修改任何记忆。', opts)
    case HARD_ERASE_CODES.UNAUTHORIZED: return uiError(HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, '当前操作者无权执行硬擦除；本次未修改任何记忆。', opts)
    case HARD_ERASE_CODES.NOT_FOUND: return uiError(HARD_ERASE_UI_CODES.NOT_FOUND, '没有找到这条记忆，可能已被擦除或不存在。', opts)
    case HARD_ERASE_CODES.VERSION_CONFLICT: return uiError(HARD_ERASE_UI_CODES.VERSION_CONFLICT, '记忆在预览后发生了变化，请重新预览并确认；本次未完成擦除。', opts)
    case HARD_ERASE_CODES.SCOPE_MISMATCH: return uiError(HARD_ERASE_UI_CODES.VERSION_CONFLICT, '记忆范围在预览后发生了变化，请重新预览并确认；本次未完成擦除。', opts)
    case HARD_ERASE_CODES.TAMPERED: return uiError(HARD_ERASE_UI_CODES.HASH_MISMATCH, '记忆完整性校验失败；请刷新核对，不要假定擦除已完成。', opts)
    case HARD_ERASE_CODES.PIN_RELEASE_REQUIRED: return uiError(HARD_ERASE_UI_CODES.RELEASE_NOT_EFFECTIVE, '目标仍处于永久保护状态，本次未执行擦除。请先在记忆列表中明确解除保护，再重新预览并确认。', opts)
    case HARD_ERASE_CODES.CONFIRMATION_REQUIRED: return uiError(HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, '此操作需要明确确认；本次未修改任何记忆。', opts)
    case HARD_ERASE_CODES.INVALID_STATE: return uiError(HARD_ERASE_UI_CODES.VERSION_CONFLICT, '擦除状态已经变化，请重新预览并确认；本次未重复执行。', opts)
    case HARD_ERASE_CODES.RECOVERY_REQUIRED: return uiError(HARD_ERASE_UI_CODES.ERASE_NOT_CONFIRMED, '擦除服务需要先恢复上一次未完成的切换；不要假定记忆已删除，请刷新核对并联系维护者。', opts)
    case HARD_ERASE_CODES.INTEGRITY_FAILED:
    case HARD_ERASE_CODES.RESIDUE_DETECTED:
    case HARD_ERASE_CODES.BACKUP_POLICY_INVALID:
      if (stage === 'execute') return uiError(HARD_ERASE_UI_CODES.ERASE_NOT_CONFIRMED, '擦除服务未确认完成；不要假定记忆已删除，请刷新核对，不要重复提交。', opts)
      return uiError(HARD_ERASE_UI_CODES.STORAGE_ERROR, '记忆服务暂时不可用；本次未确认擦除。', opts)
    case 'STORE_WRITER_LOCKED':
      return uiError(HARD_ERASE_UI_CODES.UNAVAILABLE, '硬擦除需要先完全停止并关闭记忆运行时；当前仍有活跃写者，本次未修改任何记忆。', { backendCode: bc, retryable: retryable === true })
    case 'STORE_SCHEMA_TOO_NEW':
    case 'STORE_SCHEMA_MISMATCH':
      return uiError(HARD_ERASE_UI_CODES.NOT_MIGRATED, '保护记忆存储尚未完成兼容迁移，本次未修改任何记忆。', opts)
    default:
      if (stage === 'execute') return uiError(HARD_ERASE_UI_CODES.ERASE_NOT_CONFIRMED, '擦除服务未确认完成；不要假定记忆已删除，请刷新核对，不要重复提交。', opts)
      return uiError(HARD_ERASE_UI_CODES.STORAGE_ERROR, '记忆服务暂时不可用；本次未修改任何记忆。', opts)
  }
}

function buildImpact(snapshot, backupPolicy) {
  const backupLine = backupPolicy === 'erase-verified-local'
    ? '将同时清除经过校验且包含目标内容的本地 m1-* 备份；无法确认的备份、外部副本与系统快照不会自动清除。'
    : '默认保留已识别的本地备份并在证书中报告残留；本次擦除不会移除备份中的副本，也不会删除外部副本。'
  return Object.freeze({
    概述: '不可逆地擦除这条普通记忆：重建本机当前数据目录的活跃数据库分代，仅保留其他记录。',
    目标版本: '当前版本 v' + snapshot.versionNo + '（' + snapshot.kind + '）及其全部历史版本正文与原始衍生内容。',
    关联清理: '同步清除关联的派生状态、候选原始内容、生命周期引用和检索索引中的目标条目；其他记忆与审计记录保留。',
    保护状态: snapshot.pinned
      ? '目标仍处于永久保护状态。请先在记忆列表中明确解除保护，再重新预览并确认；本确认不会自动解除保护，也不能擦除受保护目标。'
      : '当前没有活动的永久保护；规则型记忆不允许通过本入口擦除。',
    备份与残留: backupLine,
    范围边界: '仅处理本机当前数据目录的活跃存储及其 WAL/SHM；不保证覆写底层存储介质，也不触及外部副本、云端或系统快照。',
  })
}

/**
 * Create a high-level hard erase adapter bound to ONE trusted principal.
 * Required options:
 *   dataDir: plugin data directory containing engram.sqlite3
 *   exactly one of:
 *     principal: { userId } - fixed trusted operator for this adapter
 *     getOperatorId: trusted async/sync resolver returning that operator id
 * Optional: now(), tokenTtlMs (default 300000, 1..1800000),
 *           backupPolicy ('preserve-and-report' default | 'erase-verified-local').
 */
export function createHardEraseUiAdapter(options = {}) {
  if (!isPlain(options)) throw uiError(HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, '硬擦除适配器配置无效。')
  const allowed = ['dataDir', 'principal', 'getOperatorId', 'now', 'tokenTtlMs', 'backupPolicy']
  for (const key of Object.keys(options)) if (!allowed.includes(key)) throw uiError(HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, '硬擦除适配器配置包含不支持的字段。')
  if (typeof options.dataDir !== 'string' || options.dataDir.trim() === '') throw uiError(HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, '硬擦除适配器需要数据目录。')
  const dataDir = path.resolve(options.dataDir)
  const hasPrincipal = options.principal !== undefined
  const hasResolver = options.getOperatorId !== undefined
  if (hasPrincipal === hasResolver) throw uiError(HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, '硬擦除适配器必须且只能配置固定 principal 或受信 getOperatorId。')
  let fixedPrincipal = null
  if (hasPrincipal) {
    if (!isPlain(options.principal) || Object.keys(options.principal).some((k) => k !== 'userId')) throw uiError(HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, '硬擦除适配器需要固定的可信用户身份。')
    fixedPrincipal = normalizePrincipal(options.principal.userId)
  } else if (typeof options.getOperatorId !== 'function') {
    throw uiError(HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, 'getOperatorId 必须是受信函数。')
  }
  if (options.now !== undefined && typeof options.now !== 'function') throw uiError(HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, 'now 必须是函数。')
  const nowFn = options.now === undefined ? Date.now : options.now
  const ttlMs = options.tokenTtlMs === undefined ? HARD_ERASE_UI_DEFAULT_TTL_MS : options.tokenTtlMs
  if (!Number.isSafeInteger(ttlMs) || ttlMs < HARD_ERASE_UI_MIN_TTL_MS || ttlMs > HARD_ERASE_UI_MAX_TTL_MS) throw uiError(HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, '擦除令牌有效期配置无效。')
  const backupPolicy = options.backupPolicy === undefined ? 'preserve-and-report' : options.backupPolicy
  if (!HARD_ERASE_BACKUP_POLICIES.includes(backupPolicy)) throw uiError(HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, '擦除备份策略配置无效。')
  const clockMs = () => { const v = Number(nowFn()); if (!Number.isFinite(v)) throw uiError(HARD_ERASE_UI_CODES.STORAGE_ERROR, '记忆服务时钟不可用；本次未修改任何记忆。'); return Math.floor(v) }

  // tokenHash -> { tokenHash, userId, binding, eraseId, issuedAt, expiresAt, state, receipt, promise }
  const tokens = new Map()

  function verifyGrant(challenge) {
    const grant = GRANTS.getStore()
    if (!grant || !isPlain(challenge)) return false
    if (challenge.actorKind !== 'user' || challenge.userId !== grant.userId) return false
    if (!['request', 'confirm', 'execute'].includes(challenge.action)) return false
    if (challenge.eraseId !== grant.eraseId || challenge.memoryId !== grant.memoryId) return false
    if (challenge.action === 'request') return challenge.backupPolicy === grant.backupPolicy
    if (challenge.versionId !== grant.versionId || challenge.contentHash !== grant.contentHash || challenge.scopeHash !== grant.scopeHash) return false
    if (challenge.versionNo !== undefined && challenge.versionNo !== grant.versionNo) return false
    return true
  }
  const low = createHardEraseService({ dataDir, now: nowFn, verifyUserConfirmation: verifyGrant })

  async function trustedUserId(input) {
    let principal
    if (fixedPrincipal !== null) principal = fixedPrincipal
    else {
      let resolved
      try { resolved = await options.getOperatorId() } catch { throw uiError(HARD_ERASE_UI_CODES.UNAVAILABLE, '当前本地操作者身份不可用；本次未修改任何记忆。') }
      if (typeof resolved !== 'string') throw uiError(HARD_ERASE_UI_CODES.UNTRUSTED_ADAPTER, '受信操作者身份不可用；本次未修改任何记忆。')
      principal = normalizePrincipal(resolved)
    }
    if (input.userId !== undefined) {
      if (typeof input.userId !== 'string') throw uiError(HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, '当前本地操作者无权执行此操作。')
      const raw = input.userId.trim()
      if (raw !== principal && raw !== 'user:' + principal) throw uiError(HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, '当前本地操作者无权执行此操作。')
    }
    return principal
  }

  function pruneTokens(at) {
    for (const [hash, rec] of tokens) {
      if (rec.state === 'running') continue
      if (at >= rec.expiresAt) tokens.delete(hash)
    }
  }

  function issueToken(binding, userId, at) {
    pruneTokens(at)
    if (tokens.size >= HARD_ERASE_UI_MAX_OUTSTANDING_TOKENS) {
      for (const [hash, rec] of tokens) { if (rec.state !== 'running') { tokens.delete(hash); break } }
      if (tokens.size >= HARD_ERASE_UI_MAX_OUTSTANDING_TOKENS) throw uiError(HARD_ERASE_UI_CODES.UNAVAILABLE, '同时等待确认的擦除请求过多，请稍后再试；本次未修改任何记忆。', { retryable: true })
    }
    const rawToken = 'm4et_' + crypto.randomBytes(32).toString('base64url')
    const tokenHash = sha256Hex(rawToken)
    const expiresAt = at + ttlMs
    const rec = {
      tokenHash, userId, binding: clone(binding), eraseId: 'm4er_' + crypto.randomUUID(),
      issuedAt: at, expiresAt, state: 'issued', receipt: null, promise: null,
    }
    tokens.set(tokenHash, rec)
    return { rawToken, expiresAt }
  }

  function readTargetSnapshot(memoryId) {
    let db = null
    try { db = openReadOnly(primaryDbPath(dataDir)) } catch (error) { throw mapBackendError(error, 'preview', false) }
    try {
      try { assertDatabaseSchema(db, { strictKnown: true, requiredVersion: 5 }) } catch (error) { throw mapBackendError(error, 'preview', false) }
      let memory
      try { memory = db.prepare('SELECT * FROM m4_memories WHERE memory_id=?').get(memoryId) } catch { memory = undefined }
      if (!memory) throw uiError(HARD_ERASE_UI_CODES.NOT_FOUND, '没有找到这条记忆，可能已被擦除或不存在。')
      const isRuleRow = (() => { try { return Boolean(db.prepare('SELECT 1 AS present FROM m4_rules WHERE rule_id=?').get(memoryId)) } catch { return memory.kind === 'rule' } })()
      if (memory.kind === 'rule' || isRuleRow || !HARD_ERASE_UI_ORDINARY_KINDS.includes(memory.kind)) {
        throw uiError(HARD_ERASE_UI_CODES.KIND_UNSUPPORTED, '规则型记忆不能在此硬擦除；请使用规则管理入口。本次未修改任何记忆。')
      }
      const version = db.prepare('SELECT * FROM m4_memory_versions WHERE memory_id=? AND revision=?').get(memoryId, memory.current_version_no)
      if (!version || typeof version.text !== 'string' || typeof version.content_hash !== 'string') throw uiError(HARD_ERASE_UI_CODES.STORAGE_ERROR, '目标记忆版本不完整；本次未修改任何记忆。')
      if (sha256Hex(version.text) !== version.content_hash) throw uiError(HARD_ERASE_UI_CODES.HASH_MISMATCH, '目标记忆内容校验失败；本次未修改任何记忆。')
      if (!memory.scope_kind || typeof memory.scope_kind !== 'string' || typeof memory.scope_key !== 'string') throw uiError(HARD_ERASE_UI_CODES.STORAGE_ERROR, '目标记忆作用域不完整；本次未修改任何记忆。')
      const activePins = db.prepare('SELECT pin_id FROM m4_pins WHERE memory_id=? AND active=1').all(memoryId).map((row) => row.pin_id)
      let versionCount = 1
      try { versionCount = Number(db.prepare('SELECT COUNT(*) AS n FROM m4_memory_versions WHERE memory_id=?').get(memoryId).n) } catch { versionCount = 1 }
      const binding = {
        memoryId: memory.memory_id, versionId: version.version_id, versionNo: version.revision,
        currentVersionNo: memory.current_version_no, contentHash: version.content_hash,
        normalizedTextHash: version.normalized_text_hash, scope: { kind: memory.scope_kind, key: memory.scope_key },
        state: memory.state, kind: memory.kind,
      }
      const scopeHash = sha256Hex(canonicalJson({ v: 1, ...binding }))
      return { binding: { ...binding, scopeHash }, scopeHash, kind: memory.kind, versionNo: version.revision, versionCount, pinned: activePins.length > 0, activePinCount: activePins.length, text: version.text }
    } finally { try { db.close() } catch {} }
  }

  async function preview(input = {}) {
    try {
      onlyKeys(input, ['id', 'userId'], '擦除预览请求')
      const memoryId = normalizeId(input.id)
      const userId = await trustedUserId(input)
      const snapshot = readTargetSnapshot(memoryId)
      const at = clockMs()
      const issued = issueToken(snapshot.binding, userId, at)
      return {
        memoryId, baseVersion: snapshot.versionNo, type: snapshot.kind,
        scope: { kind: snapshot.binding.scope.kind, key: snapshot.binding.scope.key },
        text: snapshot.text, pinned: snapshot.pinned, ruleActive: false, irreversible: true,
        impact: buildImpact(snapshot, backupPolicy), eraseToken: issued.rawToken,
        expiresAt: new Date(issued.expiresAt).toISOString(),
      }
    } catch (error) { throw mapBackendError(error, 'preview', false) }
  }

  async function runConfirmedGrant(rec) {
    const b = rec.binding
    const grant = Object.freeze({
      tokenHash: rec.tokenHash, userId: rec.userId, eraseId: rec.eraseId,
      memoryId: b.memoryId, versionId: b.versionId, versionNo: b.versionNo,
      contentHash: b.contentHash, scopeHash: b.scopeHash, backupPolicy,
    })
    return GRANTS.run(grant, async () => {
      let stage = 'request'
      try {
        const requested = await low.request({
          actorKind: 'user', userId: rec.userId, memoryId: b.memoryId, eraseId: rec.eraseId,
          expectedVersionId: b.versionId, expectedVersionNo: b.versionNo,
          expectedContentHash: b.contentHash, scopeHash: b.scopeHash,
          backupPolicy, reason: '用户通过记忆管理界面明确预览并确认本地受控硬擦除',
        })
        if (!requested || requested.eraseId !== rec.eraseId || requested.memoryId !== b.memoryId || requested.scopeHash !== b.scopeHash) throw uiError(HARD_ERASE_UI_CODES.ERASE_NOT_CONFIRMED, '擦除请求回执不完整，本次未确认擦除。')
        stage = 'confirm'
        const confirms = await low.confirm({
          actorKind: 'user', userId: rec.userId, eraseId: rec.eraseId, scopeHash: b.scopeHash,
          versionId: b.versionId, versionNo: b.versionNo, contentHash: b.contentHash, confirmation: true,
        })
        if (!confirms || !(confirms.ok === true || confirms.status === 'confirmed')) throw uiError(HARD_ERASE_UI_CODES.ERASE_NOT_CONFIRMED, '擦除确认回执不完整，本次未确认擦除。')
        stage = 'execute'
        const cert = await low.execute({
          actorKind: 'user', userId: rec.userId, eraseId: rec.eraseId, scopeHash: b.scopeHash,
          versionId: b.versionId, versionNo: b.versionNo, contentHash: b.contentHash, confirmation: true,
        })
        if (!cert || cert.ok !== true || cert.status !== 'scrubbed-active-store' || cert.memoryId !== b.memoryId || cert.eraseId !== rec.eraseId) throw uiError(HARD_ERASE_UI_CODES.ERASE_NOT_CONFIRMED, '擦除服务未返回完整证书；不要假定记忆已删除，请刷新核对，不要重复提交。')
        const alreadyErased = cert.idempotent === true || cert.recovered === true
        return {
          erased: true, alreadyErased, memoryId: b.memoryId, scope: { kind: b.scope.kind, key: b.scope.key },
          textHash: b.contentHash, requestId: cert.eraseId, completedAt: cert.executedAt,
          backupPolicy: cert.backupPolicy, mediaLevelSanitisation: cert.mediaLevelSanitisation === true,
          externalCopies: cert.externalCopies,
        }
      } catch (error) { throw mapBackendError(error, stage, true) }
    })
  }

  async function confirm(input = {}) {
    try {
      onlyKeys(input, ['id', 'eraseToken', 'userId', 'confirm'], '擦除确认请求')
      const memoryId = normalizeId(input.id)
      if (input.confirm !== true) throw uiError(HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, '执行硬擦除需要明确确认 confirm:true；本次未修改任何记忆。')
      const token = normalizeToken(input.eraseToken)
      const userId = await trustedUserId(input)
      const tokenHash = sha256Hex(token)
      const rec = tokens.get(tokenHash)
      if (!rec) throw uiError(HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, '擦除确认令牌无效、已过期或已使用，请重新预览后再确认。')
      if (rec.userId !== userId) throw uiError(HARD_ERASE_UI_CODES.ACTOR_FORBIDDEN, '当前本地操作者无权使用此擦除确认令牌。')
      if (rec.binding.memoryId !== memoryId) throw uiError(HARD_ERASE_UI_CODES.INVALID_INPUT, '擦除确认令牌与目标记忆不一致，请重新预览。')
      const at = clockMs()
      if (rec.state === 'running' && rec.promise) {
        const receipt = await rec.promise
        return clone({ ...receipt, alreadyErased: true })
      }
      if (rec.state !== 'running' && at >= rec.expiresAt) {
        tokens.delete(tokenHash)
        throw uiError(HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, '擦除确认令牌已过期，请重新预览后再确认。')
      }
      if (rec.state === 'completed') return clone({ ...rec.receipt, alreadyErased: true })
      if (rec.state === 'failed') throw uiError(HARD_ERASE_UI_CODES.CONFIRMATION_REQUIRED, '该擦除确认令牌已使用且未成功，请重新预览后再确认。')
      rec.state = 'running'
      rec.promise = (async () => {
        try {
          const receipt = await runConfirmedGrant(rec)
          rec.receipt = receipt
          rec.state = 'completed'
          return receipt
        } catch (error) {
          const mapped = mapBackendError(error, 'confirm', true)
          if (mapped.retryable === true && rec.state === 'running') rec.state = 'issued'
          else rec.state = 'failed'
          throw mapped
        } finally { rec.promise = null }
      })()
      const receipt = await rec.promise
      return clone(receipt)
    } catch (error) { throw mapBackendError(error, 'confirm', true) }
  }

  return Object.freeze({
    version: HARD_ERASE_UI_VERSION,
    preview, confirm,
    policy: Object.freeze({
      tokenTtlMs: ttlMs, backupPolicy,
      maxOutstandingTokens: HARD_ERASE_UI_MAX_OUTSTANDING_TOKENS,
      scope: HARD_ERASE_LIMITS.scope, mediaLevelSanitisation: false, externalCopies: 'untouched',
    }),
  })
}

export default createHardEraseUiAdapter
