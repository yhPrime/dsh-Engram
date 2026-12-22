/**
 * 技能来源层（dsh-engram 技能线独立，MIT）。
 *
 * 复用移植的 @michengai/dsh-skills-manager v1.5.19 扫描内核（Apache-2.0，见
 * vendor/dsh-skills-manager/PROVENANCE.md）读取全机多 Agent 技能目录：
 * DSH 官方全局/项目、公共 Agent、Codex、WorkBuddy 等既有来源 + 自定义来源。
 * 与记忆线完全解耦：不读 GAM 候选、不依赖 graphRetrieval / passiveRecall 开关；
 * 对第三方来源只读，不改任何文件。
 */
import { state, skillDetail } from '../vendor/dsh-skills-manager/lib/core.js'

function scopeOf(root) {
  if (root === null || root === undefined) return 'global'
  if (root.scope === 'project') return 'project'
  if (root.kind === 'preset') return 'preset'
  return 'global'
}

function skillRowOf(root, entry) {
  const declared = String(entry.declaredName || '')
  const slug = String(entry.canonicalName || declared || entry.name || '')
  return {
    slug,
    name: String(entry.name || slug),
    declaredName: declared,
    description: String(entry.description || ''),
    path: String(entry.path || ''),
    rootKey: String(root && root.key || ''),
    rootLabel: String(root && root.label || root && root.key || ''),
    scope: scopeOf(root),
    sourceReadOnly: !(root && root.mutable === true),
    loadable: entry.loadable !== false,
    hasFrontmatter: entry.hasFrontmatter !== false,
    enabled: entry.enabled === true,
    modelInvocable: entry.modelInvocable !== false,
    userInvocable: entry.userInvocable !== false,
    effectiveModelInvocable: entry.effectiveModelInvocable !== false,
    effectiveUserInvocable: entry.effectiveUserInvocable !== false,
    winner: entry.winner === true,
    shadowedBy: entry.shadowedBy || null,
    diagnostics: Array.isArray(entry.diagnostics) ? entry.diagnostics.slice(0, 8) : [],
    tokens: { description: Number(entry.descriptionTokens) || 0, body: Number(entry.bodyTokens) || 0 },
  }
}

/**
 * 读全机技能快照。返回形状稳定，供披露层与迁移盘点使用。
 * @param {{ projectCwds?: string[], registeredWorkspaces?: string[], includeUnloadable?: boolean }} [options]
 */
export async function readSkillSource(options = {}) {
  const projectCwds = Array.isArray(options.projectCwds) ? options.projectCwds.filter((item) => typeof item === 'string' && item.trim() !== '') : []
  const registeredWorkspaces = Array.isArray(options.registeredWorkspaces) ? options.registeredWorkspaces.filter((item) => typeof item === 'string') : []
  const snapshot = await state({ projectCwds, registeredWorkspaces })
  const skills = []
  const roots = []
  for (const root of snapshot.roots || []) {
    const entries = Array.isArray(root.skills) ? root.skills : []
    for (const entry of entries) {
      const row = skillRowOf(root, entry)
      if (options.includeUnloadable === false && row.loadable === false) continue
      skills.push(row)
    }
    roots.push({ key: String(root.key || ''), label: String(root.label || ''), path: String(root.path || ''), scope: scopeOf(root), exists: root.exists !== false, enabled: root.enabled !== false, skillCount: entries.length, mutable: root.mutable === true })
  }
  const loadable = skills.filter((row) => row.loadable)
  return {
    skills,
    roots,
    summary: { ...(snapshot.summary || {}), scanned: skills.length, loadable: loadable.length },
    warnings: Array.isArray(snapshot.warnings) ? snapshot.warnings.slice(0, 20) : [],
  }
}

function rankCandidate(row) {
  // 同名优先：被标记 winner 的 > 有效可调用 > 启用 > dsh 根 > 其余根
  return (row.winner ? 0 : 1) * 1000
    + (row.effectiveModelInvocable ? 0 : 1) * 100
    + (row.enabled ? 0 : 1) * 10
    + (row.rootKey === 'dsh' ? 0 : 1)
}

/**
 * 按 slug / 声明名 / 目录名在全机来源里找到可加载技能并读取正文。
 * 同名多来源时优先 winner/可调用来源；不存在的技能返回 null。
 * @param {string} slug
 * @param {{ projectCwds?: string[], registeredWorkspaces?: string[], includeDisabled?: boolean }} [options]
 */
export async function loadSkillBySlug(slug, options = {}) {
  const wanted = String(slug === undefined || slug === null ? '' : slug).replace(/^(?:skill|engram):/i, '').trim().toLowerCase()
  if (wanted === '') return null
  const source = await readSkillSource(options)
  const matches = source.skills
    .filter((row) => row.loadable && (row.slug.toLowerCase() === wanted || row.declaredName.toLowerCase() === wanted || row.name.toLowerCase() === wanted))
    .sort((left, right) => rankCandidate(left) - rankCandidate(right))
  for (const match of matches) {
    try {
      const detail = await skillDetail(match.rootKey, match.name, { projectCwds: options.projectCwds || [] })
      if (!detail || detail.ok === false || typeof detail.body !== 'string') continue
      return {
        slug: match.slug,
        name: String(detail.name || match.name),
        declaredName: String(detail.declaredName || match.declaredName),
        description: String(detail.description || match.description || ''),
        path: String(detail.path || match.path || ''),
        rootKey: match.rootKey,
        rootLabel: match.rootLabel,
        scope: match.scope,
        body: detail.body,
        document: String(detail.document || ''),
        frontmatter: detail.frontmatter && typeof detail.frontmatter === 'object' ? detail.frontmatter : null,
        diagnostics: Array.isArray(detail.diagnostics) ? detail.diagnostics : [],
        sourceReadOnly: detail.sourceReadOnly === true,
      }
    } catch {
      // 单个来源文件读失败不阻断其它同名候选
    }
  }
  return null
}
