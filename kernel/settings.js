/**
 * Engram 自己的数据位置与设置（不再依赖记忆插件的 Provider 状态）。
 *
 * 抄记忆系统的做法：设置文件放 `$DSH_HOME/engram/settings.json`，
 * 用 `currentRoot` 记住「当前数据根」，换根不需要改插件配置。
 *
 * 解析优先级：config.dataDir > ENGRAM_DATA_DIR > settings.currentRoot > 默认数据目录。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const APP_DIRNAME = 'engram'

export function dshHome(env = process.env) {
  const home = String((env && env.DSH_HOME) || '').trim()
  return home === '' ? path.join(os.homedir(), '.dsh') : home
}

export function settingsFile(env = process.env) {
  return path.join(dshHome(env), APP_DIRNAME, 'settings.json')
}

export function readSettings(env = process.env) {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(env), 'utf8'))
    return raw !== null && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

export function writeSettings(patch, env = process.env) {
  const next = { ...readSettings(env), ...(patch && typeof patch === 'object' ? patch : {}) }
  const file = settingsFile(env)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}

function expand(value) {
  const raw = String(value || '').trim()
  if (raw === '') return ''
  return path.resolve(raw.replace(/^~(?=$|[\\/])/, os.homedir()))
}

/** 唯一的数据目录解析入口；插件、工具、审计、外壳都走这里。 */
export function defaultDataDir(env = process.env) {
  return path.join(dshHome(env), '.exp')
}

/**
 * 用户在设置里选的是父目录：默认在下面建 .exp。
 * 已经是 .exp，或本身就是一个旧的经验库根（有 manifest/exp-lib），保持原样。
 */
export function storageRootFor(selected) {
  const raw = String(selected || '').trim()
  if (raw === '') return defaultDataDir()
  const base = expand(raw)
  if (path.basename(base).toLowerCase() === '.exp') return base
  if (fs.existsSync(path.join(base, 'manifest.json')) || fs.existsSync(path.join(base, 'exp-lib.json'))) return base
  return path.join(base, '.exp')
}

export function resolveEngramDataDir(config = {}, env = process.env) {
  const explicit = String((config && config.dataDir) || (env && env.ENGRAM_DATA_DIR) || '').trim()
  if (explicit !== '') return expand(explicit)
  const currentRoot = String(readSettings(env).currentRoot || '').trim()
  if (currentRoot !== '') return expand(currentRoot)
  return defaultDataDir(env)
}

/**
 * 把整个数据根挪到新位置（用户切换存储位置时用）。
 * 目标必须不存在或为空；跨盘 rename 失败时退回复制，校验后再删源。
 */
export function moveDataRoot(from, to) {
  const source = expand(from)
  const target = expand(to)
  if (source === '' || target === '' || source === target) return { moved: false, same: true }
  const sourceWithSep = source + path.sep
  const targetWithSep = target + path.sep
  if (target.startsWith(sourceWithSep) || source.startsWith(targetWithSep)) {
    throw new Error('新存储位置不能嵌套在旧位置里')
  }
  if (!fs.existsSync(source)) return { moved: false, missing: true }
  if (fs.existsSync(target)) {
    const entries = fs.readdirSync(target)
    if (entries.length > 0) throw new Error('新存储位置里已经有数据，拒绝覆盖')
    fs.rmdirSync(target)
  }
  fs.mkdirSync(path.dirname(target), { recursive: true })
  try {
    fs.renameSync(source, target)
    return { moved: true, copied: false }
  } catch (error) {
    if (error && error.code !== 'EXDEV') throw error
    fs.cpSync(source, target, { recursive: true, preserveTimestamps: true })
    if (!fs.existsSync(target)) throw new Error('复制后目标目录不存在')
    fs.rmSync(source, { recursive: true, force: true })
    return { moved: true, copied: true }
  }
}

/** 记住当前数据根（管理页/CLI 用）。 */
export function setCurrentRoot(root, env = process.env) {
  return writeSettings({ currentRoot: expand(root) }, env)
}


/**
 * 内核参数缺省值（0.21.x 技能目录）：读取时用这个口径补默认，不写回磁盘。
 * - skillCatalog：总开关，false 完全退回 0.20.9 行为（命中只给全文、不发目录）；
 * - catalogMaxSkills：单会话目录条数上限（同时是注册表淘汰上限）；
 * - catalogDescriptionChars：目录里每条描述的截断长度；
 * - reuseReceipt：复用命中是否给短回执（false 每次全文，排障用）。
 */
