import fs from 'node:fs';
import path from 'node:path';

const file = path.resolve(process.argv[2] || '_tmp/p3/edge-review-20.csv');
const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== '');

function parseLine(line) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === ',') {
      cells.push(cell);
      cell = '';
    } else {
      cell += ch;
    }
  }
  cells.push(cell);
  return cells;
}

const rows = lines.map(parseLine);
const header = rows.shift();
const at = (name) => header.indexOf(name);
const roleAt = at('role');
const labelAt = at('human_correct');
if (roleAt === -1 || labelAt === -1) throw new Error('CSV 缺少 role 或 human_correct 列');

const byRole = {};
let yes = 0;
let no = 0;
let unsure = 0;
let missing = 0;
for (const row of rows) {
  const role = row[roleAt] || '';
  const label = String(row[labelAt] || '').trim().toLowerCase();
  byRole[role] = byRole[role] || { yes: 0, no: 0, unsure: 0, missing: 0 };
  if (label === 'y' || label === 'yes') {
    yes += 1;
    byRole[role].yes += 1;
  } else if (label === 'n' || label === 'no') {
    no += 1;
    byRole[role].no += 1;
  } else if (label === 'unsure') {
    unsure += 1;
    byRole[role].unsure += 1;
  } else {
    missing += 1;
    byRole[role].missing += 1;
  }
}
const judged = yes + no;
const report = {
  file,
  rows: rows.length,
  labeled: judged + unsure,
  yes,
  no,
  unsure,
  missing,
  precision: judged === 0 ? null : Number((yes / judged).toFixed(4)),
  target: 0.7,
  passed: judged >= 20 && yes / judged >= 0.7,
  byRole,
};
console.log(JSON.stringify(report, null, 2));
if (missing > 0) console.error('仍有 ' + missing + ' 条未标 human_correct（y/n/unsure）');
