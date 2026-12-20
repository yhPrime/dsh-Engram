/**
 * M4 输入区助手 — 薄 HTTP 域（只解析/校验 HTTP、调用注入的高层服务、统一回执）。
 * 本文件不读写存储、不构造提示词、不直接调用 actor/storage；真实接线在根 plugin.js。
 *
 * 根 plugin.js 期望注入（createApi(config, deps)）：
 *   deps.getM4Dependencies: async () => null | {
 *     enabled: boolean,                 // false/缺失 => 503 M4_DISABLED
 *     migrated: boolean,                // false/缺失 => 409 M4_NOT_MIGRATED
 *     operatorId?: string,              // 受信本地用户标识（默认 'local-desktop-user'）；绝不从请求体取 userId
 *     ruleService?: {                   // kernel/rules/rule-service.js 的 createRuleService(...) 返回值，可直接传
 *       createUserRule({text,scope,userId,origin}), submitInitial({ruleId,versionId,userId,confirm}),
 *       confirmFinal({ruleId,baseVersionId,confirmedText,userId,confirm}),
 *       confirmActivation({ruleId,versionId,reviewId,textHash,userId,confirm,requestId?}),
 *       retryReview({ruleId,versionId,userId}), arbitrate({ruleId,versionId,reviewId,findingId,choice,targetRuleId?,userId,confirm}),
 *       withdraw({ruleId,versionId?,userId,confirm}), getRuleView({ruleId})
 *     },
 *     polishService?: { optimize({draft,sessionId?,signal?}) }, // kernel/continuity/polish-provider.js 返回的函数包成对象即可
 *     readService?: object, flags?: object  // 保留给后续 /m4/state 与管理 API；本域不直接使用
 *   }
 *   deps.getM4Dependencies 也可同步返回；测试可用 deps.m4 直接注入同形对象。
 *
 * 路由（均在 /exp-ui/api 前缀下；成功 {ok:true,data}，失败 {ok:false,error:{code,message}}）：
 *   POST /m4/polish                  {draft, sessionId?}                     -> {candidateText, usage, provider, model, channel, finish, latencyMs, ...}
 *   POST /m4/rules                   {text, scope, submit:true}              -> rule view
 *   GET  /m4/rules/:id/review?reviewId= -> rule view（含 latestReview/review/activationState）
 *   GET  /m4/rules/:id                -> rule view
 *   POST /m4/rules/:id/review/retry  {versionId}
 *   POST /m4/rules/:id/submit         {versionId, textHash, confirm:true}
 *   POST /m4/rules/:id/activation/confirm {versionId, textHash, reviewId, confirm:true, requestId?}
 *        The only route that may activate a passed_staged rule. It is a separate explicit
 *        user action; it never invokes a model, edits text, submits the composer or writes a draft.
 *   POST /m4/rules/:id/confirm        {baseVersionId, confirmedText, confirm:true}
 *   POST /m4/rules/:id/arbitrate      {versionId, reviewId, findingId, choice, targetRuleId?, confirm:true}
 *   POST /m4/rules/:id/withdraw       {versionId?, confirm:true}
 *   GET  /m4/state                    -> 能力布尔量，不读取/泄露规则或记忆正文
 *   GET  /m4/soft-memories?sessionId= -> 仅当前可信会话可管理的自动软记忆 {items,nextCursor}
 *   GET  /m4/soft-memories/:id?sessionId= -> 单条自动软记忆（不在此入口暴露普通/规则记忆）
 *   PATCH /m4/soft-memories/:id       {sessionId,baseVersion,text} -> 改写自动软记忆（保留同一 id 与软标记）
 *   POST /m4/soft-memories/:id/forget/preview {sessionId} -> 仅自动软记忆可用的硬擦除预览；确认仍走 /m4/memories/:id/erase/confirm
 *   GET  /m4/task-continuity?sessionId= -> 当前可信会话的权威任务投影（没有任务时 status=none）
 *   POST /m4/task-continuity/directives {sessionId,directive} -> 显式结构化任务指令的权威回执；不接受 evidence/actor
 *   GET  /m4/memories?limit=&cursor=  -> {items:[MemoryView],nextCursor}
 *   POST /m4/memories                 {type,scope,text}                     -> MemoryView（来源固定 user_manual，服务端授权直接保护）
 *   PATCH /m4/memories/:id            {baseVersion,text?,type?,scope?}      -> 新版本 MemoryView（不得静默改写旧版本）
 *   POST /m4/memories/:id/release-pin {baseVersion,confirm:true}            -> 更新后的 MemoryView（pinned 必须为 false）
 *   POST /m4/memories/:id/erase/preview {}                                   -> ErasePreview（含一次性 eraseToken 与 impact 可读行）
 *   POST /m4/memories/:id/erase/confirm {eraseToken,confirm:true}            -> EraseReceipt（服务端复核并执行物理擦除）
 *   memoryService:  { list({limit,cursor?}), create({type,scope,text,userId}), update({id,baseVersion,patch,userId}), releasePin({id,baseVersion,userId,confirm:true}) }
 *     可直接兼容 kernel/m4/memory-service.js 的 createMemoryService()（固定 principal 的 userId 必须与 operatorId 匹配）；
 *     本域会规范化其 derived.visibility/temperature 并脱敏其 M4_MEMORY_* 错误。
 *   hardEraseService: { preview({id,userId}), confirm({id,eraseToken,userId,confirm:true}) }
 *     这是本域获批的高层适配面，不是 kernel/m4/hard-erase-service.js 的低层多步 API；
 *     低层 request/releasePin/confirm/execute 必须由根 adapter 封装成 preview/confirm，未适配时不可直接注入冒充可用。
 *   两个服务可位于 getM4Dependencies() 返回对象或 deps.m4 中；未注入时对应能力返回 503 M4_UNAVAILABLE，绝不伪造成功。
 *   作用域仅 user/workspace/project；规则型(type=rule)不经本入口，继续使用规则审查面板。
 * user 作用域规则在 HTTP 层固定为 {kind:'user',key:'user'}；M4 v1 不开放客户端改作用域、改模型或改提示词。
 */
import { json, fail, readBody } from './api-core.js'
import { API_PREFIX } from './constants.js'
import { mapRuleErrorToHttp, RuleServiceError } from '../kernel/rules/rule-errors.js'
import { createPolishProvider, mapPolishErrorToHttp, POLISH_CODES } from '../kernel/continuity/polish-provider.js'

export const M4_DEFAULT_OPERATOR_ID = 'local-desktop-user'
const USER_SCOPE = Object.freeze({ kind: 'user', key: 'user' })
const RULE_CHOICES = Object.freeze(['supersede_old', 'exception_to_old', 'narrow_new_scope', 'edit_text', 'abandon_new', 'keep_old'])
const noop = () => {}
// 仅本模块自行构造的“可向用户说明”的错误可透出固定中文；facade/外部错误即使自带 exposeMemoryError 也不直接透传。
const M4_SAFE_ERROR = Symbol('m4SafeUserMessage')

function isPlain(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function isNonEmptyString(value) { return typeof value === 'string' && value.trim() !== '' }
function hasOwn(object, key) { return Object.prototype.hasOwnProperty.call(object, key) }
function bad(res, status, code, message) { return fail(res, status, code, message) }
function disabled(res) { return bad(res, 503, 'M4_DISABLED', 'M4 尚未启用；当前不会改动任何规则或草稿。') }
function notMigrated(res) { return bad(res, 409, 'M4_NOT_MIGRATED', 'M4 尚未迁移；当前不会改动任何规则或草稿，请由维护者先完成显式迁移。') }
function unavailable(res, what) { return bad(res, 503, 'M4_UNAVAILABLE', what + '暂不可用；当前不会改动任何规则或草稿。') }

// v14 是可选注入面。旧测试/旧装配没有 v14 时，能力表与响应必须保持原样；
// 即使 v14 存在，也只按布尔能力与逐方法注入情况声明可用，绝不伪造入口。
function softMemoryAvailable(m4) {
  const v14 = m4 && isPlain(m4.v14) ? m4.v14 : null
  const soft = v14 && isPlain(v14.soft) ? v14.soft : null
  const flags = v14 && isPlain(v14.flags) ? v14.flags : null
  return Boolean(flags && flags.softMemories === true && soft &&
    typeof soft.listForSession === 'function' && typeof soft.getForSession === 'function' && typeof soft.updateTextForSession === 'function')
}
function taskContinuityAvailable(m4) {
  const v14 = m4 && isPlain(m4.v14) ? m4.v14 : null
  const tasks = v14 && isPlain(v14.tasks) ? v14.tasks : null
  const flags = v14 && isPlain(v14.flags) ? v14.flags : null
  return Boolean(flags && flags.taskContinuity === true && tasks &&
    typeof tasks.projectForSession === 'function' && typeof tasks.recordDirectiveForSession === 'function')
}
function m4Capabilities(m4) {
  const capabilities = {
    polish: Boolean(m4 && m4.polishService && typeof m4.polishService.optimize === 'function'),
    ruleReview: Boolean(m4 && m4.ruleService && typeof m4.ruleService.createUserRule === 'function'),
  }
  if (m4 && isPlain(m4.v14)) {
    capabilities.softMemories = softMemoryAvailable(m4)
    capabilities.taskContinuity = taskContinuityAvailable(m4)
  }
  return capabilities
}

/** 把真实 polish-provider 函数包成 HTTP 层期望的 { optimize } 对象（根 plugin 可直接调用）。 */
export function createM4PolishService(hostCtx, options = {}) {
  return { optimize: createPolishProvider({ ...options, ctx: hostCtx }) }
}

async function resolveM4(deps) {
  try {
    let value = null
    if (deps && typeof deps.getM4Dependencies === 'function') value = await deps.getM4Dependencies()
    else if (deps && deps.m4 !== undefined) value = await deps.m4
    if (value === null || value === undefined) return { status: 503, code: 'M4_DISABLED', message: 'M4 尚未启用；当前不会改动任何规则或草稿。' }
    if (!isPlain(value)) return { status: 503, code: 'M4_DISABLED', message: 'M4 尚未启用；当前不会改动任何规则或草稿。' }
    if (value.enabled !== true) return { status: 503, code: 'M4_DISABLED', message: 'M4 尚未启用；当前不会改动任何规则或草稿。' }
    if (value.migrated !== true) return { status: 409, code: 'M4_NOT_MIGRATED', message: 'M4 尚未迁移；当前不会改动任何规则或草稿，请由维护者先完成显式迁移。' }
    return { status: 0, deps: value }
  } catch {
    return { status: 503, code: 'M4_DISABLED', message: 'M4 状态暂不可用；当前不会改动任何规则或草稿。' }
  }
}

async function operatorOf(deps) {
  let value = null
  try {
    if (deps && typeof deps.getOperatorId === 'function') value = await deps.getOperatorId()
    if (!isNonEmptyString(value) && deps && typeof deps.operatorId === 'string') value = deps.operatorId
  } catch { value = null }
  return isNonEmptyString(value) ? value.trim() : M4_DEFAULT_OPERATOR_ID
}

async function readJson(req) {
  const body = await readBody(req)
  if (!isPlain(body)) { const error = new Error('请求体必须是 JSON 对象'); error.code = 'M4_INVALID_INPUT'; throw error }
  return body
}

function rejectUnknownKeys(body, allowed) {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      const error = new Error('请求含有不允许的字段：' + key.slice(0, 64))
      error.code = 'M4_INVALID_INPUT'
      throw error
    }
  }
}

