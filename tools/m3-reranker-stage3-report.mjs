// One-shot sealed scoring/reporting. Verifies frozen profile and capture/label digests; never mutates profile or refits.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { deepStrictEqual } from 'node:assert'
import { fileURLToPath } from 'node:url'
import { validateRerankPolicy } from '../kernel/continuity/relevance-reranker-policy.js'
import { loadFrozenLabels } from './m3-reranker-stage3-capture.mjs'
import { evaluateArms, summarizeRawDiagnostics, conciseArmSummary } from './m3-reranker-stage3-eval.mjs'
const HERE = path.dirname(fileURLToPath(import.meta.url))
export const STAGE3_REPORT_VERSION = 'm3-reranker-stage3-report-v1'
// The original pre-sealed manifest is preserved byte-for-byte. It recorded the calibration capture SHA as a 65-character string by mistake.
// The erratum records that defect and the corrected digest. Only the corrected manifest is consumed; both files are hashed and verified.
export const ORIGINAL_POLICY_FREEZE_FILE = path.join(HERE, 'm3-reranker-stage3.policy-freeze.json')
export const POLICY_ERRATUM_FILE = path.join(HERE, 'm3-reranker-stage3.policy-freeze.erratum.json')
export const POLICY_FREEZE_FILE = path.join(HERE, 'm3-reranker-stage3.policy-freeze.corrected.json')
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
export function buildStage3Report(options) {
  const { calibrationCapturePath, sealedCapturePath, outPath } = options
  for (const [k, v] of Object.entries({ calibrationCapturePath, sealedCapturePath, outPath })) if (typeof v !== 'string' || !v) throw new Error('missing ' + k)
  if (path.resolve(outPath) !== path.resolve(options.expectedOut || outPath)) throw new Error('unexpected outPath')
  const errBytes = fs.readFileSync(POLICY_ERRATUM_FILE); const err = JSON.parse(errBytes.toString('utf8'))
  const origBytes = fs.readFileSync(ORIGINAL_POLICY_FREEZE_FILE); const origSha = sha256(origBytes); const orig = JSON.parse(origBytes.toString('utf8'))
  if (err.kind !== 'm3-reranker-stage3-policy-freeze-erratum' || origSha !== err.sha256 || origBytes.length !== err.bytes || origSha !== err.originalManifest.sha256) throw new Error('POLICY_FREEZE_ORIGINAL_DIGEST_MISMATCH')
  if (orig.calibrationCapture.sha256 !== err.originalManifest.calibrationCaptureSha256AsRecorded || orig.calibrationCapture.sha256.length !== err.originalManifest.recordedLength) throw new Error('POLICY_FREEZE_ORIGINAL_NOT_IN_AUDITED_STATE')
  const freezeBytes = fs.readFileSync(POLICY_FREEZE_FILE); const freezeSha = sha256(freezeBytes); const freeze = JSON.parse(freezeBytes.toString('utf8'))
  if (freezeSha !== err.correction.manifestSha256 || freeze.calibrationCapture.sha256 !== err.correction.correctedValue || freeze.calibrationCapture.sha256.length !== 64 || !/^[0-9a-f]{64}$/.test(freeze.calibrationCapture.sha256)) throw new Error('POLICY_FREEZE_CORRECTION_MISMATCH')
  const expectedManifest = JSON.parse(JSON.stringify(orig)); expectedManifest.calibrationCapture.sha256 = err.correction.correctedValue; const actualManifest = JSON.parse(JSON.stringify(freeze)); delete actualManifest.erratum; try { deepStrictEqual(actualManifest, expectedManifest) } catch { throw new Error('POLICY_FREEZE_CORRECTION_CHANGED_MORE_THAN_DIGEST') }
  const profileBytes = fs.readFileSync(path.resolve(HERE, '..', freeze.profile.path)); const profileSha = sha256(profileBytes); if (profileBytes.length !== freeze.profile.bytes || profileSha !== freeze.profile.sha256) throw new Error('POLICY_PROFILE_FROZEN_DIGEST_MISMATCH')
  const selectorSha = sha256(fs.readFileSync(path.resolve(HERE, '..', freeze.selector.path))); if (selectorSha !== freeze.selector.sha256) throw new Error('SELECTOR_DIGEST_MISMATCH')
  const profile = JSON.parse(profileBytes.toString('utf8')); validateRerankPolicy(profile)
  function loadCapture(file, split) {
    const bytes = fs.readFileSync(file); const cap = JSON.parse(bytes.toString('utf8'))
    if (cap.split !== split || cap.status !== 'completed' || cap.dataset?.split !== split) throw new Error('capture split/status mismatch for ' + split)
    if (cap.cleanup?.isolatedRootRemoved !== true || cap.cleanup?.tempEnvRestored !== true) throw new Error('capture cleanup not proven for ' + split)
    const labels = loadFrozenLabels(split); if (labels.source.sha256 !== cap.dataset.freeze.labelsSha256) throw new Error('capture labels digest mismatch ' + split)
    return { bytes, sha256: sha256(bytes), cap, labels: labels.labels }
  }
  const calibration = loadCapture(calibrationCapturePath, 'calibration'); const sealed = loadCapture(sealedCapturePath, 'sealed')
  if (calibration.sha256 !== freeze.calibrationCapture.sha256 || calibration.bytes.length !== freeze.calibrationCapture.bytes) throw new Error('calibration capture digest does not match corrected frozen fit source')
  if (sealed.cap.dataset.freeze.corpusSha256 !== '720da3b9db3ca8c77ad6d1093f576d8b48d1c8dc95c09c45433a51b895faa38a' || sealed.cap.dataset.freeze.labelsSha256 !== 'ba2e30b191b61287158ff2824f160e7611d7af04ef9eb70170d6c1dbc753b7b0') throw new Error('sealed dataset digest mismatch')
  function evalSplit(loaded) { const arms = evaluateArms(loaded.cap, loaded.labels, profile); const diagnostics = summarizeRawDiagnostics(loaded.cap, loaded.labels, profile); return { captureSha256: loaded.sha256, captureBytes: loaded.bytes.length, summary: conciseArmSummary(arms.arms), evaluation: arms, rawDiagnostics: diagnostics } }
  const calibrationEval = evalSplit(calibration); const sealedEval = evalSplit(sealed)
  const artifactsFor = (loaded) => ({ captureSha256: loaded.sha256, bytes: loaded.bytes.length, artifactFixtureAdaptations: loaded.cap.artifactFixtureAdaptations, indexing: loaded.cap.indexing, embeddingAssets: loaded.cap.embeddingAssets, rerankerLoad: loaded.cap.rerankerLoad, rerankerWarmup: loaded.cap.rerankerWarmup, timings: loaded.cap.timings, latency: loaded.cap.latency, resources: loaded.cap.resources, cleanup: loaded.cap.cleanup, environment: loaded.cap.environment })
  const result = { schemaVersion: 1, kind: 'm3-reranker-stage3-real-result', version: STAGE3_REPORT_VERSION, createdAt: new Date().toISOString(), frozenPolicyAt: freeze.frozenAt, evaluatedOnceAt: new Date().toISOString(), policyFreeze: { path: 'tools/m3-reranker-stage3.policy-freeze.corrected.json', sha256: freezeSha, originalManifest: { path: 'tools/m3-reranker-stage3.policy-freeze.json', sha256: origSha, bytes: origBytes.length, defect: err.defect }, erratum: { path: 'tools/m3-reranker-stage3.policy-freeze.erratum.json', sha256: sha256(errBytes) }, profilePath: freeze.profile.path, profileSha256: profileSha, selectorSha256: selectorSha, policy: freeze.policy }, profile, datasets: { calibration: calibration.cap.dataset, sealed: sealed.cap.dataset }, artifacts: { calibration: artifactsFor(calibration), sealed: artifactsFor(sealed) }, calibration: calibrationEval, sealed: sealedEval, rawCaptures: { calibration: calibration.cap, sealed: sealed.cap }, noSealedRefit: true, note: 'Policy/profile/selector verified against pre-sealed policy-freeze intent. The original manifest had a malformed 65-character calibration capture digest; an erratum and corrected manifest were created after sealed capture but before any sealed scoring result. No profile/capture/label/policy change. Sealed labels were loaded only for this offline scoring. Synthetic author-labelled data; small-sample and shared-host latency caveats apply.' }
  const tmpOut = outPath + '.tmp'; try { fs.writeFileSync(tmpOut, JSON.stringify(result) + '\n', { flag: 'wx' }); fs.renameSync(tmpOut, outPath) } catch (e) { try { fs.unlinkSync(tmpOut) } catch {} throw e }
  return { result, outPath, bytes: fs.statSync(outPath).size, sha256: sha256(fs.readFileSync(outPath)) }
}
async function main() {
  const argv = process.argv.slice(2); const args = {}; for (let i = 0; i < argv.length; i += 1) { const k = argv[i]; if (!k.startsWith('--')) throw new Error('bad arg ' + k); args[k.slice(2)] = argv[++i] }
  const outPath = path.resolve(args.out || ''); if (!args.calibration || !args.sealed || !args.out) throw new Error('--calibration --sealed --out required')
  const res = buildStage3Report({ calibrationCapturePath: path.resolve(args.calibration), sealedCapturePath: path.resolve(args.sealed), outPath, expectedOut: outPath })
  console.log(JSON.stringify({ outPath: res.outPath, bytes: res.bytes, sha256: res.sha256, policyProfileSha256: res.result.policyFreeze.profileSha256, calibration: res.result.calibration.summary, sealed: res.result.sealed.summary, sealedRawDiagnostics: res.result.sealed.rawDiagnostics }, null, 1))
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()