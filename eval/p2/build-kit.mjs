import fs from 'node:fs';
import path from 'node:path';
import { listSessions, readSession, toUtterances } from '../../kernel/source/session-source.js';
import { heuristicBoundary, overlapCoefficient, contentBigrams } from '../../kernel/consolidate/boundary.js';

const outDir = path.resolve('_tmp/p2');
fs.mkdirSync(outDir, { recursive: true });
const allSessions = listSessions(process.env.GAM_ALL_SESSIONS === '1' ? {} : { cwd: process.cwd() });
const sessions = allSessions.slice(0, Number(process.env.GAM_MAX_SESSIONS || '24'));
const pairs = [];
for (const session of sessions) {
  const read = readSession(session);
  if (!read.ok) continue;
  const all = toUtterances(read.events).filter((u) => u.text.length >= 8);
  for (let i = 1; i < all.length; i += 1) {
    const cur = all[i];
    const prev = all[i - 1];
    if (cur.role !== 'user') continue;
    if (prev.text === cur.text) continue;
    if (cur.text.length < 12 && prev.text.length < 12) continue;
    pairs.push({ sessionId: session.sessionId, workspace: session.workspace, prev, cur });
  }
}
const target = 50;
const want = Math.min(target, pairs.length);
const step = pairs.length > want ? pairs.length / want : 1;
const picked = [];
const seen = new Set();
for (let i = 0; i < want; i += 1) {
  const idx = Math.min(pairs.length - 1, Math.floor(i * step));
  const pair = pairs[idx];
  const key = pair.sessionId + ':' + pair.prev.seq + ':' + pair.cur.seq;
  if (seen.has(key)) continue;
  seen.add(key);
  picked.push(pair);
}
function clean(text, max = 200) {
  const one = String(text || '').replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}
function csvCell(value) {
  const s = String(value == null ? '' : value);
  return '"' + s.replace(/"/g, '""') + '"';
}
const rows = [['id','session','seq_prev','seq_cur','prev_role','prev_excerpt','cur_excerpt','overlap','heuristic_score','heuristic_pred','human_label','human_note']];
const detail = [];
picked.forEach((pair, index) => {
  const h = heuristicBoundary({ previousText: pair.prev.text, currentText: pair.cur.text, turnGap: 1 });
  const ov = overlapCoefficient(contentBigrams(pair.prev.text), contentBigrams(pair.cur.text));
  const pred = h.score >= 0.5 ? 'new' : 'same';
  const id = 'B' + String(index + 1).padStart(3, '0');
  rows.push([id, pair.sessionId, pair.prev.seq, pair.cur.seq, pair.prev.role, clean(pair.prev.text), clean(pair.cur.text), ov.toFixed(3), h.score.toFixed(3), pred, '', '']);
  detail.push({ id, sessionId: pair.sessionId, prevSeq: pair.prev.seq, curSeq: pair.cur.seq, prevRole: pair.prev.role, overlap: ov, score: h.score, pred, reasons: h.reasons });
});
const csv = '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
fs.writeFileSync(path.join(outDir, 'boundary-review-50.csv'), csv, 'utf8');
const newCount = detail.filter((d) => d.pred === 'new').length;
const readme = [
  '# P2 边界检测人工标注包（50 段真实会话）',
  '',
  '- 生成时间：' + new Date().toISOString(),
  '- 范围：当前工作区的 ' + sessions.length + ' 个真实会话（只读）；相邻对话轮次 ' + pairs.length + ' 对，等距抽 ' + picked.length + ' 对。',
  '- 文件：boundary-review-50.csv（UTF-8 BOM，Excel 可直接打开）。',
  '- 标注列：human_label 填 new（当前用户轮开启新话题/新任务）或 same（延续上一轮话题，例：回答追问、补充同一任务）；不确定填 unsure。human_note 可写理由。',
  '- 注意：heuristic_score / heuristic_pred 是检测器预测，不是标准答案；标注时只看 prev/cur 两段对话。',
  '- 当前检测器预测：new ' + newCount + ' / same ' + (detail.length - newCount) + '。',
  '',
  '标完后运行 node eval/p2/score-kit.mjs 计算准确率（未标满 50 会给出提示）。',
  '',
  '隐私：CSV 含真实会话摘录，只在 _tmp 下使用，不要提交。',
  ''
].join('\n');
fs.writeFileSync(path.join(outDir, 'README.md'), readme, 'utf8');
fs.writeFileSync(path.join(outDir, 'candidates.json'), JSON.stringify(detail, null, 2), 'utf8');
console.log(JSON.stringify({ sessions: sessions.length, candidates: pairs.length, picked: picked.length, newCount, sameCount: detail.length - newCount }, null, 2));
