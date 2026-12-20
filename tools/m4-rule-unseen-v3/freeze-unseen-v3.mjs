// Freeze the exact unseen-v3 runner/scorer, frozen preregistration and relevant
// implementation into an opaque snapshot under D:/DSH-data/tmp. Never reads a key
// and never performs network I/O.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const UNSEEN_V3_SNAPSHOT_VERSION = 'm4-rule-unseen-v3-snapshot-v1';
export const UNSEEN_V3_SNAPSHOT_MARKER = '.unseen-v3-prepared.json';
export const UNSEEN_V3_FP_ALGORITHM = 'sha256-sorted-relpath-content-v1';
export const UNSEEN_V3_PREREG_REL = 'docs/evidence/m4-rule-unseen-v3-preregistered-2026-12-20.json';
export const UNSEEN_V3_PREREG_SHA256 = '8f93d8543c24e10ad656d7985c02120f7a137bc9bacfaeec0c16b5599cf3843d';
export const UNSEEN_V3_FROZEN_SOURCE_SHA256 = Object.freeze({ 'kernel/rules/rule-review-v3-contract.js': '1d95f464fb76e616e15035faa3088a59f501f9315afb2e80be2437fbb4ea83eb', 'kernel/rules/rule-review-v3-provider.js': '3b056d7d990627c4e4f7c71267ecf0e365b6cc48b2aa4c7f8f6bff17fe181a1a' });
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const normalized = (p) => p.replace(/\\/g, '/');
export function underUnseenV3DTmp(p) { return path.resolve(p).replace(/\\/g, '/').toLowerCase().startsWith('d:/dsh-data/tmp/'); }
function collect(root, absDir, relPrefix, files) {
  const entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = path.join(absDir, entry.name); const rel = relPrefix + '/' + entry.name; const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink()) throw new Error('refusing symlink in frozen inputs: ' + rel);
    if (stat.isDirectory()) { if (rel === 'kernel/tests' || rel.startsWith('kernel/tests/')) continue; collect(root, abs, rel, files); }
    else if (stat.isFile()) { if (rel.startsWith('kernel/tests/')) continue; files[rel] = sha256(fs.readFileSync(abs)); }
    else throw new Error('unsupported filesystem entry in frozen inputs: ' + rel);
  }
}
export function computeUnseenV3Fingerprint(root) {
  const files = {};
  for (const rel of ['kernel', 'channel', 'tools/m4-rule-unseen-v3']) { const abs = path.join(root, rel); if (fs.existsSync(abs)) collect(root, abs, rel, files); }
  for (const rel of ['package.json', UNSEEN_V3_PREREG_REL]) { const abs = path.join(root, rel); if (!fs.existsSync(abs)) throw new Error('missing frozen input ' + rel); const st = fs.lstatSync(abs); if (!st.isFile() || st.isSymbolicLink()) throw new Error('frozen input must be a regular file: ' + rel); files[rel] = sha256(fs.readFileSync(abs)); }
  const ordered = {}; const lines = []; for (const rel of Object.keys(files).sort()) { ordered[rel] = files[rel]; lines.push(rel + ':' + files[rel]); }
  return { algorithm: UNSEEN_V3_FP_ALGORITHM, fileCount: Object.keys(ordered).length, digest: sha256(lines.join('\n') + '\n'), files: ordered };
}
export function prepareUnseenV3Snapshot({ repoRoot = REPO_ROOT, snapshotRoot, purpose = 'real' } = {}) {
  if (typeof snapshotRoot !== 'string' || !snapshotRoot.trim()) throw new Error('snapshotRoot is required'); const target = path.resolve(snapshotRoot); if (!underUnseenV3DTmp(target)) throw new Error('snapshot must live under D:/DSH-data/tmp'); if (fs.existsSync(target)) throw new Error('refusing to overwrite an existing snapshot directory');
  const preregAbs = path.join(repoRoot, UNSEEN_V3_PREREG_REL); const preregRaw = fs.readFileSync(preregAbs); if (sha256(preregRaw) !== UNSEEN_V3_PREREG_SHA256) throw new Error('source preregistration SHA-256 mismatch; refusing to snapshot'); const prereg = JSON.parse(preregRaw.toString('utf8')); if (!Array.isArray(prereg.cases) || prereg.cases.length !== 36 || prereg.cases.some((c, i) => c.id !== 'U' + String(i + 1).padStart(2, '0'))) throw new Error('source preregistration must contain the frozen 36 cases');
  for (const [rel, expected] of Object.entries(UNSEEN_V3_FROZEN_SOURCE_SHA256)) { const abs = path.join(repoRoot, rel); if (sha256(fs.readFileSync(abs)) !== expected) throw new Error('frozen v3 source SHA-256 mismatch: ' + rel); }
  const sourceBefore = computeUnseenV3Fingerprint(repoRoot); fs.mkdirSync(target, { recursive: true }); const copied = [];
  for (const rel of Object.keys(sourceBefore.files).sort()) { const from = path.join(repoRoot, rel); const to = path.join(target, rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); copied.push(rel); }
  const sourceAfter = computeUnseenV3Fingerprint(repoRoot); if (sourceAfter.digest !== sourceBefore.digest) throw new Error('source implementation changed while freezing snapshot; retry after edits settle');
  const copiedFingerprint = computeUnseenV3Fingerprint(target); if (copiedFingerprint.digest !== sourceBefore.digest || copiedFingerprint.fileCount !== copied.length) throw new Error('snapshot fingerprint does not equal frozen source fingerprint');
  const preparedAtUtc = new Date().toISOString(); const marker = { schema: UNSEEN_V3_SNAPSHOT_VERSION, purpose: typeof purpose === 'string' && purpose ? purpose : 'real', preparedAtUtc, preregRel: UNSEEN_V3_PREREG_REL, preregSha256: UNSEEN_V3_PREREG_SHA256, frozenSourceSha256: UNSEEN_V3_FROZEN_SOURCE_SHA256, implementation: { algorithm: copiedFingerprint.algorithm, digest: copiedFingerprint.digest, fileCount: copiedFingerprint.fileCount, files: copiedFingerprint.files }, preparation: { apiKeyRead: false, networkUsed: false, sourceWasWorkingTree: true } };
  const markerPath = path.join(target, UNSEEN_V3_SNAPSHOT_MARKER); fs.writeFileSync(markerPath, JSON.stringify(marker, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' }); return { snapshotRoot: target, markerPath, marker, copiedCount: copied.length };
}
function main() { const args = process.argv.slice(2); let out = null; let purpose = 'snapshot-only'; for (let i = 0; i < args.length; i += 1) { if (args[i] === '--out' && args[i + 1]) out = args[++i]; else if (args[i] === '--purpose' && args[i + 1]) purpose = args[++i]; else throw new Error('unknown freeze argument'); } if (!out || !underUnseenV3DTmp(out)) throw new Error('--out must be a new directory under D:/DSH-data/tmp'); if (fs.existsSync(out)) throw new Error('refusing to reuse existing output'); const prepared = prepareUnseenV3Snapshot({ repoRoot: REPO_ROOT, snapshotRoot: out, purpose }); console.log(JSON.stringify({ ok: true, snapshotRoot: prepared.snapshotRoot, preparedAtUtc: prepared.marker.preparedAtUtc, implementationDigest: prepared.marker.implementation.digest, fileCount: prepared.copiedCount, preregSha256: UNSEEN_V3_PREREG_SHA256, apiKeyRead: false, networkUsed: false })); }
const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase(); if (IS_MAIN) { try { main(); } catch (error) { console.error('UNSEEN_V3_FREEZE_FAILED ' + String(error && error.message || 'freeze failed').replace(/[\r\n]+/g, ' ').slice(0, 600)); process.exitCode = 1; } }
