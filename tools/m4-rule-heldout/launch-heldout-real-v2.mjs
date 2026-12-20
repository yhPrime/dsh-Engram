// Real held-out launcher: freeze code/prereg first, then read key.txt only into the
// short-lived child environment. Never print, persist, or pass the key in argv.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { prepareHeldoutSnapshot, HELDOUT_SNAPSHOT_MARKER } from './prepare-snapshot.mjs';

export const HELDOUT_LAUNCHER_VERSION = 'm4-rule-heldout-launcher-v2-two-step-auto-test-operator';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function underDTmp(p) { return path.resolve(p).replace(/\\/g, '/').toLowerCase().startsWith('d:/dsh-data/tmp/'); }
function redact(message, apiKey) { let s = typeof message === 'string' ? message : String(message || 'launcher failed'); if (typeof apiKey === 'string' && apiKey.length > 0) s = s.split(apiKey).join('[REDACTED]'); return s.replace(/[\r\n\t]+/g, ' ').slice(0, 600); }
function readKeyFileOnly(keyFilePath) {
  let stat; try { stat = fs.lstatSync(keyFilePath); } catch (error) { if (error && error.code === 'ENOENT') return ''; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('key file must be a regular local file');
  return fs.readFileSync(keyFilePath, 'utf8').replace(/^\uFEFF/, '').trim();
}
export async function launchHeldoutReal({ repoRoot = REPO_ROOT, keyFilePath = path.join(REPO_ROOT, 'key.txt'), label = 'DIRECT_OFFICIAL_HELDOUT_V2_REAL_AUTO_TEST_OPERATOR', purpose = 'real', runRoot = null, spawnProcess = spawn } = {}) {
  const parentDir = 'D:\\DSH-data\\tmp'; if (!fs.existsSync(parentDir)) throw new Error('D:\\DSH-data\\tmp is unavailable');
  let chosenRunRoot = runRoot;
  if (chosenRunRoot) { chosenRunRoot = path.resolve(chosenRunRoot); if (!underDTmp(chosenRunRoot)) throw new Error('runRoot must live under D:\\DSH-data\\tmp'); if (fs.existsSync(chosenRunRoot)) throw new Error('refusing to reuse a non-empty runRoot'); fs.mkdirSync(chosenRunRoot); }
  else { const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14); chosenRunRoot = fs.mkdtempSync(path.join(parentDir, 'engram-m4-heldout-real-' + stamp + '-')); }
  const snapshotRoot = path.join(chosenRunRoot, 'snapshot'); const outputRoot = path.join(chosenRunRoot, 'output');
  let prepared = null; let apiKey = '';
  try {
    prepared = prepareHeldoutSnapshot({ repoRoot, snapshotRoot, purpose });
    fs.mkdirSync(outputRoot, { recursive: true });
    // Reading the key is deliberately the last step, after all code and preregistration are frozen.
    apiKey = readKeyFileOnly(keyFilePath);
    const snapshotRunner = path.join(snapshotRoot, 'tools', 'm4-rule-heldout', 'run-heldout-v2.mjs');
    if (!fs.existsSync(snapshotRunner)) throw new Error('snapshot runner is missing');
    const childEnv = { ...process.env }; delete childEnv.ENGRAM_GOLD_API_KEY;
    if (apiKey) childEnv.ENGRAM_GOLD_API_KEY = apiKey;
    const keyInChildEnv = Boolean(apiKey); const child = spawnProcess(process.execPath, [snapshotRunner, 'real', '--out', outputRoot, '--label', label], { cwd: snapshotRoot, env: childEnv, stdio: 'inherit', windowsHide: true });
    delete childEnv.ENGRAM_GOLD_API_KEY; apiKey = '';
    const exit = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, signal) => resolve({ code, signal })); });
    return { launched: true, runRoot: chosenRunRoot, snapshotRoot, outputRoot, reportPath: path.join(outputRoot, 'run-report.json'), implementationDigest: prepared.marker.implementation.digest, preparedAtUtc: prepared.marker.preparedAtUtc, exitCode: exit.code, signal: exit.signal, keyInChildEnv };
  } catch (error) {
    // Only remove the fresh run directory this invocation created, never the shared tmp parent.
    if (!prepared && chosenRunRoot && underDTmp(chosenRunRoot)) { try { fs.rmSync(chosenRunRoot, { recursive: true, force: true }); } catch {} }
    const safe = new Error(redact(error && error.message, apiKey)); safe.code = error && error.code ? error.code : 'HELDOUT_LAUNCH_FAILED'; throw safe;
  }
}
async function main() {
  const args = process.argv.slice(2); let label = 'DIRECT_OFFICIAL_HELDOUT_V2_REAL_AUTO_TEST_OPERATOR'; let prepareOnly = false;
  for (let i = 0; i < args.length; i += 1) { if (args[i] === '--label' && args[i + 1]) label = args[++i]; else if (args[i] === '--prepare-only') prepareOnly = true; else throw new Error('unknown launcher argument'); }
  if (prepareOnly) {
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14); const parent = 'D:\\DSH-data\\tmp'; const runRoot = fs.mkdtempSync(path.join(parent, 'engram-m4-heldout-prepared-' + stamp + '-')); fs.rmdirSync(runRoot);
    const prepared = prepareHeldoutSnapshot({ repoRoot: REPO_ROOT, snapshotRoot: path.join(runRoot, 'snapshot'), purpose: 'snapshot-only-selftest' });
    console.log(JSON.stringify({ ok: true, prepareOnly: true, snapshotRoot: prepared.snapshotRoot, preparedAtUtc: prepared.marker.preparedAtUtc, implementationDigest: prepared.marker.implementation.digest, fileCount: prepared.copiedCount, apiKeyRead: false, networkUsed: false })); return;
  }
  let result = null;
  try { result = await launchHeldoutReal({ repoRoot: REPO_ROOT, keyFilePath: path.join(REPO_ROOT, 'key.txt'), label }); console.log('HELDOUT_LAUNCH_FINISHED ' + JSON.stringify({ launched: result.launched, runRoot: result.runRoot, snapshotRoot: result.snapshotRoot, outputRoot: result.outputRoot, reportPath: result.reportPath, implementationDigest: result.implementationDigest, exitCode: result.exitCode, signal: result.signal })); process.exitCode = result.exitCode === 0 ? 0 : (Number.isInteger(result.exitCode) ? result.exitCode : 1); }
  catch (error) { console.error('HELDOUT_LAUNCH_FAILED ' + JSON.stringify({ code: error && error.code || 'HELDOUT_LAUNCH_FAILED', message: error && error.message ? error.message : 'launch failed' })); process.exitCode = 1; }
}
const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (IS_MAIN) { main(); }