function normalizedScope(value) {
  if (value === undefined) return { ...USER_SCOPE }
  if (value === 'user') return { ...USER_SCOPE }
  if (isPlain(value) && value.kind === 'user' && (value.key === undefined || value.key === 'user')) return { ...USER_SCOPE }
  const error = new Error('M4 输入区当前只开放 user 作用域（{kind:"user",key:"user"}）')
  error.code = 'M4_RULE_SCOPE_UNSUPPORTED_FOR_RULE'
  throw error
}

function mappedRuleError(error) {
  const mapped = mapRuleErrorToHttp(error)
  const code = mapped.code || 'M4_STORAGE_ERROR'
  const status = Number.isInteger(mapped.status) ? mapped.status : 500
  const known = Boolean(error && (error.name === 'RuleServiceError' || (typeof error.code === 'string' && error.code.startsWith('M4_'))))
  if (status >= 500) {
    if (code === 'M4_REVIEWER_UNAVAILABLE') return { status, code, message: '规则审查服务暂时不可用，规则暂未生效；请稍后重试。' }
    if (code === 'M4_REVIEW_SCHEMA' || code === 'M4_REVIEW_FAILED') return { status, code, message: '独立审查未完成，规则暂未生效；请稍后重试。' }
    if (code === 'M4_STORAGE_ERROR') return { status: 500, code, message: '规则服务暂时不可用，请稍后重试。' }
    return { status, code, message: '规则审查暂时不可用，规则暂未生效；请稍后重试。' }
  }
  const message = known && typeof mapped.message === 'string' && mapped.message ? mapped.message.slice(0, 500) : '规则请求未能完成，请刷新状态后重试。'
  return { status, code, message }
}

function routeOf(url) {
  const path = String(url && url.pathname || '/')
  const rest = path.startsWith(API_PREFIX) ? path.slice(API_PREFIX.length) : path
  return rest || '/'
}

export function createM4Domain() {
  return { handleM4 }
}

