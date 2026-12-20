// Freeze the exact code + preregistration into a fresh self-contained snapshot.
// Preparation never reads an API key and never contacts the network.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { computeTreeFingerprint, HELDOUT_PREREG_REL, HELDOUT_PREREG_SHA256 } from './run-heldout.mjs';

export const HELDOUT_SNAPSHOT_VERSION = 'm4-rule-heldout-snapshot-v1';
export const HELDOUT_SNAPSHOT_MARKER = '.heldout-prepared.json';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function underDTmp(p) { return path.resolve(p).replace(/\\/g, '/').toLowerCase().startsWith('d:/dsh-data/tmp/'); }
export function prepareHeldoutSnapshot({ repoRoot = REPO_ROOT, snapshotRoot, purpose = 'real' } = {}) {
  if (typeof snapshotRoot !== 'string' || !snapshotRoot.trim()) throw new Error('snapshotRoot is required');
  const target = path.resolve(snapshotRoot); if (!underDTmp(target)) throw new Error('snapshot must live under D:\\DSH-data\\tmp');
  if (fs.existsSync(target)) throw new Error('refusing to overwrite an existing snapshot directory');
  const preregRaw = fs.readFileSync(path.join(repoRoot, HELDOUT_PREREG_REL)); if (sha256(preregRaw) !== HELDOUT_PREREG_SHA256) throw new Error('source preregistration SHA-256 mismatch; refusing to snapshot');
  const prereg = JSON.parse(preregRaw.toString('utf8')); if (!Array.isArray(prereg.cases) || prereg.cases.length !== 25) throw new Error('source preregistration must contain the frozen 25 cases');
  const sourceBefore = computeTreeFingerprint(repoRoot);
  fs.mkdirSync(target, { recursive: true });
  const copied = [];
  for (const rel of Object.keys(sourceBefore.files).sort()) {
    const from = path.join(repoRoot, rel); const to = path.join(target, rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); copied.push(rel);
  }
  const sourceAfter = computeTreeFingerprint(repoRoot);
  if (sourceAfter.digest !== sourceBefore.digest) throw new Error('source implementation changed while freezing snapshot; retry after edits settle');
  const copiedFingerprint = computeTreeFingerprint(target);
  if (copiedFingerprint.digest !== sourceBefore.digest || copiedFingerprint.fileCount !== copied.length) throw new Error('snapshot fingerprint does not equal frozen source fingerprint');
  const preparedAtUtc = new Date().toISOString();
  const marker = { schema: HELDOUT_SNAPSHOT_VERSION, purpose: typeof purpose === 'string' && purpose ? purpose : 'real', preparedAtUtc, preregRel: HELDOUT_PREREG_REL, preregSha256: HELDOUT_PREREG_SHA256, implementation: { algorithm: copiedFingerprint.algorithm, digest: copiedFingerprint.digest, fileCount: copiedFingerprint.fileCount, files: copiedFingerprint.files }, preparation: { apiKeyRead: false, networkUsed: false, sourceWasWorkingTree: true } };
  const markerPath = path.join(target, HELDOUT_SNAPSHOT_MARKER); fs.writeFileSync(markerPath, JSON.stringify(marker, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
  return { snapshotRoot: target, markerPath, marker, copiedCount: copied.length };
}
function main() {
  const args = process.argv.slice(2); let out = null; let purpose = 'snapshot-only';
  for (let i = 0; i < args.length; i += 1) { if (args[i] === '--out' && args[i + 1]) out = args[++i]; else if (args[i] === '--purpose' && args[i + 1]) purpose = args[++i]; else throw new Error('unknown prepare-snapshot argument'); }
  if (!out) throw new Error('usage: node tools/m4-rule-heldout/prepare-snapshot.mjs --out <D:\\DSH-data\\tmp\\new-run-directory>');
  const runRoot = path.resolve(out); if (!underDTmp(runRoot)) throw new Error('snapshot parent must live under D:\\DSH-data\\tmp'); if (fs.existsSync(runRoot)) throw new Error('refusing to reuse existing run directory');
  fs.mkdirSync(runRoot);
  try { const result = prepareHeldoutSnapshot({ repoRoot: REPO_ROOT, snapshotRoot: path.join(runRoot, 'snapshot'), purpose }); console.log(JSON.stringify({ ok: true, snapshotRoot: result.snapshotRoot, preparedAtUtc: result.marker.preparedAtUtc, implementationDigest: result.marker.implementation.digest, fileCount: result.copiedCount, preregSha256: HELDOUT_PREREG_SHA256, apiKeyRead: false, networkUsed: false })); } catch (error) { try { fs.rmSync(runRoot, { recursive: true, force: true }); } catch {} throw error; }
}
const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (IS_MAIN) { try { main(); } catch (error) { console.error('HELDOUT_PREPARE_FAILED ' + String(error && error.message ? error.message : 'prepare failed').replace(/[\r\n]+/g, ' ').slice(0, 600)); process.exitCode = 1; } }