// External skill lifecycle owned by the DSH adapter: read-only sources, persisted overlays.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { scanExternalSkills, classifyExternalSkills, parseExternalSkill } from 'engram-skill-pack';

export class ExternalSkillError extends Error {
  constructor(code, message, details) { super(message ?? code); this.name = 'ExternalSkillError'; this.code = code; if (details !== undefined) this.details = details; }
}
export const EXTERNAL_SKILL_ACTIONS = Object.freeze([
  Object.freeze({ action: 'external.ignore', title: 'Ignore external skill', fields: Object.freeze(['id']) }),
  Object.freeze({ action: 'external.restore', title: 'Restore ignored skill', fields: Object.freeze(['id']) }),
  Object.freeze({ action: 'external.disable', title: 'Disable external skill', fields: Object.freeze(['id']) }),
  Object.freeze({ action: 'external.enable', title: 'Enable external skill', fields: Object.freeze(['id']) }),
  Object.freeze({ action: 'external.acceptChanges', title: 'Accept external changes', fields: Object.freeze([]) }),
  Object.freeze({ action: 'external.fork', title: 'Fork as my skill draft', fields: Object.freeze(['id']) }),
  Object.freeze({ action: 'external.prefer', title: 'Prefer shadowed external skill', fields: Object.freeze(['id']) }),
]);
const ACTION_NAMES = new Set(EXTERNAL_SKILL_ACTIONS.map((d) => d.action));
function plain(value) { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function stringList(value) { return Array.isArray(value) ? [...new Set(value.filter((x) => typeof x === 'string' && x.length > 0))] : []; }
function digestMap(scan) { const out = {}; for (const e of scan.entries || []) if (e.status === 'indexed') out[e.id] = e.digest; return out; }

export function readExternalState(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!j || j.v !== 1 || !plain(j.digests)) return null;
    return { digests: { ...j.digests }, ignored: stringList(j.ignored), disabled: stringList(j.disabled), preferred: stringList(j.preferred) };
  } catch { return null; }
}
export function writeExternalState(file, state) {
  let temp = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    temp = file + '.tmp-' + process.pid + '-' + randomBytes(4).toString('hex');
    fs.writeFileSync(temp, JSON.stringify({ v: 1, digests: plain(state?.digests) ? state.digests : {}, ignored: stringList(state?.ignored), disabled: stringList(state?.disabled), preferred: stringList(state?.preferred) }));
    fs.renameSync(temp, file); return true;
  } catch { if (temp) { try { fs.unlinkSync(temp); } catch {} } return false; }
}

function withIgnored(state, ignored, preferred = []) {
  const set = new Set(stringList(ignored));
  const byId = new Map(state.entries.map((entry) => [entry.id, entry.status !== 'invalid' && set.has(entry.id) ? Object.freeze({ ...entry, status: 'ignored', effective: false, ignored: true }) : entry]));
  const preferredSet = new Set(stringList(preferred));
  for (const entry of [...byId.values()]) {
    if (entry.status !== 'shadowed' || !preferredSet.has(entry.id)) continue;
    const winner = byId.get(entry.shadowedBy); if (!winner || winner.status !== 'active' || winner.effective !== true) continue;
    const promoted = { ...entry, status: 'active', effective: true }; delete promoted.shadowedBy; byId.set(entry.id, Object.freeze(promoted));
    byId.set(winner.id, Object.freeze({ ...winner, status: 'shadowed', effective: false, shadowedBy: entry.id }));
    for (const other of [...byId.values()]) if (other.status === 'shadowed' && other.id !== winner.id && other.shadowedBy === winner.id) byId.set(other.id, Object.freeze({ ...other, shadowedBy: entry.id }));
  }
  const entries = [...byId.values()];
  const count = (status) => entries.filter((entry) => entry.status === status).length;
  return Object.freeze({ ...state, entries: Object.freeze(entries), ignoredCount: count('ignored'), activeCount: count('active'), disabledCount: count('disabled'), changedCount: count('changed'), shadowedCount: count('shadowed'), indexedCount: entries.filter((entry) => entry.status !== 'invalid' && entry.status !== 'ignored').length });
}