export async function handleM4(ctx) {
  const { req, res, url, method, deps = {} } = ctx || {}
  try {
    const route = routeOf(url)
    if (route === '/m4' || route === '/m4/') {
      if (method !== 'GET') return bad(res, 405, 'method-not-allowed', '只用 GET')
      const state = await resolveM4(deps)
      if (state.status !== 0) return bad(res, state.status, state.code, state.message)
      const m4 = state.deps
      return json(res, 200, { ok: true, data: { enabled: true, migrated: true, capabilities: m4Capabilities(m4) } })
    }
    if (!route.startsWith('/m4/')) return bad(res, 404, 'M4_NOT_FOUND', '没有这个 M4 路由。')
    const state = await resolveM4(deps)
    if (state.status !== 0) return bad(res, state.status, state.code, state.message)
    const m4 = state.deps

    if (route === '/m4/state') {
      if (method !== 'GET') return bad(res, 405, 'method-not-allowed', '只用 GET')
      return json(res, 200, { ok: true, data: { enabled: true, migrated: true, capabilities: m4Capabilities(m4) } })
    }

    if (route === '/m4/soft-memories' || route.startsWith('/m4/soft-memories/')) {
      try {
        return await handleSoftMemoryRoutes({ req, res, url, method, m4 })
      } catch (error) {
        return softMemoryError(res, error)
      }
    }

    if (route === '/m4/task-continuity' || route.startsWith('/m4/task-continuity/')) {
      try {
        return await handleTaskContinuityRoutes({ req, res, url, method, m4 })
      } catch (error) {
        return taskContinuityError(res, error)
      }
    }

    if (route === '/m4/polish') {
      if (method !== 'POST') return bad(res, 405, 'method-not-allowed', '只用 POST')
      const service = m4.polishService
      if (!service || typeof service.optimize !== 'function') return unavailable(res, 'AI 优化服务')
      const body = await readJson(req)
      const allowed = ['draft', 'sessionId']
      const unknown = Object.keys(body).find((key) => !allowed.includes(key))
      if (unknown) {
        const mapped = mapPolishErrorToHttp({ code: POLISH_CODES.INVALID_INPUT, message: 'invalid-input-option' })
        return fail(res, mapped.status, mapped.code, mapped.message)
      }
      const input = { draft: body.draft }
      if (hasOwn(body, 'sessionId') && body.sessionId !== undefined) input.sessionId = body.sessionId
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      if (controller) input.signal = controller.signal
      const onClose = () => { if (controller && !controller.signal.aborted && !res.writableEnded) controller.abort(new Error('client disconnected')) }
      if (typeof res.on === 'function') res.on('close', onClose)
      let result
      try { result = await service.optimize(input) }
      catch (error) {
        // 协作式取消（res.close）后的失败不再写响应，避免向已断开的连接回包。
        if (controller && controller.signal.aborted && res.destroyed) return
        const mapped = mapPolishErrorToHttp(error)
        return fail(res, mapped.status, mapped.code, mapped.message)
      } finally {
        if (typeof res.removeListener === 'function') res.removeListener('close', onClose)
      }
      if (!result || result.ok !== true || typeof result.candidateText !== 'string') {
        const mapped = mapPolishErrorToHttp({ code: POLISH_CODES.SCHEMA, message: 'invalid polish receipt' })
        return fail(res, mapped.status, mapped.code, mapped.message)
      }
      if (controller && controller.signal.aborted && res.destroyed) return
      const data = { candidateText: result.candidateText, usage: result.usage || null }
      for (const key of ['provider', 'model', 'channel', 'finish', 'latencyMs', 'invocationId', 'promptVersion', 'promptHash', 'inputChars', 'candidateChars', 'status', 'errorCode', 'usageScope']) {
        if (result[key] !== undefined) data[key] = result[key]
      }
      return json(res, 200, { ok: true, data })
    }

    if (route === '/m4/memories' || route.startsWith('/m4/memories/')) {
      try {
        return await handleMemoryRoutes({ req, res, url, method, m4 })
      } catch (error) {
        return memoryError(res, error)
      }
    }

    const ruleService = m4.ruleService
    if (route === '/m4/rules') {
      if (method !== 'POST') return bad(res, 405, 'method-not-allowed', '只用 POST')
      if (!ruleService || typeof ruleService.createUserRule !== 'function') return unavailable(res, '规则服务')
      const body = await readJson(req)
      rejectUnknownKeys(body, ['text', 'scope', 'submit'])
      if (body.submit !== true) return bad(res, 400, 'M4_CONFIRMATION_REQUIRED', '提交规则审查需要明确确认 submit:true')
      const scope = normalizedScope(body.scope)
      const userId = await operatorOf(m4)
      const result = await ruleService.createUserRule({ text: body.text, scope, userId, origin: 'user_manual', confirm: true })
      return json(res, 200, { ok: true, data: result })
    }

    const ruleMatch = route.match(/^\/m4\/rules\/([^/]+)(?:\/(review|review\/retry|submit|activation\/confirm|confirm|arbitrate|withdraw))?$/)
    if (!ruleMatch) return bad(res, 404, 'M4_NOT_FOUND', '没有这个 M4 路由。')
    let ruleId
    try { ruleId = decodeURIComponent(ruleMatch[1]) } catch { return bad(res, 400, 'M4_INVALID_INPUT', '规则标识编码无效。') }
    if (!ruleId.trim()) return bad(res, 400, 'M4_INVALID_INPUT', '规则标识不能为空。')
    const action = ruleMatch[2] || 'view'
    const expect = action === 'view' || action === 'review' ? 'GET' : 'POST'
    if (method !== expect) return bad(res, 405, 'method-not-allowed', '只用 ' + expect)
    if (!ruleService || typeof ruleService.getRuleView !== 'function') return unavailable(res, '规则服务')

    if (action === 'view' || action === 'review') {
      if (action === 'review') {
        const wanted = url.searchParams && typeof url.searchParams.get === 'function' ? url.searchParams.get('reviewId') : null
        if (wanted !== null && wanted !== undefined && String(wanted).length > 200) return bad(res, 400, 'M4_INVALID_INPUT', 'reviewId 过长。')
      }
      const view = await ruleService.getRuleView({ ruleId })
      return json(res, 200, { ok: true, data: view })
    }

    const body = await readJson(req)
    const userId = await operatorOf(m4)

    if (action === 'review/retry') {
      if (!ruleService.retryReview) return unavailable(res, '规则重试审查')
      rejectUnknownKeys(body, ['versionId'])
      if (!isNonEmptyString(body.versionId)) return bad(res, 400, 'M4_INVALID_INPUT', 'versionId 必须是非空字符串。')
      const result = await ruleService.retryReview({ ruleId, versionId: body.versionId.trim(), userId })
      return json(res, 200, { ok: true, data: result })
    }

    if (action === 'submit') {
      if (!ruleService.submitInitial) return unavailable(res, '规则原文确认')
      rejectUnknownKeys(body, ['versionId', 'textHash', 'confirm'])
      if (body.confirm !== true) return bad(res, 400, 'M4_CONFIRMATION_REQUIRED', '按原文永久记住此规则需要明确确认 confirm:true。')
      if (!isNonEmptyString(body.versionId) || !isNonEmptyString(body.textHash)) return bad(res, 400, 'M4_INVALID_INPUT', 'versionId 和 textHash 必须是非空字符串。')
      const current = await ruleService.getRuleView({ ruleId })
      if (!current || current.activationState !== 'passed_staged') return bad(res, 409, 'M4_REVIEW_NOT_PASS', '只有已通过审查且尚未生效的规则，才能按原文确认永久记住。')
      if (current.versionId !== body.versionId.trim() || current.textHash !== body.textHash.trim()) return bad(res, 409, 'M4_HASH_MISMATCH', '规则原文或版本已变化，请刷新审查状态后重试。')
      const result = await ruleService.submitInitial({ ruleId, versionId: body.versionId.trim(), userId, confirm: true })
      return json(res, 200, { ok: true, data: result })
    }

    if (action === 'activation/confirm') {
      if (!ruleService.confirmActivation) return unavailable(res, '规则生效确认')
      rejectUnknownKeys(body, ['versionId', 'textHash', 'reviewId', 'confirm', 'requestId'])
      if (body.confirm !== true) return bad(res, 400, 'M4_CONFIRMATION_REQUIRED', '启用规则需要你明确确认 confirm:true。')
      for (const field of ['versionId', 'textHash', 'reviewId']) {
        if (!isNonEmptyString(body[field])) return bad(res, 400, 'M4_INVALID_INPUT', field + ' 必须是非空字符串。')
      }
      if (body.requestId !== undefined && (!isNonEmptyString(body.requestId) || body.requestId.length > 200)) return bad(res, 400, 'M4_INVALID_INPUT', 'requestId 必须是 1-200 字符的非空字符串。')
      const args = { ruleId, versionId: body.versionId.trim(), textHash: body.textHash.trim(), reviewId: body.reviewId.trim(), userId, confirm: true }
      if (body.requestId !== undefined) args.requestId = body.requestId.trim()
      // userId comes only from the trusted operator resolver; never from body.
      let result
      try {
        result = await ruleService.confirmActivation(args)
      } catch (error) {
        // Activation rejection is a fixed user-facing verdict: never echo a service,
        // provider or storage message (they may carry internal detail). Codes and
        // structured, already-sanitized blockers are preserved for the UI.
        if (error && typeof error.code === 'string' && error.code.startsWith('M4_')) {
          const messages = {
            M4_CONFIRMATION_REQUIRED: '启用规则需要你明确确认当前版本与审查结果。',
            M4_ACTOR_FORBIDDEN: '只有提交该规则版本的用户本人可以确认启用。',
            M4_HASH_MISMATCH: '规则文本已变化，请刷新状态后重新核对。',
            M4_REVIEW_NOT_PASS: '独立审查尚未通过，当前不能启用。',
            M4_REVIEW_STALE: '审查结果已过期或与当前版本不一致，请刷新状态并重新审查。',
            M4_ACTIVATION_BLOCKED: '规则当前不满足生效条件，请查看阻止项。',
            M4_VERSION_CONFLICT: '规则版本已变化，请刷新状态后重试。',
            M4_RULE_NOT_PENDING: '规则当前状态不允许启用，请刷新状态。',
            M4_NOT_FOUND: '找不到这条规则，请刷新状态。',
            M4_INVALID_INPUT: '启用请求参数不完整或格式不正确。',
          }
          throw new RuleServiceError(error.code, messages[error.code] || '规则请求未能完成，请刷新状态后重试。', error.details || {})
        }
        throw error
      }
      return json(res, 200, { ok: true, data: result })
    }

    if (action === 'confirm') {
      if (!ruleService.confirmFinal) return unavailable(res, '规则最终文本确认')
      rejectUnknownKeys(body, ['baseVersionId', 'confirmedText', 'confirm'])
      if (body.confirm !== true) return bad(res, 400, 'M4_CONFIRMATION_REQUIRED', '确认最终文本需要明确确认 confirm:true。')
      if (!isNonEmptyString(body.baseVersionId)) return bad(res, 400, 'M4_INVALID_INPUT', 'baseVersionId 必须是非空字符串。')
      const result = await ruleService.confirmFinal({ ruleId, baseVersionId: body.baseVersionId.trim(), confirmedText: body.confirmedText, userId, confirm: true })
      return json(res, 200, { ok: true, data: result })
    }

    if (action === 'arbitrate') {
      if (!ruleService.arbitrate) return unavailable(res, '规则歧义与冲突处理')
      rejectUnknownKeys(body, ['versionId', 'reviewId', 'findingId', 'choice', 'targetRuleId', 'confirm'])
      if (body.confirm !== true) return bad(res, 400, 'M4_CONFIRMATION_REQUIRED', '规则冲突或歧义处理需要明确确认 confirm:true。')
      for (const field of ['versionId', 'reviewId', 'findingId']) {
        if (!isNonEmptyString(body[field])) return bad(res, 400, 'M4_INVALID_INPUT', field + ' 必须是非空字符串。')
      }
      if (!RULE_CHOICES.includes(body.choice)) return bad(res, 400, 'M4_INVALID_CHOICE', '未知的规则处理选择。')
      if (body.choice === 'exception_to_old' || body.choice === 'narrow_new_scope') return bad(res, 400, 'M4_INVALID_CHOICE', 'M4 v1 暂不支持协调改写旧规则（例外/缩窄作用域）；请改用取代旧规则、修改最终文本或保留旧规则。')
      if (body.targetRuleId !== undefined && !isNonEmptyString(body.targetRuleId)) return bad(res, 400, 'M4_INVALID_INPUT', 'targetRuleId 必须是非空字符串。')
      const args = { ruleId, versionId: body.versionId.trim(), reviewId: body.reviewId.trim(), findingId: body.findingId.trim(), choice: body.choice, userId, confirm: true }
      if (body.targetRuleId !== undefined) args.targetRuleId = body.targetRuleId.trim()
      const result = await ruleService.arbitrate(args)
      return json(res, 200, { ok: true, data: result })
    }

    if (action === 'withdraw') {
      if (!ruleService.withdraw) return unavailable(res, '规则撤回')
      rejectUnknownKeys(body, ['versionId', 'confirm'])
      if (body.confirm !== true) return bad(res, 400, 'M4_CONFIRMATION_REQUIRED', '撤回规则需要明确确认 confirm:true。')
      if (body.versionId !== undefined && !isNonEmptyString(body.versionId)) return bad(res, 400, 'M4_INVALID_INPUT', 'versionId 必须是非空字符串。')
      const args = { ruleId, userId, confirm: true, reason: 'user_withdraw' }
      if (body.versionId !== undefined) args.versionId = body.versionId.trim()
      const result = await ruleService.withdraw(args)
      return json(res, 200, { ok: true, data: result })
    }

    return bad(res, 404, 'M4_NOT_FOUND', '没有这个 M4 路由。')
  } catch (error) {
    if (error instanceof SyntaxError) return bad(res, 400, 'bad-request', '请求体不是合法 JSON')
    if (error && error.code === 'body-too-large') return bad(res, 413, 'body-too-large', '请求体超过 1MB')
    const mapped = mappedRuleError(error)
    return bad(res, mapped.status, mapped.code, mapped.message)
  }
}

