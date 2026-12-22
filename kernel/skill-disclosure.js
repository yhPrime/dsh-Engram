/**
 * 技能渐进式披露（dsh-engram 技能线独立，MIT）。
 *
 * 从全机技能来源（kernel/skill-source.js）按 slug 取正文，并复用既有 T2 分节算法：
 * 必需/安全/硬约束段永不省略；其余按 intent 选最多 2 段；省略章节只给索引与 hash；
 * load:true 才返回全文。本模块不读记忆候选、不依赖记忆线开关或图召回。
 */
import { renderSkillSections } from './skills.js'
import { loadSkillBySlug, readSkillSource } from './skill-source.js'

/** 列出披露层可见的技能（默认只列 loadable）。 */
export async function listDisclosureSkills(options = {}) {
  const source = await readSkillSource(options)
  return source.skills
    .filter((row) => options.includeUnloadable === true || row.loadable)
    .map((row) => ({
      slug: row.slug,
      name: row.name,
      declaredName: row.declaredName,
      description: row.description,
      rootKey: row.rootKey,
      rootLabel: row.rootLabel,
      scope: row.scope,
      loadable: row.loadable,
      enabled: row.enabled,
      winner: row.winner,
    }))
}

/**
 * 按 slug 做一次渐进式披露读取。
 * @param {string} slug
 * @param {{ intent?: string, load?: boolean, maxOptional?: number, minChars?: number, projectCwds?: string[], registeredWorkspaces?: string[] }} [options]
 * @returns {Promise<null | { slug: string, name: string, description: string, path: string, rootKey: string, rootLabel: string, scope: string, body: string, full: boolean, omitted: string[], sections: object | null }>}
 */
export async function discloseSkillFromSource(slug, options = {}) {
  const intent = String(options.intent === undefined || options.intent === null ? '' : options.intent)
  const load = options.load === true
  const skill = await loadSkillBySlug(slug, options)
  if (skill === null) return null
  const base = {
    slug: skill.slug,
    name: skill.name,
    declaredName: skill.declaredName,
    description: skill.description,
    path: skill.path,
    rootKey: skill.rootKey,
    rootLabel: skill.rootLabel,
    scope: skill.scope,
  }
  if (load) return { ...base, body: skill.body, full: true, omitted: [], sections: null }
  const rendered = renderSkillSections(skill.body, { intent, maxOptional: options.maxOptional, minChars: options.minChars })
  const omitted = Array.isArray(rendered.omitted) ? rendered.omitted : []
  const body = rendered.full || omitted.length === 0
    ? rendered.body
    : rendered.body + '\n\n（其余章节已省略：' + omitted.join('、') + '；用 load:true 取全文）'
  return {
    ...base,
    body,
    full: rendered.full === true,
    omitted,
    sections: {
      given: rendered.sections,
      omitted,
      sectionHashes: rendered.sectionHashes,
      bodyHash: rendered.bodyHash,
      loadHint: '要全文：load:true。',
    },
  }
}

/**
 * 独立技能卡检索：只用全机技能目录的词面匹配，不读 GAM 记忆图/记忆候选。
 * 返回至多一张 ≤ maxChars 的卡片；无命中返回 null。
 */
export async function findSkillCard(intent, options = {}) {
  const text = String(intent === undefined || intent === null ? '' : intent).trim()
  if (text === '') return null
  const words = text.toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/u).filter((w) => w.length >= 2)
  if (words.length === 0) return null
  const source = await readSkillSource(options)
  const scored = []
  for (const row of source.skills) {
    if (!row.loadable || !row.enabled) continue
    const hay = (row.slug + ' ' + row.declaredName + ' ' + row.description).toLowerCase()
    let hits = 0
    for (const word of new Set(words)) if (hay.includes(word)) hits += 1
    if (hits > 0) scored.push({ row, hits })
  }
  if (scored.length === 0) return null
  scored.sort((a, b) => b.hits - a.hits || (b.row.winner ? 1 : 0) - (a.row.winner ? 1 : 0) || a.row.slug.localeCompare(b.row.slug))
  const best = scored[0].row
  const maxChars = Math.max(120, Number(options.maxChars) || 240)
  const oneLiner = String(best.description || '').replace(/\s+/gu, ' ').trim()
  const head = '技能卡｜' + best.slug + '：'
  const suffix = '[锚点 全机技能｜展开：engram_recall({skill:"' + best.slug + '",load:true})]'
  let room = Math.max(0, maxChars - head.length - suffix.length)
  let textOut = head + oneLiner.slice(0, room) + suffix
  if (textOut.length > maxChars) textOut = textOut.slice(0, maxChars - 1) + '…'
  return { text: textOut, slug: best.slug, chars: textOut.length, source: { kind: 'all-machine', rootKey: best.rootKey, rootLabel: best.rootLabel, path: best.path } }
}
