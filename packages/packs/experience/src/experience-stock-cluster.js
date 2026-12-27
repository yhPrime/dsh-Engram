// M7.2c2 pure read-only experience stock clustering and disposal advice (advice only).
// Never mutates nodes, never writes a store, never promotes candidates.
import { createHash } from 'node:crypto';

export const EXPERIENCE_STOCK_CLUSTER_VERSION = 'experience-stock-cluster-v1';
export const EXPERIENCE_STOCK_FAMILIES = Object.freeze(['acceptance', 'contract', 'recall', 'release', 'docs', 'collab', 'other']);
export const EXPERIENCE_STOCK_NEAR_THRESHOLD = 0.6;

const FAMILY_RULES = Object.freeze([
  ['acceptance', /(验收|测试|复核|证据|抽检|回归|acceptance|test|verify|review|evidence|replay|regression)/u],
  ['contract', /(契约|实现|类型|边界|接口|schema|contract|interface|boundary|type|implement)/u],
  ['recall', /(规则|记忆|经验|技能|召回|注入|rule|memory|experience|skill|recall|semantic|inject)/u],
  ['release', /(发布|安装|打包|环境|版本|release|install|pack|npm|env|windows|powershell|node)/u],
  ['docs', /(文档|课件|界面|说明|readme|doc|panel|ui|course)/u],
  ['collab', /(协作|流程|交接|成本|分工|collab|handoff|handover|process|cost|workflow)/u],
]);
const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'when', 'that', 'this', 'from', 'into', 'are', 'was', 'will', 'should', 'must', 'always', 'never', 'before', 'after', 'use', 'using', '一个', '用户', '要求', '必须']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}
function sha256Hex(value) { return createHash('sha256').update(value).digest('hex'); }

export function canonicalStockText(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/gu, ' ').trim();
}

export function stockTitleTokens(value) {
  const canonical = canonicalStockText(value);
  if (canonical.length === 0) return Object.freeze([]);
  const tokens = [];
  for (const token of canonical.split(/\s+/u)) {
    if (token.length === 0) continue;
    if (STOPWORDS.has(token)) continue;
    if (!tokens.includes(token)) tokens.push(token);
  }
  return Object.freeze(tokens);
}

export function stockFamilyOf(node) {
  const data = node && isPlainObject(node.data) ? node.data : {};
  const hay = String(data.title ?? '') + '\n' + String(data.text ?? '') + '\n' + (Array.isArray(data.tags) ? data.tags.join(' ') : '');
  for (const [family, pattern] of FAMILY_RULES) if (pattern.test(hay)) return family;
  return 'other';
}

