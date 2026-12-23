// plan: DSH skill provider bridge for Engram active self-managed skills (pure; no DSH imports).
export const ENGRAM_SKILL_PROVIDER = 'engram';
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function asciiSlug(raw) { return String(raw).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-'); }
function aliasFor(name, id, used) {
  let base = asciiSlug(name);
  if (!KEBAB.test(base)) base = 'engram-' + String(id).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12).toLowerCase();
  if (!KEBAB.test(base)) base = 'engram-skill';
  let alias = base; let n = 2;
  while (used.has(alias)) { alias = base + '-' + n; n += 1; }
  used.add(alias); return alias;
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
export function createEngramSkillProvider({ getRuntime }) {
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
  async function activeNodes() {
    const rt = await getRuntime(); if (!rt) return null;
    const sw = rt.services.featureSwitches; if (sw && typeof sw.isEnabled === 'function' && sw.isEnabled('skill.pack') === false) return [];
    return rt.services.skillPack.list({ state: 'active' });
  }
  return {
    name: ENGRAM_SKILL_PROVIDER,
    async list() {
      const nodes = await activeNodes(); if (!nodes) return [];
      const used = new Set(); const sorted = [...nodes].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      return sorted.map((node) => shape(node, aliasFor(node.data?.name, node.id, used)));
    },
    async get(candidate) {
      if (!candidate || candidate.provider !== ENGRAM_SKILL_PROVIDER || !candidate.locator) return undefined;
      const { nodeId, revHash, alias } = candidate.locator; const nodes = await activeNodes(); if (!nodes) return undefined;
      const node = nodes.find((n) => n.id === nodeId); if (!node) return undefined;
      if (node.data?.revHash !== revHash) return undefined;
      const used = new Set(); const sorted = [...nodes].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const aliasNow = sorted.map((n) => [n.id, aliasFor(n.data?.name, n.id, used)]).find(([id]) => id === nodeId)?.[1];
      if (aliasNow !== alias) return undefined;
      const rt = await getRuntime(); if (!rt) return undefined;
      let md; try { md = rt.services.skillPack.read({ nodeId, path: 'SKILL.md' }); } catch { return undefined; }
      return { ...shape(node, alias), content: stripFrontmatter(md.content) };
    },
  };
}
