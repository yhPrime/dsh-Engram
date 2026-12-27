#!/usr/bin/env node
// plan: m8-P3 mirror the engram-contracts type-visual truth table into the two browser-side bundles.
// The mirror blocks are JSON data only; client.js/star-map.js keep their own tiny resolver logic.
// Usage: node scripts/sync-type-visual.mjs [--check]
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TYPE_VISUAL_BEGIN = '// @engram-generated type-visual begin';
export const TYPE_VISUAL_END = '// @engram-generated type-visual end';
export const TYPE_VISUAL_TARGETS = [
  'packages/adapters/dsh-engram/client.js',
  'packages/ui/ui-shell/src/star-map.js',
];
const SOURCE = 'packages/contracts/src/type-visual.js';

export function buildTypeVisualBlock(data) {
  return [TYPE_VISUAL_BEGIN, 'const ENGRAM_TYPE_VISUAL_DATA = ' + JSON.stringify(data) + ';', TYPE_VISUAL_END].join('\n');
}

export function replaceTypeVisualBlock(text, block) {
  const begin = text.indexOf(TYPE_VISUAL_BEGIN);
  const end = text.indexOf(TYPE_VISUAL_END);
  if (begin === -1 || end === -1 || end < begin) throw new Error('missing type-visual marker block');
  if (text.indexOf(TYPE_VISUAL_BEGIN, begin + 1) !== -1 || text.indexOf(TYPE_VISUAL_END, end + 1) !== -1) throw new Error('duplicate type-visual marker block');
  return text.slice(0, begin) + block + text.slice(end + TYPE_VISUAL_END.length);
}

export async function syncTypeVisual({ check = false, root = ROOT } = {}) {
  const source = path.join(root, SOURCE);
  const { TYPE_VISUAL_DATA } = await import(pathToFileURL(source).href + '?sync=' + Date.now());
  const block = buildTypeVisualBlock(TYPE_VISUAL_DATA);
  const results = [];
  for (const relative of TYPE_VISUAL_TARGETS) {
    const file = path.join(root, relative);
    const before = readFileSync(file, 'utf8');
    const after = replaceTypeVisualBlock(before, block);
    const changed = after !== before;
    if (!check && changed) writeFileSync(file, after, 'utf8');
    results.push({ file: relative, changed, inSync: !changed });
  }
  return results;
}

async function main() {
  const check = process.argv.includes('--check');
  let results;
  try { results = await syncTypeVisual({ check }); } catch (error) { console.error('type-visual sync failed: ' + (error && error.message ? error.message : String(error))); process.exitCode = 1; return; }
  const drifted = results.filter((result) => result.changed);
  if (check) {
    if (drifted.length) { for (const result of drifted) console.error('type-visual mirror is stale: ' + result.file); process.exitCode = 1; }
    else console.log('type-visual mirrors are in sync (' + results.length + ' files)');
  } else {
    for (const result of results) console.log((result.changed ? 'updated ' : 'unchanged ') + result.file);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
