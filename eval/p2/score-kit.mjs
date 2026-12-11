import fs from 'node:fs';
import path from 'node:path';

const file = path.resolve(process.argv[2] || '_tmp/p2/boundary-review-50.csv');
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
const predAt = at('heuristic_pred');
const labelAt = at('human_label');
if (predAt === -1 || labelAt === -1) throw new Error('CSV 缺少 heuristic_pred 或 human_label 列');

const confusion = {};
let correct = 0;
let newCorrect = 0;
let newTotal = 0;
let sameCorrect = 0;
let sameTotal = 0;
let unsure = 0;
let missing = 0;
for (const row of rows) {
  const pred = String(row[predAt] || '').trim().toLowerCase();
  const label = String(row[labelAt] || '').trim().toLowerCase();
  if (label === 'new' || label === 'same') {
    const key = pred + '->' + label;
    confusion[key] = (confusion[key] || 0) + 1;
    if (pred === label) correct += 1;
    if (label === 'new') {
      newTotal += 1;
      if (pred === 'new') newCorrect += 1;
    } else {
      sameTotal += 1;
      if (pred === 'same') sameCorrect += 1;
    }
  } else if (label === 'unsure') {
    unsure += 1;
  } else {
    missing += 1;
  }
}
const judged = rows.length - unsure - missing;
const report = {
  file,
  rows: rows.length,
  labeled: rows.length - missing,
  judged,
  correct,
  accuracy: judged === 0 ? null : Number((correct / judged).toFixed(4)),
  target: 0.8,
  passed: judged >= 50 && correct / judged >= 0.8,
  byLabel: {
    new: { total: newTotal, correct: newCorrect },
    same: { total: sameTotal, correct: sameCorrect },
  },
  unsure,
  missing,
  confusion,
};
console.log(JSON.stringify(report, null, 2));
if (missing > 0) console.error('仍有 ' + missing + ' 条未标 human_label（new/same/unsure）');
