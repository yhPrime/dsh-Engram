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
 *   POST /m4/rules/:id/confirm        {baseVersionId, confirmedText, confirm:true}
 *   POST /m4/rules/:id/arbitrate      {versionId, reviewId, findingId, choice, targetRuleId?, confirm:true}
 *   POST /m4/rules/:id/withdraw       {versionId?, confirm:true}
 *   GET  /m4/state                    -> 能力布尔量，不读取/泄露规则或记忆正文
 * user 作用域规则在 HTTP 层固定为 {kind:'user',key:'user'}；M4 v1 不开放客户端改作用域、改模型或改提示词。
 */
import { json, fail, readBody } from './api-core.js'
import { API_PREFIX } from './constants.js'
import { mapRuleErrorToHttp } from '../kernel/rules/rule-errors.js'
import { createPolishProvider, mapPolishErrorToHttp, POLISH_CODES } from '../kernel/continuity/polish-provider.js'

export const M4_DEFAULT_OPERATOR_ID = 'local-desktop-user'
const USER_SCOPE = Object.freeze({ kind: 'user', key: 'user' })
const RULE_CHOICES = Object.freeze(['supersede_old', 'exception_to_old', 'narrow_new_scope', 'edit_text', 'abandon_new', 'keep_old'])
const noop = () => {}

function isPlain(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function isNonEmptyString(value) { return typeof value === 'string' && value.trim() !== '' }
function hasOwn(object, key) { return Object.prototype.hasOwnProperty.call(object, key) }
function bad(res, status, code, message) { return fail(res, status, code, message) }
function disabled(res) { return bad(res, 503, 'M4_DISABLED', 'M4 尚未启用；当前不会改动任何规则或草稿。') }
function notMigrated(res) { return bad(res, 409, 'M4_NOT_MIGRATED', 'M4 尚未迁移；当前不会改动任何规则或草稿，请由维护者先完成显式迁移。') }
function unavailable(res, what) { return bad(res, 503, 'M4_UNAVAILABLE', what + '暂不可用；当前不会改动任何规则或草稿。') }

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
      return json(res, 200, { ok: true, data: { enabled: true, migrated: true, capabilities: { polish: Boolean(m4.polishService && typeof m4.polishService.optimize === 'function'), ruleReview: Boolean(m4.ruleService && typeof m4.ruleService.createUserRule === 'function') } } })
    }
    if (!route.startsWith('/m4/')) return bad(res, 404, 'M4_NOT_FOUND', '没有这个 M4 路由。')
    const state = await resolveM4(deps)
    if (state.status !== 0) return bad(res, state.status, state.code, state.message)
    const m4 = state.deps

    if (route === '/m4/state') {
      if (method !== 'GET') return bad(res, 405, 'method-not-allowed', '只用 GET')
      return json(res, 200, { ok: true, data: { enabled: true, migrated: true, capabilities: { polish: Boolean(m4.polishService && typeof m4.polishService.optimize === 'function'), ruleReview: Boolean(m4.ruleService && typeof m4.ruleService.createUserRule === 'function') } } })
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

    const ruleMatch = route.match(/^\/m4\/rules\/([^/]+)(?:\/(review|review\/retry|submit|confirm|arbitrate|withdraw))?$/)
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

export default { handleM4, createM4Domain, createM4PolishService }
