// M7.2c1 append-only experience usage ledger. No bodies, prompts, answers or tokens are stored.
// Unique key (lessonId, sessionId, epoch, stage, event); telemetry switch off refuses before any write.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  EXPERIENCE_TELEMETRY_SCHEMA_VERSION, EXPERIENCE_TELEMETRY_POLICY_VERSION,
  EXPERIENCE_TELEMETRY_EVENTS, EXPERIENCE_TELEMETRY_STAGES, EXPERIENCE_TELEMETRY_DERIVED_EVENTS,
  EXPERIENCE_TELEMETRY_FIELDS, EXPERIENCE_TELEMETRY_META_FIELDS,
  experienceTelemetryDedupeKey, validateExperienceTelemetryEvent,
} from 'engram-contracts';

export const EXPERIENCE_USAGE_MIGRATION_VERSION = 7;
export const EXPERIENCE_USAGE_TABLE = 'experience_usage_events';
export const EXPERIENCE_USAGE_MIGRATION = Object.freeze({
  version: EXPERIENCE_USAGE_MIGRATION_VERSION,
  name: 'experience-usage-events-v1',
  sql: [
    'CREATE TABLE IF NOT EXISTS experience_usage_events (',
    '  schema_version INTEGER NOT NULL,',
    '  lesson_id TEXT NOT NULL,',
    '  session_id TEXT NOT NULL,',
    '  epoch TEXT NOT NULL,',
    '  stage TEXT NOT NULL,',
    '  event TEXT NOT NULL,',
    '  occurred_at TEXT NOT NULL,',
    '  source_kind TEXT NOT NULL,',
    '  source_ref_hash TEXT NOT NULL,',
    '  evidence_hash TEXT NOT NULL,',
    '  meta_json TEXT NOT NULL,',
    '  recorded_at TEXT NOT NULL,',
    '  PRIMARY KEY (lesson_id, session_id, epoch, stage, event)',
    ');',
    'CREATE TRIGGER IF NOT EXISTS experience_usage_events_append_only_update BEFORE UPDATE ON experience_usage_events',
    'BEGIN SELECT RAISE(ABORT, \'experience usage events are append-only\'); END;',
    'CREATE TRIGGER IF NOT EXISTS experience_usage_events_append_only_delete BEFORE DELETE ON experience_usage_events',
    'BEGIN SELECT RAISE(ABORT, \'experience usage events are append-only\'); END;',
  ].join('\n'),
});

const DISABLED_REASON = 'experience.telemetry';
function disabledResult(extra = {}) {
  return Object.freeze({ disabled: true, reason: DISABLED_REASON, events: Object.freeze([]), ...extra });
}
function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}
function hashRef(value) { return createHash('sha256').update(String(value)).digest('hex'); }
function normalizeEpoch(value) { return typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value; }
function rowToEvent(row) {
  let meta = {};
  try { const parsed = JSON.parse(row.meta_json); if (isPlainObject(parsed)) meta = parsed; } catch { meta = {}; }
  return deepFreeze({
    schemaVersion: row.schema_version, lessonId: row.lesson_id, sessionId: row.session_id, epoch: row.epoch,
    stage: row.stage, event: row.event, occurredAt: row.occurred_at, sourceKind: row.source_kind,
    sourceRefHash: row.source_ref_hash, evidenceHash: row.evidence_hash, meta,
  });
}