export const ENGINE_CONFIG_DEFAULTS = Object.freeze({
  // 2026-12-22 用户定稿：记忆线总开关默认 off（封口态）；关时停自动记忆注入/GAM 管道/图召回/记忆提示段，技能线照常。
  memoryLine: false,
  skillCatalog: true,
  catalogMaxSkills: 5,
  catalogDescriptionChars: 300,
  reuseReceipt: true,
  // 主分类与路由（0.21.3 计划书 §0.1 D1/D3、§14 定案）：
  // - routing：'on' 仍按类型收窄候选池（P2 / 0.21.4 按影子判据决定是否改 'off'）；
  // - autoAssign：只有自动记录用它（手动记录不归族，主分类由模型给）；
  // - autoRouteMinScore：自动记录专用门槛，比召回路由的 0.17 松，见 cluster.js 注释。
  // 0.30.0：离线 A/B（tools/eval-policy.mjs，120 条同词金标）routing=off Recall@5 0.75 ≥ on 0.7333，切默认 off；on 留显式调试。
  routing: 'off',
  autoAssign: true,
  autoRouteMinScore: 0.08,
  // 回合收尾自动记录（0.51 B-06 按 R7 改默认开）：日常干活默认就沉淀，但必须带三闸——
  // ① 只有交付动作（≥1 次写/改/跑）才记；② 同会话 intent 相似 ≥ autoRecordDedupeSimilarity
  // 视为重复，只把旧行 hits+1（不新增）；③ 每会话最多 autoRecordSessionCap 条。
  // 关掉（false）即完全静默：不读会话、不读库、不写 audit。
  autoRecord: true,
  // B-06 闸②阈值、闸③上限：闸值走配置，设置页可直接改。
  autoRecordDedupeSimilarity: 0.9,
  autoRecordSessionCap: 30,
  // 0.51 B-08：同族连续 3 条成功 → 自动生成「待固化」技能候选（pendingCommit:true），
  // 只写 skills/<slug>/ 不动已有技能；确认/丢弃在控制台技能页。置 false 整体回滚。
  skillAutoDraft: true,
  // 0.51 B-12：回合 success 且有技能在上下文 → 记一次「推断使用」（confidence.inferredUses），
  // 只做统计、不改 uses（uses === helped + hurt 是硬不变量）。置 false 即整体回滚推断。
  skillUsageInference: true,
  // 标签进查询（0.25.0 计划书 P1）：复用既有 contextMatch，不新增排序代码。
  // - shadow：抽 queryTags 并记录（usage.shadow.tagRankApplied），不改召回；
  // - on：把自动抽出的标签并进 context，走 contextMatch 加分；
  // - off：完全不抽（退回 0.24.x 行为）。
  tagRank: 'shadow',
  // 0.46.0 A1（D2）：召回排序档位。auto = 0.45.0 行为（退化判据分发，非退化时混排）；
  // advantage/evidence/blend 为显式档位，供度量与排障强制生效；未知值由 resolveRetrievalMode 归一到 auto。
  retrievalMode: 'auto',
  // 0.46.0 A2/D3：unknown 结果不进 critic（filter）；legacy 保留 0.45.0 行为，供回退与对拍。
  criticUnknownMode: 'filter',
  // 0.49.0 被动召回（计划书 §5）：pre-step 自动带 1–2 条相关经验。
  // - off：完全不读库；shadow：照算、记账，但不改 messages；on：真正注入。
  // 0.50.0 B-01：默认由 shadow 改 on——出厂就生效，否则用户永远看不到经验被用上。
  // 想只看判据不注入的，显式存 shadow（设置页或插件行），readEngineConfig 会尊重已存值。
  passiveRecall: 'on',
  // M2 连续装配（计划书 v1.3）：'on' 用 SQLite 工作账本 + 续接卡作为唯一 pre-step 注入者；
  // 'off' 保留旧 passiveRecall。M2 尚未出门前默认关闭，只在隔离验证与显式配置中启用。
  // 'on' 不自动迁移旧文本库：必须先经受检 M1/M2 迁移，失败时明确关闭连续装配且不回退。
  continuityAssembly: 'off',
  // v1.4 memory channels are explicit experimental opt-ins under continuityAssembly:on. Missing/off means the channel is not constructed at all.
  v14SoftMemory: 'off',
  v14AlwaysPresent: 'off',
  v14TaskContinuity: 'off',
  passiveRecallMaxItems: 2,
  passiveRecallMaxChars: 600,
  passiveRecallMinScore: 0.2,
  passiveRecallCooldownTurns: 1,
  // 0.50.0 B-02：多查询变体（原句 + 上一条用户消息 + 短查询）。长消息单查询会被稀释，
  // 置 false 可整体回滚到 0.49.0 的单查询行为。
  passiveRecallQueryExpand: true,
  // 0.59.0 GAM 记忆卡（开箱即用）：pre-step 时从图里取 1–2 条主题/原子记忆摘要，
  // 与经验提醒同一条消息注入。只读图、只给摘要；关掉即完全不查图。
  passiveRecallMemory: 'on',
  passiveRecallMemoryLimit: 2,
  passiveRecallMemoryMaxChars: 400,
  // 图召回的词面相似度门槛：实测相关意图 0.45–0.70、无关 0.33，取 0.4 挡掉噪音。
  passiveRecallMemoryMinScore: 0.4,
  // P0–P5 GAM 分阶段开关（计划书 §10）。0.59.0 起默认开：出厂就采原文、封口巩固、图检索，
  // 否则「装完就能用」不成立；关掉任一键即回到对应旧行为（数据只增不改，可随时再开）。
  // - gamStore：写路径镜像事件/原文页/图；默认开（关掉只停新写入，已有图仍可读）。
  // - graphRetrieval：有图数据时 engram_recall 走三步检索；无图/失败自动回 legacy。
  // - legacyRanking：强制旧排序；true 时 graphRetrieval 不生效。
  // - gamRerank：'off' 同步；'on' 才用 cross-encoder 异步重排。
  // - consolidation：摄入/边界/巩固流水线；默认 on（0.59.0），每回合最多 consolidationJobsPerTurn 页。
  // - forgetting：遗忘策略；'off' 默认，soft/hard 见计划书 §10.1。
  gamStore: true,
  graphRetrieval: true,
  legacyRanking: false,
  // 0.56.0 技能 GAM 适配（计划书 2026-12-13 §8）：技能挂到主题节点上参与自动召回，
  // 但提示段零技能信息，每轮最多一张 ≤240 字的技能卡；正文只在 {skill,load:true} 时给。
  skillGraph: true,
  skillAutoCandidate: false,
  skillBodyMode: 'sections',
  skillCardAuto: true,
  skillCardChars: 240,
  skillCardMax: 1,
  skillCardThemeScore: 0.28,
  gamRerank: 'off',
  consolidation: 'on',
  // 每回合最多巩固几个封口页（1–4，默认 2）：开机补历史封口页时不用另跑脚本。
  consolidationJobsPerTurn: 2,
  forgetting: 'off',
  // M4 可逆的派生可见性治理（与旧死键 forgetting 分离）：shadow 只记录，不隐藏任何记忆；
  // gray 仅列出的 workspaceKey，on 才对普通记忆应用四判据。pinned 在所有模式下免疫。
  // 这是 opt-in 的新引擎，不改 GAM 原文；默认 shadow 作为安全初始发布态，可在设置中升档。
  m4ForgettingMode: 'shadow',
  m4ForgettingGrayScopes: [],
  // M3 可选本地稠密向量生产（非默认、非官方嵌入 API）：只有显式对象且 enabled!==false
  // 才加载，需由可信配置给出绝对 runtimeDir/modelDir（如 {runtimeDir, modelDir}）。
  // 缺失/校验失败/不可用只关闭 dense，不影响既有 lexical 召回；不自动探测第三方路径。
  m3LocalEmbedding: null,
  // P1 可信记忆治理（设计 docs/设计/P1-可信准入设计.md §1）：
  // - off：读侧与旧版一致，不输出治理注解/统计（写侧仍落 governance 内部字段）；
  // - shadow：写侧照常生成 governance，读侧仍返回旧内容/顺序/条数，只记治理分布；
  // - on：主动召回加标注不过滤，被动注入只接受 trusted/context/legacy，并附来源/范围/观察时间/可信标签。
  // 默认 shadow；切 on 须 P3 报告 + 用户确认；flag 可随时回滚，无数据迁移。
  trustGovernance: 'shadow',
  // P2 作用域隔离：off|shadow|on，默认 shadow（读侧行为保持现状，只记作用域分布）；
  // 与 trustGovernance 独立——trust 关掉不影响 on 的作用域硬过滤。
  scopeIsolation: 'shadow',
  // P2 冷启动（只影响被动注入）：off 不观察；shadow（默认）只在 usage 记 coldStart 判定、不改注入；
  // on 时新库前 coldStartTurns 轮强制只 shadow 记账不注入（仍可按 P3 数据关回 off）。
  coldStart: 'shadow',
  coldStartTurns: 10,
  coldStartMinConfidence: null,
})

