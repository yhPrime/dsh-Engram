// plan: DSH skill provider bridge for Engram active self-managed skills (pure; no DSH imports).
export const ENGRAM_SKILL_PROVIDER = 'engram';
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function asciiSlug(raw) { return String(raw).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-'); }
function idKey(id) { return String(id).replace(/[^a-zA-Z0-9]/g, '').toLowerCase(); }
export function aliasFor(name, id) {
  const key = idKey(id) || 'skill';
  const base = asciiSlug(name);
  return KEBAB.test(base) ? base + '-' + key : 'engram-' + key;
}
export function stripFrontmatter(markdown) {
  const s = String(markdown);
  if (!s.startsWith('---')) return s;
  const start = s.indexOf('\n', 3); if (start < 0) return s;
  const end = s.indexOf('\n---', start); if (end < 0) return s;
  let rest = s.slice(end + 4);
  if (rest.startsWith('\r\n')) rest = rest.slice(2); else if (rest.startsWith('\n')) rest = rest.slice(1);
  return rest;
}
export function createEngramSkillProvider({ getRuntime, getExternalState, readExternalBody }) {
  if (typeof getRuntime !== 'function') throw new TypeError('skill provider needs getRuntime');
  function shape(node, alias) {
    const d = node.data || {};
    const candidate = {
      name: alias,
      description: String(d.description || ''),
      invocation: { modelInvocable: d.disableModelInvocation !== true, userInvocable: d.userInvocable !== false },
      source: 'engram', provider: ENGRAM_SKILL_PROVIDER, rank: 500,
      locator: { nodeId: node.id, revHash: d.revHash, alias },
      metadata: { engramNodeId: node.id, engramName: d.name, ...(Array.isArray(d.tags) ? { tags: [...d.tags] } : {}) },
    };
    if (typeof d.whenToUse === 'string' && d.whenToUse) candidate.whenToUse = d.whenToUse;
    return candidate;
  }
  function externalShape(e, alias) {
    const candidate = { name: alias, description: String(e.description || ''), invocation: { modelInvocable: e.disableModelInvocation !== true, userInvocable: e.userInvocable !== false }, source: 'engram-external', provider: ENGRAM_SKILL_PROVIDER, rank: 500, locator: { externalId: e.id, digest: e.digest, alias }, metadata: { engramExternalId: e.id, engramName: e.name, ...(Array.isArray(e.tags) ? { tags: [...e.tags] } : {}) } };
    if (typeof e.whenToUse === 'string' && e.whenToUse) candidate.whenToUse = e.whenToUse;
    return candidate;
  }
  async function activeNodes() {
    const rt = await getRuntime(); if (!rt) return null;
    const sw = rt.services.featureSwitches; if (sw && typeof sw.isEnabled === 'function' && sw.isEnabled('skill.pack') === false) return null;
    return rt.services.skillPack.list({ state: 'active' });
  }
  return {
    name: ENGRAM_SKILL_PROVIDER,
    async list() {
      const nodes = await activeNodes(); if (!nodes) return [];
      const candidates = [...nodes].sort((a, b) => String(a.id).localeCompare(String(b.id))).map((node) => shape(node, aliasFor(node.data?.name, node.id)));
      if (typeof getExternalState === 'function') {
        try { const state = await getExternalState(); for (const e of (state && state.entries) || []) if (e.status === 'active') candidates.push(externalShape(e, aliasFor(e.name, e.id))); } catch { /* external scan failure must not break self-managed skills */ }
      }
      return candidates;
    },
    async get(candidate) {
      if (!candidate || candidate.provider !== ENGRAM_SKILL_PROVIDER || !candidate.locator) return undefined;
      if (candidate.locator.externalId !== undefined) {
        if (typeof getExternalState !== 'function' || typeof readExternalBody !== 'function') return undefined;
        try { const state = await getExternalState(); const e = ((state && state.entries) || []).find((x) => x.id === candidate.locator.externalId); if (!e || e.status !== 'active' || e.digest !== candidate.locator.digest || aliasFor(e.name, e.id) !== candidate.locator.alias) return undefined; const md = readExternalBody(e); return { ...externalShape(e, candidate.locator.alias), content: stripFrontmatter(md) }; } catch { return undefined; }
      }
      const { nodeId, revHash, alias } = candidate.locator; const nodes = await activeNodes(); if (!nodes) return undefined;
      const node = nodes.find((n) => n.id === nodeId); if (!node) return undefined;
      if (node.data?.revHash !== revHash) return undefined;
      if (aliasFor(node.data?.name, node.id) !== alias) return undefined;
      const rt = await getRuntime(); if (!rt) return undefined;
      let md; try { md = rt.services.skillPack.read({ nodeId, path: 'SKILL.md' }); } catch { return undefined; }
      return { ...shape(node, alias), content: stripFrontmatter(md.content) };
    },
  };
}
