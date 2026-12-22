/**
 * DSH 插件入口（可安装/开启/禁用）：注册工具面（engram_record / engram_recall / engram_feedback / engram_type）。
 *
 * Provider 本身由 memory-spaces 作为子 Fiber 挂载（在「记忆引擎 → Provider」里开关）；
 * 这个入口让本包同时是一个普通的 DSH 插件，出现在插件管理里，可整体启停工具面。
 */

import fs from 'node:fs'
import path from 'node:path'

import { createTools } from './engine.js'
import { ensureDefaultTypes, logUsage, renderHint } from './store.js'
import { ENGINE_CONFIG_DEFAULTS, readSavedEngineConfig, readSettings, resolveEngramDataDir } from './settings.js'
import { createSkillCatalogHook } from './skills.js'
import { createSkillCardHook } from './skill-card-hook.js'
import { noteBoot, noteMissing, versionReport } from './version.js'

export const name = 'dsh-engram'
// Cordis 标准：等 tools / systemPrompt 服务就绪后再 apply。
export const inject = ['tools', 'systemPrompt']

/** 启动审计：apply 是否真的跑过、工具注册到哪一步。写小文件，失败不影响加载。 */
function audit(config, line) {
  try {
    const dir = resolveEngramDataDir(config)
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, 'plugin-apply.log'), `${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch {
    // 审计失败不影响插件加载。
  }
}

/**
 * 可选模块按需加载（0.52 B-14）：缺一个文件只关掉对应功能，工具面照常注册。
 * 旧版在顶层静态 import，坏一个文件整个插件就是「未运行」（F11）。
 */
async function optionalModule(specifier, config, affected) {
  try {
    return await import(specifier)
  } catch (error) {
    const detail = error && error.message ? error.message : String(error)
    // 0.52 B-17 ②③：缺件要能被 /health 与设置页看见，而不是只留在审计日志里。
    noteMissing(String(specifier).replace(/^\.\//, ''), detail)
    audit(config, `apply: module ${specifier} unavailable (${affected} disabled): ${detail}`)
    return null
  }
}

/** passive-recall 缺失时的兜底：与 normalizePassiveMode 同口径（未知值 → shadow）。 */
function fallbackPassiveMode(value) {
  const mode = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  return mode === 'on' || mode === 'off' || mode === 'shadow' ? mode : 'shadow'
}

/** M2 连续装配是显式启用；未知值按 off，启用后即使初始化失败也不悄悄回退旧被动链路。 */
function normalizeContinuityMode(value) {
  if (value === true) return 'on'
  return String(value === undefined || value === null ? '' : value).trim().toLowerCase() === 'on' ? 'on' : 'off'
}

/**
 * 配置视图：设置页保存的值 > 插件行配置 > 内核缺省值，每次读取都取最新值。
 * 0.24.1 起缺省值也参与——否则 `autoRecord` 这类「没存过就该关」的开关在插件行没写时会退化成
 * undefined。缺省值只补插件行确实没写的键，仍然不压插件行配置（例如插件行显式写 skillCatalog:false）。
 */
export function createConfigView(rawConfig = {}) {
  return new Proxy({}, {
    get(_target, key) {
      const name = String(key)
      const overrides = readSavedEngineConfig()
      if (Object.prototype.hasOwnProperty.call(overrides, name)) return overrides[name]
      if (Object.prototype.hasOwnProperty.call(rawConfig, name)) return rawConfig[name]
      if (Object.prototype.hasOwnProperty.call(ENGINE_CONFIG_DEFAULTS, name)) return ENGINE_CONFIG_DEFAULTS[name]
      return undefined
    },
  })
}

// The optional third argument is a trusted, in-process test seam only (the root
// plugin passes exactly two arguments). It is ignored unless allowTestHooks is
// explicitly true, and can never be supplied through plugin configuration.
export async function apply(ctx, rawConfig = {}, internalOptions = undefined) {
  const testInternals = internalOptions && internalOptions.allowTestHooks === true ? internalOptions : null
  const continuityRuntimeFactoryOverride = testInternals && typeof testInternals.createContinuityPluginRuntime === 'function' ? testInternals.createContinuityPluginRuntime : null
  const baseConfig = createConfigView(rawConfig)
  // 2026-12-22 记忆线总开关：关时停自动记忆注入/写入/巩固/提示段；技能线（catalog/技能工具）不受影响。
  const memoryLineOn = baseConfig.memoryLine !== false
  if (!memoryLineOn) audit(baseConfig, 'apply: memory line OFF (master switch) — passive recall, GAM pipeline and memory hint skipped')
  const continuityMode = memoryLineOn ? normalizeContinuityMode(baseConfig.continuityAssembly) : 'off'
  // v1.4 is the user-approved replacement for model-initiated permanent protection. When any
  // v1.4 channel is explicitly on, do not expose the legacy nomination tool or honour an
  // injected legacy nomination bridge: soft notes are ordinary/retrievable and pins require
  // an explicit user action. Legacy continuity-only deployments keep their old contract.
  // Decoupled from continuityMode: even a partial/misapplied v1.4 configuration must not
  // fall back to model-initiated permanent nomination. No v1.4 runtime is created here.
  const v14OwnsMemoryPath = memoryLineOn && [baseConfig.v14SoftMemory, baseConfig.v14AlwaysPresent, baseConfig.v14TaskContinuity].some((value) => value === 'on')
  // Trusted composition only: the model-facing nomination tool is present only when
  // governed continuity is explicitly enabled. It delegates to the same M4 runtime
  // and never exposes that runtime or its writer to tool arguments.
  let m4NominationBridge = null
  const config = new Proxy(baseConfig, {
    get(target, key, receiver) {
      if (!memoryLineOn) {
        if (key === 'gamStore' || key === 'graphRetrieval') return false
        if (key === 'consolidation') return false
        if (key === 'passiveRecall' || key === 'passiveRecallMemory') return 'off'
      }
      if (key === 'm4Nomination' && v14OwnsMemoryPath) return undefined
      if (key === 'm4Nomination' && continuityMode === 'on') {
        const explicit = target.m4Nomination
        if (explicit !== undefined) return explicit
        if (m4NominationBridge === null) {
          m4NominationBridge = Object.freeze({
            async execute(args = {}, exec) {
              try {
                const service = continuityRuntime && typeof continuityRuntime.getNominationService === 'function' ? continuityRuntime.getNominationService() : null
                if (!service || typeof service.execute !== 'function') return { status: 'rejected', memory_id: null, candidate_id: null, message: '提名未受理；未写入或保护任何记忆。' }
                return await service.execute(args, exec)
              } catch {
                return { status: 'rejected', memory_id: null, candidate_id: null, message: '提名未受理；未写入或保护任何记忆。' }
              }
            },
          })
        }
        return m4NominationBridge
      }
      return Reflect.get(target, key, receiver)
    },
  })
  const startedAt = Date.now()
  let defineTool = (definition) => definition
  // 首次安装 / 换到全新目录：开箱即用的默认主分类。
  // 已有业务类型或经验时 ensureDefaultTypes 自己会跳过，不覆盖用户数据。
  if (v14OwnsMemoryPath) {
    audit(config, 'apply: v1.4 owns memory path; legacy library initialisation skipped')
  } else {
    try {
      const seeded = ensureDefaultTypes(resolveEngramDataDir(config))
      audit(config, `apply: default types ensured (${seeded.types.length})`)
    } catch (error) {
      audit(config, `apply: default types failed: ${error && error.message ? error.message : String(error)}`)
    }
  }
  try {
    const toolsSdk = await import('@deepseek-ai/dsh-tools')
    if (toolsSdk && typeof toolsSdk.defineTool === 'function') defineTool = toolsSdk.defineTool
  } catch {
    // 宿主未暴露该入口时保持纯对象定义。
  }

  // v1.4 owns both automatic soft capture and the model-facing memory surface. The legacy
  // experience tools are not read-only (record/type/family/object/consolidate/review/feedback
  // mutate the old library; recall also writes usage and may mutate retrieval counters). A
  // real native session proved that merely hiding nomination still lets the model call
  // engram_record and persist an unrequested legacy copy. Do not construct or register any
  // of them in v1.4 mode, including on a partial configuration where continuity is off.
  const tools = v14OwnsMemoryPath ? [] : createTools(config, defineTool)
  // 自动记录钩子（0.24.1 引入 / 0.51 B-06 默认开）：回合收尾时把交付过程落成一条经验；关掉用 `autoRecord: false`。
  const recordTool = tools.find((tool) => tool.name === 'engram_record') || null
  const objectTool = tools.find((tool) => tool.name === 'engram_object') || null
  // 自动记录是可选项：auto-record.js 缺件只关自动记录，engram_* 工具面不受影响。
  const autoRecordModule = recordTool === null ? null : await optionalModule('./auto-record.js', config, 'auto record')
  const recorder = recordTool === null || autoRecordModule === null || typeof autoRecordModule.createAutoRecorder !== 'function'
    ? null
    : autoRecordModule.createAutoRecorder({ config, record: recordTool, object: objectTool, audit })
  // P2/P3 运行期流水线（计划书 §5，opt-in）：consolidation=on 才在回合收尾读会话、灌摄入缓冲并巩固一个 job。
  // 模块缺件只关流水线；经验工具面与自动记录不受影响。
  const pipelineModule = v14OwnsMemoryPath || !memoryLineOn ? null : await optionalModule('./consolidate/runtime.js', config, 'gam pipeline')
  const gamPipeline = memoryLineOn && pipelineModule && typeof pipelineModule.createGamPipeline === 'function'
    ? pipelineModule.createGamPipeline({
      config,
      dataDirOf: () => resolveEngramDataDir(config),
      audit: (line) => audit(config, line),
      ctx,
    })
    : null
  audit(config, `apply: gam pipeline ${!memoryLineOn ? 'disabled (memoryLine=off)' : v14OwnsMemoryPath ? 'disabled (v1.4 owns memory path)' : (gamPipeline === null ? 'unavailable' : (gamPipeline.disabled ? 'disabled (consolidation=off)' : 'enabled'))}`)
  // 单会话技能目录（0.21.1 P1）：pre-step 按可见面判目录在不在，被压缩遮罩就整份补发。
  // 启动自检只探「宿主会话面能力」；真正的运行时探测在钩子里，缺失就降级 + 写审计，绝不抛错。
  const catalogHook = v14OwnsMemoryPath ? { disabled: true, register: () => null } : createSkillCatalogHook({
    config,
    dataDirOf: () => resolveEngramDataDir(config),
    audit: (line) => audit(config, line),
    // 0.51 B-12 ①：目录发布 = 技能进上下文，记一条 usage（event:'skill-shown'）。
    onShown: (info) => {
      try {
        if (info === null || info === undefined || info.dataDir === '') return
        logUsage(info.dataDir, {
          tool: 'skill-catalog',
          event: 'skill-shown',
          ...(info.sessionId === '' ? {} : { session: info.sessionId }),
          skills: info.slugs.slice(0, 5),
          size: info.slugs.length,
        })
      } catch {
        // 记账失败不影响目录发布。
      }
    },
  })
  audit(config, `apply: skill catalog ${catalogHook.disabled ? 'disabled (skillCatalog=false)' : 'enabled'}`)
  // 2026-12-22 技能线独立：独立 pre-step 技能卡（不依赖记忆线）；skillCardAuto=false 时关闭。
  const skillCardHook = createSkillCardHook({ config, audit: (line) => audit(config, line) })
  audit(config, `apply: skill card auto ${skillCardHook.disabled ? 'disabled (skillCardAuto=false)' : 'enabled (independent pre-step)'}`)
  // 被动召回（0.49.0）：pre-step 自动带 1–2 条相关经验；默认 shadow（只记账不注入）。
  // 同理：passive-recall.js 缺件只关被动召回，提示段与工具面照常。
  const passiveModule = await optionalModule('./passive-recall.js', config, 'passive recall')
  const passiveModeOf = passiveModule && typeof passiveModule.normalizePassiveMode === 'function'
    ? passiveModule.normalizePassiveMode
    : fallbackPassiveMode
  // 0.52 B-14/B-17：模块缺件时真实档位是 off（不读库也不注入），不能照配置档位上报。
  const passiveMode = !memoryLineOn || passiveModule === null ? 'off' : passiveModeOf(config.passiveRecall)
  const passiveHook = memoryLineOn && !v14OwnsMemoryPath && passiveModule && typeof passiveModule.createPassiveRecallHook === 'function'
    ? passiveModule.createPassiveRecallHook({
      config,
      dataDirOf: () => resolveEngramDataDir(config),
      audit: (line) => audit(config, line),
    })
    : { disabled: true, register: () => null }
  audit(config, `apply: passive recall mode ${!memoryLineOn ? 'off (memoryLine=off)' : v14OwnsMemoryPath ? 'off (v1.4 owns memory path)' : passiveMode}${memoryLineOn && !v14OwnsMemoryPath && passiveModule === null ? ' (module unavailable)' : ''}`)
  let continuityRuntime = null
  let continuityModule = null
  let continuityRuntimeOptions = null
  // Online hard-erase coordination (owned by kernel/m4/hard-erase-lifecycle.js).
  // The public facade is gated: while BUSY / recovery-required / closing every
  // dependency getter returns null (HTTP -> 503 fail-closed) and new hooks are
  // refused until a fresh runtime has been fully registered and published.
  let hotEraseController = null
  let hotEraseService = null
  let hotEraseAdapter = null
  let hotEraseClosing = false
  let continuityHookTarget = null
  let hotReopenSerial = 0
  let hotEraseDisposed = false
  let createFreshContinuityRuntime = null
  const ownHookInvocations = new Set()
  const hotGateClosed = () => hotEraseClosing || (hotEraseController !== null && hotEraseController.status().state !== 'ready')
  const trackOwnHookResult = (result) => {
    if (result && typeof result.then === 'function') {
      const tracked = Promise.resolve(result).finally(() => { ownHookInvocations.delete(tracked) })
      ownHookInvocations.add(tracked)
      return tracked
    }
    return result
  }
  const wrapOwnHookListener = (eventName, listener) => function gatedOwnHook(...args) {
    if (hotGateClosed()) {
      if (eventName === 'agent/pre-step') {
        const next = args.length > 0 && typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null
        if (next) return trackOwnHookResult(next(...args))
      }
      return undefined
    }
    return trackOwnHookResult(listener.apply(this, args))
  }
  async function drainOwnHooks() {
    for (;;) {
      if (ownHookInvocations.size === 0) return true
      await Promise.allSettled([...ownHookInvocations])
    }
  }
  if (continuityMode === 'on') {
    continuityModule = await optionalModule('./continuity/plugin-runtime.js', config, 'continuity assembly')
    if (continuityModule && typeof continuityModule.createContinuityPluginRuntime === 'function') {
      let isAgentLoopRequest
      try {
        const hostLlm = await import('@deepseek-ai/dsh-llm')
        if (hostLlm && typeof hostLlm.isAgentLoopRequest === 'function') isAgentLoopRequest = hostLlm.isAgentLoopRequest
        else audit(config, 'continuity: host isAgentLoopRequest unavailable; adopted evidence remains fail-closed')
      } catch (error) {
        audit(config, `continuity: host isAgentLoopRequest unavailable (${error && error.message ? error.message : String(error)}); adopted evidence remains fail-closed`)
      }
      try {
        const v14Options = {}
        if (config.v14SoftMemory === 'on') v14Options.autoSoftMemory = true
        if (config.v14AlwaysPresent === 'on') v14Options.alwaysPresent = true
        if (config.v14TaskContinuity === 'on') v14Options.taskContinuity = true
        continuityRuntimeOptions = {
          dataDir: resolveEngramDataDir(config),
          ctx,
          ...(Object.keys(v14Options).length > 0 ? { v14Options } : {}),
          audit: (line) => audit(config, line),
          ...(isAgentLoopRequest ? { isAgentLoopRequest } : {}),
          getLifecycleConfig: () => ({ m4ForgettingMode: config.m4ForgettingMode, m4ForgettingGrayScopes: config.m4ForgettingGrayScopes }),
          ...(config.m3LocalEmbedding && typeof config.m3LocalEmbedding === 'object' && !Array.isArray(config.m3LocalEmbedding) ? { localEmbedding: config.m3LocalEmbedding } : {}),
          getSessionRoute: async (sessionId) => {
            try {
              const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
              const agent = agents && typeof agents.get === 'function' && sessionId ? agents.get(sessionId) : null
              const selected = agent && agent.model && typeof agent.model.current === 'function' ? agent.model.current() : null
              if (selected && typeof selected.provider === 'string' && selected.provider && typeof selected.model === 'string' && selected.model) return { provider: selected.provider, model: selected.model }
            } catch { /* fall back to configured default */ }
            try {
              const defaultModel = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined
              const selected = defaultModel && typeof defaultModel.currentSelection === 'function' ? defaultModel.currentSelection() : null
              if (selected && typeof selected.provider === 'string' && selected.provider && typeof selected.model === 'string' && selected.model) return { provider: selected.provider, model: selected.model }
            } catch { /* unavailable route is handled fail-closed by the provider */ }
            return undefined
          },
        }
        createFreshContinuityRuntime = continuityRuntimeFactoryOverride || continuityModule.createContinuityPluginRuntime
        continuityRuntime = await createFreshContinuityRuntime(continuityRuntimeOptions)
      } catch (error) {
        audit(config, `continuity: init failed closed: ${error && error.message ? error.message : String(error)}`)
      }
    }
    if (continuityRuntime === null) continuityRuntime = Object.freeze({ enabled: false, initError: { code: 'CONTINUITY_INIT_ERROR', message: 'module or runtime unavailable' }, register: () => () => {}, close: async () => {}, whenIdle: async () => {} })
    audit(config, `apply: continuity assembly ${continuityRuntime.enabled ? `enabled (semantic=${continuityRuntime.semanticProviderAvailable ? 'on' : 'unavailable'})` : `failed closed (${continuityRuntime.initError && continuityRuntime.initError.code})`}; legacy passive not registered`)
  }
  if (continuityMode === 'on' && continuityRuntime && continuityRuntime.enabled === true && typeof continuityRuntime.quiesce === 'function' && continuityRuntimeOptions !== null) {
    try {
      const [{ createHardEraseUiAdapter }, { createHardEraseLifecycleController }] = await Promise.all([import('./m4/hard-erase-ui-adapter.js'), import('./m4/hard-erase-lifecycle.js')])
      const eraseDataDir = resolveEngramDataDir(config)
      hotEraseAdapter = createHardEraseUiAdapter({ dataDir: eraseDataDir, principal: { userId: 'local-desktop-user' } })
      const supervisor = {
        async quiesce(session) {
          // Close admission before asking the runtime to stop listeners, so a
          // host event arriving mid-quiesce can never start new memory work.
          hotEraseClosing = true
          if (!session || typeof session.quiesce !== 'function') throw Object.assign(new Error('continuity runtime has no quiesce gate'), { code: 'CONTINUITY_QUIESCE_UNAVAILABLE' })
          const quiesced = await session.quiesce()
          if (quiesced !== true) throw Object.assign(new Error('continuity runtime did not confirm quiescence'), { code: 'CONTINUITY_QUIESCE_FAILED' })
          await drainOwnHooks()
          return true
        },
        async close(session) {
          if (!session || typeof session.close !== 'function') throw Object.assign(new Error('continuity runtime has no close'), { code: 'CONTINUITY_CLOSE_UNAVAILABLE' })
          await session.close()
          return true
        },
        async reopen(ctx) {
          if (typeof createFreshContinuityRuntime !== 'function' || continuityRuntimeOptions === null) throw Object.assign(new Error('continuity runtime factory unavailable'), { code: 'CONTINUITY_REOPEN_UNAVAILABLE' })
          const signal = ctx && ctx.signal
          if (!signal || typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function') throw Object.assign(new Error('reopen requires a cancellation signal'), { code: 'CONTINUITY_REOPEN_UNAVAILABLE' })
          const serial = ++hotReopenSerial
          const isCancelled = () => hotEraseDisposed || serial !== hotReopenSerial || signal.aborted === true
          const cancelledError = () => Object.assign(new Error('fresh continuity runtime was cancelled or superseded before publication'), { code: 'CONTINUITY_REOPEN_CANCELLED' })
          const discard = async (fresh) => {
            try { if (fresh && typeof fresh.close === 'function') await fresh.close() } catch { /* best effort: never publish a discarded fresh runtime */ }
          }
          if (isCancelled()) throw cancelledError()
          const fresh = await createFreshContinuityRuntime(continuityRuntimeOptions)
          // A timed-out/revoked or older attempt owns no right to register hooks,
          // publish the closure runtime, clear the gate, or leave its writer open.
          if (isCancelled()) {
            await discard(fresh)
            throw cancelledError()
          }
          if (!fresh || fresh.enabled !== true) {
            await discard(fresh)
            throw Object.assign(new Error('fresh continuity runtime failed closed'), { code: 'CONTINUITY_REOPEN_UNAVAILABLE' })
          }
          try {
            // Everything from the final check below through publication is one
            // synchronous turn: no timer/abort callback can interleave between
            // register, dependency check and installing the fresh runtime.
            if (isCancelled()) throw cancelledError()
            if (continuityHookTarget) fresh.register(continuityHookTarget)
            if (isCancelled()) throw cancelledError()
            if (typeof fresh.getM4Dependencies !== 'function' || !fresh.getM4Dependencies()) throw Object.assign(new Error('fresh continuity runtime has no M4 dependencies'), { code: 'CONTINUITY_REOPEN_UNAVAILABLE' })
            if (isCancelled()) throw cancelledError()
            continuityRuntime = fresh
            hotEraseClosing = false
          } catch (error) {
            await discard(fresh)
            throw error
          }
          return fresh
        },
      }
      hotEraseController = createHardEraseLifecycleController({ dataDir: eraseDataDir, adapter: { preview: (input) => hotEraseAdapter.preview(input), confirm: (input) => hotEraseAdapter.confirm(input) }, supervisor, session: continuityRuntime, ...(testInternals && testInternals.hardEraseTimeouts ? { timeouts: testInternals.hardEraseTimeouts } : {}) })
      hotEraseService = Object.freeze({ preview: (input) => hotEraseController.preview(input), confirm: (input) => hotEraseController.confirm(input), retryReopen: (input) => hotEraseController.retryReopen(input) })
      audit(config, 'apply: online hard-erase lifecycle service wired (quiesce -> close -> offline erase -> fresh runtime)')
    } catch (error) {
      hotEraseController = null; hotEraseService = null; hotEraseAdapter = null
      audit(config, `apply: online hard-erase service unavailable: ${error && error.message ? error.message : String(error)}`)
    }
  }
  // 0.52 B-17 ①②：启动自检只记账、不阻断。三处版本不一致时明确告警（升级半装/手改最常见）。
  const versions = versionReport()
  const bootMs = Date.now() - startedAt
  noteBoot({ tools: tools.map((tool) => tool.name), toolCount: tools.length, passiveMode: continuityMode === 'on' ? 'off' : passiveMode, ms: bootMs })
  audit(config, `apply: version ${versions.running} running / ${versions.installed} installed / ${versions.host === '' ? 'no host dep' : versions.host} · tools=${tools.length} · boot=${bootMs}ms`)
  if (versions.consistent !== true) {
    audit(config, `apply: version mismatch running=${versions.running} installed=${versions.installed} host=${versions.host} (升级可能没生效，重启前先核对已装副本)`)
  }
  if (versions.hostMatch === false) {
    audit(config, `apply: host dependency declares ${versions.host}, installed ${versions.installed}`)
  }
  // 0.55：明文先封成 DPAPI 密文；旧版存在系统凭据管理器里的 token 一次性搬过来（显式 helper，不经过 GCM）。
  try {
    const gitAuth = await optionalModule('./git-auth.js', config, 'credential adoption')
    if (gitAuth && typeof gitAuth.migratePlaintextToken === 'function') {
      const migration = await gitAuth.migratePlaintextToken()
      audit(config, `apply: credential migration ${migration.migrated === true ? migration.storage : 'noop'}${migration.reason ? ` (${migration.reason})` : ''}`)
      if (migration.migrated !== true && typeof gitAuth.adoptSystemToken === 'function') {
        const adopted = await gitAuth.adoptSystemToken()
        if (adopted.adopted === true) audit(config, 'apply: credential adopted from system store')
      }
    }
  } catch (error) {
    audit(config, `apply: credential migration failed: ${error && error.message ? error.message : String(error)}`)
  }
  // 宿主会话面探测：探不到只记日志（降级为每次命中给全文 + 尾部重取提示），不影响工具面。
  // 0.3 起 @deepseek-ai/dsh-session 只剩类型/常量/校验器，SurfaceManager 与 foldSurface 搬到了
  // @deepseek-ai/dsh-session-store；先探新家，探不到再退回旧包（0.2 仍从 dsh-session 导出）。
  let surfaceProbe = 'unavailable'
  let surfaceSource = ''
  for (const specifier of ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']) {
    try {
      const sessionSdk = await import(specifier)
      if (sessionSdk && (typeof sessionSdk.SurfaceManager === 'function' || typeof sessionSdk.foldSurface === 'function')) {
        surfaceProbe = 'ok'
        surfaceSource = ` (${specifier.split('/').pop()})`
        break
      }
      surfaceProbe = 'partial'
    } catch {
      // 这个包不可用就试下一个。
    }
  }
  audit(config, `apply: session surface probe ${surfaceProbe}`)
  if (surfaceSource !== '') audit(config, `apply: session surface from ${surfaceSource.trim()}`)

  const register = (target) => {
    if (v14OwnsMemoryPath) audit(config, 'apply: v1.4 owns memory path; legacy tools, hint and automatic legacy pipelines disabled')
    // 一次性把「宿主转换后的 JSON Schema」记进审计日志：provider 严格校验报错时（如
    // engram_consolidate 的 anyOf 报错）只能从真实 schema 定位，不能靠猜。
    try {
      const probe = tools.find((tool) => tool.name === 'engram_consolidate')
      if (probe) audit(config, `apply: engram_consolidate schema ${JSON.stringify(probe.parameters).slice(0, 1500)}`)
    } catch {
      // 探测失败不影响注册。
    }
    for (const tool of tools) target.tools.register(tool)
    // 测试桩 / 极简宿主可能没有事件上下文：没有 on 就只注册工具面，不装钩子。
    if (typeof target.on !== 'function') {
      audit(config, 'apply: no event context, auto-record/catalog hooks skipped')
      return
    }
    const installHooks = () => {
      const offs = []
      continuityHookTarget = target
      // Own hooks (recorder / catalog / GAM) share the same admission gate and
      // are drained before close; otherwise they could still be writing while
      // the single actor is closed for erase.
      const ownTarget = { on(eventName, listener) { return target.on(eventName, wrapOwnHookListener(eventName, listener)) } }
      if (recorder !== null) {
        offs.push(ownTarget.on('tools/result', (exec, result) => recorder.onToolResult(exec, result)))
        offs.push(ownTarget.on('agent/turn-stopping', (payload) => recorder.onTurnStopping(payload)))
      }
      const offCatalog = catalogHook.register(ownTarget)
      if (typeof offCatalog === 'function') offs.push(offCatalog)
      if (continuityMode !== 'on' && !v14OwnsMemoryPath) {
        const offSkillCard = skillCardHook.register(ownTarget)
        if (typeof offSkillCard === 'function') offs.push(offSkillCard)
      }
      if (continuityMode === 'on') {
        const offContinuity = continuityRuntime && typeof continuityRuntime.register === 'function' ? continuityRuntime.register(target) : null
        if (typeof offContinuity === 'function') offs.push(offContinuity)
      } else if (memoryLineOn) {
        const offPassive = passiveHook.register(target)
        if (typeof offPassive === 'function') offs.push(offPassive)
      }
      if (gamPipeline !== null && gamPipeline.disabled !== true) {
        offs.push(ownTarget.on('agent/turn-stopping', (payload) => gamPipeline.onTurnStopping(payload)))
      }
      return async () => {
        hotEraseClosing = true
        hotEraseDisposed = true
        hotReopenSerial += 1
        continuityHookTarget = null
        for (const off of offs) {
          if (typeof off === 'function') off()
        }
        if (gamPipeline !== null && gamPipeline.disabled !== true) gamPipeline.close()
        if (continuityMode === 'on' && continuityRuntime && typeof continuityRuntime.close === 'function') {
          try { await continuityRuntime.close() } catch { /* 卸载清理失败不影响宿主；无成功证据不冒充已投递 */ }
        }
      }
    }
    // 事件注册归插件上下文所有：卸载/禁用时一起摘掉，不留悬挂监听。
    if (typeof target.effect === 'function') target.effect(installHooks)
    else installHooks()
    audit(config, 'apply: auto-record/catalog hooks registered')
  }

  // 每轮提示层：把类型目录与用法写进系统提示段；禁用插件即消失，不动记忆组合。
  const registerHint = (target) => {
    if (config.hint === false || v14OwnsMemoryPath || !memoryLineOn) return
    const prompt = target.systemPrompt || (typeof target.get === 'function' ? target.get('systemPrompt') : undefined)
    if (!prompt || typeof prompt.section !== 'function') {
      audit(config, 'apply: systemPrompt unavailable, hint skipped')
      return
    }
    prompt.section({
      name: 'exp-lib',
      order: 160,
      text: () => renderHint(config, Number(config.maxHintChars) || 1400, {
        // 被动召回 on 时注入会额外占预算：提示段压到 200，避免一段经验提醒把固定开销翻倍。
        // 计划书 §5.4 原意是「本轮有注入才压」，但系统提示段渲染早于 pre-step 注入判定，
        // 这里按开关档位恒压；shadow/off 维持原 360。
        budget: (passiveMode === 'on' || continuityMode === 'on') ? 200 : undefined,
      }),
    })
    audit(config, 'apply: prompt section registered')
  }

  // Root-only capability facade. It is returned to the plugin composition root for
  // the official console API and is never registered as a tool or serialized.
  const publicHandle = Object.freeze({
    getM4Dependencies: () => {
      if (hotGateClosed()) return null
      if (continuityMode !== 'on' || !continuityRuntime || typeof continuityRuntime.getM4Dependencies !== 'function') return null
      const deps = continuityRuntime.getM4Dependencies()
      if (!deps) return null
      return hotEraseService ? Object.freeze({ ...deps, hardEraseService: hotEraseService }) : deps
    },
    getPolisher: () => hotGateClosed() || continuityMode !== 'on' || !continuityRuntime || typeof continuityRuntime.getPolisher !== 'function' ? null : continuityRuntime.getPolisher(),
    getRuleService: () => hotGateClosed() || continuityMode !== 'on' || !continuityRuntime || typeof continuityRuntime.getRuleService !== 'function' ? null : continuityRuntime.getRuleService(),
    getLifecycleGovernor: () => hotGateClosed() || continuityMode !== 'on' || !continuityRuntime || typeof continuityRuntime.getLifecycleGovernor !== 'function' ? null : continuityRuntime.getLifecycleGovernor(),
    // Programmatic, explicit-confirmation-only recovery hook for the case where
    // erasure succeeded but rebuilding the fresh runtime failed. It NEVER repeats
    // the erase; HTTP dependencies remain gated until the fresh runtime is live.
    // Delegate to the controller in every state so an in-flight retry reports
    // BUSY (never starts a competing attempt or rewrites status here).
    retryHardEraseReopen: (input) => hotEraseController ? hotEraseController.retryReopen(input) : Promise.reject(Object.assign(new Error('online hard-erase recovery is not required'), { code: 'M4_ERASE_LIFECYCLE_NOT_READY' })),
  })
  try {
    if (ctx && ctx.tools && typeof ctx.tools.register === 'function') {
      register(ctx)
      registerHint(ctx)
      audit(config, 'apply: registered via ctx.tools')
      return publicHandle
    }
    if (ctx && typeof ctx.inject === 'function') {
      ctx.inject(['tools'], (toolCtx) => {
        register(toolCtx)
        audit(config, 'apply: registered via ctx.inject')
      })
      ctx.inject(['systemPrompt'], (promptCtx) => registerHint(promptCtx))
      audit(config, 'apply: waiting for services')
      return publicHandle
    }
    throw new Error('tools service unavailable')
  } catch (error) {
    audit(config, `apply failed: ${error && error.message ? error.message : String(error)}`)
    throw error
  }
}
