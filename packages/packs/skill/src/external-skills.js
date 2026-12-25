// plan: read-only external skill discovery (K7/S7 first slice). Never writes source files or the self-managed SkillPack.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { parseSkillMarkdown } from './skill-markdown.js';
const MAX_SKILL_BYTES = 512 * 1024;
function bad(code, message) { return { ok: false, error: { code, message } }; }
/** Strict external skill parse; result shape is preserved while the shared frontmatter parser owns validation. */
export function parseExternalSkill(titleText) {
  const parsed = parseSkillMarkdown(titleText);
  if (!parsed.ok) { const first = parsed.diagnostics.find((entry) => entry.severity === 'error'); return bad(first.code, first.message); }
  return { ok: true, value: parsed.value, body: parsed.body };
}

/** Scan explicit roots (bounded recursion) without following symlinks. Returns transient records; no persistence. */
export function scanExternalSkills({ roots = [], maxDepth = 4 } = {}) {
  if (!Array.isArray(roots)) throw new TypeError('roots must be an array');
  const depthLimit = Number.isInteger(maxDepth) && maxDepth >= 1 ? Math.min(maxDepth, 8) : 4;
  const entries = []; const diagnostics = [];
  roots.forEach((rootValue, rootIndex) => {
    const root = String(rootValue);
    let st; try { st = fs.statSync(root); } catch { diagnostics.push({ code: 'ROOT_UNAVAILABLE', rootIndex, path: root }); return; }
    if (!st.isDirectory()) { diagnostics.push({ code: 'ROOT_NOT_DIRECTORY', rootIndex, path: root }); return; }
    function addEntry(displayPath, file, kind) {
      let bytes; try { bytes = fs.readFileSync(file); } catch { if (kind !== 'directory') diagnostics.push({ code: 'UNREADABLE', rootIndex, path: displayPath }); return; }
      const id = rootIndex + ':' + displayPath;
      if (bytes.length > MAX_SKILL_BYTES) { entries.push({ id, rootIndex, kind, sourcePath: file, displayPath, status: 'invalid', error: { code: 'SKILL_TOO_LARGE', message: 'skill exceeds 512 KiB' } }); return; }
      const digest = createHash('sha256').update(bytes).digest('hex'); const parsed = parseExternalSkill(bytes.toString('utf8'));
      if (!parsed.ok) { entries.push({ id, rootIndex, kind, sourcePath: file, displayPath, status: 'invalid', digest, error: parsed.error }); return; }
      entries.push({ id, rootIndex, kind, sourcePath: file, displayPath, status: 'indexed', digest, ...parsed.value });
    }
    function visit(dir, depth, prefix) {
      let names; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { diagnostics.push({ code: 'ROOT_UNREADABLE', rootIndex, path: prefix || root }); return; }
      for (const dirent of names.sort((a, b) => a.name.localeCompare(b.name))) {
        if (dirent.name.startsWith('.')) continue;
        const rel = prefix ? prefix + '/' + dirent.name : dirent.name;
        if (dirent.isSymbolicLink()) { diagnostics.push({ code: 'SYMLINK_SKIPPED', rootIndex, path: rel }); continue; }
        if (dirent.isFile() && dirent.name.toLowerCase().endsWith('.md')) { if (dirent.name.toLowerCase() === 'skill.md') continue; addEntry(rel, path.join(dir, dirent.name), 'flat'); continue; }
        if (!dirent.isDirectory()) continue;
        const skillFile = path.join(dir, dirent.name, 'SKILL.md');
        let hasSkill = false; try { hasSkill = fs.statSync(skillFile).isFile(); } catch { /* no directory skill at this level */ }
        if (hasSkill) addEntry(rel, skillFile, 'directory');
        if (depth < depthLimit) visit(path.join(dir, dirent.name), depth + 1, rel);
      }
    }
    visit(root, 1, '');
  });
  return { entries, diagnostics, indexedCount: entries.filter((e) => e.status === 'indexed').length, invalidCount: entries.filter((e) => e.status === 'invalid').length };
}
export function externalSkillAlias(name, id) {
  const base = String(name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-');
  const key = String(id).replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'skill';
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(base) ? base + '-' + key : 'engram-' + key;
}
/** Pure overlay/changed-state view over one scan; caller owns persistence. */
export function classifyExternalSkills(scan, { disabledSkills = [], previousDigests = {} } = {}) {
  const disabled = new Set(disabledSkills); const previous = previousDigests instanceof Map ? previousDigests : new Map(Object.entries(previousDigests || {}));
  const seen = new Set();
  const entries = (scan.entries || []).map((entry) => {
    if (entry.status === 'invalid') return Object.freeze({ ...entry, effective: false });
    const alias = externalSkillAlias(entry.name, entry.id); seen.add(entry.id);
    if (disabled.has(entry.id) || disabled.has(alias) || disabled.has(entry.name)) return Object.freeze({ ...entry, alias, status: 'disabled', effective: false });
    if (previous.has(entry.id) && previous.get(entry.id) !== entry.digest) return Object.freeze({ ...entry, alias, status: 'changed', effective: false });
    return Object.freeze({ ...entry, alias, status: 'active', effective: true });
  });
  const missingIds = [...previous.keys()].filter((id) => !seen.has(id)).sort();
  // Same display name from multiple roots: earlier root wins, later entries are shadowed.
  const groups = new Map();
  for (const e of entries) { if (!e.effective) continue; const key = String(e.name || '').trim().toLowerCase(); if (!key) continue; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(e); }
  const shadowed = new Map();
  for (const group of groups.values()) { if (group.length < 2) continue; group.sort((a, b) => (a.rootIndex ?? 0) - (b.rootIndex ?? 0) || String(a.id).localeCompare(String(b.id))); const winner = group[0]; for (const loser of group.slice(1)) shadowed.set(loser.id, winner.id); }
  const finalEntries = entries.map((e) => shadowed.has(e.id) ? Object.freeze({ ...e, status: 'shadowed', effective: false, shadowedBy: shadowed.get(e.id) }) : e);
  return Object.freeze({ entries: Object.freeze(finalEntries), diagnostics: scan.diagnostics || [], missingIds: Object.freeze(missingIds), indexedCount: finalEntries.filter((e) => e.status === 'active' || e.status === 'disabled' || e.status === 'changed' || e.status === 'shadowed').length, activeCount: finalEntries.filter((e) => e.effective).length, disabledCount: finalEntries.filter((e) => e.status === 'disabled').length, changedCount: finalEntries.filter((e) => e.status === 'changed').length, shadowedCount: finalEntries.filter((e) => e.status === 'shadowed').length, invalidCount: finalEntries.filter((e) => e.status === 'invalid').length, missingCount: missingIds.length });
}