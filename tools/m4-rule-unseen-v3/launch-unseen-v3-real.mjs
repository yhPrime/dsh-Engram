// Launcher for the one authorized bounded unseen-v3 direct-official diagnostic.
// Freezes code/preregistration first. Only then reads repo key.txt into the
// short-lived child environment; never prints/persists/passes key in argv.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { prepareUnseenV3Snapshot, underUnseenV3DTmp, UNSEEN_V3_SNAPSHOT_MARKER } from './freeze-unseen-v3.mjs';

export const UNSEEN_V3_LAUNCHER_VERSION = 'm4-rule-unseen-v3-launcher-v1';
export const UNSEEN_V3_KEY_ENV = 'ENGRAM_UNSEEN_V3_API_KEY';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function redact(message, apiKey) { let s = typeof message === 'string' ? message : String(message || 'launcher failed'); if (typeof apiKey === 'string' && apiKey.length > 0) s = s.split(apiKey).join('[REDACTED]'); return s.replace(/[\r\n\t]+/g, ' ').slice(0, 600); }
function readKeyFileOnly(keyFilePath) { let stat; try { stat = fs.lstatSync(keyFilePath); } catch (error) { if (error && error.code === 'ENOENT') return ''; throw error; } if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('key file must be a regular local file'); return fs.readFileSync(keyFilePath, 'utf8').replace(/^\uFEFF/, '').trim(); }
export async function launchUnseenV3Real({ repoRoot = REPO_ROOT, keyFilePath = path.join(REPO_ROOT, 'key.txt'), label = 'DIRECT_OFFICIAL_UNSEEN_V3_REAL', purpose = 'real', runRoot = null, spawnProcess = spawn } = {}) {
  const parentDir = 'D:\\DSH-data\\tmp'; if (!fs.existsSync(parentDir)) throw new Error('D:\\DSH-data\\tmp is unavailable'); let chosenRunRoot = runRoot;
  if (chosenRunRoot) { chosenRunRoot = path.resolve(chosenRunRoot); if (!underUnseenV3DTmp(chosenRunRoot)) throw new Error('runRoot must live under D:/DSH-data/tmp'); if (fs.existsSync(chosenRunRoot)) throw new Error('refusing to reuse a non-empty runRoot'); fs.mkdirSync(chosenRunRoot); }
  else { const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14); chosenRunRoot = fs.mkdtempSync(path.join(parentDir, 'engram-m4-rule-unseen-v3-real-' + stamp + '-')); }
  const snapshotRoot = path.join(chosenRunRoot, 'snapshot'); const outputRoot = path.join(chosenRunRoot, 'output'); let prepared = null; let apiKey = '';
  try {
    prepared = prepareUnseenV3Snapshot({ repoRoot, snapshotRoot, purpose }); fs.mkdirSync(outputRoot, { recursive: true });
    // Deliberately the last step after code and preregistration are frozen.
    apiKey = readKeyFileOnly(keyFilePath); const snapshotRunner = path.join(snapshotRoot, 'tools', 'm4-rule-unseen-v3', 'run-unseen-v3.mjs'); if (!fs.existsSync(snapshotRunner)) throw new Error('snapshot runner is missing');
    const childEnv = { ...process.env }; delete childEnv[UNSEEN_V3_KEY_ENV]; delete childEnv.ENGRAM_GOLD_API_KEY; if (apiKey) childEnv[UNSEEN_V3_KEY_ENV] = apiKey; const keyInChildEnv = Boolean(apiKey);
    const child = spawnProcess(process.execPath, [snapshotRunner, 'real', '--out', outputRoot, '--label', label], { cwd: snapshotRoot, env: childEnv, stdio: 'inherit', windowsHide: true });
    delete childEnv[UNSEEN_V3_KEY_ENV]; apiKey = ''; const exit = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, signal) => resolve({ code, signal })); });
    return { launched: true, runRoot: chosenRunRoot, snapshotRoot, outputRoot, reportPath: path.join(outputRoot, 'run-report.json'), summaryPath: path.join(outputRoot, 'summary.json'), implementationDigest: prepared.marker.implementation.digest, preparedAtUtc: prepared.marker.preparedAtUtc, fileCount: prepared.copiedCount, exitCode: exit.code, signal: exit.signal, keyInChildEnv };
  } catch (error) { if (!prepared && chosenRunRoot && underUnseenV3DTmp(chosenRunRoot)) { try { fs.rmSync(chosenRunRoot, { recursive: true, force: true }); } catch {} } const safe = new Error(redact(error && error.message, apiKey)); safe.code = error && error.code ? error.code : 'UNSEEN_V3_LAUNCH_FAILED'; throw safe; }
}
async function main() {
  const args = process.argv.slice(2); let label = 'DIRECT_OFFICIAL_UNSEEN_V3_REAL'; let prepareOnly = false; for (let i = 0; i < args.length; i += 1) { if (args[i] === '--label' && args[i + 1]) label = args[++i]; else if (args[i] === '--prepare-only') prepareOnly = true; else throw new Error('unknown launcher argument'); }
  if (prepareOnly) { const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14); const parent = 'D:\\DSH-data\\tmp'; const runRoot = fs.mkdtempSync(path.join(parent, 'engram-m4-rule-unseen-v3-prepared-' + stamp + '-')); fs.rmdirSync(runRoot); const prepared = prepareUnseenV3Snapshot({ repoRoot: REPO_ROOT, snapshotRoot: path.join(runRoot, 'snapshot'), purpose: 'snapshot-only-selftest' }); console.log(JSON.stringify({ ok: true, prepareOnly: true, snapshotRoot: prepared.snapshotRoot, preparedAtUtc: prepared.marker.preparedAtUtc, implementationDigest: prepared.marker.implementation.digest, fileCount: prepared.copiedCount, apiKeyRead: false, networkUsed: false })); return; }
  let result = null; try { result = await launchUnseenV3Real({ repoRoot: REPO_ROOT, keyFilePath: path.join(REPO_ROOT, 'key.txt'), label }); console.log('UNSEEN_V3_LAUNCH_FINISHED ' + JSON.stringify({ launched: result.launched, runRoot: result.runRoot, snapshotRoot: result.snapshotRoot, outputRoot: result.outputRoot, reportPath: result.reportPath, summaryPath: result.summaryPath, implementationDigest: result.implementationDigest, exitCode: result.exitCode, signal: result.signal })); process.exitCode = result.exitCode === 0 ? 0 : (Number.isInteger(result.exitCode) ? result.exitCode : 1); } catch (error) { console.error('UNSEEN_V3_LAUNCH_FAILED ' + JSON.stringify({ code: error && error.code || 'UNSEEN_V3_LAUNCH_FAILED', message: error && error.message ? error.message : 'launch failed' })); process.exitCode = 1; }
}
const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase(); if (IS_MAIN) { main().catch((error) => { console.error('UNSEEN_V3_LAUNCH_MAIN_FAILED ' + String(error && error.message || error).replace(/[\r\n]+/g, ' ').slice(0, 500)); process.exitCode = 1; }); }
