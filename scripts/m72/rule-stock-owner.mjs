// M7.2a4b pure read-only memory owner classification for stock rules #1/#3/#7.
// No IO, no database access, no LLM, no memory mutation: only deterministic matching.
import { createHash } from 'node:crypto';

export const MEMORY_OWNER_POLICY_VERSION = 'm72-a4b-memory-owner-v1';
export const MEMORY_OWNER_RULES = Object.freeze([1, 3, 7]);
export const MEMORY_OWNER_PROFILES = Object.freeze({
  1: Object.freeze({ id: 'same-class-fix-preference', pattern: /(同类问题|顺便修|顺手修|一并修|一起修|类似问题.*顺便|顺便.*修掉)/u, mode: 'any' }),
  3: Object.freeze({ id: 'reporting-frequency-preference', pattern: /(过程汇报|汇报频率|汇报偏好|减少.{0,8}汇报|逐轮回报|汇报.{0,8}节省)/u, mode: 'any' }),
  7: Object.freeze({ id: 'disk-cleanup-preference', pattern: /(磁盘|清理|复扫|对账|容量账本|清理边界)/u, mode: 'all-owners' }),
});
const HASH_RE = /^[0-9a-f]{64}$/u;
function isPlainObject(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) return false; const p = Object.getPrototypeOf(value); return p === Object.prototype || p === null; }
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function hash(value) { return createHash('sha256').update(String(value), 'utf8').digest('hex'); }
function deepFreeze(value) { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const k of Reflect.ownKeys(value)) deepFreeze(value[k]); } return value; }
export function memoryOwnerProfile(ruleNo) { return MEMORY_OWNER_PROFILES[Number(ruleNo)] ?? null; }
export function classifyMemoryOwners(ruleRows, memoryRows, options = {}) {
  if (!Array.isArray(ruleRows) || !Array.isArray(memoryRows)) throw new TypeError('classifyMemoryOwners needs ruleRows and memoryRows arrays');
  const rules = {}; const overlaps = [];
  const normalizedMemory = [];
  for (const raw of memoryRows) {
    if (!isPlainObject(raw)) continue;
    const data = isPlainObject(raw.data) ? raw.data : {};
    const title = typeof data.title === 'string' ? data.title : (typeof raw.title === 'string' ? raw.title : '');
    const body = typeof data.text === 'string' ? data.text : (typeof raw.text === 'string' ? raw.text : '');
    const id = text(raw.id) ? raw.id : (text(raw.nodeId) ? raw.nodeId : null);
    if (id === null) continue;
    normalizedMemory.push({ id, revision: Number.isSafeInteger(raw.revision) ? raw.revision : null, title, titleHash: hash(title), textHash: hash(body), haystack: title + '\n' + body });
  }
  normalizedMemory.sort((a, b) => a.id < b.id ? -1 : (a.id > b.id ? 1 : 0));
  for (const ruleNo of MEMORY_OWNER_RULES) {
    const rule = ruleRows.find((row) => Number(row.n ?? row.ruleNo) === ruleNo) ?? null;
    const profile = MEMORY_OWNER_PROFILES[ruleNo];
    const owners = [];
    for (const memory of normalizedMemory) {
      if (profile.pattern.test(memory.haystack)) owners.push({ id: memory.id, revision: memory.revision, titleHash: memory.titleHash, textHash: memory.textHash, reason: profile.id });
    }
    let status; let reason; let mode = 'single';
    if (owners.length === 1) { status = 'unique'; reason = 'single-matching-active-memory-owner'; }
    else if (owners.length === 0) { status = 'none'; reason = 'no-matching-active-memory-owner'; }
    else { status = 'not-unique'; mode = ruleNo === 7 ? 'composite' : 'multiple'; reason = ruleNo === 7 ? 'composite-active-memory-owners' : 'multiple-active-memory-owners'; }
    const entry = { ruleNo, profileId: profile.id, status, mode, count: owners.length, reason, owners };
    rules[String(ruleNo)] = entry;
    overlaps.push({ ruleNo, memoryTitle: owners[0] ? undefined : null, candidateMemoryIds: owners.map((owner) => owner.id), status, reason });
  }
  return deepFreeze({
    policyVersion: MEMORY_OWNER_POLICY_VERSION, source: 'live-readonly-query', readOnly: true,
    activeMemoryTotal: normalizedMemory.length,
    capturedAt: typeof options.now === 'function' ? new Date(options.now()).toISOString() : (typeof options.capturedAt === 'string' ? options.capturedAt : null),
    rules, overlaps: overlaps.map((item) => ({ ...item, memoryTitle: undefined })),
  });
}
export function memoryOwnerState(ruleNo, inventory) {
  const owner = inventory?.preflight?.memoryOwner;
  if (!owner || owner.policyVersion !== MEMORY_OWNER_POLICY_VERSION || owner.source !== 'live-readonly-query') return null;
  const state = owner.rules?.[String(Number(ruleNo))];
  if (!state || !['unique', 'not-unique', 'none'].includes(state.status) || !Array.isArray(state.owners)) return null;
  return state;
}
export function memoryOwnerVerificationAvailable(ruleNo, inventory) { return memoryOwnerState(ruleNo, inventory) !== null; }