function scanState(external, { acceptChanges = false } = {}) {
  const scan = scanExternalSkills({ roots: external.roots ?? [], maxDepth: external.maxDepth });
  const stored = external.stateFile ? readExternalState(external.stateFile) : null;
  const accept = external.acceptChanges === true || acceptChanges === true;
  const configDisabled = Array.isArray(external.disabledSkills) ? external.disabledSkills : [];
  const classified = classifyExternalSkills(scan, { disabledSkills: [...configDisabled, ...(stored?.disabled ?? [])], previousDigests: accept ? {} : (stored?.digests ?? {}) });
  const base = withIgnored(classified, stored?.ignored ?? [], stored?.preferred ?? []);
  const configSet = new Set(configDisabled); const overlaySet = new Set(stored?.disabled ?? []);
  const state = Object.freeze({ ...base, entries: Object.freeze(base.entries.map((entry) => entry.status === 'disabled' ? Object.freeze({ ...entry, disabledBy: Object.freeze([...(configSet.has(entry.id) || configSet.has(entry.alias) || configSet.has(entry.name) ? ['config'] : []), ...(overlaySet.has(entry.id) ? ['overlay'] : [])]) }) : entry)) });
  if (external.stateFile && (stored === null || accept)) {
    const written = writeExternalState(external.stateFile, { digests: digestMap(scan), ignored: stored?.ignored ?? [], disabled: stored?.disabled ?? [], preferred: stored?.preferred ?? [] });
    if (!written) throw new ExternalSkillError('EXTERNAL_STATE_WRITE_FAILED', 'cannot persist external skill state');
  }
  return { scan, state, stored };
}

/** Shared read path for View and the DSH provider. Initializes a missing baseline; never touches sources. */
export function externalStateFor(external) { return scanState(external).state; }

function validateInput(input, allowed) {
  if (!plain(input)) throw new ExternalSkillError('EXTERNAL_SKILL_INVALID', 'command input must be an object');
  for (const key of Object.keys(input)) if (!allowed.includes(key)) throw new ExternalSkillError('EXTERNAL_SKILL_INVALID', 'unknown field: ' + key);
  if (allowed.includes('id') && (typeof input.id !== 'string' || input.id.trim().length === 0)) throw new ExternalSkillError('EXTERNAL_SKILL_INVALID', 'id must be a non-empty string');
}
function findEntry(state, id) {
  const entry = state.entries.find((e) => e.id === id);
  if (!entry || entry.status === 'invalid') throw new ExternalSkillError('EXTERNAL_SKILL_NOT_FOUND', 'external skill not found: ' + id, { id });
  return entry;
}
function writeOrThrow(file, state) {
  if (!file) throw new ExternalSkillError('EXTERNAL_STATE_UNAVAILABLE', 'external skill stateFile is not configured');
  if (!writeExternalState(file, state)) throw new ExternalSkillError('EXTERNAL_STATE_WRITE_FAILED', 'cannot persist external skill state');
}

function featureEnabled(runtime, id) {
  const switches = runtime && runtime.services ? runtime.services.featureSwitches : null;
  if (!switches || typeof switches.isEnabled !== 'function') return true;
  try { return switches.isEnabled(id) !== false; } catch (error) { if (error && error.code === 'SWITCH_UNKNOWN') return true; throw error; }
}

