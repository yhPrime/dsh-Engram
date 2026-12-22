/**
 * dsh-engram → skills-manager 挂载层（dsh-engram 自有适配代码，MIT）。
 *
 * 被移植的上游：@michengai/dsh-skills-manager v1.5.19（Apache-2.0），
 * 来源与修改记录见 vendor/dsh-skills-manager/PROVENANCE.md；上游 lib/ 与 src/ 本体未改。
 * 这里只负责在 Engram 的插件生命周期内等待宿主 skills / sessions / tools 服务就绪，
 * 再调用上游 apply(smCtx, rawConfig)；上游自己通过 ctx.inject 挂 webServer / connection 路由。
 */

let upstreamPromise = null

function loadUpstream() {
  if (upstreamPromise === null) upstreamPromise = import('../vendor/dsh-skills-manager/lib/index.js')
  return upstreamPromise
}

/**
 * @param {object} ctx 宿主 Cordis 上下文
 * @param {object} rawConfig 插件行原始配置
 * @param {{ audit?: (line: string) => void }} [options]
 * @returns {Promise<boolean>} 是否已安排挂载（模块可加载且注入了宿主作用域）
 */
export async function mountSkillsManager(ctx, rawConfig = {}, options = {}) {
  const audit = typeof options.audit === 'function' ? options.audit : () => {}
  if (rawConfig !== null && typeof rawConfig === 'object' && rawConfig.skillsManager === false) {
    audit('skills-manager: skipped (skillsManager=false)')
    return false
  }
  if (!ctx || typeof ctx.inject !== 'function') {
    audit('skills-manager: skipped (host inject unavailable)')
    return false
  }
  let upstream
  try {
    upstream = await loadUpstream()
  } catch (error) {
    audit(`skills-manager: unavailable (${error && error.message ? error.message : String(error)})`)
    return false
  }
  if (!upstream || typeof upstream.apply !== 'function') {
    audit('skills-manager: unavailable (upstream apply missing)')
    return false
  }
  try {
    ctx.inject(['skills', 'sessions', 'tools'], (smCtx) => {
      try {
        const dispose = upstream.apply(smCtx, rawConfig && typeof rawConfig === 'object' ? rawConfig : {})
        if (typeof dispose === 'function' && typeof smCtx.effect === 'function') smCtx.effect(() => dispose)
        audit('skills-manager: mounted (vendored @michengai/dsh-skills-manager v1.5.19)')
      } catch (error) {
        audit(`skills-manager: apply failed: ${error && error.message ? error.message : String(error)}`)
      }
    })
    return true
  } catch (error) {
    audit(`skills-manager: inject failed: ${error && error.message ? error.message : String(error)}`)
    return false
  }
}
