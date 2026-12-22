/**
 * 工具面：engram_record / engram_recall / engram_feedback / engram_type。
 *
 * 同一份数据、同一套语义；写入只走 engram_record（Provider 的通用 remember 被禁用）。
 * SDK 由 index.js 注入，测试用桩。
 */
import fs from 'node:fs'
import path from 'node:path'
import { cjkBigrams, jaccard, stateSignature, stateSimilarity, tokenize } from './kernel.js'
import {
  FEEDBACK_ETA,
  REVIEW_ACTIONS,
  REVIEW_NOTE_LIMIT,
  REVIEW_REASONS,
  SYSTEM_TYPE,
  applyFeedback,
  assignType,
  buildInduction,
  createType,
  deleteType,
  dueReviewRows,
  findType,
  listTypes,
  logUsage,
  mergeTypes,
  nextReviewAfter,
  normalizeContext,
  rankExperiences,
  reviewExperience,
  tagCatalog,
  readColdStore,
  readManifest,
  recordInjectionFeedback,
  readStore,
  resolveTypeForRecord,
  visibleExperiences,
  renameType,
  scoreOf,
  taskKeyOf,
  withStoreLock,
  upsertExperience,
  writeStore,
} from './store.js'
import {
  lifecycleMetaOf,
  normalizeVolatility,
} from './retrieval.js'
import { readFamilyByName, readRecordsByIds, readShardRecordsOfTypes, recordShardWrite, taskIndexOf, writeTypeShards } from './shard-store.js'
import { findActiveSession, findRecordBinding, userMessageForRecord } from './session.js'
import { measure, slimRecall, slimReceipt } from './token-budget.js'
import { rankByTags } from './tag-rank.js'
import { extractQueryTags, ensureTagOverrides } from './tag-registry.js'
import { AUTO_ROUTE_MIN_SCORE, ensureClusters, routeCluster } from './cluster.js'
import { resolveEngramDataDir, readRuntimeEnv, mergeRuntimeEnv } from './settings.js'
import { discloseSkillFromSource, findSkillCard } from './skill-disclosure.js'
import { getGamStore, syncExperienceGovernance } from './event/record-bridge.js'
import { graphRecallSync, graphRecallWithModels } from './retrieval-graph/graph-recall.js'
import { governanceViewOf, normalizeGovernanceMode, scopeEligibilityOf, workspaceKeyOf } from './memory-governance.js'
import { createLocalModels } from './models/index.js'
import { applySkillObstacle, applySkillOutcome, attachSkillFiles, buildAutoSkillDraft, buildReuseReceipt, catalogConfigOf, clipSkillBody, confidenceReason, createSkill, deriveSkillDraft, familyKeyOf, lintSkillBody, listSkills, listSkillsCached, matchSkill, readSkillBySlug, renderSkillSections, resolveSkillId, sessionHashOf, skillCatalogUsageOf, skillGiveDecision, skillGroupsOf, skillRuntimeOf, updateSkillMeta } from './skills.js'
// 标签词表（0.20.0 P0）：写入侧的面校验与命名规则都在 registry，工具层只负责「什么时候用哪条规则」。
import { TAG_FACETS, TAG_VISIBLE_FACETS, TAG_FACET_HINTS, TAG_FACET_LABELS, TAG_MAX_COUNT, TAG_REQUIRED_FACETS, facetOf, groupByFacet, inferTagFacet, saveTagOverride, updateTagFacet, validateNewTagName, validateTagSet, validateDirectionForFamily, directionFamilyOf, remapDirectionFamily, wordlistUnreadable } from './tag-registry.js'
import { familyOf, hasFamilyLayout, markFamilyTypeCreated } from './shard-store.js'
import { manageFamilies, readCreatedFamilies, searchFamiliesByBuckets, syncCreatedFamilies, validateFamilyName } from './family-tools.js'
import { FAMILY_INVISIBLE_RE, GENERIC_FAMILY_NAMES, normalizeFamilyName, specificFamilyOf } from './family-name.js'
import {
  canonicalFamilyName,
  dropFamilyEntry,
  ensureFamilyEntry,
  familyIdByName,
  familyIdSetOf,
  mergeFamilyEntries,
  readFamilyRegistry,
  renameFamilyEntry,
  resolveFamilyRef,
  writeFamilyRegistry,
} from './family-registry.js'
import {
  addBranch,
  appendChain,
  appendToObject,
  buildSteps,
  chainReferences,
  createObject,
  findObject,
  objectView,
  promotionHints,
  readObjects,
  writeObjects,
} from './objects.js'
import { autoTypeFromTags, reconcileFamilyTypeDirs, flattenQueryTags, renderJson, clipText, pruneRowForeignDirections, familyIsKnown, checkedIsoDate, hostSessionOf, hostSessionObjectOf, visibleSeqsOf, groupRowsByType, typesFromManifest, isTypeIdList, fastIndexTrusted } from './tool-helpers.js'
import { CONSOLIDATE_TOOL, FAMILY_TOOL, FEEDBACK_TOOL, NOMINATE_TOOL, OBJECT_TOOL, RECALL_TOOL, RECORD_TOOL, REVIEW_TOOL, SKILL_ATTACH_TOOL, TYPE_TOOL } from './tool-schemas.js'

const OUTPUT_SCHEMA = { type: 'object', additionalProperties: true }
// 试用技能的门槛：略高于正式匹配下限，避免把不相关技能当试用塞给模型
const TRIAL_MIN_SIMILARITY = 0.18

/**
 * 0.51 B-08：engram_record 之后的自动沉淀触发（同族连续 3 条成功且没有对应技能时，建待固化候选）。
 *
 * 只看「最近 3 条」：同族行按 ts 稳定降序排（同毫秒时后写的行在前），要求第一条就是刚落库的这条，
 * 且这 3 条 G>0。已有技能的 derivedFrom 与这 3 条有交集、或同名 slug 已存在时跳过——
 * 这里绝不改写已有技能，只新建 pendingCommit:true 的候选。
 *
 * @param {string} dataDir - `.exp` 目录
 * @param {object} experience - 刚落库的经验行
 * @returns {object|null} `{action:'created', slug, pendingCommit:true, derivedFrom}`；不满足或跳过时 null
 */
function maybeDraftAutoSkill(dataDir, experience, onSkip = () => {}) {
  // B-08 审计：每个放弃分支都要带原因留痕，否则「为什么没生成候选」无从排查。
  const skip = (reason) => {
    try {
      onSkip(reason)
    } catch {
      // 记账失败不影响主流程。
    }
    return null
  }
  const family = familyKeyOf(experience)
  if (family === '' || family === '未分族') return null
  const store = readStore(dataDir)
  const rows = store.experiences.filter((row) => familyKeyOf(row) === family)
  // 样本不足是常态，不留痕；够 3 条之后的每个放弃分支才值得解释。
  if (rows.length < 3) return null
  // store 行序不是写入序（分桶文件重写会换序），ts 又是 ISO 字符串，必须真解析后再排；
  // 只按 ts 排会让同一毫秒内连写的几条顺序不定，所以用 findIndex 判「刚写的这条在不在前三」，
  // 不要求它恰好排第一。
  const tsValue = (row) => {
    const raw = row && row.ts
    const text = String(raw === undefined || raw === null ? '' : raw).trim()
    if (text === '') return 0
    const asNumber = Number(text)
    if (Number.isFinite(asNumber)) return asNumber
    const parsed = Date.parse(text)
    return Number.isFinite(parsed) ? parsed : 0
  }
  const ordered = rows.slice().sort((left, right) => tsValue(right) - tsValue(left))
  const position = ordered.findIndex((row) => String(row.id) === String(experience.id))
  if (position < 0 || position > 2) return skip('not-in-recent-three')
  const recent = ordered.slice(0, 3)
  if (!recent.every((row) => (Number(row.G) || 0) > 0)) return skip('has-negative')
  const draft = buildAutoSkillDraft(recent)
  if (draft === null) return skip('draft-rejected')
  const derived = new Set(draft.derivedFrom)
  for (const skill of listSkills(dataDir)) {
    if (skill.id === draft.id) return skip('already-derived')
    const known = skill.meta && Array.isArray(skill.meta.derivedFrom) ? skill.meta.derivedFrom : []
    if (known.some((id) => derived.has(String(id)))) return skip('already-derived')
  }
  const created = createSkill(dataDir, draft)
  return { action: 'created', slug: created.slug, pendingCommit: true, derivedFrom: draft.derivedFrom }
}

/**
 * @param {Function} defineTool - `@deepseek-ai/dsh-tools` 的 defineTool
 * @param {{dataDir?: string, mergeThreshold?: number, replaceThreshold?: number}} config
 */
function gamSyncErrorOf(error) {
  const code = error && typeof error.code === 'string' && error.code !== '' ? error.code : 'GAM_SYNC_FAILED'
  return { ok: false, error: { code, message: clipText(String((error && error.message) || error), 300) } }
}

/** P1：反馈/复核写库成功后同步图节点治理投影；失败不回滚主写，只回报 gamSync:{ok:false,error}。 */
function syncGovernanceForGam(dataDir, experience, cause) {
  try {
    const out = syncExperienceGovernance(dataDir, { experience, cause, actor: 'user' })
    if (out !== null && typeof out === 'object') return { ok: out.ok !== false, ...out }
    return { ok: true }
  } catch (error) {
    return gamSyncErrorOf(error)
  }
}

/** P1：给召回回执里已瘦身/未瘦身的 candidates/memories 补回治理视图（仅 on 调用）。 */
function attachRecallGovernance(payload, annotated) {
  if (payload === null || typeof payload !== 'object' || annotated === null || typeof annotated !== 'object') return payload
  const candidateViews = new Map()
  for (const candidate of Array.isArray(annotated.candidates) ? annotated.candidates : []) {
    if (candidate === null || typeof candidate !== 'object') continue
    const view = candidate.governance
    const first = Array.isArray(candidate.evidence) ? candidate.evidence[0] : null
    const id = first !== null && typeof first === 'object' && first.id !== undefined ? String(first.id) : ''
    if (view !== undefined && id !== '') candidateViews.set(id, view)
  }
  for (const candidate of Array.isArray(payload.candidates) ? payload.candidates : []) {
    if (candidate === null || typeof candidate !== 'object') continue
    const first = Array.isArray(candidate.evidence) && candidate.evidence[0] !== null && typeof candidate.evidence[0] === 'object'
      ? candidate.evidence[0]
      : null
    const id = first !== null && first.id !== undefined ? String(first.id) : ''
    const view = candidate.governance !== undefined ? candidate.governance : candidateViews.get(id)
    if (view === undefined) continue
    candidate.governance = view
    if (first !== null) first.governance = view
  }
  const memoryViews = new Map()
  for (const memory of Array.isArray(annotated.memories) ? annotated.memories : []) {
    if (memory !== null && typeof memory === 'object' && memory.governance !== undefined && memory.nodeId !== undefined) {
      memoryViews.set(String(memory.nodeId), memory.governance)
    }
  }
  for (const memory of Array.isArray(payload.memories) ? payload.memories : []) {
    if (memory === null || typeof memory !== 'object') continue
    const view = memory.governance !== undefined ? memory.governance : memoryViews.get(String(memory.nodeId || ''))
    if (view !== undefined) memory.governance = view
  }
  return payload
}

