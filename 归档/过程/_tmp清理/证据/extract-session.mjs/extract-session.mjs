import { readFileSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';

const file = process.argv[2];
const mode = process.argv[3] || 'users';
const kw = process.argv[4] || '';
const text = zstdDecompressSync(readFileSync(file)).toString('utf8');
const lines = text.split('\n').filter(Boolean);

function textOf(o) {
  const d = o.data || {};
  const parts = [];
  if (typeof d.text === 'string') parts.push(d.text);
  const msgs = d.message ? [d.message] : [];
  for (const m of msgs) {
    if (typeof m === 'string') { parts.push(m); continue; }
    const c = m.content;
    if (typeof c === 'string') parts.push(c);
    else if (Array.isArray(c)) for (const b of c) {
      if (typeof b === 'string') parts.push(b);
      else if (b && typeof b.text === 'string') parts.push(b.text);
      else if (b && b.type === 'text' && typeof b.content === 'string') parts.push(b.content);
    }
  }
  if (Array.isArray(d.content)) for (const b of d.content) {
    if (typeof b === 'string') parts.push(b);
    else if (b && typeof b.text === 'string') parts.push(b.text);
  }
  return parts.join('\n').trim();
}

const out = [];
for (const l of lines) {
  let o; try { o = JSON.parse(l); } catch { continue; }
  if (!['user/message', 'assistant/message', 'system/message', 'developer/message'].includes(o.type)) continue;
  const t = textOf(o);
  if (!t) continue;
  if (mode === 'users' && o.type === 'user/message') out.push({ seq: o.seq, role: 'U', t });
  if (mode === 'match' && t.includes(kw)) out.push({ seq: o.seq, role: o.type[0].toUpperCase(), t });
}

for (const rec of out) {
  const snippet = mode === 'users' ? rec.t.slice(0, 400) : rec.t.slice(0, 1200);
  console.log(`\n===== seq ${rec.seq} ${rec.role} =====\n${snippet}`);
}
console.log(`\n[total ${out.length}]`);