export class LessonUsageLedger {
  #store; #switches; #now; #path; #events = []; #seen = new Set(); #latestRecall = new Map(); #schemaReady = false;
  constructor({ store = undefined, switches = undefined, now = Date.now, path: jsonlPath = undefined } = {}) {
    if (store !== undefined && (!store || typeof store.run !== 'function' || typeof store.all !== 'function')) throw new TypeError('LessonUsageLedger store must expose run/all');
    if (switches !== undefined && (!switches || typeof switches.isEnabled !== 'function')) throw new TypeError('LessonUsageLedger switches must expose isEnabled');
    if (typeof now !== 'function') throw new TypeError('LessonUsageLedger now must be a function');
    if (jsonlPath !== undefined && (typeof jsonlPath !== 'string' || jsonlPath.length === 0)) throw new TypeError('LessonUsageLedger path must be a non-empty string');
    this.#store = store ?? null; this.#switches = switches ?? null; this.#now = now; this.#path = jsonlPath ?? null;
    if (this.#path !== null) this.#loadJsonl();
  }
  #loadJsonl() {
    try {
      if (!fs.existsSync(this.#path)) return;
      const lines = fs.readFileSync(this.#path, 'utf8').split(/\r?\n/u).filter((line) => line.trim().length > 0);
      for (const line of lines) {
        let event; try { event = JSON.parse(line); } catch { continue; }
        if (validateExperienceTelemetryEvent(event).length !== 0) continue;
        const key = experienceTelemetryDedupeKey(event);
        if (this.#seen.has(key)) continue;
        this.#seen.add(key); this.#events.push(deepFreeze(event));
        if (event.event === 'recalled') this.#latestRecall.set(event.lessonId, Object.freeze({ sessionId: event.sessionId, epoch: event.epoch, stage: event.stage, occurredAt: event.occurredAt }));
      }
    } catch { /* unreadable fallback file starts empty; append still stays append-only */ }
  }
  #ensureSchema() {
    if (this.#schemaReady || this.#store === null) return;
    if (typeof this.#store.migrate === 'function') this.#store.migrate([EXPERIENCE_USAGE_MIGRATION]);
    else if (typeof this.#store.exec === 'function') this.#store.exec(EXPERIENCE_USAGE_MIGRATION.sql);
    this.#schemaReady = true;
  }
  enabled() {
    if (this.#switches === null) return false;
    try { return this.#switches.isEnabled(DISABLED_REASON) === true; }
    catch { return false; }
  }
  #normalize(input) {
    if (!isPlainObject(input)) throw new TypeError('experience telemetry event must be a plain object');
    const event = { ...input };
    if (event.schemaVersion === undefined) event.schemaVersion = EXPERIENCE_TELEMETRY_SCHEMA_VERSION;
    if (event.occurredAt === undefined) event.occurredAt = new Date(this.#now()).toISOString();
    if (event.meta === undefined) event.meta = {};
    if (event.epoch !== undefined) event.epoch = normalizeEpoch(event.epoch);
    if (event.event === 'weakened_signal' && input.derived !== true) {
      // weakened_signal is only accepted as an internal derived event, never from a caller event body.
      const clean = { ...event }; delete clean.derived;
      const issues = validateExperienceTelemetryEvent(clean);
      throw new TypeError('experience telemetry event is invalid: internal-derived-only:weakened_signal' + (issues.length ? '' : ''));
    }
    const clean = { ...event }; delete clean.derived;
    const issues = validateExperienceTelemetryEvent(clean);
    if (issues.length > 0) throw new TypeError('experience telemetry event is invalid: ' + issues.join('; '));
    return deepFreeze(clean);
  }
  append(input) {
    if (!this.enabled()) return disabledResult({ appended: false, duplicate: false });
    if (EXPERIENCE_TELEMETRY_EVENTS.length === 0) return disabledResult({ appended: false, duplicate: false });
    const event = this.#normalize(input);
    const key = experienceTelemetryDedupeKey(event);
    if (this.#seen.has(key)) return Object.freeze({ disabled: false, appended: false, duplicate: true, key, event });
    if (this.#store !== null) {
      this.#ensureSchema();
      const result = this.#store.run(
        'INSERT OR IGNORE INTO experience_usage_events(schema_version,lesson_id,session_id,epoch,stage,event,occurred_at,source_kind,source_ref_hash,evidence_hash,meta_json,recorded_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        event.schemaVersion, event.lessonId, event.sessionId, event.epoch, event.stage, event.event,
        event.occurredAt, event.sourceKind, event.sourceRefHash, event.evidenceHash, JSON.stringify(event.meta), new Date(this.#now()).toISOString(),
      );
      if (result && typeof result.changes === 'number' && result.changes === 0) {
        this.#seen.add(key);
        return Object.freeze({ disabled: false, appended: false, duplicate: true, key, event });
      }
    } else if (this.#path !== null) {
      fs.mkdirSync(path.dirname(this.#path), { recursive: true });
      fs.appendFileSync(this.#path, JSON.stringify(event) + '\n', 'utf8');
    }
    this.#seen.add(key);
    this.#events.push(event);
    if (event.event === 'recalled') this.#latestRecall.set(event.lessonId, Object.freeze({ sessionId: event.sessionId, epoch: event.epoch, stage: event.stage, occurredAt: event.occurredAt }));
    return Object.freeze({ disabled: false, appended: true, duplicate: false, key, event });
  }
  record(input) { return this.append(input); }
  #matches(event, filter) {
    if (!isPlainObject(filter)) return true;
    for (const field of ['lessonId', 'sessionId', 'epoch', 'stage', 'event']) {
      if (filter[field] === undefined) continue;
      if (event[field] !== normalizeEpoch(filter[field]) && event[field] !== filter[field]) return false;
    }
    return true;
  }
  listEvents(filter = undefined) {
    if (!this.enabled()) return disabledResult();
    let events;
    if (this.#store !== null) {
      this.#ensureSchema();
      const where = []; const params = [];
      const map = { lessonId: 'lesson_id', sessionId: 'session_id', epoch: 'epoch', stage: 'stage', event: 'event' };
      if (isPlainObject(filter)) for (const field of Object.keys(map)) {
        if (filter[field] === undefined) continue;
        where.push(map[field] + ' = ?'); params.push(normalizeEpoch(filter[field]));
      }
      const rows = this.#store.all('SELECT * FROM experience_usage_events' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY rowid ASC', ...params);
      events = rows.map(rowToEvent);
    } else {
      events = this.#events.filter((event) => this.#matches(event, filter));
    }
    const summary = { active: { events: 0, lessons: 0, recalled: 0, opened: 0, read: 0, used: 0, outcomeObserved: 0, sessionEnded: 0, weakenedSignal: 0 }, trial: { events: 0, lessons: 0, recalled: 0, opened: 0, read: 0, used: 0, outcomeObserved: 0, sessionEnded: 0, weakenedSignal: 0 } };
    const seenLessons = { active: new Set(), trial: new Set() };
    for (const event of events) {
      const bucket = summary[event.stage];
      if (!bucket) continue;
      bucket.events += 1; bucket.lessons = seenLessons[event.stage].add(event.lessonId).size;
      if (event.event === 'recalled') bucket.recalled += 1;
      else if (event.event === 'opened') bucket.opened += 1;
      else if (event.event === 'read') bucket.read += 1;
      else if (event.event === 'used') bucket.used += 1;
      else if (event.event === 'outcome_observed') bucket.outcomeObserved += 1;
      else if (event.event === 'session_ended') bucket.sessionEnded += 1;
      else if (event.event === 'weakened_signal') bucket.weakenedSignal += 1;
    }
    const frozenSummary = Object.freeze({
      active: Object.freeze(summary.active), trial: Object.freeze(summary.trial),
      activeEvents: summary.active.events, trialEvents: summary.trial.events,
    });
    return Object.freeze({ disabled: false, reason: null, events: Object.freeze(events.map((event) => deepFreeze({ ...event, meta: { ...event.meta } }))), count: events.length, summary: frozenSummary });
  }
  list(filter = undefined) { return this.listEvents(filter); }
  snapshot(filter = undefined) { return this.listEvents(filter); }
  status() {
    const enabled = this.enabled();
    if (!enabled) return Object.freeze({ disabled: true, enabled: false, reason: DISABLED_REASON, events: 0 });
    const listed = this.listEvents();
    return Object.freeze({ disabled: false, enabled: true, reason: null, events: listed.count, stages: Object.freeze({ active: listed.summary.active.events, trial: listed.summary.trial.events }), summary: listed.summary });
  }
  latestRecall(lessonId) {
    if (typeof lessonId !== 'string' || lessonId.length === 0) return null;
    const found = this.#latestRecall.get(lessonId);
    return found === undefined ? null : found;
  }
}

export { DISABLED_REASON as EXPERIENCE_TELEMETRY_DISABLED_REASON };
export const LESSON_USAGE_EVENTS = EXPERIENCE_TELEMETRY_EVENTS;
export const LESSON_USAGE_STAGES = EXPERIENCE_TELEMETRY_STAGES;
export const LESSON_USAGE_FIELDS = EXPERIENCE_TELEMETRY_FIELDS;
export const LESSON_USAGE_META_FIELDS = EXPERIENCE_TELEMETRY_META_FIELDS;
export const LESSON_USAGE_POLICY_VERSION = EXPERIENCE_TELEMETRY_POLICY_VERSION;
export const LESSON_USAGE_DERIVED_EVENTS = EXPERIENCE_TELEMETRY_DERIVED_EVENTS;
export const hashUsageRef = hashRef;