export function buildTools(defineTool, config = {}) {
  // 0.11.0：工具面统一走 settings 的 resolveEngramDataDir（dataDir → currentRoot → 默认）。
  const dataDirOf = () => resolveEngramDataDir(config)
  // 用法日志（零 token）：只回答「召回到底有没有被用起来」；config.usageLog=false 可关。
  const usageOptions = { enabled: config.usageLog !== false, maxBytes: config.usageLogMaxBytes }
  // P4：只有显式开 gamRerank 才加载本地双模型；失败返回 null，图检索自动退回词面/β。
  let localModelsPromise = null
  const modelsOf = () => {
    if (config.models !== undefined) return config.models
    if (localModelsPromise === null) {
      localModelsPromise = createLocalModels({
        modelDir: config.modelsDir,
        numThreads: config.modelThreads,
        loadRuntime: config.modelLoadRuntime,
      }).catch(() => null)
    }
    return localModelsPromise
  }

  const record = defineTool({
    ...RECORD_TOOL,
    output: { schema: OUTPUT_SCHEMA, render: renderJson },
    execute(args = {}, exec) {
      const dataDir = dataDirOf()
      return withStoreLock(dataDir, () => {
      // P3.5（task-9）：记录路径走 partial 读 + 定向写。manifest 是入口；老库（无 manifest）仍走全量。
      const manifest = readManifest(dataDir)
      // 0.38 健壮性：写路径进方向校验前先按 dataDir 加载词表，冷启动（未召回）也能认到磁盘上已登记的方向。
      try { ensureTagOverrides(dataDir) } catch { /* 坏词表按内建词走 */ }
      const host = hostSessionOf(exec)
      const hostCwd = host.cwd !== '' ? host.cwd : (config.cwd || process.cwd())
      // 标签写入规则（0.20.0 P0）：别名归一 + 命名校验 + 面覆盖。
      // 违规的标签**不落盘**（新记录不能保存项目实例名，计划书 §13-P0 验收），但也不整条拒收：
      // 记录本身是主要产物，标签问题以 tagWarning 回执给模型补（计划书 §3.4「不静默通过」）。
      //
      // context 与 labels 必须**各自**校验、各自回填：store 的重复分支里
      // `context` 是「替换」而 `labels` 是「追加」，把两者合并成一个字段会改掉重记语义。
      //
      // 校验提前到路由之前（0.24.x）：自动记录的簇路由没命中时，要用标签的对象面兜底选类型。
      const ctxGiven = args.context !== undefined
      const lblGiven = args.labels !== undefined
      const reviewAfterInput = checkedIsoDate(args.reviewAfter, 'reviewAfter')
      const contextProvidedNonEmpty = Array.isArray(args.context)
        ? args.context.length > 0
        : (typeof args.context === 'string' && args.context.trim() !== '')
      const ctxCheck = validateTagSet(args.context)
      const lblCheck = validateTagSet(args.labels)
      const allTags = [...ctxCheck.tags, ...lblCheck.tags]
        .filter((name, index, list) => list.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === index)
      const rejectedTags = [...ctxCheck.rejected, ...lblCheck.rejected]
      // 0.34 记录门槛（平衡：严谨四条 + 复用）：通用单步成功、纯任务过程不记。
      // 放行：负面结果、多步（≥3 步或 ≥2 个命令分隔）、用户口径、force；拒记返回
      // { skipped, reason, suggestion }，不静默丢（计划书 §1）。
      const gateText = String(args.action || '')
      // 0.38：outcome 非字符串（new String / 数组 / 带 toString 的对象）先按 typeof 拒，不靠 String() 强转后枚举兜底。
      if (args.outcome !== undefined && args.outcome !== null && typeof args.outcome !== 'string') {
        throw new Error('outcome 只能是字符串（accepted/success/partial/unknown/failed/corrected/aborted）')
      }
      const gateOutcome = String(args.outcome || '').toLowerCase()
      const gateNegative = ['failed', 'corrected', 'partial', 'aborted'].includes(gateOutcome) || /(失败|报错|错误|被拒|不通过|不可用|error|failed|exception|超时|中断)/iu.test(String(args.note || ''))
      const gateSteps = gateText.split(/\s*(?:→|->|=>|；|;|\n|然后|接着)\s*/u).filter((part) => part.trim() !== '')
      const gateSeparatorCount = (gateText.match(/→|->|=>|；|;|\n|然后|接着/gu) || []).length
      const gateMulti = gateSteps.length >= 3 || gateSeparatorCount >= 2
      const gateUser = /(用户|口径|以后都|约定|偏好|不要|必须)/u.test(String(args.intent || '') + String(args.note || ''))
      // 通用单步：整条动作都是「查/看/装/切目录」这类命令（允许「跑/执行/运行/调用」前缀），
      // 且不是多步。多步命令链（git add; commit; push）按 §1.3 放行，别把真实交付当通用单步拒掉。
      const gateGenericStep = /^(?:跑|执行|运行|调用|打开)?\s*(?:git\s+(?:status|add|diff|log|show|pull|fetch|rev-parse|branch|remote)|npm\s+(?:install|i|test)|pnpm\s+(?:install|test|add)|yarn\s+install|pwd|ls|dir|cd|cat|get-content|get-childitem|open|echo|test-path|where|which|set-location)\b/iu
      const gateGeneric = !gateMulti && gateSteps.length > 0 && gateSteps.every((step) => gateGenericStep.test(step))
      const rawFamily = typeof args.family === 'string' ? args.family.trim() : ''
      const normalizedFamily = rawFamily === '' ? '' : normalizeFamilyName(rawFamily)
      const familyGeneric = normalizedFamily !== '' && GENERIC_FAMILY_NAMES.includes(normalizedFamily)
      // 空动作没有可记录内容（store 也会拒），force 也不放行；其余门槛 force 可覆盖。
      if (gateText.trim() === '') {
        return {
          skipped: true,
          reason: '没有可执行动作信息',
          suggestion: '补一句具体的「动词+名词」动作再记；动作写不出就说明这条还不值得记',
        }
      }
      if (args.force !== true && !gateNegative && !gateUser && (gateGeneric || familyGeneric)) {
        return {
          skipped: true,
          reason: familyGeneric
            ? '族名太泛，不能单独成为动作族'
            : '通用单步操作，模型本来就会，重学成本低',
          suggestion: familyGeneric ? '改用具体动作，例如 git 推送 / 跑 npm 测试 / 改 React 页面' : '这是任务流水：这件任务怎么做的用 engram_object 记；可复用做法请写清技法，确需记录可传 force:true',
        }
      }

      // 0.38：显式族名类型错误（数字/数组/对象）必须明确拒，不能静默当「没给」再按推导族落库。
      if (args.family !== undefined && args.family !== null && typeof args.family !== 'string') {
        return { skipped: true, reason: '族名必须是字符串', suggestion: 'family 传可复用动作的族名字符串；不需要族就别传 family' }
      }
      // 0.38：显式给了族名（哪怕全是空白/纯不可见）就不能静默当「没给」。
      const familyProvided = typeof args.family === 'string' && args.family !== ''
      // 用**原始**串校验（含不可见字符/BOM），不能先归一再校验——否则 BOM 会被 NFKC 吃掉、纯空白/纯 BOM 文案也会分叉。
      if (familyProvided) {
        try { validateFamilyName(args.family) } catch (error) {
          return { skipped: true, reason: `族名不合法：${error.message}`, suggestion: '族名要是具体动作（如 写脚本/改代码/跑测试）；具体任务用 engram_object 记，不需要族就别传 family' }
        }
      }
      // 0.38 P4：族名（显式/推导）必须过族名校验；force 只覆盖记录门槛，不覆盖族名合法性。
      // 推导族名：显式 > 首个「非泛词」动作面标签 > specificFamilyOf(action)。泛词动作标签不当族。
      const directionTags = allTags.filter((name) => facetOf(name) === 'direction')
      let effectiveFamily = normalizedFamily
      if (effectiveFamily === '') {
        const actionTag = allTags.find((name) => facetOf(name) === 'action' && !GENERIC_FAMILY_NAMES.includes(normalizeFamilyName(name))) || ''
        effectiveFamily = actionTag
      }
      if (effectiveFamily === '') effectiveFamily = specificFamilyOf(gateText)
      if (effectiveFamily !== '') {
        try { validateFamilyName(effectiveFamily) } catch (error) {
          return { skipped: true, reason: `族名不合法：${error.message}`, suggestion: '族名要是具体动作（如 写脚本/改代码/跑测试）；具体任务用 engram_object 记' }
        }
      }
      // 0.38：引用方向时校验「归属族匹配」（未登记的词按普通标签处理，不算方向）。
      if (effectiveFamily !== '' && directionTags.length > 0) {
        for (const name of directionTags) {
          const dirFamily = directionFamilyOf(name)
          if (dirFamily !== null && normalizeFamilyName(dirFamily) !== normalizeFamilyName(effectiveFamily)) {
            return { skipped: true, reason: `方向「${name}」属于族「${dirFamily}」，与这条记录的族「${effectiveFamily}」不符`, suggestion: '方向只能用该族已登记的方向标签；先 engram_type label 用正确族登记' }
          }
        }
      }
      // 0.38：改名/合并后的旧族名并入当前族名（不复活成幽灵旧族）；方向错配已在上面按旧名拒掉。
      if (effectiveFamily !== '') {
        effectiveFamily = canonicalFamilyName(readFamilyRegistry(dataDir), effectiveFamily)
      }
      // 0.38 P1：对象流水拦截（拍板②）——裸单文件编辑 / 裸工具名命令，不是可复用做法。
      // 负面/多步/用户口径/force 仍放行（与门槛一致）；清晰技法描述（哪怕短）不受影响。
      // origin=auto 暂放行：自动记录默认关、P5 会改造成「多步→对象」，届时再收紧。
      const gateBareFileEdit = /^(?:改|修改|编辑|更新|重构)\s+\S+\.[A-Za-z0-9]+$/u.test(gateText.trim())
      const gateBareIdentifier = /^[A-Za-z][A-Za-z0-9_.\-]*$/u.test(gateText.trim())
      const gateIsAuto = String(args.origin || '').toLowerCase() === 'auto'
      if (args.force !== true && !gateIsAuto && !gateNegative && !gateUser && !gateMulti && (gateBareFileEdit || gateBareIdentifier)) {
        return {
          skipped: true,
          reason: gateBareFileEdit ? '单文件编辑无技法，是任务流水不是可复用动作模式' : '裸工具名/命令，不是可复用做法',
          suggestion: '这件任务怎么做的用 engram_object 记；可复用做法请写出技法（如「改 X 逻辑以解决 Y」），别只丢文件名/命令',
        }
      }

      // 0.26.0：写入即登记（计划书 §11.6）。以前 engram_record 只查形态不登记，历史库 213 个标签里 170 个未登记，
      // 查询侧 extractQueryTags 抽不到，标签等于白写。未知词按粗判给一个面并登记，失败不阻断记录。
      for (const name of allTags) {
        if (facetOf(name) !== null) continue
        try {
          saveTagOverride(dataDir, { name, facet: inferTagFacet(name), description: '写入时自动登记（0.26.0）' })
        } catch {
          // 已登记/内建/词表写失败：记录照常落库，不因词表失败阻断。
        }
      }
      // 主分类由模型负责（0.21.3 计划书 §0.1 D1）：手动调用**不再自动归族**——没给就落「未分类」，
      // 回执里给 typeWarning 提示模型补；分不出来保持原样也允许（D2：不阻断保存）。
      // 只有自动记录（`args.origin==='auto'`，由 auto-record.js 传入）才用词面路由兜底，
      // 且用独立门槛 autoRouteMinScore（默认 0.08，比召回路由的 0.17 松），见 §0.1 D3。
      // 路由只用 manifest 的 clusters 缓存（与全量重算的一致性有测试守着）。
      const isAutoRecord = String(args.origin || '').toLowerCase() === 'auto'
      // 门槛只认 (0, 1]（0.21.3 R1 健壮性缺陷 4）：`Number('')`=0 / 负数 / null / NaN 都会让门槛失效，
      // 自动记录于是把 score=0 的无关意图也归族。非法值一律回落 AUTO_ROUTE_MIN_SCORE。
      const rawAutoRouteMinScore = Number(config.autoRouteMinScore)
      const autoRouteMinScore = Number.isFinite(rawAutoRouteMinScore) && rawAutoRouteMinScore > 0 && rawAutoRouteMinScore <= 1
        ? rawAutoRouteMinScore
        : AUTO_ROUTE_MIN_SCORE
      const autoAssign = isAutoRecord && config.autoAssign !== false && config.routing !== 'off'
      let typeName = args.typeName !== undefined ? args.typeName : args.type
      const typeNameGiven = !(typeName === undefined || typeName === null || String(typeName).trim() === '')
      let routedCluster = null
      let typeFromTags = false
      if (!typeNameGiven && autoAssign && manifest !== null) {
        const route = routeCluster({ types: manifest.types, clusters: manifest.clusters }, String(args.intent || ''), { minScore: autoRouteMinScore })
        if (!route.fallback) {
          typeName = route.name
          routedCluster = { clusterId: route.clusterId, name: route.name, score: route.score }
        } else {
          // 簇路由也没接住时，用写入口自带的标签兜底（0.24.x）：自动记录没有模型补分类，
          // 对象面已经认出「这是 DSH插件 / 课件 / 代码」的就别再挂「未分类」。
          const byTag = autoTypeFromTags(ctxCheck.tags, manifest.types)
          if (byTag !== '') {
            typeName = byTag
            typeFromTags = true
          }
        }
      }
      // 绑定会话 turn：读最近会话里的 tool/call，把本条记录挂到它所在的回合（只读，失败就跳过）。
      let binding = null
      if (config.autoBind !== false) {
        try {
          binding = findRecordBinding({ intent: args.intent, action: args.action }, { sessionsRoot: config.sessionsRoot, cwd: hostCwd, dataDir })
          // 宿主给出确切会话时，绑定必须属于同一会话；否则宁可不用（别把别的窗口的 turn 挂上来）。
          if (binding !== null && host.sessionId !== '' && binding.sessionId !== host.sessionId) binding = null
        } catch {
          binding = null
        }
      }
      // 认不出唯一 turn 时至少要有会话归属（recent 隔离要靠它）：
      // 宿主给了确切 agent/session id 就直接用；否则退回「本工作区最近写入的会话」。
      // 一个会话都读不到 → undefined，后续 recent 严格路径不显示跨会话内容。
      let activeSession = null
      if (config.autoBind !== false) {
        try {
          activeSession = host.sessionId !== ''
            ? { sessionId: host.sessionId, file: '', cwd: host.cwd }
            : findActiveSession({ sessionsRoot: config.sessionsRoot, cwd: hostCwd, tool: 'engram_record', intent: args.intent, dataDir })
        } catch {
          activeSession = null
        }
      }
      const sessionId = binding !== null ? binding.sessionId : (activeSession === null ? undefined : activeSession.sessionId)
      // 写入口的入参/选项：fast / slow 两条路径共用（保证语义只在一处定义）。
      const upsertInput = {
        intent: args.intent,
        action: args.action,
        outcome: args.outcome,
        // 0.51 B-07：自动判的 outcome 带来源标记；obstacles 是失败工具名（固化时写「坑」）。
        outcomeSource: args.outcomeSource,
        obstacles: args.obstacles,
        // 用上面算好的 sessionId：binding 为 null 时退回「最近写入会话」，
        // 否则 tool/call 尚未落盘（宿主约 5s 才刷盘）会让本行 sessionId=undefined。
        sessionId,
        turn: binding === null ? undefined : binding.turn,
        cwd: (typeof args.cwd === 'string' && args.cwd.trim() !== '') ? args.cwd.trim() : (binding === null ? (host.cwd !== '' ? host.cwd : undefined) : binding.cwd),
        // 来源（0.21.1 P0）：auto-record 钩子给的 origin='auto'；模型/控制台手动记录不带，落 manual。
        origin: args.origin,
        artifacts: args.artifacts,
        dimensions: args.dimensions,
        type: typeName,
        // 这个类型是引擎按簇路由 / 标签兜底给的（不是模型补的）：store 不能用它触发跨类型就地改写。
        typeFromRoute: routedCluster !== null || typeFromTags,
        typeDescription: args.typeDescription,
        note: args.note,
        volatility: args.volatility,
        appliesTo: args.appliesTo,
        reviewAfter: reviewAfterInput,
        reviewNote: args.reviewNote,
        taskId: args.taskId,
        kind: args.kind,
        stepIndex: args.stepIndex,
        stepTotal: args.stepTotal,
        failedStep: args.failedStep,
        stepRewards: args.stepRewards,
        expectedOutcome: args.expectedOutcome,
        expectedG: args.expectedG,
        // 显式给空数组=清空；给了非空但全部被拒=保留旧标签，避免“只写了一个实例名”把旧标签静默清空。
        context: ctxGiven
          ? (ctxCheck.tags.length === 0 && contextProvidedNonEmpty ? undefined : ctxCheck.tags)
          : undefined,
        labels: lblGiven ? lblCheck.tags : undefined,
        // 0.27.0 族键：显式 family 优先，否则取第一个动作标签；没有动作标签 → 不写（落未分族）。
        // 只传显式 family；自动推导放在 store 建行时做（R4 缺陷：就在更新时不能拿推导值覆盖用户显式族）。
        // 0.38：显式族名用已规范化+旧名归一的 effectiveFamily，别再用原始 args.family（否则旧名会复活成幽灵族）。
        family: (typeof args.family === 'string' && args.family.trim() !== '') ? (effectiveFamily || normalizeFamilyName(args.family) || args.family.trim()) : undefined,
        skillId: args.skillId,
      }
      const upsertOptions = {
        mergeThreshold: config.mergeThreshold,
        replaceThreshold: config.replaceThreshold,
        maxTypes: config.maxTypes,
        newTypesPerDay: config.newTypesPerDay,
        typeSimilarity: config.typeSimilarity,
        feedbackDecayDays: config.feedbackDecayDays,
      }
      // 0.38：store 推导出的族名若是改名/合并前的旧名，并入当前族（显式族名已在 upsertInput.family 归一）。
      const canonicalizeRowFamily = (row) => {
        if (row === null || typeof row !== 'object' || typeof row.family !== 'string' || row.family === '') return
        const canonicalFamily = canonicalFamilyName(readFamilyRegistry(dataDir), row.family)
        if (canonicalFamily !== row.family) row.family = canonicalFamily
      }
      // 0.38：族即动作——已登记 action 面的标签、以及与行族同名的标签，都不再落进 context
      //（族已承担动作/同名语义，标签只留方向/主题/质量）。
      const stripRowActionTags = (row) => {
        if (row === null || typeof row !== 'object' || !Array.isArray(row.context)) return
        const family = normalizeFamilyName(row.family)
        const kept = row.context.filter((name) => facetOf(name) !== 'action' && (family === '' || normalizeFamilyName(name) !== family))
        if (kept.length !== row.context.length) row.context = kept
      }
      let result = null
      let directionDropped = []
      let activeCount = 0

      // 快路径（task-9）：有 manifest 时只读目标类型的行，
      // upsert 后走 recordShardWrite（定向写 + 压缩触发）。partial store 绝不交给 writeStore。
      //
      // 同做法键索引（0.21.3 R1 缺陷 1/3）是部分读的前提：没有它就不知道「别的类型下还有没有
      // 同 intent+action 的旧条」。老 manifest 缺这份索引时宁可退回慢路径一次（写盘时补齐），
      // 也不能在看不到旧条的情况下新开一条——那等于把「补 typeName 就地纠正」变成永远的新增。
      const taskIndex = taskIndexOf(manifest)
      // 同做法键（显式给类型时才需要）：用来在 taskIndex 里定位**别的类型**下的同键旧条。
      const fastTaskKey = typeNameGiven ? taskKeyOf(args.intent, args.action) : ''
      // 0.21.3 R5 缺陷 D2（R4 修复的副作用）：控制字符-only 的 intent 算出空键、不进 taskIndex（R4 有意为之），
      // 快路径因此定位不到跨类型旧条；partial store 看不到别的类型的分片，upsert 只会新开一条——
      // 与慢路径的「就地改类型」分裂。空键时无从定位，退回慢路径。
      const fastKeyUsable = !(typeNameGiven && fastTaskKey === '')
      // 索引值可信度（R6 缺陷 D1）：值被写坏（空数组/null/空串）时解析不出候选类型、定位不到
      // 别的类型下的旧条，退回慢路径就地纠正，不能新开一条。缺失键仍可信。
      const fastIndexUsable = !typeNameGiven || fastIndexTrusted(manifest, fastTaskKey)
      // 分片重复 id（R6 缺陷 D2）：重建 manifest 时看到过同一条的多份副本（duplicates>0）。
      // 副本可能躺在**任何**类型的分片里，partial 读看不全，快路径写回只能在 touched 类型内收敛，
      // 别的分片里那份会留着。这时退回全量读—改—写（writeStore 重写所有类型，副本一次清干净）。
      const fastDuplicateFree = !(manifest !== null && Number(manifest.duplicates) > 0)
      // 快路径自己 resolve 一次类型（可能要新建），upsert 里二次 resolve 时类型已存在 → created=false。
      // 所以「本次是否新建类型」要在快路径这一层记下来，否则快/慢两条入口的回执不一致（R3 缺陷 2）。
      let fastTypeCreated = false
      if (manifest !== null && taskIndex !== null && fastKeyUsable && fastIndexUsable && fastDuplicateFree) {
        const typeStore = {
          version: manifest.version,
          types: (Array.isArray(manifest.types) ? manifest.types : []).map((type) => ({ ...type })),
          experiences: [],
          clusters: manifest.clusters,
        }
        // 自动记录归族：路由簇名就是目标类型，快路径要按它 resolve（否则会解析成「未分类」而被
        // needsCrossTypeInheritance 退回慢路径，R1 的分片快路径等于没被自动记录用上，R3 缺陷 3）。
        const resolved = resolveTypeForRecord(
          typeStore,
          typeNameGiven ? String(typeName) : (routedCluster === null ? '' : String(typeName)),
          {
            typeDescription: args.typeDescription,
            maxTypes: config.maxTypes,
            newTypesPerDay: config.newTypesPerDay,
            similarity: config.typeSimilarity,
          },
        )
        // 没给显式类型、又落到「未分类」时，upsert 会跨类型继承归属——partial store 看不到别的类型，走慢路径。
        // 路由给的类型不需要继承（它自带归属），所以只有「模型没给 + 没路由」才退慢路径。
        const needsCrossTypeInheritance = !typeNameGiven && routedCluster === null
          && resolved.type !== undefined && resolved.type !== null
          && resolved.type.id === SYSTEM_TYPE.id
        if (resolved.type !== undefined && resolved.type !== null && !needsCrossTypeInheritance) {
          fastTypeCreated = resolved.created === true
          const targetTypeId = String(resolved.type.id)
          if (!typeNameGiven && routedCluster === null) {
            typeName = resolved.type.name
            upsertInput.type = typeName
          }
          const loadedTypeIds = new Set([targetTypeId])
          // 类型纠正：显式给了 typeName，而同一个「同做法键」在**别的类型**下也有行 →
          // 那些类型的分片必须一起读进来，否则 upsert 看不到旧条，只会新开一条。
          if (typeNameGiven) {
            // 空键在 gate 处已退回慢路径（R5 缺陷 D2），这里只处理非空键。
            const listed = fastTaskKey === '' ? '' : String(taskIndex[fastTaskKey] === undefined || taskIndex[fastTaskKey] === null ? '' : taskIndex[fastTaskKey])
            for (const typeId of listed.split(',')) {
              const candidate = typeId.trim()
              if (candidate !== '' && candidate !== targetTypeId) loadedTypeIds.add(candidate)
            }
          }
          const loadedRows = readShardRecordsOfTypes(dataDir, manifest, [...loadedTypeIds]).records
          // 错分片（R7 缺陷 R7-D3）：读到的行如果声明了没被读进来的类型，说明它是「跨类型新 id 的
          // 唯一副本躺在别的类型分片里」（外部追加/Git 合并取错边）。快路径只写 touched 类型，
          // groupRowsByType 会把它分到没写的类型 → 整行从盘上消失，而 mergeTypeStats 还保留该类型
          // 旧计数（stats.visible 永久多 1，桶声明与实际一致所以不自愈）。退回慢路径让 writeStore
          // 按行自己的 typeId 归位重写；正常数据里行 typeId 必在 loadedTypeIds 内，不触发。
          const loadedTypeSet = new Set(loadedTypeIds)
          const misplacedRow = loadedRows.some((row) => !loadedTypeSet.has(String((row && row.typeId) || SYSTEM_TYPE.id)))
          if (!misplacedRow) {
            const store = { version: manifest.version, types: typeStore.types, clusters: manifest.clusters, experiences: loadedRows }
            // skipClusters：partial store 上重算簇没有意义（别的类型没有行），由 recordShardWrite 按
            // touched 类型重算（签名走 state 快速路径，成本很小）。
            result = upsertExperience(store, upsertInput, { ...upsertOptions, skipClusters: true })
            // 0.38：重记/合并后摘掉跨族方向（先摘再写盘，保证落库就干净）。
            directionDropped = pruneRowForeignDirections(result.experience)
            canonicalizeRowFamily(result.experience)
            stripRowActionTags(result.experience)
            // 写回：touched = 读过的类型 + upsert 实际落到/新建的类型；每类都要给**全部行**（含墓碑）。
            const rowsByType = groupRowsByType(store.experiences)
            const touched = [...new Set([...loadedTypeIds, String(result.experience.typeId || targetTypeId)])]
            const rowsPayload = {}
            for (const typeId of touched) rowsPayload[typeId] = rowsByType[typeId] || []
            const updated = recordShardWrite(dataDir, manifest, {
              touchedTypeIds: touched,
              rowsByType: rowsPayload,
              types: store.types,
              compact: config.compactShard,
            })
            activeCount = Number.isFinite(Number(updated.stats && updated.stats.visible)) ? Number(updated.stats.visible) : 0
          }
        }
      }

      // 慢路径（老库 / 需要跨类型继承）：保持 0.13 的全量读—改—写。
      if (result === null) {
        const store = readStore(dataDir)
        if (!typeNameGiven && autoAssign && routedCluster === null && !typeFromTags) {
          const route = routeCluster(store, String(args.intent || ''), { minScore: autoRouteMinScore })
          if (!route.fallback) {
            typeName = route.name
            routedCluster = { clusterId: route.clusterId, name: route.name, score: route.score }
            upsertInput.type = typeName
            // 老库没有 manifest 时自动记录只能走慢路径：路由类型同样不算模型给的分类。
            upsertInput.typeFromRoute = true
          } else {
            // 与快路径同一口径：簇路由接不住时用标签的对象面兜底（0.24.x）。
            const byTag = autoTypeFromTags(ctxCheck.tags, store.types)
            if (byTag !== '') {
              typeName = byTag
              typeFromTags = true
              upsertInput.type = typeName
              upsertInput.typeFromRoute = true
            }
          }
        }
        result = upsertExperience(store, upsertInput, upsertOptions)
        directionDropped = pruneRowForeignDirections(result.experience)
        canonicalizeRowFamily(result.experience)
        stripRowActionTags(result.experience)
        writeStore(dataDir, store)
        activeCount = visibleExperiences(store).length
      }

      // P1（计划书 §5）：GAM 事件层同步双写。默认关（config.gamStore === true 才开），
      // 只 append 到 <dataDir>/gam，不改经验库；失败也不影响本条记录落库。
      let gamReceipt = null
      if (config.gamStore === true) {
        try {
          const gam = getGamStore(dataDir)
          const written = gam.appendRecord({
            args,
            experience: result.experience,
            sessionId: sessionId || host.sessionId || '',
            cwd: host.cwd || '',
            turn: binding === null ? undefined : binding.turn,
          })
          gamReceipt = {
            seq: written.eventSeq,
            pageId: written.pageId,
            ...(written.nodeId === null ? {} : { nodeId: written.nodeId }),
            ...(written.warnings.length > 0 ? { warnings: written.warnings.slice(0, 3) } : {}),
          }
        } catch (error) {
          gamReceipt = { error: clipText(String((error && error.message) || error), 200) }
        }
      }

      // 技能账本：用了技能就回填结果；撞到障碍就按签名计数（连续 3 次覆盖并归档）。
      let skillResult = null
      let skillWarning = null
      if (typeof args.skillId === 'string' && args.skillId.trim() !== '') {
        // 与 engram_feedback 同口径：裸 slug 也要解析套件前缀；解析不了要明确告知，不能静默 missing。
        let slug = ''
        try {
          slug = resolveSkillId(dataDir, args.skillId)
        } catch (error) {
          skillResult = { action: 'missing', slug: args.skillId.trim().replace(/^skill:/, '') }
          skillWarning = String((error && error.message) || error)
        }
        if (slug !== '') {
          const rawBlocked = Array.isArray(args.blockedByList) ? args.blockedByList : args.blockedBy
          const blocked = Array.isArray(rawBlocked)
            ? rawBlocked.filter((item) => typeof item === 'string' && item.trim() !== '')
            : (typeof rawBlocked === 'string' && rawBlocked.trim() !== '' ? [rawBlocked] : [])
          if (blocked.length > 1) {
            skillResult = {
              action: 'multi',
              results: blocked.map((item) => applySkillObstacle(dataDir, slug, { blockedBy: item, label: args.note, intent: args.intent })),
            }
          } else if (blocked.length === 1) {
            skillResult = applySkillObstacle(dataDir, slug, { blockedBy: blocked[0], label: args.note, intent: args.intent })
          } else {
            // outcome 缺省落 unknown（G=0）时记 neutral：还没结论，记成功会虚抬置信度。
            const skillOutcome = result.experience.outcome === 'unknown'
              ? 'neutral'
              : (Number(result.experience.G) < 0 ? 'hurt' : 'helped')
            skillResult = applySkillOutcome(dataDir, slug, skillOutcome, { intent: args.intent })
          }
          const warning = skillResult.action === 'multi'
            ? (skillResult.results.find((item) => typeof item.warning === 'string') || {}).warning
            : skillResult.warning
          if (typeof warning === 'string') skillWarning = warning
        }
      }
      // 0.51 B-08：同族连续 3 条成功 → 生成「待固化」候选（只写新目录，不改已有技能）。
      let autoSkill = null
      // 负回报也要进来：整族前三条里出现负回报时要在 usage 留 'has-negative'，不能静默跳过。
      // 0.56.0：写侧自动候选默认关（skillAutoCandidate=false）；显式打开后仍受 skillAutoDraft 总闸约束。
      if (config.skillAutoCandidate === true && config.skillAutoDraft !== false) {
        try {
          autoSkill = maybeDraftAutoSkill(dataDir, result.experience, (reason) => {
            logUsage(dataDir, { tool: 'engram_record', event: 'auto-skill-skipped', reason }, usageOptions)
          })
        } catch {
          autoSkill = null
        }
      }
      const typeInfo = result.type || {}
      const sanitized = result.sanitized || {}
      // 回执必须说实际落盘的标签：store.normalizeContext 会去重/截到 8 个，
      // 不能把调用方传的 9 个原样报成成功。
      const savedTags = normalizeContext(result.experience.context)
      const savedFacets = groupByFacet(savedTags)
      const savedMissingFacets = TAG_REQUIRED_FACETS.filter((facet) => savedFacets[facet].length === 0)
      const overflowTags = allTags.filter((tag) => facetOf(tag) !== 'action' && !savedTags.some((saved) => saved.toLowerCase() === tag.toLowerCase())
        && !directionDropped.some((dropped) => dropped.toLowerCase() === tag.toLowerCase()))
      const directionWarn = directionDropped.map((tag) => `方向「${clipText(tag)}」不属于本经验的族「${clipText(result.experience && result.experience.family)}」，已摘除`)
      // 0.38：整段告警限长，避免一次塞几十条超长标签把回执撑过 2KB。
      const finalTagWarning = clipText([
        ...directionWarn,
        ...((ctxGiven || lblGiven)
          ? [
            ...savedMissingFacets.map((facet) => TAG_FACET_HINTS[facet]),
            ...rejectedTags.slice(0, 4).map((item) => `已忽略「${clipText(item.value)}」：${clipText(item.reason, 120)}`),
            overflowTags.length > 0
              ? `标签最多保留 ${TAG_MAX_COUNT} 个，已保留：${clipText(savedTags.join('、'), 120)}；被截断/丢弃：${clipText(overflowTags.slice(0, 5).join('、'), 120)}`
              : '',
          ]
          : []),
      ].filter(Boolean).join('；'), 900)
      const receipt = slimReceipt({
        action: result.action,
        id: result.experience.id,
        hits: result.experience.hits,
        outcome: result.experience.outcome,
        G: result.experience.G,
        typeName: result.experience.typeName,
        dimensions: Array.isArray(result.experience.dimensions) && result.experience.dimensions.length > 0 ? result.experience.dimensions : undefined,
        typeCreated: typeInfo.created === true || fastTypeCreated === true ? true : undefined,
        typeMergedInto: typeInfo.mergedInto || undefined,
        // 未分类不再静默（0.21.3 D2）：类型被拒或被判「没有类型」都要回执告诉模型。
        // 自动记录不谈「补一次 typeName」（那条回执不给模型看），只留 rejected 的说法。
        typeWarning: typeInfo.rejected
          ? `${typeInfo.reason}（已归「未分类」）`
          : !isAutoRecord && ['no-type', 'generic-name', 'invalid-name'].includes(String(typeInfo.reason || ''))
            ? '本条未分类——能分就再补一次 typeName，分不出来就保持原样。'
            : undefined,
        typeRecoveredFromNote: result.typeRecoveredFromNote === true ? true : undefined,
        noteSanitized: sanitized.note === true || sanitized.intent === true || sanitized.action === true ? true : undefined,
        routedCluster,
        supersededId: result.supersededId || undefined,
        retired: Array.isArray(result.retired) && result.retired.length > 0 ? result.retired : undefined,
        count: activeCount,
        // outcome 与分步回报反号时明确提示：G 取最弱一步，统计会按 G 记失败（2026-11-07）。
        signWarning: result.signMismatch === true
          ? `outcome（${result.experience.outcome}）与分步回报反号：G=${result.experience.G} 取最弱一步，统计会按 G 记失败。`
          : undefined,
        // 标签：归一后的清单 + 被丢弃的原文 + 缺面提示。模型看到 tagWarning 就能当场补一个动作标签。
        tags: savedTags.length > 0 ? savedTags : undefined,
        tagsRejected: rejectedTags.length > 0 ? rejectedTags.slice(0, 4).map((item) => clipText(item.value, 200)) : undefined,
        tagWarning: finalTagWarning === '' ? undefined : finalTagWarning,
        ...(skillResult === null ? {} : { skill: skillResult }),
        ...(skillWarning === null ? {} : { skillWarning }),
        ...(autoSkill === null ? {} : { autoSkill }),
        ...(gamReceipt === null ? {} : { gam: gamReceipt }),
      })
      // P1：记录回执附治理视图（shadow/on；off 不输出治理注解）。
      if (normalizeGovernanceMode(config.trustGovernance) !== 'off' && receipt !== null && typeof receipt === 'object') {
        try {
          receipt.governance = governanceViewOf(result.experience)
        } catch { /* 治理视图失败不拖垮记录回执 */ }
      }
      logUsage(dataDir, {
        tool: 'engram_record',
        op: result.action,
        id: result.experience.id,
        intent: result.experience.intent,
        action: result.experience.action,
        outcome: result.experience.outcome,
        typeName: result.experience.typeName,
        hits: result.experience.hits,
        chars: measure(receipt),
        ...(skillResult === null ? {} : {
          skill: {
            action: skillResult.action,
            ...(typeof skillResult.slug === 'string' ? { slug: skillResult.slug } : {}),
            ...(typeof skillResult.signature === 'string' ? { signature: skillResult.signature } : {}),
            commit: skillResult.commit === true,
            warned: typeof skillWarning === 'string',
          },
        }),
        ...(autoSkill === null ? {} : { autoSkill }),
      }, usageOptions)
      return receipt
      })
    },
  })

  const recall = defineTool({
    ...RECALL_TOOL,
    output: { schema: OUTPUT_SCHEMA, render: renderJson },
    execute(args = {}, exec) {
      const dataDir = dataDirOf()
      const trustMode = normalizeGovernanceMode(config.trustGovernance)
      // P2 作用域隔离（与 trustGovernance 独立）：off/shadow 不改旧回执；on 时默认按当前工作区/会话过滤。
      const scopeMode = normalizeGovernanceMode(config.scopeIsolation)
      const scopeOn = scopeMode === 'on'
      const includeCrossScope = args.includeCrossScope === true
      const hostScope = hostSessionOf(exec)
      const scopeWorkspaceKey = workspaceKeyOf(hostScope.cwd !== '' ? hostScope.cwd : (config.cwd || process.cwd()))
      const scopeSessionId = hostScope.sessionId || ''
      // cold:true 只查冷档（P2）：冷档默认不参与召回，这是显式入口；cold 模式只读、不写盘。
      const coldMode = args.cold === true
      // 显式按技能取（0.21.0 P0）：`engram_recall({skill:'<slug>', load:true})`。
      // 给了 skill 就跳过检索，直接按本会话三态决定给全文还是复用回执；找不到明确报错，不静默退回普通召回。
      const explicitSkill = args.skill === undefined || args.skill === null ? '' : String(args.skill).trim()
      if (explicitSkill !== '') {
        const legacySkillResult = withStoreLock(dataDir, () => {
          const host = hostSessionOf(exec)
          // 技能名前缀：显式 id 用 skill:，会话技能目录里的条目名是 engram:<slug>（计划书 §3.2），
          // 两种都剥；模型照目录清单原样回填也必须能命中，否则压缩恢复第一跳就断。
          const raw = explicitSkill.replace(/^(?:skill|engram):/i, '').trim()
          let skill = null
          try {
            skill = readSkillBySlug(dataDir, resolveSkillId(dataDir, raw))
          } catch {
            skill = null
          }
          // 全局注册过的技能不在 listSkills({onlyLocal:true}) 里，裸 slug 直接读一次兜底。
          if (skill === null) {
            try {
              skill = readSkillBySlug(dataDir, raw)
            } catch {
              skill = null
            }
          }
          if (skill === null) return { __engramSkillFallback: true, raw }
          const intent = String(args.intent || '')
          const cfg = catalogConfigOf(config)
          const rawBody = String(skill.body || '')
          // 总开关 false：完全退回 0.20.9 行为（不记账、不判定、每次全文）。
          const decision = cfg.enabled
            ? skillGiveDecision({
              sessionId: host.sessionId,
              session: hostSessionObjectOf(exec),
              slug: skill.slug,
              body: rawBody,
              visible: visibleSeqsOf(exec),
              load: args.load === true,
              reuseReceipt: cfg.reuseReceipt,
              maxGiven: cfg.maxSkills,
            })
            : null
          const runtime = skillRuntimeOf(skill)
          const catalogUsage = skillCatalogUsageOf(host.sessionId, config)
          // 复用命中只记 usage 行：绝不改 uses/lastUsedAt（uses === helped + hurt 是硬不变量）。
          if (decision !== null && decision.state === 'reuse') {
            const receipt = buildReuseReceipt({ slug: skill.slug, entry: decision.entry, skillFile: runtime === null ? '' : runtime.skillFile })
            logUsage(dataDir, {
              tool: 'engram_recall',
              event: 'skill-shown',
              intent,
              mode: 'skill-reuse',
              skill: skill.slug,
              hit: true,
              reused: 'reuse',
              reuseReason: decision.reason,
              ...(host.sessionId === '' ? {} : { session: sessionHashOf(host.sessionId) }),
              bodyHash: decision.bodyHash,
              ...catalogUsage,
              chars: measure(receipt),
            }, usageOptions)
            return receipt
          }
          // 0.56.0 渐进式披露 T2：默认 sections 档（必需段 + 与 intent 最相关的 2 段）；
          // load:true 或 skillBodyMode:'full' 才整篇。正文永不自动注入（I3），只有点名才来。
          const bodyModeRaw = String(config.skillBodyMode || 'sections').toLowerCase()
          // 0.56.0 起新增 sections 档；显式 clip 档保留旧行为（6000 字符头+末节裁剪），兼容既有用法。
          const bodyMode = bodyModeRaw === 'full' ? 'full' : (bodyModeRaw === 'clip' ? 'clip' : 'sections')
          const bodyCap = Math.max(6000, Number(config.skillBodyMaxChars) || 30000)
          const wantFullBody = args.load === true || bodyMode === 'full'
          const wantClipBody = !wantFullBody && bodyMode === 'clip'
          const clipped = wantFullBody || wantClipBody ? clipSkillBody(rawBody, wantClipBody ? 6000 : bodyCap) : null
          const rendered = wantFullBody || wantClipBody ? null : renderSkillSections(rawBody, { intent, maxOptional: 2 })
          const payload = {
            mode: 'skill',
            intent,
            skill: {
              id: skill.slug,
              name: skill.name,
              description: skill.description,
              body: wantFullBody
                ? (clipped.truncated
                  ? clipped.text + '\n…（正文过长已截断，共 ' + rawBody.length + ' 字符；完整内容用 read 读 ' + (runtime !== null ? runtime.skillFile : '技能目录下的 SKILL.md') + '）'
                  : clipped.text)
                : wantClipBody ? clipped.text
                  : rendered.body + (rendered.omitted.length === 0 ? '' : '\n\n（其余章节已省略：' + rendered.omitted.join('、') + '；用 load:true 取全文）'),
              ...((wantFullBody || wantClipBody) && clipped.truncated ? { bodyTruncated: true, bodyChars: rawBody.length } : {}),
              ...(rendered === null ? {} : {
                sections: {
                  given: rendered.sections,
                  omitted: rendered.omitted,
                  sectionHashes: rendered.sectionHashes,
                  bodyHash: rendered.bodyHash,
                  loadHint: '要全文：engram_recall({skill:"' + skill.slug + '",load:true})。',
                },
              }),
              runtime,
              context: skill.meta.context,
              files: (skill.meta.files || []).map((item) => item.path),
              confidence: { ...skill.meta.confidence, reason: confidenceReason(skill.meta) },
            },
            candidates: [],
            recent: [],
            pendingSkills: 0,
            note: '按 skill 指定直接取正文：照做；成功用 engram_feedback 回填，遇阻记 skillId+blockedBy。'
              + (runtime !== null && runtime.scripts.length > 0 ? ` ${runtime.usage}` : ''),
            ...(decision === null ? {} : {
              give: { state: decision.state, reason: decision.reason },
              ...(decision.reason === 'shadowed' ? { regiveNote: '上文版本可能已被压缩，以此为准。' } : {}),
            }),
          }
          logUsage(dataDir, {
            tool: 'engram_recall',
            event: 'skill-shown',
            intent,
            mode: 'skill',
            skill: skill.slug,
            hit: true,
            ...(decision === null ? {} : {
              reused: decision.state,
              reuseReason: decision.reason,
              bodyHash: decision.bodyHash,
              ...(host.sessionId === '' ? {} : { session: sessionHashOf(host.sessionId) }),
              ...catalogUsage,
            }),
            chars: measure(payload),
          }, usageOptions)
          return payload
        })
        // 2026-12-22 技能线独立：旧 .exp/skills 没有此技能时，从全机技能来源按需披露（T2 分节 / load 全文）；不走记忆候选。
        // 旧库命中仍走原同步路径；只有回退到全机来源时返回 Promise（宿主工具执行器支持 await）。
        if (legacySkillResult && legacySkillResult.__engramSkillFallback === true) {
          return Promise.resolve(discloseSkillFromSource(legacySkillResult.raw, { intent: String(args.intent || ''), load: args.load === true })).then((disclosed) => {
            if (disclosed === null) return { error: 'no-such-skill', tried: explicitSkill }
            return {
              mode: 'skill',
              intent: String(args.intent || ''),
              skill: {
                id: disclosed.slug,
                name: disclosed.name,
                description: disclosed.description,
                body: disclosed.body,
                ...(disclosed.sections === null ? {} : { sections: disclosed.sections }),
                runtime: null,
                context: [],
                files: [],
                source: { kind: 'all-machine', rootKey: disclosed.rootKey, rootLabel: disclosed.rootLabel, path: disclosed.path },
              },
              candidates: [],
              recent: [],
              pendingSkills: 0,
              note: '按 skill 从全机技能来源直接取正文（技能线独立于记忆线）；成功用 engram_feedback 回填。',
            }
          }).catch(() => ({ error: 'no-such-skill', tried: explicitSkill }))
        }
        return legacySkillResult
      }
      // 0.37 P2：按组取名字（L1）。只给名字与一句话，不给正文；正文走 {skill}。
      const explicitGroup = args.group === undefined || args.group === null ? '' : String(args.group).trim()
      if (explicitGroup !== '') {
        const grouped = skillGroupsOf(listSkillsCached(dataDir, { onlyLocal: true }))
        const wanted = explicitGroup.toLowerCase()
        // 真实组优先：「未分组」本身是伪组名，若盘上恰好有同名目录，不能让伪组把它遮住（首轮健壮性抓到）。
        const realGroup = grouped.groups.find((item) => item.name === explicitGroup)
          || grouped.groups.find((item) => item.name.toLowerCase() === wanted)
          || null
        const pickedGroup = realGroup !== null
          ? realGroup
          : (explicitGroup === '未分组' || wanted === 'ungrouped'
            ? { name: '未分组', skills: grouped.ungrouped }
            : null)
        if (pickedGroup === null) {
          const names = [...grouped.groups.map((item) => item.name), '未分组'].join('、')
          throw new Error(`没有这个技能组：${explicitGroup}（现有：${names}）`)
        }
        const rows = pickedGroup.skills.map((skill) => ({
          name: String(skill.slug || skill.id || ''),
          description: String(skill.description || '').replace(/\s+/gu, ' ').trim().slice(0, 80),
        }))
        const payload = {
          mode: 'skill-group',
          group: pickedGroup.name,
          count: rows.length,
          skills: rows,
          note: '组内技能名与一句话描述（不含正文）。要用哪个就 engram_recall({skill:"<name>"}) 取正文。',
        }
        logUsage(dataDir, {
          tool: 'engram_recall',
          intent: String(args.intent || ''),
          mode: 'skill-group',
          group: pickedGroup.name,
          skills: rows.length,
          hit: rows.length > 0,
          chars: measure(payload),
        }, usageOptions)
        return payload
      }
      // 0.37 P6：按动作族取经验（E1）。分片本来就按族存，只读那一个文件，不扫全库。
      // 0.38：族名非字符串明确拒（只读路径也不静默强转）。
      if (args.family !== undefined && args.family !== null && typeof args.family !== 'string') throw new Error('族名必须是字符串（family）')
      const explicitFamily = args.family === undefined || args.family === null ? '' : String(args.family).trim()
      if (explicitFamily !== '') {
        const manifest = readManifest(dataDir)
        const rows = readFamilyByName(dataDir, explicitFamily)
        const visibleRows = rows.filter((row) => !row.deleted_at && !row.superseded_by && !row.retired_at)
        const familyLimit = Math.max(1, Math.min(8, Math.trunc(Number(args.limit) || 3)))
        const FAMILY_RANK_THRESHOLD = 8
        // 两个分支的候选形状必须一致（首轮白盒抓到的缺陷）：都扁平成 {id,intent,action,outcome,G,lastSeenAt}。
        // rankExperiences 的候选把行字段包在 evidence[0] 里，扁平化时按「顶层优先、evidence 兜底」取。
        const flatCandidate = (row) => {
          const source = (Array.isArray(row.evidence) && row.evidence[0]) || {}
          // 排序分支的候选字段可能包在 evidence 里；按 id 回原始行兜底，保证 family/context/lastSeenAt 不丢。
          const rowId = row.id !== undefined && row.id !== '' ? row.id : source.id
          const original = rowId ? visibleRows.find((item) => item.id === rowId) : undefined
          const pick = (key) => {
            if (row[key] !== undefined) return row[key]
            if (original !== undefined && original[key] !== undefined) return original[key]
            return source[key]
          }
          const context = pick('context')
          const family = pick('family')
          return {
            id: row.id || source.id || '',
            intent: row.intent !== undefined ? row.intent : (source.intent !== undefined ? source.intent : ''),
            action: row.action !== undefined ? row.action : (source.action !== undefined ? source.action : ''),
            outcome: row.outcome !== undefined ? row.outcome : source.outcome,
            G: row.G !== undefined ? row.G : source.G,
            lastSeenAt: pick('lastSeenAt') || pick('ts') || '',
            // 0.38：按族召回要能看出「哪一族、哪个方向」，否则调用方拿不到复用线索。
            family: family !== undefined && family !== '' ? family : explicitFamily,
            ...(Array.isArray(context) && context.length > 0 ? { context, tags: context } : {}),
          }
        }
        // 族内 >8 条才排序；没给 intent 时没有相似度可算，退回「最近使用倒序」（首轮黑盒抓到的 note 与行为不符）。
        const wantRank = visibleRows.length > FAMILY_RANK_THRESHOLD && String(args.intent || '').trim() !== ''
        const candidates = wantRank
          ? (rankExperiences({ types: manifest !== null ? manifest.types : [], experiences: visibleRows }, String(args.intent || ''), familyLimit).candidates || [])
            .map(flatCandidate)
          : visibleRows
            .slice()
            .sort((left, right) => String(right.lastSeenAt || right.ts || '').localeCompare(String(left.lastSeenAt || left.ts || '')))
            .slice(0, familyLimit)
            .map(flatCandidate)
        const payload = {
          mode: 'family',
          family: explicitFamily,
          count: visibleRows.length,
          candidates,
          note: wantRank
            ? '族内超过 8 条，按相似度排了前几条；要别的做法换 intent 或给 limit。'
            : (visibleRows.length > FAMILY_RANK_THRESHOLD
              ? '族内超过 8 条但没给 intent，按最近使用倒序给前几条；要相似度排序请带 intent。'
              : '族内不足 8 条，按最近使用倒序直接给，没算相似度。'),
        }
        logUsage(dataDir, {
          tool: 'engram_recall',
          intent: String(args.intent || ''),
          mode: 'family',
          family: explicitFamily,
          candidates: candidates.length,
          hit: candidates.length > 0,
          chars: measure(payload),
        }, usageOptions)
        return payload
      }
      if (String(args.intent || '').trim() === '') {
        throw new Error('engram_recall 需要 intent（或用 skill 直接取某个技能）')
      }
      const runLegacyRecall = () => withStoreLock(dataDir, () => {
      // P3-B（T1）：manifest 是只读路径入口；需要全量时再懒读，避免「命中簇也读全库」。
      const manifest = coldMode ? null : readManifest(dataDir)
      let fullStoreCache = null
      const fullStore = () => {
        if (fullStoreCache === null) fullStoreCache = coldMode ? readColdStore(dataDir) : readStore(dataDir)
        return fullStoreCache
      }
      const host = hostSessionOf(exec)
      const hostCwd = host.cwd !== '' ? host.cwd : (config.cwd || process.cwd())
      // 召回也要拿到当前会话：recent 只发本会话的，跨会话内容不外泄。
      // 宿主给了确切 agent/session id 就直接用；否则退回本工作区最近写入的会话。
      let activeSession = null
      if (config.autoBind !== false) {
        try {
          activeSession = host.sessionId !== ''
            ? { sessionId: host.sessionId, file: '', cwd: host.cwd }
            : findActiveSession({ sessionsRoot: config.sessionsRoot, cwd: hostCwd, tool: 'engram_recall', intent: args.intent, dataDir })
        } catch {
          activeSession = null
        }
      }
      const sessionId = coldMode ? undefined : (activeSession === null ? undefined : activeSession.sessionId)
      // 技能优先：高确定技能命中时只返回技能本身，不再列具体经验。
      // 只拿还没全局注册的技能：注册过的交给 DSH 当普通技能用，经验库不再排序它
      // cold 模式不参与技能匹配：查冷档就是查冷档，别被技能正文盖掉。
      // 0.37 P0：走 mtime 签名缓存，28 个技能从 175ms 降到 <5ms；目录一变当次可见。
      const skills = coldMode ? [] : listSkillsCached(dataDir, { onlyLocal: true })
      const pendingSkills = skills.filter((skill) => skill.meta.pendingCommit === true).length
      const routing = coldMode || args.all === true
        ? 'off'
        : (config.routing === 'shadow' ? 'shadow' : config.routing === 'off' ? 'off' : 'on')
      let clusterId
      if (args.cluster !== undefined && args.cluster !== null && String(args.cluster).trim() !== '') {
        const type = findType(manifest !== null ? manifest.types : fullStore().types, String(args.cluster))
        if (type === null) throw new Error(`没有这个簇：${String(args.cluster)}（用 engram_type list 看现有类型）`)
        clusterId = type.id
      }
      const recallLimit = Math.max(1, Math.min(8, Math.trunc(Number(args.limit) || Number(config.recallLimitDefault) || 3)))
      const recentRequested = !coldMode && config.recent !== false
      const recentAllSessions = config.autoBind === false
      const sessionIdText = sessionId === undefined ? '' : String(sessionId)

      /**
       * 命中簇时只读「主簇 + 次簇(≥0.7×主) + 未分类」的分片，再走同一个 rankExperiences。
       * 回退全量的条件（任一命中）：无 manifest / 冷档 / routing≠on /
       * recent 需要跨全部会话却没有索引 / 路由 fallback / 收窄后不足 3 条（rankExperiences 此时本来就会退回全量 pool）。
       * 写回（mark）走 writeTypeShards + touched 类型的全部行；
       * 红线：partial store 绝不交给 writeStore。
       */
      const canDownPush = manifest !== null && !coldMode && routing === 'on'
        && !(recentRequested && recentAllSessions && sessionIdText === '')
      let store = null
      let usedPartial = false
      let recentRows = null
      if (canDownPush) {
        const route = clusterId !== undefined
          ? { clusterId, candidates: [], fallback: false, score: 1 }
          : routeCluster({ types: manifest.types, clusters: manifest.clusters }, String(args.intent || ''))
        if (route !== null && route.fallback !== true && typeof route.clusterId === 'string' && route.clusterId !== '') {
          const typeIds = new Set([String(route.clusterId), SYSTEM_TYPE.id])
          const second = Array.isArray(route.candidates) ? route.candidates[1] : undefined
          const secondUsable = second !== undefined && second !== null && String(second.clusterId || '') !== ''
            && String(second.clusterId) !== String(route.clusterId)
            && Number(second.score) >= Number(route.score) * 0.7
          if (secondUsable) typeIds.add(String(second.clusterId))
          const loaded = readShardRecordsOfTypes(dataDir, manifest, [...typeIds])
          const visibleRows = loaded.records.filter((row) => row && !row.deleted_at && !row.superseded_by && !row.retired_at)
          const primaryRows = visibleRows.filter((row) => String(row.typeId) === String(route.clusterId) || String(row.typeId) === SYSTEM_TYPE.id)
          const secondaryRows = secondUsable ? visibleRows.filter((row) => String(row.typeId) === String(second.clusterId)) : []
          if (primaryRows.length + secondaryRows.length >= 3) {
            store = { version: manifest.version, types: manifest.types, clusters: manifest.clusters, experiences: loaded.records }
            usedPartial = true
            if (recentRequested) {
              if (sessionIdText === '' && !recentAllSessions) {
                // recent 默认 fail-closed：没有会话就没有 recent，命中路径给空数组即可。
                recentRows = []
              } else {
                const entries = (Array.isArray(manifest.recent) ? manifest.recent : [])
                  .filter((entry) => entry !== null && typeof entry === 'object' && String(entry.id || '') !== ''
                    && (sessionIdText === '' || String(entry.sessionId || '') === sessionIdText))
                recentRows = readRecordsByIds(dataDir, manifest, entries.map((entry) => ({ id: String(entry.id), typeId: String(entry.typeId || SYSTEM_TYPE.id) })))
              }
            }
          }
        }
      }
      if (store === null) store = fullStore()
      // autoBind=false 是显式「不绑会话」模式（headless/脚本/运维）：发 recentAllSessions 拿全量。
      // 默认模式认不出会话时 recent 默认 fail-closed（store.js），绝不跨会话泄漏。
      // 运行环境（P1）：设置里的 currentModel/currentTool/currentEnvironment 为默认，
      // 本次调用的 currentEnv 字段级覆盖；都没有时是空环境 → applicability=unscoped（不硬拦）。
      const currentEnv = mergeRuntimeEnv(readRuntimeEnv(config), args.currentEnv)
      // 0.25.0 P1：标签进查询（复用 contextMatch，不新增排序代码）。
      // - on：把自动抽出的 queryTags 并进 context（显式传的 context 在前、自动的补充）；
      // - shadow：照常召回，只把「会加什么标签」记进 usage，不改候选；
      // - off：完全不抽（退回 0.24.x 行为）。
      const tagRankMode = coldMode ? 'off' : (config.tagRank === 'on' ? 'on' : (config.tagRank === 'off' ? 'off' : 'shadow'))
      // 显式 context 统一清洗（off 档也用清洗后的值，影子才与 off 完全一致）：先滤掉 String() 会抛错的项，
      // 再去掉空串、先滤后切 8 个——先切后滤会丢掉「前 8 项全是空值」里的第 9 个合法标签。
      const explicitProvided = args.context !== undefined && args.context !== null
      const explicitTags = normalizeContext(
        Array.isArray(args.context)
          ? args.context
            .filter((tag) => {
              try {
                String(tag)
              } catch {
                return false
              }
              return typeof tag === 'string' && tag.trim() !== ''
            })
            .slice(0, TAG_MAX_COUNT)
          : args.context,
      )
      let rankContext = explicitProvided ? explicitTags : args.context
      let tagRankShadow = null
      // 声明放在块外：weak 清空判断在 if 块外读它（R3 缺陷：块内 const 在块外不可见，弱相关召回必崩）。
      let tagRankAppliedNow = false
      let tagQuery = null
      if (tagRankMode !== 'off') {
        try {
          ensureTagOverrides(dataDir)
        } catch {
          // 词表覆盖读坏不拖垮召回：按内建词表抽词。
        }
        // 抽词只看前 12000 字：标签是短词，2MB 意图没必要整段扫描（超长文本会拖慢召回）。
        const queryFacets = extractQueryTags(String(args.intent || '').slice(0, 12000))
        const autoTags = flattenQueryTags(queryFacets)
        // 显式优先：contextMatch 的分母是「查询标签数」，合并会稀释显式标签的命中（2/2 变 2/7），
        // 所以只要调用方给了 context（哪怕是空数组/全非法），就只用显式；完全没给才用自动抽的标签。
        const mergedTags = explicitProvided ? explicitTags : autoTags
        // on：自动标签走「对象→动作 软优先」（tagScore 按 IDF 加权，只加分不筛池），不再占用 contextMatch；
        // 显式 context 仍按老口径（调用方明确要情境优先，行为不变）。
        if (tagRankMode === 'on' && !explicitProvided) {
          tagQuery = { action: queryFacets.action.slice() }
          tagRankAppliedNow = tagQuery.action.length > 0
          rankContext = []
        } else {
          tagRankAppliedNow = tagRankMode === 'on' && mergedTags.length > 0
          if (tagRankMode === 'on') rankContext = mergedTags
        }
        if (tagRankMode === 'shadow') tagRankShadow = { mode: 'shadow', queryTags: autoTags, action: queryFacets.action.length, explicit: explicitTags.length, merged: mergedTags.length }
      }
      const rankOptions = { routing, clusterId, consolidation: config.consolidation, consolidationMinSamples: config.consolidationMinSamples, context: rankContext, tagBonusOnly: tagRankAppliedNow && tagQuery !== null, tagQuery, explicitLimit: Number(args.limit) > 0, rankBlend: config.rankBlend !== false, retrievalMode: config.retrievalMode, criticUnknownMode: config.criticUnknownMode, recent: recentRequested, recentAllSessions, sessionId: coldMode ? '' : sessionIdText, includeMismatched: args.includeMismatched === true, current: currentEnv }
      if (Array.isArray(recentRows)) rankOptions.recentRows = recentRows
      const result = rankExperiences(store, String(args.intent || ''), recallLimit, rankOptions)
      // 类型路由影子（P1）：只在显式 tagShadow / config.tagShadow 时计算；只读、不碰 candidates。
      const tagShadowEnabled = args.tagShadow === true || config.tagShadow === true
      const buildTagShadow = (routingCandidates = result.candidates) => {
        // 用户覆盖词表（<dataDir>/tag-registry.json）也参与影子；按目录缓存，读一次。
        try {
          ensureTagOverrides(dataDir)
        } catch {
          // 覆盖文件读坏不拖垮召回：影子按内建词表算。
        }
        const ranked = rankByTags(fullStore(), String(args.intent || ''), { limit: 5 })
        const typeRoutingTop = (routingCandidates || [])
          .map((candidate) => ((candidate.evidence || [])[0] || {}).id)
          .filter((id) => typeof id === 'string' && id !== '')
          .slice(0, 5)
        const tagTopIds = ranked.top.map((item) => item.id)
        return {
          queryTags: ranked.queryTags,
          tagTop: ranked.top,
          typeRoutingTop,
          overlapAt5: tagTopIds.filter((id) => typeRoutingTop.includes(id)).length,
          ...(ranked.note === undefined ? {} : { note: ranked.note }),
        }
      }
      // 相似度低于 0.20 且判 weak：不展示噪声候选（无关任务时避免「1 条沾边候选」被当推荐）。
      // tagRank=on 时标签重排会压低「展示条最高词面相似度」，此时清空会把正常召回打成 0 条；
      // 自动标签是加分信号，不该拥有「清空候选」的权力，所以 on 档跳过这道清空。
      if (result.weak === true && Number(result.topSimilarity || 0) < 0.2 && !tagRankAppliedNow) result.candidates = []
      // P2 作用域（与可信治理独立）：on 默认过滤；includeCrossScope:true 保留并在 governance.crossScope 标注；
      // off/shadow 不改旧回执（shadow 的 wouldFilter 统计在 passive 路径的 governance.scope）。
      const legacyScopeAnnotate = scopeOn || trustMode === 'on'
      const legacyScopeSession = scopeSessionId !== '' ? scopeSessionId : (activeSession && activeSession.sessionId ? String(activeSession.sessionId) : '')
      const legacyScopeStats = { filtered: 0, byReason: {}, eligible: 0 }
      const candidateCrossScope = new Map()
      let governanceRows = null
      if (legacyScopeAnnotate) {
        governanceRows = new Map()
        for (const row of Array.isArray(store.experiences) ? store.experiences : []) {
          if (row !== null && typeof row === 'object' && row.id !== undefined) governanceRows.set(String(row.id), row)
        }
      }
      if (scopeOn) {
        const scopeContext = { mode: 'on', workspaceKey: scopeWorkspaceKey, sessionId: legacyScopeSession }
        const kept = []
        for (const candidate of result.candidates) {
          if (candidate === null || typeof candidate !== 'object') {
            kept.push(candidate)
            continue
          }
          const evidence = Array.isArray(candidate.evidence) ? candidate.evidence : []
          const first = evidence[0]
          const primaryRow = first !== null && typeof first === 'object' ? (governanceRows.get(String(first.id)) || first) : candidate
          const primaryVerdict = scopeEligibilityOf(primaryRow, scopeContext)
          const isCross = primaryVerdict.eligible !== true
          if (!isCross) legacyScopeStats.eligible += 1
          if (isCross && !includeCrossScope) {
            legacyScopeStats.filtered += 1
            legacyScopeStats.byReason[primaryVerdict.reason] = (legacyScopeStats.byReason[primaryVerdict.reason] || 0) + 1
            continue
          }
          if (!includeCrossScope && evidence.length > 1) {
            const keptEvidence = evidence.filter((item) => {
              if (item === null || typeof item !== 'object') return true
              const row = governanceRows.get(String(item.id)) || item
              return scopeEligibilityOf(row, scopeContext).eligible === true
            })
            if (keptEvidence.length === 0) {
              legacyScopeStats.filtered += 1
              legacyScopeStats.byReason[primaryVerdict.reason] = (legacyScopeStats.byReason[primaryVerdict.reason] || 0) + 1
              continue
            }
            candidate.evidence = keptEvidence
          }
          candidateCrossScope.set(candidate, isCross)
          kept.push(candidate)
        }
        result.candidates = kept
      }
      if (legacyScopeAnnotate) {
        const scopeContext = { mode: 'on', workspaceKey: scopeWorkspaceKey, sessionId: legacyScopeSession }
        for (const candidate of result.candidates) {
          if (candidate === null || typeof candidate !== 'object') continue
          const first = Array.isArray(candidate.evidence) ? candidate.evidence[0] : null
          const row = first !== null && typeof first === 'object' ? governanceRows.get(String(first.id)) : null
          const view = governanceViewOf(row || first || candidate)
          if (scopeOn) {
            const isCross = candidateCrossScope.has(candidate)
              ? candidateCrossScope.get(candidate)
              : scopeEligibilityOf(row || first || candidate, scopeContext).eligible !== true
            candidateCrossScope.set(candidate, isCross)
            view.crossScope = isCross
          }
          candidate.governance = view
          if (first !== null && typeof first === 'object') first.governance = view
        }
      }
      if (scopeOn) {
        result.scope = { mode: 'on', enforced: true, includeCrossScope, filtered: legacyScopeStats.filtered, eligible: legacyScopeStats.eligible, byReason: legacyScopeStats.byReason }
      }
      result.pendingSkills = pendingSkills
      // 归纳提示（实验，2026-11-07）：同族样本够多时给一段原料让模型自己归纳；config.induction=false 可关。
      if (config.induction !== false) {
        // 归纳只用「本次可见」的候选：提示里写的是「本次可见 N 条」，N 必须与返回条数一致。
        const induction = buildInduction(result.candidates, { minSamples: config.inductionMinSamples })
        if (induction !== null) result.induction = induction
      }
      // 提取即强化（0.26.0；0.50.0 B-03 修正）：召回返回了候选就算「被提取」，默认累加 retrievals。
      // 旧行为只有 mark:true 才记，结果全库 retrievals 恒为 0，「经验到底被用过没有」永远不可证；
      // mark 保留为显式采纳信号，只影响 usage 记账，不再决定是否计数。排序仍然不被计数影响。
      // readOnly:true 只给复核/双跑用：不写 retrievals/adoptions，默认行为不变。
      if (!coldMode && config.readOnly !== true) {
        const recalledIds = new Set(result.candidates.flatMap((candidate) => (candidate.evidence || []).map((evidence) => evidence.id)))
        // B-03/R3：retrievals 只要进了上下文就记；adoptions 只记显式 mark:true（真被采纳）。
        const adopted = args.mark === true
        let marked = 0
        let adoptionCount = 0
        const markedTypes = new Set()
        for (const row of store.experiences) {
          if (!recalledIds.has(row.id)) continue
          row.retrievals = (Number(row.retrievals) || 0) + 1
          if (adopted) {
            row.adoptions = (Number(row.adoptions) || 0) + 1
            adoptionCount += 1
          }
          marked += 1
          markedTypes.add(String(row.typeId || SYSTEM_TYPE.id))
        }
        if (marked > 0) {
          if (usedPartial && manifest !== null) {
            // 只重写「被 mark 的类型」；rowsByType 是该类型的全部行（含 tombstone），红线不放宽。
            const rowsByType = groupRowsByType(store.experiences)
            const touchedTypeIds = [...markedTypes]
            writeTypeShards(dataDir, readManifest(dataDir), {
              touchedTypeIds,
              rowsByType: Object.fromEntries(touchedTypeIds.map((typeId) => [typeId, rowsByType[typeId] || []])),
            })
          } else {
            writeStore(dataDir, store)
          }
        }
        result.marked = marked
        result.adopted = adoptionCount
      }
      // 瘦身（0.13.0）：默认只回 2 条、去掉重复字段与空值；detail:true 返回原始 payload。
      const payload = args.detail === true || config.slimRecall === false
        ? result
        : slimRecall(result, { limit: recallLimit })
      if (payload !== null && typeof payload === 'object') {
        if (typeof result.induction === 'string') payload.induction = result.induction
        if (Number(result.marked) > 0) payload.marked = Number(result.marked)
        if (Number(result.adopted) > 0) payload.adopted = Number(result.adopted)
        payload.pendingSkills = pendingSkills
        // 0.39 P2：回执顶层带「本次命中的族」（≤3），模型从结果里就知道族名怎么叫，不必背全族目录。
        const familyHits = new Map()
        for (const candidate of Array.isArray(result.candidates) ? result.candidates : []) {
          const row = (Array.isArray(candidate.evidence) && candidate.evidence[0]) || candidate
          const family = row !== null && typeof row === 'object' && typeof row.family === 'string' ? row.family.trim() : ''
          if (family !== '') familyHits.set(family, (familyHits.get(family) || 0) + 1)
        }
        const routeFamilies = [...familyHits.entries()]
          .map(([family, count]) => ({ family, count }))
          .sort((left, right) => (right.count - left.count) || left.family.localeCompare(right.family, 'zh'))
          .slice(0, 3)
        if (routeFamilies.length > 0) payload.routes = routeFamilies
        // 运行环境回执（P1）：让模型知道「这次按什么环境判断适用性」，以及哪些经验被环境门控隐藏/降权。
        const envDeclared = currentEnv.models.length > 0 || currentEnv.tools.length > 0 || currentEnv.environment !== ''
        if (envDeclared) payload.currentEnv = { models: currentEnv.models, tools: currentEnv.tools, environment: currentEnv.environment }
        const applicabilityNotes = []
        if (Number(result.applicabilityFiltered) > 0) {
          payload.applicabilityFiltered = Number(result.applicabilityFiltered)
          applicabilityNotes.push(`有 ${result.applicabilityFiltered} 条经验的适用范围与当前运行环境不匹配，已默认隐藏（需要历史方案时传 includeMismatched:true）。`)
        }
        const shownCandidates = Array.isArray(payload.candidates) ? payload.candidates : []
        const partialCount = shownCandidates.filter((candidate) => candidate && candidate.applicability === 'partial').length
        const mismatchCount = shownCandidates.filter((candidate) => candidate && candidate.applicability === 'mismatch').length
        if (partialCount > 0) applicabilityNotes.push(`${partialCount} 条只部分匹配当前环境，已降权。`)
        if (mismatchCount > 0) applicabilityNotes.push(`${mismatchCount} 条明确不匹配当前环境（includeMismatched 显式打开），仅作历史参考。`)
        if (applicabilityNotes.length > 0) payload.applicabilityNote = applicabilityNotes.join(' ')
        if (coldMode) {
          payload.cold = true
          payload.note = `冷档查询：只返回超出容量上限被下沉的老经验（默认召回不含它们）。${payload.note === undefined ? '' : payload.note}`
        }
        // 类型路由影子（P1）：只追加元数据，candidates 保持原顺序/数量（上面所有步骤已完成）。
        if (tagShadowEnabled) payload.tagShadow = buildTagShadow()
        if (scopeOn && result.scope !== undefined) payload.scope = result.scope
        if (trustMode === 'on' || scopeOn) attachRecallGovernance(payload, result)
      }
      logUsage(dataDir, {
        tool: 'engram_recall',
        intent: String(args.intent || ''),
        candidates: result.candidates.length,
        neighbors: result.neighbor_count,
        hit: result.candidates.length > 0,
        mode: result.mode,
        rankMode: result.rankMode,
        cold: coldMode,
        route: result.route && result.route.fallback === false ? result.route.name : '(fallback)',
        route_score: result.route ? result.route.score : null,
        limit: recallLimit,
        ids: result.candidates.slice(0, 3).map((candidate) => ((candidate.evidence || [])[0] || {}).id).filter(Boolean),
        induction: typeof result.induction === 'string',
        marked: args.mark === true,
        markedCount: Number(result.marked) || 0,
        // 影子 top5 落盘（0.21.3 计划书 §21.1）：只记 id 与重合度，够算「重合度 / 增量」两个判据，
        // 不写正文、不改召回结果；tagShadow 关着时这一行不出现。
        // 0.25.0 P1：tagRank=shadow 时把「会加什么标签」也记进来（tagRankApplied），供 P0 报表用。
        ...((tagShadowEnabled && payload.tagShadow !== undefined) || tagRankShadow !== null
          ? {
            shadow: {
              ...(tagShadowEnabled && payload.tagShadow !== undefined
                ? {
                  overlapAt5: payload.tagShadow.overlapAt5,
                  tagTop: (payload.tagShadow.tagTop || []).slice(0, 5).map((item) => item && item.id).filter((id) => typeof id === 'string' && id !== ''),
                  typeTop: (payload.tagShadow.typeRoutingTop || []).slice(0, 5),
                }
                : {}),
              ...(tagRankShadow !== null ? { tagRankApplied: tagRankShadow } : {}),
            },
          }
          : {}),
        chars: measure(payload),
        ...(scopeOn
          ? {
            scope: {
              mode: 'on',
              enforced: true,
              includeCrossScope,
              filtered: legacyScopeStats.filtered,
              eligible: legacyScopeStats.eligible,
              byReason: legacyScopeStats.byReason,
            },
          }
          : {}),
      }, usageOptions)
      return payload
      })

      // 记忆线总开关关闭（memoryLine=false，默认）：不返回记忆/经验候选；显式 {skill} 技能加载已在上方独立分支处理。
      if (config.memoryLine === false) {
        return Promise.resolve(findSkillCard(String(args.intent || ''), {})).then((card) => ({
          candidates: [], recent: [], memories: [],
          ...(card === null ? {} : { skillCard: card, skillNote: '技能卡来自全机技能目录的独立词面匹配（不读记忆图/记忆候选）。' }),
          note: card === null
            ? '记忆线总开关已关闭（memoryLine=off）：不返回记忆/经验候选；技能加载请用 engram_recall({skill}) 或技能管理页。'
            : '记忆线总开关已关闭（memoryLine=off）：不返回记忆/经验候选；已按 intent 附一张独立技能卡。',
        })).catch(() => ({ candidates: [], recent: [], memories: [], note: '记忆线总开关已关闭（memoryLine=off）：不返回记忆/经验候选。' }))
      }
      // P4（计划书 §5）：图检索主路径。默认开，但只在 <dataDir>/gam/graph 有数据、
      // 且调用方没显式关掉/没要全库检索时接手；否则落回既有排序。
      const graphEnabled = config.legacyRanking !== true
        && config.graphRetrieval !== false
        && args.all !== true
        && !coldMode
      if (!graphEnabled) return runLegacyRecall()
      const graphLimit = Math.max(1, Math.min(8, Math.trunc(Number(args.limit) || Number(config.recallLimitDefault) || 3)))
      // 0.56.0：技能卡只读主题节点的 procedural；env 用运行时环境过滤（I4），
      // 卡片成品 ≤skillCardChars，不进提示段、不自动注入正文（I1/I2/I3）。
      // 图检索路径独立作用域：运行时环境 + 调用方覆盖（与 legacy 同口径，I4 变体过滤用）。
      const graphCurrentEnv = mergeRuntimeEnv(readRuntimeEnv(config), args.currentEnv)
      const skillCardOptions = {
        enabled: config.skillGraph !== false,
        chars: Number(config.skillCardChars) || 240,
        max: Number(config.skillCardMax) || 1,
        themeScore: Number.isFinite(Number(config.skillCardThemeScore)) ? Number(config.skillCardThemeScore) : 0.28,
        currentEnv: graphCurrentEnv,
      }
      const graphScopeStats = {}
      const graphArgs = {
        dataDir,
        intent: String(args.intent || ''),
        limit: graphLimit,
        now: Date.now(),
        skillCard: skillCardOptions,
        governanceMode: trustMode,
        scopeIsolation: scopeMode,
        workspaceKey: scopeWorkspaceKey,
        sessionId: scopeSessionId,
        includeCrossScope,
        ...(scopeOn ? { scopeStats: graphScopeStats } : {}),
      }

      const finalizeGraphRecall = (graphPayload) => {
        if (graphPayload === null) return runLegacyRecall()
        // 提取即强化：与 legacy 路径同口径，只给命中的经验行加 retrievals；mark 才加 adoptions。
        // 未 mark 时不碰经验库（省一次锁 + readStore），让默认图路径的 P95 不被计数写拖慢。
        // readOnly:true 时即使 mark 也不写（复核/双跑用）。
        let marked = 0
        let adopted = 0
        if (args.mark === true && config.readOnly !== true) {
          withStoreLock(dataDir, () => {
            try {
              const store = readStore(dataDir)
              const recalledIds = new Set(graphPayload.candidates.flatMap((candidate) => (candidate.evidence || []).map((evidence) => evidence.id)))
              for (const row of store.experiences) {
                if (!recalledIds.has(row.id)) continue
                row.retrievals = (Number(row.retrievals) || 0) + 1
                row.adoptions = (Number(row.adoptions) || 0) + 1
                adopted += 1
                marked += 1
              }
              if (marked > 0) writeStore(dataDir, store)
            } catch {
              // 计数写失败不回滚召回：图结果仍然可用，只是本次没记上。
            }
          })
        }
        let pendingSkills = 0
        try {
          pendingSkills = listSkillsCached(dataDir, { onlyLocal: true }).filter((skill) => skill.meta.pendingCommit === true).length
        } catch {
          pendingSkills = 0
        }
        const payload = args.detail === true || config.slimRecall === false
          ? graphPayload
          : slimRecall(graphPayload, { limit: graphLimit })
        if (payload !== null && typeof payload === 'object') {
          payload.pendingSkills = pendingSkills
          if (marked > 0) payload.marked = marked
          if (adopted > 0) payload.adopted = adopted
          if (scopeOn && graphPayload.scope !== undefined) payload.scope = graphPayload.scope
          if (trustMode === 'on' || scopeOn) attachRecallGovernance(payload, graphPayload)
        }
        logUsage(dataDir, {
          tool: 'engram_recall',
          intent: String(args.intent || ''),
          candidates: graphPayload.candidates.length,
          neighbors: graphPayload.neighbor_count,
          hit: graphPayload.candidates.length > 0
            || (Array.isArray(graphPayload.memories) && graphPayload.memories.length > 0)
            || (graphPayload.skillCard !== undefined && graphPayload.skillCard !== null),
          mode: 'graph',
          rankMode: 'graph',
          ...(Array.isArray(graphPayload.memories) && graphPayload.memories.length > 0 ? { memories: graphPayload.memories.length } : {}),
          graphRerank: graphPayload.graph && graphPayload.graph.rerank ? graphPayload.graph.rerank : 'none',
          ...(graphPayload.skillCard === undefined || graphPayload.skillCard === null ? {} : { skillCard: graphPayload.skillCard.slug }),
          ids: graphPayload.candidates.slice(0, 3).map((candidate) => ((candidate.evidence || [])[0] || {}).id).filter(Boolean),
          marked: args.mark === true,
          markedCount: marked,
          chars: measure(payload),
          ...(scopeOn
            ? {
              scope: {
                mode: 'on',
                enforced: true,
                includeCrossScope,
                ...graphScopeStats,
                filtered: graphPayload.scope && typeof graphPayload.scope.filtered === 'number' ? graphPayload.scope.filtered : 0,
              },
            }
            : {}),
        }, usageOptions)
        return payload
      }

      const syncGraph = graphRecallSync(graphArgs)
      if (syncGraph !== null && config.gamRerank !== 'on') return finalizeGraphRecall(syncGraph)
      if (config.gamRerank === 'on') {
        return Promise.resolve(modelsOf())
          .then((models) => graphRecallWithModels({ ...graphArgs, models }))
          .then((graphPayload) => finalizeGraphRecall(graphPayload))
          .catch(() => runLegacyRecall())
      }
      return runLegacyRecall()
    },
  })

  const feedback = defineTool({
    ...FEEDBACK_TOOL,
    output: { schema: OUTPUT_SCHEMA, render: renderJson },
    execute(args = {}) {
      const dataDir = dataDirOf()
      const hasSignal = args.signal !== undefined && args.signal !== null && String(args.signal).trim() !== ''
      // 技能反馈：id 形如 skill:<slug> 时改技能账本，而不是经验条。
      if (String(args.id || '').startsWith('skill:')) {
        if (hasSignal) throw new Error('signal 只适用于经验条目，不能标记技能；技能请用 result（helped / hurt / neutral）')
        // 裸 slug 可能省略套件前缀：解析成真实 id；找不到/有歧义要明确报错（以前静默成功但账本不写）。
        const slug = resolveSkillId(dataDir, String(args.id).slice('skill:'.length))
        if (args.result === 'neutral') {
          return { action: 'skill-neutral', id: args.id, slug, result: 'neutral', hint: 'neutral 不改技能 confidence（没有证据说明更好或更差）。' }
        }
        const out = applySkillOutcome(dataDir, slug, args.result)
        // B-12 ②：真实回执显式标 inferred:false，与弱信号的 inferred:true 分开统计。
        logUsage(dataDir, { tool: 'engram_feedback', id: args.id, result: args.result, skill: slug, confident: out.confident, commit: out.commit, inferred: false }, usageOptions)
        return {
          action: 'skill-feedback',
          id: args.id,
          slug,
          result: args.result,
          confident: out.confident,
          commit: out.commit === true,
          inferred: false,
          hint: args.result === 'hurt'
            ? 'hurt 会拉低 helped 比例：跌出阈值后召回不再只返回技能，具体经验重新可见。'
            : 'helped 累积到 ≥3 次且比例 ≥0.8 后，该技能才会被高确定召回。',
        }
      }
      return withStoreLock(dataDir, () => {
      const store = readStore(dataDir)
      const hasResult = args.result !== undefined && args.result !== null && String(args.result).trim() !== ''
      // 两者都没给时仍交给 applyFeedback，保留旧的 result 必填报错；仅 signal 时跳过用后反馈账。
      const result = hasResult || !hasSignal
        ? applyFeedback(store, args.id, { result: args.result, intent: args.intent, note: args.note }, { eta: config.feedbackEta, decayDays: config.feedbackDecayDays })
        : null
      // P2-2：注入负反馈与用后反馈分账；同时给时先记 G 反馈再记注入账，单次写盘。
      const injection = hasSignal
        ? recordInjectionFeedback(store, args.id, { signal: args.signal, note: args.note, intent: args.intent })
        : null
      if (result !== null || injection !== null) writeStore(dataDir, store)
      const active = visibleExperiences(store)
      const activeRow = (Array.isArray(store.experiences) ? store.experiences : [])
        .find((item) => item !== null && typeof item === 'object' && String(item.id) === String((result || injection).id))
      if (result !== null) {
        logUsage(dataDir, {
          tool: 'engram_feedback',
          id: result.id,
          result: result.result,
          ...(injection === null ? {} : { signal: injection.signal }),
          G_before: result.G_before,
          G_after: result.G_after,
        }, usageOptions)
      } else {
        logUsage(dataDir, {
          tool: 'engram_feedback',
          id: injection.id,
          result: `signal:${injection.signal}`,
          signal: injection.signal,
          G_before: activeRow ? Number(activeRow.G) || 0 : 0,
          G_after: activeRow ? Number(activeRow.G) || 0 : 0,
        }, usageOptions)
      }
      // P1：反馈写库成功后同步图节点治理投影；图里没有该经验节点时 sync 返回 skipped，不建孤儿。
      let gamSync = null
      if (config.gamStore === true && result !== null) {
        gamSync = syncGovernanceForGam(dataDir, activeRow || result, 'feedback')
      }
      // P2-2 审计：只在 GAM 已存在时追加一条 feedback 事件（只追加，不建节点、不重写历史）；失败不回滚主写。
      let gamAudit = null
      if (injection !== null && config.gamStore === true) {
        try {
          if (fs.existsSync(path.join(dataDir, 'gam'))) {
            const auditPayload = {
              injectionFeedback: true,
              experienceId: injection.id,
              signal: injection.signal,
              injectionFeedbackState: injection.injectionFeedback,
            }
            if (typeof args.note === 'string' && args.note.trim() !== '') auditPayload.note = args.note.trim().slice(0, 200)
            if (typeof args.intent === 'string' && args.intent.trim() !== '') auditPayload.intent = args.intent.trim().slice(0, 200)
            const event = getGamStore(dataDir).events.append({ kind: 'feedback', actor: { kind: 'user' }, source: { kind: 'tool' }, payload: auditPayload })
            gamAudit = { ok: true, ...(event && event.id !== undefined ? { eventId: event.id } : {}), ...(event && event.seq !== undefined ? { eventSeq: event.seq } : {}) }
          }
        } catch (error) {
          gamAudit = {
            ok: false,
            error: {
              code: error && error.code ? String(error.code) : 'GAM_AUDIT_FAILED',
              message: clipText(String(error && error.message ? error.message : error), 300),
            },
          }
        }
      }
      // 提示里写实际用的 η：配置改过 feedbackEta 时不能还硬编码 0.35（2026-11-07 验收）。
      const effectiveEta = Number.isFinite(Number(config.feedbackEta)) ? Number(config.feedbackEta) : FEEDBACK_ETA
      const covered = active.filter((item) => item.feedback !== null && typeof item.feedback === 'object'
        && (Number(item.feedback.helped) || 0) + (Number(item.feedback.hurt) || 0) + (Number(item.feedback.neutral) || 0) > 0).length
      if (result === null) {
        return {
          action: 'feedback',
          id: injection.id,
          signal: injection.signal,
          injectionFeedback: injection.injectionFeedback,
          injectionPenalty: injection.penalty,
          injectionGovernanceReason: injection.governanceReason,
          G_before: activeRow ? Number(activeRow.G) || 0 : 0,
          G_after: activeRow ? Number(activeRow.G) || 0 : 0,
          changed: false,
          hint: `已记录注入负反馈（signal=${injection.signal}）：只记注入分账，不改 G、outcome 或 helped/hurt；读侧按 rankPenaltyOf 决定降权/隔离。`,
          feedbackCovered: covered,
          count: active.length,
          ...(gamAudit === null ? {} : { gamAudit }),
        }
      }
      return {
        action: 'feedback',
        ...result,
        ...(injection === null ? {} : {
          signal: injection.signal,
          injectionFeedback: injection.injectionFeedback,
          injectionPenalty: injection.penalty,
          injectionGovernanceReason: injection.governanceReason,
        }),
        hint: result.result === 'neutral'
          ? 'neutral 只计数，G 不变（没有证据说明这条更有效或更差）。'
          : `G ${result.G_before} → ${result.G_after}（EMA η=${effectiveEta}）：下次召回按新回报排序；outcome 仍记的是首次结果。`,
        feedbackCovered: covered,
        count: active.length,
        ...(gamSync === null ? {} : { gamSync }),
        ...(gamAudit === null ? {} : { gamAudit }),
      }
      })
    },
  })

  const consolidateTool = defineTool({
    ...CONSOLIDATE_TOOL,
    output: { schema: OUTPUT_SCHEMA, render: renderJson },
    execute(args = {}) {
      const dataDir = dataDirOf()
      const store = readStore(dataDir)
      const intent = String(args.intent || '').trim()
      if (intent === '') throw new Error('intent 必填')
      const recalled = rankExperiences(store, intent, 8, { context: args.context })
      const draft = deriveSkillDraft(recalled.candidates, {
        intent,
        context: args.context,
        minSamples: args.minSamples,
        name: args.skillName !== undefined ? args.skillName : args.type,
      })
      if (draft === null) {
        return { action: 'skipped', reason: '同族样本不足或无正负对照（需要 ≥3 条，其中 ≥2 正 ≥1 负；全成功/全失败不沉淀）' }
      }
      // 0.51 B-10：正文生成后先过占位词检查，命中（省略号/未留存/emoji）就拒写并留审计痕迹。
      const bodyOverride = typeof args.body === 'string' && args.body.trim() !== '' ? args.body : null
      const lint = lintSkillBody(bodyOverride !== null ? bodyOverride : draft.body)
      if (lint !== null) {
        logUsage(dataDir, {
          tool: 'engram_consolidate',
          event: 'lint-rejected',
          slug: draft.slug,
          hits: lint.hits.join('|'),
        }, usageOptions)
        return { action: 'skipped', reason: `正文未过占位词检查（${lint.hits.join('、')}），未写入技能目录` }
      }
      const made = createSkill(dataDir, {
        ...draft,
        ...(bodyOverride !== null ? { body: bodyOverride } : {}),
      })
      const attached = Array.isArray(args.files) && args.files.length > 0 ? attachSkillFiles(dataDir, made.slug, args.files) : null
      logUsage(dataDir, {
        tool: 'engram_consolidate',
        slug: made.slug,
        derivedFrom: draft.derivedFrom.length,
        commit: made.commit,
        files: attached === null ? 0 : attached.added.length,
      }, usageOptions)
      return {
        action: made.action,
        slug: made.slug,
        derivedFromCount: draft.derivedFrom.length,
        commit: made.commit,
        files: attached === null ? [] : attached.files.map((item) => item.path),
        hint: `技能已写入 .exp/skills/${made.slug}/（归记忆图谱自己管，不写 DSH skills 目录）；${attached === null ? '' : `附件 ${attached.files.length} 个（scripts/）；`}先用 engram_feedback("skill:${made.slug}", "helped") 累积，≥3 次且比例 ≥0.8 后 engram_recall 会只返回它。`,
      }
    },
  })

  const skillAttachTool = defineTool({
    ...SKILL_ATTACH_TOOL,
    output: { schema: OUTPUT_SCHEMA, render: renderJson },
    execute(args = {}) {
      const dataDir = dataDirOf()
      const slug = resolveSkillId(dataDir, args.slug)
      let merged = null
      if (typeof args.body === 'string' && args.body.trim() !== '') {
        const current = readSkillBySlug(dataDir, slug)
        if (current === null) throw new Error(`没有这个技能：${slug}`)
        merged = createSkill(dataDir, {
          slug,
          name: current.name,
          description: current.description,
          body: args.body,
          typeName: current.meta.typeName,
          context: current.meta.context,
          triggers: current.meta.triggers,
        })
      }
      // 先写正文、再挂附件：附件会在正文末尾追加「## 脚本」，反过来会被正文重写覆盖。
      const attached = Array.isArray(args.files) && args.files.length > 0 ? attachSkillFiles(dataDir, slug, args.files) : null
      const skill = readSkillBySlug(dataDir, slug)
      logUsage(dataDir, { tool: 'engram_skill_attach', slug, files: attached === null ? 0 : attached.added.length }, usageOptions)
      return {
        action: 'attached',
        slug,
        files: skill === null ? [] : (skill.meta.files || []).map((item) => item.path),
        bodyUpdated: merged !== null,
        // 只改正文时 attached 为 null，但 createSkill 已经提交过：commit 要按实际来源报。
        commit: attached !== null ? attached.commit === true : (merged !== null && merged.commit === true),
      }
    },
  })

  const typeTool = defineTool({
    ...TYPE_TOOL,
    output: { schema: OUTPUT_SCHEMA, render: renderJson },
    execute(args = {}) {
      const dataDir = dataDirOf()
      return withStoreLock(dataDir, () => {
      const manifest = readManifest(dataDir)
      // 0.38 健壮性：label 前先按 dataDir 加载词表，冷启动（真新进程）也能认到磁盘上已登记的方向/标签。
      try { ensureTagOverrides(dataDir) } catch { /* 坏词表按内建词走 */ }
      const action = String(args.action || '').trim()
      if (action === 'label') {
        const store = readStore(dataDir)
        const row = store.experiences.find((item) => item.id === String(args.id || ''))
        if (row === undefined) throw new Error('经验不存在')
        const existing = normalizeContext(row.context)
        const rawLabels = Array.isArray(args.labels) ? args.labels : (args.labels === undefined || args.labels === null || args.labels === '' ? [] : [args.labels])
        const wanted = rawLabels.map((item) => String(item === undefined || item === null ? '' : item).trim()).filter((item) => item !== '')
        // 手动加标签 = 写入口：命名规则从严（项目实例名/版本/路径/句子一律拒绝，不再静默丢弃）。
        const problems = []
        const resolved = []
        for (const raw of wanted) {
          const check = validateNewTagName(raw)
          if (!check.ok) {
            problems.push(`「${clipText(raw, 40)}」${clipText(check.reason, 120)}`)
            continue
          }
          if (!resolved.some((name) => name.toLowerCase() === check.name.toLowerCase())) resolved.push(check.name)
        }
        if (problems.length > 0) {
          // 0.38：只回显前几条并截断，避免一次塞 100 条超长标签把报错撑到几百 KB。
          const shown = problems.slice(0, 5).join('；')
          const more = problems.length > 5 ? `；等 ${problems.length} 项不合规` : ''
          const error = new Error(`标签不合规：${clipText(shown, 1000)}${more}`)
          error.code = 'invalid'
          throw error
        }
        // 0.38：新标签的面/归属族、方向归属校验、标签上限——全部校验通过再写盘（拒收不留半写）。
        const unknown = resolved.filter((name) => facetOf(name) === null)
        // 0.40：facet 非字符串明确拒（别 String() 把 ['topic'] 强转成 'topic'）。
        if (args.facet !== undefined && args.facet !== null && typeof args.facet !== 'string') {
          const error = new Error('facet 必须是字符串（direction / topic / quality）')
          error.code = 'invalid'
          throw error
        }
        const facet = String(args.facet || '').trim()
        // 0.38：label 指定 facet=direction 时，已登记成别的面（写入即登记常先记成 topic）的标签要纠正成方向，
        // 不能静默丢面；也不能直接报错（调用方明确要登记方向）。
        const reFacet = facet === 'direction'
          ? resolved.filter((name) => {
            const existingFacet = facetOf(name)
            return existingFacet !== null && existingFacet !== 'direction'
          })
          : []
        // 0.38：归属族名非字符串明确拒，别 String() 强转后拿去登记方向。
        if (args.family !== undefined && args.family !== null && typeof args.family !== 'string') {
          const error = new Error('方向归属族必须是非空字符串（family）')
          error.code = 'invalid'
          throw error
        }
        // 0.38：用原始串校验（含不可见字符/BOM）——String().trim() 会把首尾 BOM 吃掉，导致六入口口径不一致。
        // 纯空白（无不可见符）留给下面报「必须给 family」；纯不可见符（如 U+FEFF）走校验器的「族名不能为空」。
        if (typeof args.family === 'string' && args.family !== '') {
          // 0.39：先剥掉标准空白（\t\n\r 也是 \p{Cc}），纯空白仍报「必须给 family」；只剩非空白不可见符才走校验器。
          const withoutBlank = args.family.replace(/[\t\n\r]/gu, '')
          const plainBlank = args.family.trim() === '' && !FAMILY_INVISIBLE_RE.test(withoutBlank)
          if (!plainBlank) validateFamilyName(args.family)
        }
        const labelFamily = String(args.family || '').trim()
        // 0.40：facet 只要传了就必须是可见面——action 一律拒（哪怕标签已登记，不能把 action 词写回 context）。
        if (facet !== '' && !TAG_VISIBLE_FACETS.includes(facet)) {
          const facetHint = facet === 'action' ? '（action 面已收敛：族即动作，族内场景用 direction）' : ''
          const error = new Error(`facet 取 ${TAG_VISIBLE_FACETS.map((key) => `${key}(${TAG_FACET_LABELS[key]})`).join(' / ')}${facetHint}`)
          error.code = 'invalid'
          throw error
        }
        if (unknown.length > 0 && !TAG_VISIBLE_FACETS.includes(facet)) {
          // 0.40：action 面已收敛，不能把它列成合法面；传 action 时给迁移提示。
          const facetHint = String(facet || '') === 'action' ? '（action 面已收敛：族即动作，族内场景用 direction）' : ''
          const error = new Error(`新标签 ${unknown.map((name) => `「${name}」`).join('')} 必须指定面：facet 取 ${TAG_VISIBLE_FACETS.map((key) => `${key}(${TAG_FACET_LABELS[key]})`).join(' / ')}${facetHint}`)
          error.code = 'invalid'
          throw error
        }
        // 0.38：方向标签（新登记，或把已登记成 topic 的词纠正成方向）都必须带合法且已登记的族归属（拍板⑤）。
        if (facet === 'direction' && (unknown.length > 0 || reFacet.length > 0)) {
          if (labelFamily === '') {
            const error = new Error('登记方向标签必须给 family（这个方向属于哪个动作族）')
            error.code = 'invalid'
            throw error
          }
          validateFamilyName(labelFamily)
          if (!familyIsKnown(store, dataDir, labelFamily)) {
            const error = new Error(`方向归属族「${labelFamily}」未登记：先用该族记一条经验，或 engram_family create 登记族`)
            error.code = 'invalid'
            throw error
          }
        }
        // 方向归属族必须与经验行族一致（已登记方向 + 本次要登记的新方向都算）。
        const rowFamily = normalizeFamilyName(row.family)
        const dirFamilyOfResolved = (name) => {
          if (facetOf(name) === 'direction') return directionFamilyOf(name)
          if ((unknown.includes(name) || reFacet.includes(name)) && facet === 'direction') return labelFamily
          return null
        }
        for (const name of resolved) {
          const dirFamily = dirFamilyOfResolved(name)
          if (dirFamily !== null && rowFamily !== '' && normalizeFamilyName(dirFamily) !== rowFamily) {
            const error = new Error(`方向「${name}」属于族「${dirFamily}」，与这条经验的族「${rowFamily}」不符`)
            error.code = 'invalid'
            throw error
          }
        }
        // 0.40：手动 label 也不得把 action 面标签写回 context（与 engram_record 剥 action 标签同口径）。
        const merged = [...new Set([...existing, ...resolved])].filter((name) => facetOf(name) !== 'action')
        if (merged.length > 8) {
          const error = new Error('标签最多 8 个，请先删掉一些旧标签')
          error.code = 'invalid'
          throw error
        }
        // 全部校验通过，才登记新标签（拒收不留词表半写）。
        for (const name of unknown) saveTagOverride(dataDir, { name, facet, description: args.tagDescription, family: facet === 'direction' ? labelFamily : '' })
        // 0.38：把已登记成非方向的词纠正成方向（label 明确指定 facet=direction）。
        for (const name of reFacet) updateTagFacet(dataDir, { name, facet: 'direction', family: labelFamily })
        row.context = normalizeContext(merged)
        writeStore(dataDir, store)
        const check = validateTagSet(row.context)
        return {
          action,
          id: row.id,
          labels: row.context,
          tags: row.context,
          tagWarning: check.warning === '' ? undefined : check.warning,
        }
      }
      if (action === 'labels') {
        const store = readStore(dataDir)
        const labels = tagCatalog(store, { limit: 60, dataDir })
        return { action, labels, total: labels.length }
      }
      // T4：list/create 只读 manifest（stats.tasksByType 提供唯一任务数），不加载全量经验。
      // merge/delete/assign/rename 要动经验行或引用名，仍走全量（写路径等 task-6 的 writeTypeShards 能力）。
      let catalogTypes = null
      let result = null
      if (manifest !== null) {
        if (action === 'list') {
          const types = typesFromManifest(manifest)
          if (types !== null) {
            catalogTypes = manifest.types
            result = { action, types }
          }
        } else if (action === 'create') {
          const typeStore = {
            version: manifest.version,
            types: (Array.isArray(manifest.types) ? manifest.types : []).map((type) => ({ ...type })),
            experiences: [],
          }
          const type = createType(typeStore, args.name, args.typeDescription !== undefined ? args.typeDescription : args.description)
          // 新类型是空簇：用 cluster.js 的同一套 ensureClusters 生成，别在 tools 里拼 cluster 结构。
          const cluster = ensureClusters({ types: [type], experiences: [] })[0]
          writeTypeShards(dataDir, manifest, {
            types: typeStore.types,
            clusters: [...(Array.isArray(manifest.clusters) ? manifest.clusters : []), cluster],
            touchedTypeIds: [type.id],
            rowsByType: { [type.id]: [] },
          })
          catalogTypes = typeStore.types
          // 空分类需要落一个带 created:true 的目录，重建时才能保留（R3 缺陷）。
          if (hasFamilyLayout(dataDir)) markFamilyTypeCreated(dataDir, type.id, type.name)
          result = { action, created: type.name, typeId: type.id }
        }
      }
      if (result !== null) {
        logUsage(dataDir, {
          tool: 'engram_type',
          op: action,
          target: String(args.name || args.id || args.newName || ''),
        }, usageOptions)
        result.typeCount = catalogTypes.filter((type) => type.system !== true && type.id !== 'ty_other').length
        result.typeLimit = Math.max(1, Math.trunc(Number(config.maxTypes) || 24))
        return result
      }
      // 回退：无 manifest / stats 缺 tasksByType / rename·merge·delete·assign —— 仍走全量。
      const store = readStore(dataDir)
      if (action === 'list') {
        result = { action, types: listTypes(store) }
      } else if (action === 'create') {
        const type = createType(store, args.name, args.typeDescription !== undefined ? args.typeDescription : args.description)
        result = { action, created: type.name, typeId: type.id }
      } else if (action === 'rename') {
        const renamed = renameType(store, args.name, args.newName, args.typeDescription !== undefined ? args.typeDescription : args.description)
        result = { action, from: renamed.oldName, to: renamed.type.name }
      } else if (action === 'merge') {
        result = { action, ...mergeTypes(store, args.names, args.newName, args.typeDescription !== undefined ? args.typeDescription : args.description) }
      } else if (action === 'delete') {
        result = { action, ...deleteType(store, args.name) }
      } else if (action === 'assign') {
        result = { action, ...assignType(store, args.id, args.name) }
      } else {
        throw new Error(`不支持的类型动作：${action}`)
      }
      writeStore(dataDir, store)
      reconcileFamilyTypeDirs(dataDir, store)
      logUsage(dataDir, {
        tool: 'engram_type',
        op: action,
        target: String(args.name || args.id || args.newName || ''),
      }, usageOptions)
      result.typeCount = store.types.filter((type) => type.system !== true && type.id !== 'ty_other').length
      result.typeLimit = Math.max(1, Math.trunc(Number(config.maxTypes) || 24))
      return result
      })
    },
  })

  const familyTool = defineTool({
    ...FAMILY_TOOL,
    output: { schema: OUTPUT_SCHEMA, render: renderJson },
    execute(args = {}) {
      const dataDir = dataDirOf()
      return withStoreLock(dataDir, () => {
        const action = String(args.action || '').trim()
        const registry = readFamilyRegistry(dataDir)
        // 0.38 健壮性：assign 摘方向前先加载词表，冷启动也能认出磁盘上已登记的方向。
        try { ensureTagOverrides(dataDir) } catch { /* 坏词表按内建词走 */ }
        // 0.38：词表不可读（坏 JSON / 被目录占用）时改族会断掉方向归属（迁不了也告不出），
        // 先修复词表再 rename/merge，别把行改成新族、方向还挂旧族。
        if ((action === 'rename' || action === 'merge') && wordlistUnreadable(dataDir)) {
          throw new Error('词表不可读（tag-registry.json 是坏 JSON 或被目录占用）：先修复词表再改族，否则方向归属会断')
        }
        // 0.35：删族前先看对象链是否还引用它（定稿 §10-3：拒删）。
        if (action === 'delete') {
          const name = normalizeFamilyName(args.family)
          const refs = chainReferences(readObjects(dataDir), familyIdSetOf(registry, name))
          if (refs.length > 0) {
            const first = refs[0]
            throw new Error(`族「${name}」还被 ${refs.length} 处对象链引用（如对象「${first.object}」第 ${first.chainIndex} 条链），先把链里的引用改掉再删`)
          }
        }
        // 0.39：list query 只读 manifest.buckets（不读分片）——族多了也快。
        if (action === 'list' && typeof args.query === 'string' && args.query.trim() !== '') {
          let buckets = null
          try { buckets = (readManifest(dataDir) || {}).buckets } catch { buckets = null }
          const queryResult = searchFamiliesByBuckets(buckets, args.query)
          if (queryResult !== null) {
            for (const item of queryResult.families) {
              const id = familyIdByName(registry, item.family)
              if (id !== '') item.id = id
            }
            return queryResult
          }
        }
        const store = readStore(dataDir)
        // 0.38：create/assign 的目标族名先把旧名归一到当前族名，别把旧名复活成幽灵族（同一 id 出现两次）。
        let managedArgs = args
        let retiredNote = ''
        if ((action === 'create' || action === 'assign') && typeof args.family === 'string') {
          const canonical = canonicalFamilyName(registry, args.family)
          if (canonical !== normalizeFamilyName(args.family)) {
            retiredNote = `族名「${clipText(args.family)}」已并入「${clipText(canonical)}」`
            managedArgs = { ...args, family: canonical }
          }
        }
        // 0.39：create 的「是否首次」要含已登记的空族——第二次 create 同一空族应为 created:false。
        const createdBefore = action === 'create' ? readCreatedFamilies(dataDir) : []
        const { result, changed } = manageFamilies(store, action, managedArgs)
        if (changed) writeStore(dataDir, store)
        // 0.39：只读的 list 不写盘——只有改族动作才同步空族登记表。
        if (action === 'create' || action === 'rename' || action === 'merge' || action === 'assign' || action === 'delete') {
          syncCreatedFamilies(dataDir, action, managedArgs, result)
        }
        if (action === 'create' && result.created === true && createdBefore.includes(normalizeFamilyName(result.family))) {
          result.created = false
        }
        if (retiredNote !== '') result.note = result.note ? `${result.note}；${retiredNote}` : retiredNote
        // 族稳定 id 跟着 rename/merge 走：rename 只改 name，merge 把来源 id 记进目标别名。
        const beforeRegistry = JSON.stringify(registry)
        try {
          if (action === 'create') {
            const name = result.family || args.family || ''
            if (normalizeFamilyName(name) !== '') ensureFamilyEntry(registry, name)
          } else if (action === 'rename') {
            renameFamilyEntry(registry, args.family, result.target || args.newName || '')
          } else if (action === 'merge') {
            mergeFamilyEntries(registry, args.names, result.target || args.newName || '')
          } else if (action === 'delete') {
            dropFamilyEntry(registry, result.family || args.family || '')
          } else if (action === 'assign') {
            const name = result.target || args.family || ''
            if (normalizeFamilyName(name) !== '') ensureFamilyEntry(registry, name)
          }
        } catch (error) {
          // id 注册表同步失败要当场报出来：静默失败会让链里的族 id 变成悬空引用。
          throw new Error(`族 id 注册表同步失败：${error && error.message ? error.message : error}`)
        }
        if (JSON.stringify(registry) !== beforeRegistry) writeFamilyRegistry(dataDir, registry)
        // 0.38：族改名/合并后同步迁移方向归属（否则合法方向会被判跨族拒记）。
        if (action === 'rename') {
          remapDirectionFamily(dataDir, [[args.family, result.target || args.newName || '']])
        } else if (action === 'merge') {
          const mergeTarget = result.target || args.newName || ''
          remapDirectionFamily(dataDir, (Array.isArray(args.names) ? args.names : []).map((name) => [name, mergeTarget]))
        }
        // 词表文件被目录占用时读不到方向，迁移会静默 0 条——回执要明确告警，别让调用方以为迁了。
        if ((action === 'rename' || action === 'merge') && wordlistUnreadable(dataDir)) {
          result.directionWarning = '词表不可读（tag-registry.json 不是文件），方向归属未迁移；先修复词表文件再重试'
        }
        // 0.38：assign 到另一族时摘掉了跨族方向——回执明确点出摘了哪些，不静默丢标签。
        if (action === 'assign' && Array.isArray(result.droppedDirections) && result.droppedDirections.length > 0) {
          const dropped = result.droppedDirections
          result.droppedDirections = dropped.slice(0, 10).map((name) => clipText(name, 40))
          result.directionWarning = `指派到族「${clipText(result.target, 40)}」时摘除了不属于该族的方向：${result.droppedDirections.join('、')}`
        }
        if (action === 'list' && Array.isArray(result.families)) {
          // 0.39：query 模式保持模糊搜的 score 顺序，不并入空族、不再按 count 重排（count 只在同分时做次序）。
          const queryMode = typeof args.query === 'string' && args.query.trim() !== ''
          if (!queryMode) {
            for (const family of readCreatedFamilies(dataDir)) {
              if (!result.families.some((item) => item.family === family)) result.families.push({ family, count: 0 })
            }
            result.families.sort((a, b) => (b.count - a.count) || (a.family < b.family ? -1 : 1))
          }
          for (const item of result.families) {
            const id = familyIdByName(registry, item.family)
            if (id !== '') item.id = id
          }
        }
        // 0.38：超长来源族名/名单/目标名进回执前截断（避免 10 万字符撑爆回执）。
        if (Array.isArray(result.sources)) result.sources = result.sources.slice(0, 20).map((name) => clipText(name, 40))
        if (typeof result.target === 'string') result.target = clipText(result.target, 40)
        if (typeof result.family === 'string') result.family = clipText(result.family, 40)
        return result
      })
    },
  })

  const objectTool = defineTool({
    ...OBJECT_TOOL,
    output: { schema: OUTPUT_SCHEMA, render: renderJson },
    execute(args = {}) {
      const dataDir = dataDirOf()
      const action = String(args.action || '').trim().toLowerCase()
      if (!['create', 'append', 'branch', 'show', 'list', 'delete'].includes(action)) {
        throw new Error(`action 只能是 create / append / branch / show / list / delete，收到：${action || '(空)'}`)
      }
      return withStoreLock(dataDir, () => {
        const registry = readFamilyRegistry(dataDir)
        // 0.38 健壮性：对象步方向校验前先加载词表，冷启动也能认到磁盘上已登记的方向。
        try { ensureTagOverrides(dataDir) } catch { /* 坏词表按内建词走 */ }
        let registryDirty = false
        const resolveFamily = (name) => {
          // 0.38：先对原始族名做完整校验（含不可见字符），再按归一名查 id——已登记的族也要校验，
          // 否则带 BOM 的「写\ufeff断言」会被归一成「写断言」静默复用。
          validateFamilyName(name)
          // 0.38：旧族名（改名/合并前）由 familyIdByName 的 retired 命中直接解析到新族 id，不重建旧族。
          const id = familyIdByName(registry, name)
          if (id !== '') return id
          registryDirty = true
          return ensureFamilyEntry(registry, name)
        }
        // 0.38：方向解析器——必须是该族已登记的方向标签（拍板⑤），否则抛错。
        const resolveDirection = (familyName, direction) => {
          const check = validateDirectionForFamily(direction, familyName)
          if (!check.ok) throw new Error(check.reason)
          return check.name
        }
        const hintViews = (obj) => promotionHints(obj).map((hint) => ({
          ...hint,
          steps: (hint.steps || []).map((id) => {
            const ref = resolveFamilyRef(registry, id)
            return ref === null ? '(族已删除)' : ref.name
          }),
        }))
        const objects = readObjects(dataDir)
        const requireObject = (key) => {
          const found = findObject(objects, key)
          if (found === null) throw new Error(`没有这个对象：${clipText(String(key || '').trim() || '(空)', 40)}；先 create`)
          return found
        }
        let result = null
        if (action === 'list') {
          const items = objects.map((obj) => {
            const hints = hintViews(obj)
            const families = new Set()
            const walk = (steps, depth = 0) => {
              if (depth > 64) return
              for (const step of Array.isArray(steps) ? steps : []) {
                if (step === null || typeof step !== 'object') continue
                const ref = resolveFamilyRef(registry, step.familyId)
                if (ref !== null) families.add(ref.name)
                for (const branch of Array.isArray(step.branches) ? step.branches : []) walk(branch && branch.steps, depth + 1)
              }
            }
            for (const chain of Array.isArray(obj.chains) ? obj.chains : []) walk(chain.steps)
            const item = {
              id: obj.id,
              object: obj.object,
              chains: obj.chains.length,
              families: [...families],
              lastAt: obj.chains.length > 0 ? obj.chains[obj.chains.length - 1].at : '',
            }
            if (hints.length > 0) item.hints = hints
            return item
          })
          // 0.41：按关键词/任务描述模糊搜对象（对象名 + 链的步：族名/方向/note），复用 kernel 的 token/bigram 双信号。
          // query 截到 200 码点、签名只算一次（10 万字符 query 不放大成 200×超长集合）。
          const queryText = typeof args.query === 'string' ? Array.from(args.query.trim()).slice(0, 200).join('') : ''
          if (queryText !== '') {
            const wantSig = stateSignature({ tokens: tokenize(queryText), artifacts: [], cgrams: cjkBigrams(queryText.toLowerCase()) })
            const wantMain = new Set([...wantSig.tokens, ...wantSig.artifacts])
            const byId = new Map(objects.map((obj) => [obj.id, obj]))
            const scored = items
              .map((item) => {
                const obj = byId.get(item.id) || {}
                const parts = [item.object, ...(item.families || [])]
                const walk = (steps, depth = 0) => {
                  if (depth > 64) return
                  for (const step of Array.isArray(steps) ? steps : []) {
                    if (step === null || typeof step !== 'object') continue
                    parts.push(String(step.direction || ''), String(step.note || ''))
                    for (const branch of Array.isArray(step.branches) ? step.branches : []) walk(branch && branch.steps, depth + 1)
                  }
                }
                for (const chain of Array.isArray(obj.chains) ? obj.chains : []) walk(chain.steps)
                const text = parts.join(' ')
                const haveSig = stateSignature({ tokens: tokenize(text), artifacts: [], cgrams: cjkBigrams(text.toLowerCase()) })
                const haveMain = new Set([...haveSig.tokens, ...haveSig.artifacts])
                return { ...item, score: 0.75 * jaccard(wantMain, haveMain) + 0.25 * jaccard(wantSig.grams, haveSig.grams) }
              })
              .filter((item) => item.score > 0)
              .sort((a, b) => b.score - a.score)
              .slice(0, 5)
            result = { action, count: scored.length, total: items.length, query: queryText, objects: scored }
          } else {
            result = { action, count: items.length, objects: items }
          }
        } else if (action === 'show') {
          const obj = requireObject(args.object)
          result = { action, ...objectView(obj, registry), hints: hintViews(obj) }
        } else if (action === 'delete') {
          const obj = requireObject(args.object)
          objects.splice(objects.indexOf(obj), 1)
          writeObjects(dataDir, objects)
          result = { action, deleted: obj.object, id: obj.id, remaining: objects.length }
        } else if (action === 'create') {
          const steps = buildSteps(args.chain, resolveFamily, { resolveDirection })
          const obj = createObject(objects, args.object, steps, { note: args.note })
          writeObjects(dataDir, objects)
          result = { action, id: obj.id, object: obj.object, chains: obj.chains.length, steps: steps.length }
        } else if (action === 'append') {
          const obj = requireObject(args.object)
          const steps = buildSteps(args.chain, resolveFamily, { resolveDirection })
          let at = null
          if (args.chainIndex === undefined || args.chainIndex === null || String(args.chainIndex).trim() === '') {
            at = appendChain(obj, steps, { note: args.note })
          } else {
            for (const step of steps) at = appendToObject(obj, { chainIndex: args.chainIndex, stepPath: args.stepPath, step, note: args.note })
          }
          writeObjects(dataDir, objects)
          result = { action, id: obj.id, object: obj.object, chains: obj.chains.length, at }
        } else if (action === 'branch') {
          const obj = requireObject(args.object)
          const steps = buildSteps(args.steps, resolveFamily, { resolveDirection })
          const added = addBranch(obj, { chainIndex: args.chainIndex, stepPath: args.stepPath, when: args.when, steps, result: args.result })
          writeObjects(dataDir, objects)
          result = { action, id: obj.id, object: obj.object, ...added }
        }
        if (registryDirty) writeFamilyRegistry(dataDir, registry)
        logUsage(dataDir, { tool: 'engram_object', op: action, target: String(args.object || '') }, usageOptions)
        return result
      })
    },
  })

  const reviewTool = defineTool({
    ...REVIEW_TOOL,
    output: { schema: OUTPUT_SCHEMA, render: renderJson },
    execute(args = {}) {
      const dataDir = dataDirOf()
      const action = String(args.action || '').trim().toLowerCase()
      if (!REVIEW_ACTIONS.includes(action)) {
        throw new Error(`action 只能是 ${REVIEW_ACTIONS.join(' / ')}，收到：${action || '(空)'}`)
      }
      if (action === 'due') {
        const store = readStore(dataDir)
        const limit = Math.max(1, Math.min(50, Math.trunc(Number(args.limit) || 20)))
        const dueAll = dueReviewRows(store, { limit: 50 })
        const skillsAll = listSkills(dataDir)
          .map((skill) => ({ skill, meta: lifecycleMetaOf(skill.meta) }))
          .filter((item) => item.meta.reviewDue || item.meta.lifecycle === 'stale')
          .sort((left, right) => String(left.meta.reviewAfter || '').localeCompare(String(right.meta.reviewAfter || '')))
        const due = dueAll.slice(0, limit)
        const skills = skillsAll.slice(0, Math.max(0, limit - due.length))
          .map(({ skill, meta }) => ({
            id: `skill:${skill.id}`,
            slug: skill.id,
            name: skill.name,
            lifecycle: meta.lifecycle,
            volatility: meta.volatility,
            freshness: meta.freshness,
            lastVerifiedAt: meta.lastVerifiedAt,
            reviewAfter: meta.reviewAfter,
            reviewDue: meta.reviewDue,
          }))
        logUsage(dataDir, { tool: 'engram_review', op: 'due', due: due.length, skills: skills.length }, usageOptions)
        return {
          action,
          total: due.length + skills.length,
          rows: due.map(({ row, meta }) => ({
            id: row.id,
            intent: row.intent,
            action: row.action,
            typeName: row.typeName,
            lifecycle: meta.lifecycle,
            volatility: meta.volatility,
            freshness: meta.freshness,
            lastVerifiedAt: meta.lastVerifiedAt,
            reviewAfter: meta.reviewAfter,
            reviewDue: meta.reviewDue,
          })),
          skills,
        }
      }
      const id = String(args.id || '').trim()
      if (id === '') throw new Error('缺少 id（经验 id 或 skill:<slug>）')
      const note = String(args.note || '').replace(/\s+/gu, ' ').trim().slice(0, REVIEW_NOTE_LIMIT)
      const reason = String(args.reason || '').trim()
      const reviewAfterInput = checkedIsoDate(args.reviewAfter, 'reviewAfter')
      if (id.startsWith('skill:')) {
        const slug = resolveSkillId(dataDir, id.slice('skill:'.length))
        const skill = readSkillBySlug(dataDir, slug)
        if (skill === null) throw new Error(`没有这个技能：${slug}`)
        const skillLife = lifecycleMetaOf(skill.meta)
        if (skill.meta.retired_at && (action === 'verify' || action === 'stale')) throw new Error('技能已退休，先 revive 再复核')
        if (action === 'revive' && !skill.meta.retired_at && !skill.meta.stale_at && !skillLife.reviewDue) throw new Error('技能当前不是 retired/stale/到期，不需要 revive')
        if (action === 'revive' && note === '') throw new Error('revive 需要 note 说明理由')
        const effectiveReason = REVIEW_REASONS.includes(reason) ? reason : 'manual'
        const now = new Date()
        const nowIso = now.toISOString()
        const effectiveVolatility = normalizeVolatility(args.volatility) || skill.meta.volatility || 'perishable'
        const patch = {
          ...(args.volatility !== undefined ? { volatility: args.volatility } : {}),
          ...(args.appliesTo !== undefined ? { appliesTo: args.appliesTo } : {}),
          ...(reviewAfterInput !== undefined ? { reviewAfter: reviewAfterInput } : {}),
          ...(note === '' ? {} : { review_note: note }),
        }
        if (action === 'verify') {
          patch.lastVerifiedAt = nowIso
          patch.reviewAfter = reviewAfterInput || nextReviewAfter(now, effectiveVolatility)
          patch.verifiedBy = 'manual'
          patch.stale_at = null
          patch.stale_reason = null
        } else if (action === 'stale') {
          patch.stale_at = nowIso
          patch.stale_reason = effectiveReason
        } else if (action === 'retire') {
          patch.retired_at = nowIso
          patch.retired_reason = effectiveReason
          patch.stale_at = null
          patch.stale_reason = null
        } else if (action === 'revive') {
          patch.retired_at = null
          patch.retired_reason = null
          patch.stale_at = null
          patch.stale_reason = null
          patch.lastVerifiedAt = nowIso
          patch.verifiedBy = 'manual'
          patch.reviewAfter = reviewAfterInput || nextReviewAfter(now, effectiveVolatility)
        }
        const out = updateSkillMeta(dataDir, slug, patch)
        logUsage(dataDir, { tool: 'engram_review', op: action, id, slug, volatility: effectiveVolatility }, usageOptions)
        return { action, id, slug, commit: out.commit, ...out.lifecycle }
      }
      return withStoreLock(dataDir, () => {
        const store = readStore(dataDir)
        const out = reviewExperience(store, id, { ...args, action }, { now: new Date() })
        if (out.ok !== true) throw new Error(out.error || '复核失败')
        writeStore(dataDir, store)
        // P1：复核写库成功后同步图节点治理投影；失败只记 gamSync，不回滚复核。
        let gamSync = null
        if (config.gamStore === true) {
          const reviewRow = (Array.isArray(store.experiences) ? store.experiences : [])
            .find((item) => item !== null && typeof item === 'object' && String(item.id) === String(id))
          gamSync = syncGovernanceForGam(dataDir, reviewRow || out.row || out.experience || { id }, 'review')
        }
        logUsage(dataDir, {
          tool: 'engram_review',
          op: action,
          id,
          volatility: out.meta.volatility,
          lifecycle: out.meta.lifecycle,
        }, usageOptions)
        return {
          action,
          id,
          lifecycle: out.meta.lifecycle,
          volatility: out.meta.volatility,
          freshness: out.meta.freshness,
          lastVerifiedAt: out.meta.lastVerifiedAt,
          reviewAfter: out.meta.reviewAfter,
          reviewDue: out.meta.reviewDue,
          staleAt: out.meta.staleAt,
          retiredAt: out.meta.retiredAt,
          ...(gamSync === null ? {} : { gamSync }),
        }
      })
    },
  })

  // M4 is opt-in through trusted dependency injection. Existing nine tools keep
  // exactly their old behavior when config.m4Nomination is absent. Core only
  // accepts an already composed executor; plugin.js injects the one owned by
  // the governed runtime, so this module never imports M4 or persistence code.
  const nominationConfig = config && config.m4Nomination
  const nominationService = nominationConfig && typeof nominationConfig.execute === 'function'
    ? nominationConfig
    : null
  const nominateTool = nominationService ? defineTool({
    ...NOMINATE_TOOL,
    output: { schema: OUTPUT_SCHEMA, render: renderJson },
    async execute(args = {}, exec) {
      try {
        return await nominationService.execute(args, exec)
      } catch {
        return { status: 'rejected', memory_id: null, candidate_id: null, message: '提名未受理；未写入或保护任何记忆。' }
      }
    },
  }) : null

  // 失败调用也要留痕：否则「调用次数」的分母只含成功调用，使用率会被高估。
  // 成功行由各工具自己写（带业务字段）；这里只兜异常。
  // 注意：必须把宿主执行上下文 exec 原样透传（tool.execute(args, exec)），
  // 否则 engram_record/engram_recall 拿不到 agent.session.header.cwd 与 agent.id（B7）。
  const tools = [record, recall, feedback, consolidateTool, skillAttachTool, typeTool, familyTool, objectTool, reviewTool]
  if (nominateTool) tools.push(nominateTool)
  const guarded = tools.map((tool) => ({
    ...tool,
    execute(args = {}, exec) {
      try {
        return tool.execute(args, exec)
      } catch (error) {
        logUsage(dataDirOf(), {
          tool: tool.name,
          ok: false,
          error: String((error && error.message) || error).slice(0, 120),
        }, usageOptions)
        throw error
      }
    },
  }))
  return guarded
}

/** 供外部（如管理/调试）复用的回报推断。 */
export { scoreOf }