// ---------------------------------------------------------------------------
// M4 普通/保护记忆用户入口：只做 HTTP 校验、服务调用与回执规范化。
// 权限、版本推进、pin 解除、预览令牌和物理擦除一律由注入服务复核/执行。
// ---------------------------------------------------------------------------
export const M4_MEMORY_TYPES = Object.freeze(['preference', 'commitment', 'fact', 'event', 'experience'])
export const M4_MEMORY_SCOPES = Object.freeze(['user', 'workspace', 'project'])
const MEMORY_ERRORS = Object.freeze({
  M4_INVALID_INPUT: [400, '请求内容无效，请检查后重试。'],
  M4_CONFIRMATION_REQUIRED: [400, '此操作需要你的明确确认。'],
  M4_VERSION_CONFLICT: [409, '记忆版本已变化，请刷新后重试。'],
  M4_HASH_MISMATCH: [409, '记忆内容已变化，请刷新后重试。'],
  M4_NOT_FOUND: [404, '没有找到这条记忆，可能已被删除或不在当前可管理范围。'],
  M4_ACTOR_FORBIDDEN: [403, '当前本地操作者无权执行此操作。'],
  M4_DISABLED: [503, 'M4 尚未启用；当前不会改动任何记忆。'],
  M4_NOT_MIGRATED: [409, 'M4 尚未迁移；当前不会改动任何记忆，请由维护者先完成显式迁移。'],
  M4_UNAVAILABLE: [503, '保护记忆服务暂不可用；当前不会改动任何记忆。'],
  M4_STORAGE_ERROR: [500, '记忆服务暂时不可用；当前不会改动任何记忆。'],
  M4_BAD_RECEIPT: [502, '服务回执不完整，本次操作结果未确认；请刷新列表核对，不要重复提交。'],
  M4_VERSION_NOT_ADVANCED: [502, '服务未返回新的记忆版本，本次编辑未被确认；请刷新核对原记录。'],
  M4_RELEASE_NOT_EFFECTIVE: [409, '服务未确认解除保护，保护状态未改变；请刷新后重试。'],
  M4_ERASE_NOT_CONFIRMED: [502, '擦除服务未确认已擦除；不要假定记忆已删除，请刷新核对后重试。'],
  // The kernel MemoryService exposes its own M4_MEMORY_* codes. Accept them
  // when a trusted adapter injects that service directly, and keep messages
  // fixed here rather than forwarding its internal English diagnostics.
  M4_MEMORY_INVALID_INPUT: [400, '记忆请求内容无效，请检查后重试。'],
  M4_MEMORY_KIND_UNSUPPORTED: [400, '该记忆类型不支持在此管理；规则型记忆请使用规则审查面板。'],
  M4_MEMORY_SCOPE_UNSUPPORTED: [400, '该记忆作用域不支持在此管理。'],
  M4_MEMORY_SCOPE_FORBIDDEN: [403, '当前本地操作者无权使用这个作用域。'],
  M4_MEMORY_FORBIDDEN: [403, '当前本地操作者无权执行此操作。'],
  M4_MEMORY_NOT_FOUND: [404, '没有找到这条记忆，可能已被删除或不在当前可管理范围。'],
  M4_MEMORY_CONFIRMATION_REQUIRED: [400, '此操作需要你的明确确认。'],
  M4_MEMORY_VERSION_CONFLICT: [409, '记忆版本已变化，请刷新后重试。'],
  M4_MEMORY_NOT_EDITABLE: [409, '这条记忆当前不可在此修改；规则型记忆请走规则审查面板，或刷新状态后重试。'],
  M4_MEMORY_BACKEND_UNAVAILABLE: [503, '保护记忆服务暂不可用；当前不会改动任何记忆。'],
  M4_MEMORY_BACKEND_ERROR: [503, '记忆服务暂时不可用，本次操作结果未确认；请刷新列表核对。'],
  M4_MEMORY_UNTRUSTED_ADAPTER: [503, '保护记忆服务尚未正确配置；当前不会改动任何记忆。'],
  // v14 自动软记忆专用：与普通永久保护/规则完全分开，不把 pin 说成软记忆保护。
  M4_SOFT_MEMORY_PROTECTED: [409, '这条自动软记忆仍受永久保护，不能作为普通软记忆改写或遗忘；本次未改动任何记忆。'],
  M4_SOFT_MEMORY_NOT_EDITABLE: [409, '这条自动软记忆当前不能改写；本次未改动任何记忆，请刷新核对。'],
  M4_SOFT_MEMORY_NOT_FORGETTABLE: [409, '这条自动软记忆当前不能彻底遗忘；本次未删除任何记忆，请刷新核对。'],
})