function jaccard(left, right) {
  if (left.length === 0 || right.length === 0) return 0;
  const a = new Set(left); const b = new Set(right);
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function normalizeNode(raw, index) {
  if (!isPlainObject(raw)) throw new TypeError('experience stock node must be an object');
  let data = raw.data;
  if (!isPlainObject(data) && typeof raw.data_json === 'string') { try { const parsed = JSON.parse(raw.data_json); if (isPlainObject(parsed)) data = parsed; } catch { data = undefined; } }
  if (!isPlainObject(data)) data = {};
  const id = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : (typeof raw.nodeId === 'string' && raw.nodeId.length > 0 ? raw.nodeId : 'node-' + String(index));
  const state = typeof raw.state === 'string' ? raw.state : 'unknown';
  const title = typeof data.title === 'string' ? data.title : (typeof data.text === 'string' ? data.text.slice(0, 80) : '');
  const text = typeof data.text === 'string' ? data.text : '';
  const conditions = Array.isArray(data.conditions) ? data.conditions.filter((item) => typeof item === 'string' && item.trim().length > 0) : [];
  const scope = typeof data.scope === 'string' ? data.scope : '';
  const environment = typeof data.environment === 'string' ? data.environment : '';
  const sourceRef = typeof data.sourceRef === 'string' ? data.sourceRef : '';
  const canonicalTitle = canonicalStockText(title);
  const titleKey = canonicalTitle.length > 0 ? canonicalTitle : canonicalStockText(text).slice(0, 160);
  const tokens = stockTitleTokens(title.length > 0 ? title : text);
  return { id, state, data: { title, text, conditions, scope, environment, sourceRef }, titleKey, tokens, family: stockFamilyOf({ data }) };
}

function canonicalNodeId(nodes) {
  const score = (node) => (node.data.scope ? 2 : 0) + (node.data.conditions.length > 0 ? 2 : 0) + (node.data.environment ? 1 : 0) + (node.data.sourceRef ? 1 : 0);
  return [...nodes].sort((left, right) => score(right) - score(left) || (left.id < right.id ? -1 : (left.id > right.id ? 1 : 0)))[0].id;
}

function clusterIdOf(memberIds) {
  return 'stock-cluster:' + sha256Hex([...memberIds].sort().join('\u0000')).slice(0, 16);
}

export function clusterExperienceStock(input) {
  const rawNodes = Array.isArray(input) ? input : (isPlainObject(input) && Array.isArray(input.nodes) ? input.nodes : null);
  if (rawNodes === null) throw new TypeError('clusterExperienceStock needs an array of nodes or {nodes}');
  const nodes = rawNodes.map(normalizeNode);
  const stateCounts = {};
  const families = {};
  for (const family of EXPERIENCE_STOCK_FAMILIES) families[family] = 0;
  for (const node of nodes) {
    stateCounts[node.state] = (stateCounts[node.state] ?? 0) + 1;
    families[node.family] += 1;
  }
  const byTitle = new Map();
  for (const node of nodes) {
    if (node.titleKey.length === 0) continue;
    if (!byTitle.has(node.titleKey)) byTitle.set(node.titleKey, []);
    byTitle.get(node.titleKey).push(node);
  }
  const exactTitleClusters = [];
  for (const [key, members] of [...byTitle.entries()].sort((left, right) => left[0] < right[0] ? -1 : 1)) {
    if (members.length < 2) continue;
    const nodeIds = members.map((node) => node.id).sort();
    exactTitleClusters.push(Object.freeze({ clusterId: clusterIdOf(nodeIds), key, count: members.length, nodeIds: Object.freeze(nodeIds), canonicalNodeId: canonicalNodeId(members) }));
  }
  // Greedy deterministic near-duplicate clustering within the same coarse family.
  const clusters = [];
  for (const node of [...nodes].sort((left, right) => left.id < right.id ? -1 : (left.id > right.id ? 1 : 0))) {
    if (node.tokens.length === 0) continue;
    let placed = false;
    for (const cluster of clusters) {
      if (cluster.family !== node.family) continue;
      if (cluster.members.some((member) => jaccard(member.tokens, node.tokens) >= EXPERIENCE_STOCK_NEAR_THRESHOLD || member.titleKey === node.titleKey)) {
        cluster.members.push(node); placed = true; break;
      }
    }
    if (!placed) clusters.push({ family: node.family, members: [node] });
  }
  const nearDuplicateClusters = [];
  const clusterOfNode = new Map();
  for (const cluster of clusters) {
    if (cluster.members.length < 2) continue;
    const nodeIds = cluster.members.map((node) => node.id).sort();
    const clusterId = clusterIdOf(nodeIds);
    const canonical = canonicalNodeId(cluster.members);
    const reason = cluster.members.every((member) => member.titleKey === cluster.members[0].titleKey) ? 'exact' : 'near';
    nearDuplicateClusters.push(Object.freeze({ clusterId, count: cluster.members.length, nodeIds: Object.freeze(nodeIds), canonicalNodeId: canonical, family: cluster.family, reason }));
    for (const nodeId of nodeIds) clusterOfNode.set(nodeId, { clusterId, canonicalNodeId: canonical, reason });
  }
  const exactKeys = new Set(exactTitleClusters.map((cluster) => cluster.key));
  const advice = [...nodes].sort((left, right) => left.id < right.id ? -1 : (left.id > right.id ? 1 : 0)).map((node) => {
    const cluster = clusterOfNode.get(node.id);
    if (cluster) return Object.freeze({
      nodeId: node.id, family: node.family, state: node.state,
      clusterId: cluster.clusterId, canonicalNodeId: cluster.canonicalNodeId,
      suggestion: cluster.canonicalNodeId === node.id ? 'keep-as-cluster-representative-candidate' : 'merge-evidence-into-canonical-candidate',
      disposition: 'keep-candidate-readonly', reasons: Object.freeze([cluster.reason === 'exact' ? 'exact-title-cluster' : 'near-duplicate-cluster']),
    });
    return Object.freeze({
      nodeId: node.id, family: node.family, state: node.state, clusterId: null, canonicalNodeId: null,
      suggestion: 'family:' + node.family + ':gather-origin-evidence-before-any-growth',
      disposition: 'keep-candidate-readonly', reasons: Object.freeze(['no-duplicate-cluster']),
    });
  });
  const duplicateNodeCount = new Set(nearDuplicateClusters.flatMap((cluster) => [...cluster.nodeIds])).size;
  return deepFreeze({
    version: EXPERIENCE_STOCK_CLUSTER_VERSION, readOnly: true,
    total: nodes.length, stateCounts,
    exactTitleClusters,
    nearDuplicateClusters,
    nearThreshold: EXPERIENCE_STOCK_NEAR_THRESHOLD,
    families, familyCounts: { ...families }, familyTotal: Object.values(families).reduce((sum, value) => sum + value, 0),
    advice,
    suggestions: {
      keepCandidateReadonly: nodes.length, mergeEvidenceReview: duplicateNodeCount,
      exactTitleClusters: exactTitleClusters.length, nearDuplicateClusters: nearDuplicateClusters.length,
      exactTitleKeys: exactKeys.size,
    },
  });
}