/** 磁盘上真实保存的内核参数（不含默认值）。插件行配置的覆盖判断走这里，避免默认值压掉插件行。 */
export function readSavedEngineConfig(env = process.env) {
  const config = readSettings(env).config
  return config !== null && typeof config === 'object' ? config : {}
}

/** 内核可调参数（设置页只暴露这些；未知键不落盘）：已保存值 + 缺省值。 */
export function readEngineConfig(env = process.env) {
  return { ...ENGINE_CONFIG_DEFAULTS, ...readSavedEngineConfig(env) }
}

/** 显式命名的同义入口（读代码时一眼看出「带缺省值」）。 */
export function readEngineConfigWithDefaults(env = process.env) {
  return readEngineConfig(env)
}

export function writeEngineConfig(patch, env = process.env) {
  const current = readSavedEngineConfig(env)
  const next = { ...current }
  for (const [key, value] of Object.entries(patch && typeof patch === 'object' ? patch : {})) {
    if (value === null || value === undefined) delete next[key]
    else next[key] = value
  }
  writeSettings({ config: next }, env)
  return next
}

/** 界面层配置（数据源/目录覆盖）。 */
export function readUiConfig(env = process.env) {
  const ui = readSettings(env).ui
  return ui !== null && typeof ui === 'object' ? ui : {}
}