/** Adapter-level command route for external-only lifecycle; self-managed skills stay on CommandApi. */
export function executeExternalSkillCommand({ external, runtime = null, action, input = {} } = {}) {
  if (typeof action !== 'string' || !ACTION_NAMES.has(action)) throw new ExternalSkillError('COMMAND_UNKNOWN', 'unknown action: ' + action);
  if (!featureEnabled(runtime, 'skill.external')) throw new ExternalSkillError('COMMAND_FEATURE_DISABLED', 'skill.external is disabled', { switchId: 'skill.external' });
  if (action === 'external.fork') { if (!featureEnabled(runtime, 'skill.external.fork')) throw new ExternalSkillError('COMMAND_FEATURE_DISABLED', 'skill.external.fork is disabled', { switchId: 'skill.external.fork' }); }
  else if (!featureEnabled(runtime, 'skill.external.overlay')) throw new ExternalSkillError('COMMAND_FEATURE_DISABLED', 'skill.external.overlay is disabled', { switchId: 'skill.external.overlay' });
  const definition = EXTERNAL_SKILL_ACTIONS.find((d) => d.action === action);
  validateInput(input, [...definition.fields]);
  if (action === 'external.acceptChanges') {
    const snap = scanState(external, { acceptChanges: true });
    return { changed: true, state: snap.state };
  }
  if (action === 'external.prefer') {
    const state = scanState(external).state; const entry = findEntry(state, input.id);
    const stored = external.stateFile ? readExternalState(external.stateFile) : null;
    if (stored?.preferred.includes(entry.id)) return { changed: false, state };
    if (entry.status === 'active') return { changed: false, state };
    if (entry.status !== 'shadowed') throw new ExternalSkillError('EXTERNAL_SKILL_NOT_ACTIVE', 'only a shadowed external skill can be preferred');
    const sameGroup = new Set(state.entries.filter((item) => String(item.name || '').trim().toLowerCase() === String(entry.name || '').trim().toLowerCase()).map((item) => item.id));
    const current = stored ?? { digests: {}, ignored: [], disabled: [], preferred: [] };
    current.preferred = [...current.preferred.filter((id) => !sameGroup.has(id)), entry.id];
    writeOrThrow(external.stateFile, current);
    return { changed: true, state: externalStateFor(external) };
  }
  if (action === 'external.fork') {
    const state = scanState(external).state; const entry = findEntry(state, input.id);
    if (entry.status !== 'active' || entry.effective !== true) throw new ExternalSkillError('EXTERNAL_SKILL_NOT_ACTIVE', 'only an active, effective external skill can be forked');
    if (!runtime || !runtime.services || !runtime.services.skillPack || typeof runtime.services.skillPack.draft !== 'function') throw new ExternalSkillError('EXTERNAL_SKILL_UNAVAILABLE', 'skill pack is not ready');
    let bytes; try { bytes = fs.readFileSync(entry.sourcePath); } catch { throw new ExternalSkillError('EXTERNAL_SKILL_NOT_FOUND', 'external skill source is unavailable', { id: entry.id }); }
    if (createHash('sha256').update(bytes).digest('hex') !== entry.digest) throw new ExternalSkillError('EXTERNAL_SKILL_CHANGED', 'external skill changed after scan');
    const parsed = parseExternalSkill(bytes.toString('utf8')); if (!parsed.ok) throw new ExternalSkillError('EXTERNAL_SKILL_CHANGED', 'external skill no longer parses');
    const draft = { name: parsed.value.name, description: parsed.value.description, body: parsed.body, actor: 'external-fork', reason: 'fork:' + entry.id };
    for (const key of ['whenToUse', 'tags', 'disableModelInvocation', 'userInvocable']) if (parsed.value[key] !== undefined) draft[key] = parsed.value[key];
    const node = runtime.services.skillPack.draft(draft);
    return { node, sourceId: entry.id, sourceDigest: entry.digest };
  }
  const state = scanState(external).state; const entry = findEntry(state, input.id); const id = entry.id;
  const stored = external.stateFile ? readExternalState(external.stateFile) : null;
  if (!stored) writeOrThrow(external.stateFile, { digests: {}, ignored: [], disabled: [], preferred: [] });
  const current = stored ?? { digests: {}, ignored: [], disabled: [], preferred: [] };
  const list = action === 'external.ignore' || action === 'external.restore' ? 'ignored' : 'disabled';
  const present = current[list].includes(id);
  const want = action === 'external.ignore' || action === 'external.disable';
  if (present === want) return { changed: false, state };
  current[list] = want ? [...current[list], id] : current[list].filter((x) => x !== id);
  writeOrThrow(external.stateFile, current);
  return { changed: true, state: externalStateFor(external) };
}

export function isExternalSkillAction(action) { return typeof action === 'string' && action.startsWith('external.'); }
