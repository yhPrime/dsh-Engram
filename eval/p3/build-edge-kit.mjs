import fs from 'node:fs';
import path from 'node:path';
import { openGraphStore } from '../../kernel/graph/graph-store.js';
import { openPageStore } from '../../kernel/event/page-store.js';

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

const graphRoot = path.resolve(arg('--graph-root', '_tmp/p3/real-work2'));
const pageRoot = path.resolve(arg('--page-root', '_tmp/p3/real-work2'));
const out = path.resolve(arg('--out', '_tmp/p3/edge-review-20.csv'));
const readmePath = path.resolve(arg('--readme', '_tmp/p3/edge-review-20-README.md'));
const jsonPath = path.resolve(arg('--json', '_tmp/p3/edge-review-20-candidates.json'));
const limit = Number(arg('--limit', '20'));

const graph = openGraphStore({ root: graphRoot });
const pages = openPageStore({ root: pageRoot });
const allNodes = graph.listNodes({ limit: 10000 }).items;
const byId = new Map(allNodes.map((node) => [node.nodeId, node]));
const allEdges = graph.listEdges({ limit: 10000 }).items;

const roles = {};
for (const edge of allEdges) roles[edge.role] = (roles[edge.role] || 0) + 1;

const pageByNode = new Map();
for (const edge of allEdges) {
  if (edge.role === 'source' && edge.to && edge.to.kind === 'page') pageByNode.set(edge.from, edge.to.id);
}

function pageExcerpt(nodeId) {
  const pageId = pageByNode.get(nodeId);
  if (!pageId) return '';
  const page = pages.get(pageId);
  if (!page || typeof page.text !== 'string') return '';
  return page.text.replace(/\s+/g, ' ').trim().slice(0, 400);
}

function takeEvenly(list, count) {
  if (count <= 0 || list.length === 0) return [];
  const sorted = list.slice().sort((left, right) => String(left.edgeId).localeCompare(String(right.edgeId)));
  const picked = [];
  const step = sorted.length / count;
  for (let i = 0; i < count && i < sorted.length; i += 1) {
    picked.push(sorted[Math.min(sorted.length - 1, Math.floor(i * step + step / 2))]);
  }
  return picked;
}

const semantic = allEdges.filter((edge) => ['supports', 'mention', 'contradicts'].includes(edge.role));
const quotas = { supports: 12, mention: 6, contradicts: 2 };
let picked = [];
for (const role of Object.keys(quotas)) {
  picked.push(...takeEvenly(semantic.filter((edge) => edge.role === role), quotas[role]));
}
picked = picked.slice(0, limit);
if (picked.length < limit) {
  const seen = new Set(picked.map((edge) => edge.edgeId));
  const fill = allEdges.filter((edge) => edge.role === 'cross' && !seen.has(edge.edgeId));
  picked.push(...takeEvenly(fill, limit - picked.length));
}

function quote(value) {
  return '"' + String(value === undefined || value === null ? '' : value).replace(/"/g, '""') + '"';
}

const header = ['edge_id', 'role', 'confidence', 'from_id', 'from_statement', 'to_id', 'to_statement', 'page_excerpt', 'human_correct', 'human_note'];
const rows = picked.map((edge) => {
  const fromNode = byId.get(edge.from) || {};
  const toNode = byId.get(edge.to && edge.to.id) || {};
  return [
    edge.edgeId,
    edge.role,
    edge.confidence,
    edge.from,
    fromNode.statement || fromNode.title || '',
    edge.to && edge.to.id ? edge.to.id : '',
    toNode.statement || toNode.title || '',
    pageExcerpt(edge.from),
    '',
    '',
  ].map(quote).join(',');
});

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, '\uFEFF' + [header.map(quote).join(','), ...rows].join('\n') + '\n', 'utf8');

const candidates = picked.map((edge) => {
  const fromNode = byId.get(edge.from) || {};
  const toNode = byId.get(edge.to && edge.to.id) || {};
  return {
    edgeId: edge.edgeId,
    role: edge.role,
    confidence: edge.confidence,
    from: { id: edge.from, granularity: fromNode.granularity, kind: fromNode.kind, statement: fromNode.statement, title: fromNode.title },
    to: { kind: edge.to && edge.to.kind, id: edge.to && edge.to.id, granularity: toNode.granularity, kindOfNode: toNode.kind, statement: toNode.statement, title: toNode.title },
    pageExcerpt: pageExcerpt(edge.from),
    evidence: edge.evidence,
  };
});
fs.writeFileSync(jsonPath, JSON.stringify({ generatedAt: new Date().toISOString(), graphRoot, roles, semanticEdges: semantic.length, picked: candidates }, null, 2) + '\n', 'utf8');

const readme = [
  '# P3 边精确率人工抽样包（20 条）',
  '',
  '- 生成时间：' + new Date().toISOString(),
  '- 图根：' + graphRoot,
  '- 全图边：' + allEdges.length + '；角色分布：' + JSON.stringify(roles),
  '- 候选语义边（supports/mention/contradicts）：' + semantic.length + ' 条',
  '- 本包抽样：supports 12、mention 6、contradicts 2（按 edgeId 排序等距抽取，不足 20 用 cross 补）',
  '',
  '## 怎么判',
  '看 page_excerpt（该边两端原子所在原文页的前 400 字），判断 from_statement -> to_statement 这条关系是否真的成立；只判关系本身，不按 confidence 高低判。',
  '在 CSV 的 human_correct 填 y / n / unsure，human_note 写一句理由。',
  '',
  '## 怎么算',
  'precision = y / (y + n)，unsure 不计入分母；计划书要求人工抽样 20 条 ≥70%（20 条里至少 14 条 y）。',
  '',
  '## 重要',
  '本包目前没有人工标签，不能当作人工验收结果。填完后运行 score 脚本或把标签交回 lead 复算。',
  '',
].join('\n');
fs.writeFileSync(readmePath, readme, 'utf8');

console.log(JSON.stringify({ graphRoot, edges: allEdges.length, roles, semanticEdges: semantic.length, picked: picked.length, csv: out, readme: readmePath, json: jsonPath }, null, 2));
graph.close();
if (typeof pages.close === 'function') pages.close();