/* -------------------------------------------------------------------------- */
/* 运行环境（P1）：当前模型 / 工具版本 / 环境，用于 appliesTo 门控              */
/* -------------------------------------------------------------------------- */

/** 运行环境在设置里的三个键（都存 settings.config，空串=未声明）。 */
export const RUNTIME_ENV_KEYS = Object.freeze(['currentModel', 'currentTool', 'currentEnvironment'])

/** 读运行环境：插件 config 覆盖设置（与其它内核参数同一套优先级），只做字符串归一。 */
export function readRuntimeEnv(config = {}, env = process.env) {
  const saved = readEngineConfig(env)
  const pick = (key) => {
    const fromConfig = config !== null && config !== undefined && typeof config === 'object' ? config[key] : undefined
    const value = fromConfig === undefined || fromConfig === null ? saved[key] : fromConfig
    return String(value === undefined || value === null ? '' : value).trim()
  }
  const currentModel = pick('currentModel')
  const currentTool = pick('currentTool')
  const currentEnvironment = pick('currentEnvironment')
  return {
    currentModel,
    currentTool,
    currentEnvironment,
    // applicabilityOf 的形状：单值包成数组；全空 → 空对象（unscoped）。
    models: currentModel === '' ? [] : [currentModel],
    tools: currentTool === '' ? [] : [currentTool],
    environment: currentEnvironment,
  }
}

/** 把 engram_recall 的 currentEnv 覆盖合并到设置里的默认环境（字段级，未给的不覆盖）。 */
export function mergeRuntimeEnv(base = {}, override = null) {
  if (override === null || override === undefined || typeof override !== 'object') return base
  const listOf = (value) => {
    if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter((item) => item !== '')
    const text = String(value === undefined || value === null ? '' : value).trim()
    return text === '' ? [] : [text]
  }
  const models = override.models !== undefined
    ? listOf(override.models)
    : (override.model !== undefined ? listOf(override.model) : (Array.isArray(base.models) ? base.models : []))
  const tools = override.tools !== undefined
    ? listOf(override.tools)
    : (override.tool !== undefined ? listOf(override.tool) : (Array.isArray(base.tools) ? base.tools : []))
  const environment = override.environment !== undefined
    ? String(override.environment || '').trim()
    : String(base.environment || '').trim()
  return {
    models,
    tools,
    environment,
    currentModel: models[0] || '',
    currentTool: tools[0] || '',
    currentEnvironment: environment,
  }
}


export function writeUiConfig(patch, env = process.env) {
  const current = readUiConfig(env)
  const next = { ...current }
  for (const [key, value] of Object.entries(patch && typeof patch === 'object' ? patch : {})) {
    if (value === null || value === undefined || value === '') delete next[key]
    else next[key] = value
  }
  writeSettings({ ui: next }, env)
  return next
}

/**
 * Git 备份配置（像记忆插件那样把库推到远端仓库）。
 * 存在同一个 settings.json 的 `git` 键下；token 也在这里（本机文件，README 有安全提示）。
 */
export const GIT_DEFAULTS = { branch: 'main', autoBackupMinutes: 0, pushStrategy: 'ask' }

export function readGitConfig(env = process.env) {
  const raw = readSettings(env).git
  const git = raw !== null && typeof raw === 'object' ? raw : {}
  return { ...GIT_DEFAULTS, ...git }
}

export function writeGitConfig(patch, env = process.env) {
  const current = readGitConfig(env)
  const next = { ...current }
  for (const [key, value] of Object.entries(patch && typeof patch === 'object' ? patch : {})) {
    if (value === null || value === undefined || value === '') delete next[key]
    else next[key] = value
  }
  writeSettings({ git: next }, env)
  return next
}