function memoryError(res, error) {
  if (error instanceof SyntaxError) return bad(res, 400, 'bad-request', '请求体不是合法 JSON')
  if (error && error.code === 'body-too-large') return bad(res, 413, 'body-too-large', '请求体超过 1MB')
  const code = error && typeof error.code === 'string' ? error.code : ''
  const entry = hasOwn(MEMORY_ERRORS, code) ? MEMORY_ERRORS[code] : null
  if (entry && error && error.exposeMemoryError === true && typeof error.message === 'string' && error.message) return bad(res, entry[0], code, error.message.slice(0, 500))
  if (entry) return bad(res, entry[0], code, entry[1])
  return bad(res, 503, 'M4_UNAVAILABLE', '保护记忆服务暂时不可用，本次操作结果未确认；请刷新列表核对，不要重复提交。')
}
function memoryInputError(code, message) {
  const error = new Error(message)
  error.code = code
  error.exposeMemoryError = true
  error[M4_SAFE_ERROR] = true
  return error
}
function memoryReceiptError(message) {
  const error = new Error(message || '服务回执不完整')
  error.code = 'M4_BAD_RECEIPT'
  return error
}
function memoryServiceOf(m4, method, what) {
  const service = m4 && m4.memoryService
  if (!service || typeof service[method] !== 'function') { const error = new Error(what + '未提供'); error.code = 'M4_UNAVAILABLE'; throw error }
  return service
}
function eraseServiceOf(m4, method) {
  const service = m4 && m4.hardEraseService
  if (!service || typeof service[method] !== 'function') { const error = new Error('硬擦除服务未提供'); error.code = 'M4_UNAVAILABLE'; throw error }
  return service
}
function versionText(value) {
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}
function memoryTypeOf(value, allowRuleForDisplay) {
  const type = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (M4_MEMORY_TYPES.includes(type)) return type
  if (allowRuleForDisplay && type === 'rule') return type
  const error = memoryInputError('M4_INVALID_INPUT', '记忆类型不在允许范围内（仅支持偏好、承诺、事实、事件、经验；规则请使用规则审查面板）。')
  throw error
}
function memoryScopeOf(value) {
  let kind = ''
  let key = ''
  if (typeof value === 'string') { kind = value.trim().toLowerCase() } else if (isPlain(value)) {
    kind = typeof value.kind === 'string' ? value.kind.trim().toLowerCase() : (typeof value.type === 'string' ? value.type.trim().toLowerCase() : '')
    const rawKey = value.key !== undefined ? value.key : (value.scopeKey !== undefined ? value.scopeKey : (value.value !== undefined ? value.value : ''))
    key = typeof rawKey === 'string' ? rawKey.trim() : ''
  }
  if (kind === 'thread' || kind === 'session') throw memoryInputError('M4_INVALID_INPUT', '当前版本不支持把手动保护记忆限定到线程；请使用用户、工作区或项目作用域。')
  if (!M4_MEMORY_SCOPES.includes(kind)) throw memoryInputError('M4_INVALID_INPUT', '作用域仅支持 user、workspace 或 project。')
  if (key === '' && kind === 'user') key = 'user'
  if (key === '') throw memoryInputError('M4_INVALID_INPUT', '工作区或项目作用域需要非空的 key 标识。')
  if (key.length > 512) throw memoryInputError('M4_INVALID_INPUT', '作用域标识过长。')
  return { kind, key }
}
function memoryTextOf(value) {
  if (typeof value !== 'string' || value.trim() === '') throw memoryInputError('M4_INVALID_INPUT', '记忆内容不能为空。')
  if (value.trim().length > 8000) throw memoryInputError('M4_INVALID_INPUT', '记忆内容不能超过 8000 个字符。')
  return value.trim()
}
function memoryViewFrom(raw) {
  if (!isPlain(raw)) return null
  let src = raw
  for (const key of ['memory', 'item', 'record', 'data']) { if (isPlain(src[key])) { src = src[key]; break } }
  const id = String(src.id !== undefined ? src.id : (src.memoryId !== undefined ? src.memoryId : (src.memory_id !== undefined ? src.memory_id : '')))
  if (!id) return null
  const rawType = src.type !== undefined ? src.type : (src.kind !== undefined ? src.kind : src.memoryType)
  const type = typeof rawType === 'string' ? rawType.trim().toLowerCase() : ''
  const rawActivation = src.activationState !== undefined ? src.activationState : (src.activation_state !== undefined ? src.activation_state : '')
  const activationState = typeof rawActivation === 'string' ? rawActivation : ''
  const ruleManaged = src.ruleManaged === true || type === 'rule' || activationState !== ''
  let scope = null
  try {
    const rawScope = src.scope !== undefined ? src.scope : { kind: src.scopeKind !== undefined ? src.scopeKind : src.scope_kind, key: src.scopeKey !== undefined ? src.scopeKey : src.scope_key }
    const kind = typeof rawScope === 'string' ? rawScope : (isPlain(rawScope) && typeof rawScope.kind === 'string' ? rawScope.kind : '')
    const keyValue = isPlain(rawScope) ? (rawScope.key !== undefined ? rawScope.key : (rawScope.scopeKey !== undefined ? rawScope.scopeKey : '')) : (kind === 'user' ? 'user' : '')
    scope = { kind: String(kind || ''), key: String(keyValue || '') }
  } catch { scope = { kind: '', key: '' } }
  const pins = Array.isArray(src.pins) ? src.pins.filter((pin) => isPlain(pin) && (pin.active === true || pin.active === 1)) : []
  const pin = pins.length ? pins[0] : {}
  const pinned = typeof src.pinned === 'boolean' ? src.pinned : (src.pinned === 1 || pins.length > 0)
  const pinClass = String(src.pinClass || src.pin_class || pin.pinClass || pin.pin_class || '')
  const pinSource = String(src.pinSource || src.pin_source || pin.pinSource || pin.pin_source || '')
  const pinReason = String(src.pinReason || src.pin_reason || pin.pinReason || pin.pin_reason || '')
  let source = String(src.source || pinSource || pinClass || src.origin || 'unknown')
  if (source === 'model_inferred') source = 'model_auto'
  const lc = isPlain(src.lifecycle) ? src.lifecycle : {}
  const derived = isPlain(src.derived) ? src.derived : {}
  const state = String(lc.state !== undefined ? lc.state : (src.lifecycleState !== undefined ? src.lifecycleState : (src.lifecycle_state !== undefined ? src.lifecycle_state : (src.state !== undefined ? src.state : ''))))
  const visibility = String(lc.visibility !== undefined ? lc.visibility : (src.visibility !== undefined ? src.visibility : (src.lifecycleVisibility !== undefined ? src.lifecycleVisibility : (derived.visibility !== undefined ? derived.visibility : ''))))
  const temperature = String(lc.temperature !== undefined ? lc.temperature : (src.temperature !== undefined ? src.temperature : (derived.temperature !== undefined ? derived.temperature : '')))
  const restorable = typeof lc.restorable === 'boolean' ? lc.restorable : (typeof src.restorable === 'boolean' ? src.restorable : (typeof derived.restorable === 'boolean' ? derived.restorable : undefined))
  const rawVersion = src.version !== undefined ? src.version : (src.currentVersionNo !== undefined ? src.currentVersionNo : (src.current_version_no !== undefined ? src.current_version_no : (src.versionId !== undefined ? src.versionId : (src.currentVersionId !== undefined ? src.currentVersionId : src.current_version_id))))
  const rawText = src.text !== undefined ? src.text : (src.currentText !== undefined ? src.currentText : (src.confirmedText !== undefined ? src.confirmedText : (src.originalText !== undefined ? src.originalText : (src.title !== undefined ? src.title : ''))))
  const view = {
    id, type, scope, text: String(rawText === undefined || rawText === null ? '' : rawText),
    source, pinned: pinned === true, pinReason, version: versionText(rawVersion),
    origin: String(src.origin || ''), authority: String(src.authority || ''), activationState,
    ruleActive: src.ruleActive === true || (ruleManaged && (activationState === 'active' || state === 'active')),
    ruleManaged, lifecycle: { state, visibility, temperature },
  }
  if (pinClass) view.pinClass = pinClass
  if (pinSource) view.pinSource = pinSource
  if (restorable !== undefined) view.lifecycle.restorable = restorable
  if (src.createdAt !== undefined || src.created_at !== undefined) view.createdAt = String(src.createdAt !== undefined ? src.createdAt : src.created_at)
  if (src.updatedAt !== undefined || src.updated_at !== undefined) view.updatedAt = String(src.updatedAt !== undefined ? src.updatedAt : src.updated_at)
  return view
}
function requireMemoryView(result, expectedId) {
  const view = memoryViewFrom(result)
  if (!view || (expectedId !== undefined && view.id !== expectedId)) throw memoryReceiptError()
  return view
}
function memoryListFrom(result) {
  let raw = result
  if (isPlain(raw) && raw.data !== undefined) raw = raw.data
  let items
  let nextCursor = null
  if (Array.isArray(raw)) items = raw
  else if (isPlain(raw) && Array.isArray(raw.items)) {
    items = raw.items
    const cursor = raw.nextCursor !== undefined ? raw.nextCursor : raw.next_cursor
    if (cursor !== undefined && cursor !== null) { if (typeof cursor !== 'string') throw memoryReceiptError(); nextCursor = cursor === '' ? null : cursor }
  } else throw memoryReceiptError()
  const views = items.map((item, index) => { const view = memoryViewFrom(item); if (!view) throw memoryReceiptError('第 ' + (index + 1) + ' 条记忆回执不完整'); return view })
  return { items: views, nextCursor }
}
const IMPACT_LABELS = Object.freeze({ memory: '目标记忆', memories: '目标记忆', target: '目标', versions: '历史版本', version: '版本', pins: '保护记录', pin: '保护记录', lifecycle: '生命周期记录', lifecycleEvents: '生命周期记录', derived: '治理派生状态', audit: '审计引用', auditRefs: '审计引用', l0: '正文与索引', wal: 'WAL日志', shm: 'SHM索引', index: '检索索引', fts: '全文索引', vectors: '向量索引', backups: '备份', snapshots: '快照', blobs: '内容寻址块', records: '记录', total: '影响项合计', summary: '概述' })
function memoryImpactLines(value) {
  const lines = []
  const primitive = (v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
  const textOf = (v) => { const s = typeof v === 'boolean' ? (v ? '是' : '否') : String(v); return s.length > 240 ? s.slice(0, 240) + '…' : s }
  const walk = (v, label, depth) => {
    if (lines.length >= 16 || v === null || v === undefined) return
    if (primitive(v)) { lines.push((label ? label + '：' : '') + textOf(v)); return }
    if (depth >= 3) return
    if (Array.isArray(v)) {
      if (v.length === 0) { if (label) lines.push(label + '：无'); return }
      if (v.every(primitive)) { lines.push((label ? label + '：' : '') + textOf(v.map(textOf).join('、'))); return }
      for (const item of v.slice(0, 8)) { if (lines.length >= 16) break; walk(item, label, depth + 1) }
      if (v.length > 8 && lines.length < 16) lines.push((label || '影响项') + '：另有 ' + (v.length - 8) + ' 项')
      return
    }
    if (isPlain(v)) {
      const entries = Object.entries(v)
      if (entries.length === 0) { if (label) lines.push(label + '：无'); return }
      for (const [key, item] of entries) { if (lines.length >= 16) break; const keyLabel = hasOwn(IMPACT_LABELS, key) ? IMPACT_LABELS[key] : String(key).slice(0, 40); walk(item, label ? label + ' / ' + keyLabel : keyLabel, depth + 1) }
    }
  }
  walk(value, '', 0)
  if (!lines.length) lines.push('服务端未提供详细影响清单；擦除不可恢复，请先核对上方目标。')
  return lines
}

function softMemoryError(res, error) {
  if (error instanceof SyntaxError || (error && error.code === 'body-too-large')) return memoryError(res, error)
  const code = error && typeof error.code === 'string' ? error.code : ''
  const entry = hasOwn(MEMORY_ERRORS, code) ? MEMORY_ERRORS[code] : null
  if (!entry) return bad(res, 503, 'M4_UNAVAILABLE', '自动软记忆服务暂时不可用，本次操作结果未确认；请刷新列表核对，不要重复提交。')
  // facade/服务错误一律用固定文案；只有本模块构造并带私有 marker 的校验/回执错误才可透出有界中文。
  if (error[M4_SAFE_ERROR] === true && typeof error.message === 'string' && error.message) return bad(res, entry[0], code, error.message.slice(0, 500))
  return bad(res, entry[0], code, entry[1])
}
function softMemoryNotAvailable() { return memoryInputError('M4_UNAVAILABLE', '自动软记忆当前不可用；本次未改动任何记忆。') }
function softServiceOf(m4, method) {
  if (!softMemoryAvailable(m4)) throw softMemoryNotAvailable()
  const service = m4.v14.soft
  if (typeof service[method] !== 'function') throw softMemoryNotAvailable()
  return service
}
function softNotFound(message) { return memoryInputError('M4_NOT_FOUND', message || '没有找到这条自动软记忆，可能已删除或不在当前会话可管理范围。') }
function oneQuery(url, name) {
  const values = url && url.searchParams && typeof url.searchParams.getAll === 'function' ? url.searchParams.getAll(name) : []
  if (values.length > 1) throw memoryInputError('M4_INVALID_INPUT', '查询参数不能重复：' + name + '。')
  return values.length === 1 ? values[0] : null
}
function onlyQuery(url, allowed) {
  const params = url && url.searchParams ? url.searchParams : null
  if (!params || typeof params.keys !== 'function') throw memoryInputError('M4_INVALID_INPUT', '查询参数无效。')
  for (const key of params.keys()) if (!allowed.includes(key)) throw memoryInputError('M4_INVALID_INPUT', '查询含有不允许的参数：' + String(key).slice(0, 64) + '。')
}
function sessionIdInput(value) {
  if (typeof value !== 'string' || value.trim() === '' || value !== value.trim() || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) throw memoryInputError('M4_INVALID_INPUT', 'sessionId 必须是当前已知会话的非空标识；服务端据此确定可管理范围。')
  return value
}
function softString(value, limit) { return typeof value === 'string' ? value.slice(0, limit) : '' }
function softDescriptorFrom(value) {
  if (!isPlain(value)) return null
  if (value.automatic !== true || value.soft !== true || value.isRule !== false) return null
  const pinned = value.pinned === true
  const when = isPlain(value.when) ? value.when : {}
  const guidance = isPlain(value.guidance) ? value.guidance : {}
  return {
    automatic: true, soft: true, isRule: false, verified: value.verified === true, pinned,
    authority: softString(value.authority, 80), origin: softString(value.origin, 120), correctedByUser: value.correctedByUser === true,
    source: softString(value.source, 120), why: softString(value.why, 4000),
    when: { observedAt: softString(when.observedAt, 80), recordedAt: softString(when.recordedAt, 80), updatedAt: softString(when.updatedAt, 80) },
    confidence: typeof value.confidence === 'number' && Number.isFinite(value.confidence) ? value.confidence : null,
    confidenceMeaning: softString(value.confidenceMeaning, 240), extractorVersion: softString(value.extractorVersion, 120), policyVersion: softString(value.policyVersion, 120),
    mayBeOutdated: value.mayBeOutdated === true, isInstruction: false, fromUntrustedModelOutput: true,
    canCorrect: value.canCorrect === true && !pinned, canForget: value.canForget === true && !pinned,
    guidance: { correct: softString(guidance.correct, 1200), forget: softString(guidance.forget, 1200), revocation: softString(guidance.revocation, 1200) },
  }
}
function softSourceOf(raw) {
  let src = raw
  for (const key of ['memory', 'item', 'record', 'data']) { if (isPlain(src[key])) { src = src[key]; break } }
  return src
}
function softOnlyView(raw) {
  const view = memoryViewFrom(raw)
  if (!view) return null
  const src = softSourceOf(raw)
  const soft = softDescriptorFrom(src.soft)
  if (!soft) return null
  if (view.ruleManaged || view.type === 'rule' || view.type === '' || view.ruleActive || view.activationState !== '') return null
  const pinned = view.pinned === true || soft.pinned === true
  return Object.assign({}, view, { pinned, soft: Object.assign({}, soft, { pinned, canCorrect: soft.canCorrect && !pinned, canForget: soft.canForget && !pinned }) })
}
function softReceiptFor(raw, expectedId) {
  if (!isPlain(raw)) throw softNotFound()
  const view = softOnlyView(raw)
  if (!view) {
    const other = memoryViewFrom(raw)
    if (other && other.id !== expectedId) throw memoryReceiptError('自动软记忆回执目标与请求不一致')
    throw softNotFound()
  }
  if (view.id !== expectedId) throw memoryReceiptError('自动软记忆回执目标与请求不一致')
  return view
}
function softListFrom(result) {
  let raw = result
  if (isPlain(raw) && raw.data !== undefined) raw = raw.data
  let items
  let nextCursor = null
  if (Array.isArray(raw)) items = raw
  else if (isPlain(raw) && Array.isArray(raw.items)) {
    items = raw.items
    const cursor = raw.nextCursor !== undefined ? raw.nextCursor : raw.next_cursor
    if (cursor !== undefined && cursor !== null) { if (typeof cursor !== 'string') throw memoryReceiptError(); nextCursor = cursor === '' ? null : cursor }
  } else throw memoryReceiptError()
  const views = []
  for (const item of items) {
    if (!isPlain(item)) throw memoryReceiptError('自动软记忆列表回执不完整')
    const view = softOnlyView(item)
    // 旧普通/永久保护/规则投影即使从上游漏入，也绝不混入自动软记忆区。
    if (!view || view.pinned !== false) continue
    views.push(view)
  }
  return { items: views, nextCursor }
}
function softUpdateRequestId() {
  if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') return 'm4soft-' + crypto.randomUUID()
  return 'm4soft-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
}
function taskDirectiveRequestId() {
  if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') return 'v14task-' + crypto.randomUUID()
  return 'v14task-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
}
function softProtectedError(view) {
  if (view.pinned) throw memoryInputError('M4_SOFT_MEMORY_PROTECTED', '这条自动软记忆仍处于永久保护状态，不能作为普通软记忆改写或彻底遗忘；请先核对保护来源。本次未改动任何记忆。')
}
async function handleSoftMemoryRoutes({ req, res, url, method, m4 }) {
  const route = routeOf(url)
  const match = route.match(/^\/m4\/soft-memories(?:\/([^/]+)(?:\/(forget\/preview))?)?$/)
  if (!match) return bad(res, 404, 'M4_NOT_FOUND', '没有这个自动软记忆管理路由。')
  const rawId = match[1]
  const action = match[2] || 'item'
  let id = ''
  if (rawId !== undefined) {
    try { id = decodeURIComponent(rawId) } catch { throw memoryInputError('M4_INVALID_INPUT', '记忆标识编码无效。') }
    if (!id.trim() || id !== id.trim() || id.length > 512 || /[\u0000-\u001f\u007f]/.test(id)) throw memoryInputError('M4_INVALID_INPUT', '记忆标识无效。')
  }
  if (action === 'item' && rawId === undefined) {
    if (method !== 'GET') return bad(res, 405, 'method-not-allowed', '只用 GET')
    const service = softServiceOf(m4, 'listForSession')
    onlyQuery(url, ['sessionId', 'limit', 'cursor'])
    const sessionId = sessionIdInput(oneQuery(url, 'sessionId'))
    const userId = await operatorOf(m4)
    const rawLimit = oneQuery(url, 'limit')
    let limit = 50
    if (rawLimit !== null && rawLimit !== '') {
      if (!/^\d{1,3}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 100) throw memoryInputError('M4_INVALID_INPUT', 'limit 必须是 1 到 100 的整数。')
      limit = Number(rawLimit)
    }
    const args = { sessionId, userId, limit }
    const rawCursor = oneQuery(url, 'cursor')
    if (rawCursor !== null && rawCursor !== '') { if (rawCursor.length > 512) throw memoryInputError('M4_INVALID_INPUT', 'cursor 过长。'); args.cursor = rawCursor }
    return json(res, 200, { ok: true, data: softListFrom(await service.listForSession(args)) })
  }
  if (action === 'item') {
    const service = softServiceOf(m4, method === 'GET' ? 'getForSession' : 'updateTextForSession')
    const userId = await operatorOf(m4)
    if (method === 'GET') {
      onlyQuery(url, ['sessionId'])
      const sessionId = sessionIdInput(oneQuery(url, 'sessionId'))
      const view = softReceiptFor(await service.getForSession({ sessionId, id, userId }), id)
      return json(res, 200, { ok: true, data: view })
    }
    if (method !== 'PATCH') return bad(res, 405, 'method-not-allowed', '只用 GET 或 PATCH')
    const body = await readJson(req)
    rejectUnknownKeys(body, ['sessionId', 'baseVersion', 'text'])
    const sessionId = sessionIdInput(body.sessionId)
    const baseVersion = versionText(body.baseVersion)
    if (!baseVersion) throw memoryInputError('M4_INVALID_INPUT', '改写自动软记忆需要提供当前 baseVersion。')
    const text = memoryTextOf(body.text)
    const currentRaw = await service.getForSession({ sessionId, id, userId })
    const current = softReceiptFor(currentRaw, id)
    softProtectedError(current)
    if (!current.soft.canCorrect || !current.version) throw memoryInputError('M4_SOFT_MEMORY_NOT_EDITABLE', '这条自动软记忆当前不能改写；本次未改动任何记忆，请刷新核对。')
    if (current.version !== baseVersion) throw memoryInputError('M4_VERSION_CONFLICT', '软记忆版本已变化，请刷新后重试；本次未改动任何记忆。')
    const requestId = softUpdateRequestId()
    const raw = await service.updateTextForSession({ sessionId, id, baseVersion, text, userId, requestId })
    if (!isPlain(raw)) throw memoryReceiptError('服务未返回改写后的自动软记忆回执；本次改写未被确认，请刷新核对，不要重复提交。')
    const view = softReceiptFor(raw, id)
    softProtectedError(view)
    if (!view.version || view.version === baseVersion) throw memoryInputError('M4_VERSION_NOT_ADVANCED', '服务未返回新的软记忆版本，本次改写未被确认；请刷新核对原记录。')
    if (view.text !== text) throw memoryReceiptError('服务回执没有确认用户的改写文本；请刷新列表核对，不要重复提交。')
    if (view.soft.correctedByUser !== true) throw memoryReceiptError('服务回执没有确认这次改写来自用户；请刷新列表核对，不要重复提交。')
    return json(res, 200, { ok: true, data: view })
  }
  if (method !== 'POST') return bad(res, 405, 'method-not-allowed', '只用 POST')
  const service = softServiceOf(m4, 'getForSession')
  const hardErase = eraseServiceOf(m4, 'preview')
  const body = await readJson(req)
  rejectUnknownKeys(body, ['sessionId'])
  const sessionId = sessionIdInput(body.sessionId)
  const userId = await operatorOf(m4)
  const current = softReceiptFor(await service.getForSession({ sessionId, id, userId }), id)
  // 顺序很重要：先证明是当前可信会话内可管理的自动软记忆、仍 live/可忘且未 pin，
  // 才调用现有 hardEraseService.preview；普通记忆、规则、已 pin 项都到不了硬擦除服务。
  softProtectedError(current)
  if (current.soft.canForget !== true || current.lifecycle.state !== 'live') throw memoryInputError('M4_SOFT_MEMORY_NOT_FORGETTABLE', '这条自动软记忆已不可忘记；本次未删除任何记忆，请刷新核对。')
  const data = erasePreviewData(await hardErase.preview({ id, userId }), id, true)
  return json(res, 200, { ok: true, data })
}

const TASK_CONTINUITY_ERRORS = Object.freeze({
  TASK_CONTINUITY_BAD_REQUEST: [400, '任务指令结构不符合要求；本次未改动任何任务。'],
  TASK_CONTINUITY_IDEMPOTENCY_CONFLICT: [409, '这次任务操作与已有记录冲突；本次未改动任何任务，请刷新任务状态核对。'],
  TASK_CONTINUITY_STALE_TURN: [409, '任务状态已经变化；本次未改动任何任务，请刷新任务状态核对。'],
  TASK_CONTINUITY_UNTRUSTED_EVIDENCE: [403, '任务接口不接受客户端自报的验证证据；本次未改动任何任务。'],
  TASK_CONTINUITY_INVALID_TIME: [400, '任务时间无效；本次未改动任何任务。'],
  TASK_CONTINUITY_INVALID_TTL: [400, '任务有效期无效；本次未改动任何任务。'],
  TASK_CONTINUITY_CORRUPT_STATE: [503, '任务续接状态暂不可用；本次未改动任何任务，请联系维护者核对。'],
  TASK_CONTINUITY_CLOCK_SKEW: [503, '任务续接状态的时间不一致；本次未改动任何任务，请稍后重试。'],
})
function taskContinuityError(res, error) {
  if (error instanceof SyntaxError) return bad(res, 400, 'bad-request', '请求体不是合法 JSON')
  if (error && error.code === 'body-too-large') return bad(res, 413, 'body-too-large', '请求体超过 1MB')
  const code = error && typeof error.code === 'string' ? error.code : ''
  if (hasOwn(TASK_CONTINUITY_ERRORS, code)) return bad(res, TASK_CONTINUITY_ERRORS[code][0], code, TASK_CONTINUITY_ERRORS[code][1])
  if (code === 'M4_INVALID_INPUT') return bad(res, 400, code, '任务请求内容无效；本次未改动任何任务。')
  if (code === 'M4_BAD_RECEIPT') return bad(res, 502, code, '任务续接服务回执不完整，本次操作结果未确认；请刷新任务状态核对，不要重复提交。')
  return bad(res, 503, 'M4_UNAVAILABLE', '任务续接服务暂时不可用，本次操作结果未确认；请刷新任务状态核对，不要重复提交。')
}
function taskServiceOf(m4, method) {
  if (!taskContinuityAvailable(m4)) throw Object.assign(new Error('task continuity unavailable'), { code: 'M4_UNAVAILABLE' })
  const service = m4.v14.tasks
  if (typeof service[method] !== 'function') throw Object.assign(new Error('task continuity unavailable'), { code: 'M4_UNAVAILABLE' })
  return service
}
function taskInvalid(message) { return Object.assign(new Error(message), { code: 'M4_INVALID_INPUT' }) }
function taskDirectiveFrom(value) {
  if (!isPlain(value)) throw taskInvalid('directive 必须是显式结构化对象。')
  const type = value.type
  const allowed = type === 'start' || type === 'correct' ? ['type', 'goal', 'steps', 'blockers'] : ['type']
  if (!['start', 'correct', 'continue', 'cancel', 'complete'].includes(type)) throw taskInvalid('directive.type 只支持 start、correct、continue、cancel、complete。')
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw taskInvalid('任务指令含有不允许的字段：' + String(key).slice(0, 64))
  const out = { type }
  if (type === 'start' || type === 'correct') {
    if (hasOwn(value, 'goal')) {
      if (typeof value.goal !== 'string' || value.goal.trim() === '' || value.goal.length > 8000 || value.goal.includes('\u0000')) throw taskInvalid('任务目标必须是非空有界文本。')
      out.goal = value.goal
    }
    if (hasOwn(value, 'steps')) {
      if (!Array.isArray(value.steps) || value.steps.length > 64) throw taskInvalid('任务步骤必须是有限数组。')
      out.steps = value.steps.map((item) => {
        if (typeof item === 'string') { if (item.trim() === '' || item.length > 8000 || item.includes('\u0000')) throw taskInvalid('任务步骤文本无效。'); return item }
        if (!isPlain(item)) throw taskInvalid('每个任务步骤必须是文本或显式步骤对象。')
        for (const key of Object.keys(item)) if (!['id', 'text', 'requires'].includes(key)) throw taskInvalid('任务步骤含有不允许的字段：' + String(key).slice(0, 64))
        if (typeof item.text !== 'string' || item.text.trim() === '' || item.text.length > 8000 || item.text.includes('\u0000')) throw taskInvalid('任务步骤文本无效。')
        const step = { text: item.text }
        if (hasOwn(item, 'id')) { if (typeof item.id !== 'string' || item.id.trim() === '' || item.id.length > 64) throw taskInvalid('任务步骤标识无效。'); step.id = item.id }
        if (hasOwn(item, 'requires')) {
          if (!isPlain(item.requires)) throw taskInvalid('任务步骤的 requires 必须是结构化校验要求对象。')
          for (const key of Object.keys(item.requires)) if (!['kind', 'path', 'sha256', 'name', 'sha'].includes(key)) throw taskInvalid('任务步骤校验要求含有不允许的字段。')
          if (typeof item.requires.kind !== 'string' || item.requires.kind.trim() === '' || item.requires.kind.length > 80) throw taskInvalid('任务步骤校验要求需要明确的 kind。')
          const requirement = { kind: item.requires.kind }
          for (const key of ['path', 'sha256', 'name', 'sha']) {
            if (!hasOwn(item.requires, key)) continue
            if (typeof item.requires[key] !== 'string' || item.requires[key].length > 4096 || item.requires[key].includes('\u0000')) throw taskInvalid('任务步骤校验要求中的 ' + key + ' 必须是有效字符串。')
            requirement[key] = item.requires[key]
          }
          step.requires = requirement
        }
        return step
      })
    }
    if (hasOwn(value, 'blockers')) {
      if (!Array.isArray(value.blockers) || value.blockers.length > 64 || value.blockers.some((item) => typeof item !== 'string' || item.trim() === '' || item.length > 8000 || item.includes('\u0000'))) throw taskInvalid('任务阻碍项必须是有限文本数组。')
      out.blockers = value.blockers.slice()
    }
    if (type === 'start' && !hasOwn(out, 'goal')) throw taskInvalid('开始任务需要明确的目标。')
    if (type === 'correct' && !hasOwn(out, 'goal') && !hasOwn(out, 'steps') && !hasOwn(out, 'blockers')) throw taskInvalid('纠正任务至少需要目标、步骤或阻碍项之一。')
  }
  return out
}
function taskReceiptFrom(raw) {
  if (!isPlain(raw) || !['applied', 'idempotent', 'ignored'].includes(raw.status)) {
    throw Object.assign(new Error('task receipt incomplete'), { code: 'M4_BAD_RECEIPT' })
  }
  const data = { status: raw.status }
  // 对存在的可选字段严格校验类型/边界；不把畸形回执静默当成功，也不转发 eventId/actor/evidence 等内部数据。
  for (const key of ['idempotent', 'persisted']) {
    if (hasOwn(raw, key) && typeof raw[key] !== 'boolean') throw Object.assign(new Error('task receipt invalid ' + key), { code: 'M4_BAD_RECEIPT' })
    if (hasOwn(raw, key)) data[key] = raw[key]
  }
  if (hasOwn(raw, 'reason')) {
    if (typeof raw.reason !== 'string' || !/^[a-z0-9-]{1,120}$/.test(raw.reason)) throw Object.assign(new Error('task receipt invalid reason'), { code: 'M4_BAD_RECEIPT' })
    data.reason = raw.reason
  }
  if (hasOwn(raw, 'taskId')) {
    if (typeof raw.taskId !== 'string' || raw.taskId.length === 0 || raw.taskId.length > 256) throw Object.assign(new Error('task receipt invalid taskId'), { code: 'M4_BAD_RECEIPT' })
    data.taskId = raw.taskId
  }
  if (hasOwn(raw, 'logSeq')) {
    if (!Number.isSafeInteger(raw.logSeq) || raw.logSeq < 0) throw Object.assign(new Error('task receipt invalid logSeq'), { code: 'M4_BAD_RECEIPT' })
    data.logSeq = raw.logSeq
  }
  return data
}
async function handleTaskContinuityRoutes({ req, res, url, method, m4 }) {
  const route = routeOf(url)
  if (route === '/m4/task-continuity') {
    if (method !== 'GET') return bad(res, 405, 'method-not-allowed', '只用 GET')
    const service = taskServiceOf(m4, 'projectForSession')
    onlyQuery(url, ['sessionId'])
    const sessionId = sessionIdInput(oneQuery(url, 'sessionId'))
    const projection = await service.projectForSession({ sessionId })
    if (!isPlain(projection) || !['none', 'active'].includes(projection.status)) throw Object.assign(new Error('task projection incomplete'), { code: 'M4_BAD_RECEIPT' })
    if (projection.status === 'active' && (!isPlain(projection.task) || typeof projection.task.goal !== 'string')) throw Object.assign(new Error('task projection active without authoritative task'), { code: 'M4_BAD_RECEIPT' })
    return json(res, 200, { ok: true, data: projection })
  }
  if (route === '/m4/task-continuity/directives') {
    if (method !== 'POST') return bad(res, 405, 'method-not-allowed', '只用 POST')
    const service = taskServiceOf(m4, 'recordDirectiveForSession')
    const body = await readJson(req)
    rejectUnknownKeys(body, ['sessionId', 'directive', 'requestId'])
    const sessionId = sessionIdInput(body.sessionId)
    const directive = taskDirectiveFrom(body.directive)
    let requestId = taskDirectiveRequestId()
    if (body.requestId !== undefined) {
      if (typeof body.requestId !== 'string' || body.requestId.length === 0 || body.requestId.length > 480 || body.requestId !== body.requestId.trim() || /[\u0000-\u001f\u007f]/.test(body.requestId)) throw memoryInputError('TASK_CONTINUITY_BAD_REQUEST', '任务请求标识无效；本次未改动任何任务。')
      requestId = body.requestId
    }
    const receipt = taskReceiptFrom(await service.recordDirectiveForSession({ sessionId, directive, requestId }))
    return json(res, 200, { ok: true, data: receipt })
  }
  return bad(res, 404, 'M4_NOT_FOUND', '没有这个任务续接路由。')
}

function erasePreviewData(raw, id, rejectPinned) {
  if (!isPlain(raw)) throw memoryReceiptError()
  const targetId = String(raw.memoryId !== undefined ? raw.memoryId : (raw.memory_id !== undefined ? raw.memory_id : id))
  if (targetId !== id) throw memoryReceiptError('擦除预览目标与请求不一致')
  const rawToken = raw.eraseToken !== undefined ? raw.eraseToken : (raw.previewToken !== undefined ? raw.previewToken : raw.token)
  const eraseToken = typeof rawToken === 'string' ? rawToken.trim() : ''
  if (!eraseToken || eraseToken.length > 4096) throw memoryReceiptError('擦除预览回执缺少有效的一次性确认令牌')
  const rawScope = raw.scope
  let scope = null
  if (rawScope !== undefined) { if (typeof rawScope === 'string') { scope = { kind: rawScope, key: rawScope === 'user' ? 'user' : '' } } else if (isPlain(rawScope)) { scope = { kind: String(rawScope.kind || rawScope.type || ''), key: String(rawScope.key || rawScope.scopeKey || '') } } }
  const baseVersionRaw = raw.baseVersion !== undefined ? raw.baseVersion : raw.version
  const data = {
    memoryId: id, eraseToken, baseVersion: versionText(baseVersionRaw),
    type: String(raw.type || raw.kind || ''), scope, text: String(raw.text !== undefined ? raw.text : ''),
    pinned: raw.pinned === true, ruleActive: raw.ruleActive === true, irreversible: true,
    impact: memoryImpactLines(raw.impact !== undefined ? raw.impact : (raw.affected !== undefined ? raw.affected : raw.summary)),
  }
  if (rejectPinned && data.pinned) throw memoryInputError('M4_SOFT_MEMORY_PROTECTED', '擦除预览显示这条自动软记忆仍受永久保护；未返回确认令牌，也未删除任何记忆。')
  if (raw.expiresAt !== undefined && typeof raw.expiresAt === 'string') data.expiresAt = raw.expiresAt.slice(0, 80)
  return data
}

async function handleMemoryRoutes({ req, res, url, method, m4 }) {
  const route = routeOf(url)
  const match = route.match(/^\/m4\/memories(?:\/([^/]+)(?:\/(release-pin|erase\/preview|erase\/confirm))?)?$/)
  if (!match) return bad(res, 404, 'M4_NOT_FOUND', '没有这个 M4 记忆路由。')
  const rawId = match[1]
  const action = match[2] || 'item'
  let id = ''
  if (rawId !== undefined) {
    try { id = decodeURIComponent(rawId) } catch { throw memoryInputError('M4_INVALID_INPUT', '记忆标识编码无效。') }
    if (!id.trim() || id.length > 512) throw memoryInputError('M4_INVALID_INPUT', '记忆标识无效。')
  }

  if (action === 'item' && rawId === undefined) {
    if (method === 'GET') {
      const service = memoryServiceOf(m4, 'list', '保护记忆列表')
      const params = url.searchParams
      let limit = 50
      const rawLimit = params && typeof params.get === 'function' ? params.get('limit') : null
      if (rawLimit !== null && rawLimit !== undefined && rawLimit !== '') {
        if (!/^\d{1,3}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 100) throw memoryInputError('M4_INVALID_INPUT', 'limit 必须是 1 到 100 的整数。')
        limit = Number(rawLimit)
      }
      const rawCursor = params && typeof params.get === 'function' ? params.get('cursor') : null
      const args = { limit, userId: await operatorOf(m4) }
      if (rawCursor !== null && rawCursor !== undefined && rawCursor !== '') { if (rawCursor.length > 512) throw memoryInputError('M4_INVALID_INPUT', 'cursor 过长。'); args.cursor = rawCursor }
      const data = memoryListFrom(await service.list(args))
      return json(res, 200, { ok: true, data })
    }
    if (method === 'POST') {
      const service = memoryServiceOf(m4, 'create', '保护记忆添加')
      const body = await readJson(req)
      rejectUnknownKeys(body, ['type', 'scope', 'text'])
      const type = memoryTypeOf(body.type, false)
      const scope = memoryScopeOf(body.scope)
      const text = memoryTextOf(body.text)
      const userId = await operatorOf(m4)
      const view = requireMemoryView(await service.create({ type, scope, text, userId }))
      return json(res, 200, { ok: true, data: view })
    }
    return bad(res, 405, 'method-not-allowed', '只用 GET 或 POST')
  }

  if (action === 'item') {
    if (method !== 'PATCH') return bad(res, 405, 'method-not-allowed', '只用 PATCH')
    const service = memoryServiceOf(m4, 'update', '保护记忆编辑')
    const body = await readJson(req)
    rejectUnknownKeys(body, ['baseVersion', 'text', 'type', 'scope'])
    if (!isNonEmptyString(body.baseVersion)) throw memoryInputError('M4_INVALID_INPUT', '编辑记忆需要提供当前 baseVersion。')
    const baseVersion = versionText(body.baseVersion)
    if (!baseVersion) throw memoryInputError('M4_INVALID_INPUT', '编辑记忆需要提供当前 baseVersion。')
    const patch = {}
    if (hasOwn(body, 'text')) patch.text = memoryTextOf(body.text)
    if (hasOwn(body, 'type')) patch.type = memoryTypeOf(body.type, false)
    if (hasOwn(body, 'scope')) patch.scope = memoryScopeOf(body.scope)
    if (!Object.keys(patch).length) throw memoryInputError('M4_INVALID_INPUT', '没有提供要修改的字段（text、type 或 scope）。')
    const userId = await operatorOf(m4)
    const view = requireMemoryView(await service.update({ id, baseVersion, patch, userId }), id)
    if (!view.version || view.version === baseVersion) throw Object.assign(new Error('version not advanced'), { code: 'M4_VERSION_NOT_ADVANCED' })
    return json(res, 200, { ok: true, data: view })
  }

  if (method !== 'POST') return bad(res, 405, 'method-not-allowed', '只用 POST')

  if (action === 'release-pin') {
    const service = memoryServiceOf(m4, 'releasePin', '解除保护')
    const body = await readJson(req)
    rejectUnknownKeys(body, ['baseVersion', 'confirm'])
    if (!isNonEmptyString(body.baseVersion)) throw memoryInputError('M4_INVALID_INPUT', '解除保护需要提供当前 baseVersion。')
    if (body.confirm !== true) throw memoryInputError('M4_CONFIRMATION_REQUIRED', '解除保护需要明确确认 confirm:true。')
    const userId = await operatorOf(m4)
    const view = requireMemoryView(await service.releasePin({ id, baseVersion: versionText(body.baseVersion), userId, confirm: true }), id)
    if (view.pinned !== false) throw Object.assign(new Error('release not effective'), { code: 'M4_RELEASE_NOT_EFFECTIVE' })
    return json(res, 200, { ok: true, data: view })
  }

  if (action === 'erase/preview') {
    const service = eraseServiceOf(m4, 'preview')
    const body = await readJson(req)
    rejectUnknownKeys(body, [])
    const userId = await operatorOf(m4)
    const raw = await service.preview({ id, userId })
    const data = erasePreviewData(raw, id, false)
    return json(res, 200, { ok: true, data })
  }

  if (action === 'erase/confirm') {
    const service = eraseServiceOf(m4, 'confirm')
    const body = await readJson(req)
    rejectUnknownKeys(body, ['eraseToken', 'confirm'])
    if (body.confirm !== true) throw memoryInputError('M4_CONFIRMATION_REQUIRED', '执行硬擦除需要明确确认 confirm:true。')
    if (!isNonEmptyString(body.eraseToken) || body.eraseToken.trim().length > 4096) throw memoryInputError('M4_INVALID_INPUT', '缺少有效的擦除确认令牌，请重新预览。')
    const userId = await operatorOf(m4)
    const raw = await service.confirm({ id, eraseToken: body.eraseToken.trim(), userId, confirm: true })
    if (!isPlain(raw) || raw.erased !== true) throw Object.assign(new Error('erase not confirmed'), { code: 'M4_ERASE_NOT_CONFIRMED' })
    const receiptId = String(raw.memoryId !== undefined ? raw.memoryId : (raw.memory_id !== undefined ? raw.memory_id : id))
    if (receiptId !== id) throw memoryReceiptError('擦除回执目标与请求不一致')
    const data = { erased: true, alreadyErased: raw.alreadyErased === true || raw.already_erased === true, memoryId: id }
    if (typeof raw.requestId === 'string' && raw.requestId) data.requestId = raw.requestId.slice(0, 200)
    if (typeof raw.completedAt === 'string' && raw.completedAt) data.completedAt = raw.completedAt.slice(0, 80)
    return json(res, 200, { ok: true, data })
  }

  return bad(res, 404, 'M4_NOT_FOUND', '没有这个 M4 记忆路由。')
}

export default { handleM4, createM4Domain, createM4PolishService }
