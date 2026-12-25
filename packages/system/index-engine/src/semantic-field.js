// plan M3a: bounded current-semantic-field core. observe() only maintains a small in-memory
// field and its deterministic hash; it never searches, embeds, or writes storage.
import { createHash } from 'node:crypto';

export const SEMANTIC_FIELD_VERSION = 'semantic-field-v1';

// Raw source window for continuation detection, in UTF-16 code units (same bound as cleanText's
// 512 * 4 + 64). It covers a 600-code-unit blank prefix plus a trigger and internal whitespace.
// Everything after this window is dropped BEFORE normalize/replace so hostile long input stays O(1).
const CONTINUATION_RAW_WINDOW = 2112;

// Every value is a Unicode code-point cap. Over-limit input is truncated or dropped, never an
// error. Set-like fields keep the lexicographically first N normalized values so the stored
// set and its snapshot hash do not depend on event property order or array insertion order.
export const SEMANTIC_FIELD_LIMITS = Object.freeze({
  project: 128,
  task: 200,
  activeFiles: Object.freeze({ count: 16, item: 512 }),
  entities: Object.freeze({ count: 16, item: 128 }),
  latestUserIntent: 512,
  visibleAssistantFocus: 512,
  latestToolFocus: 512,
  currentTaskState: 768,
  queryText: 512,
});

export const SEMANTIC_CONTINUATION_TRIGGERS = Object.freeze([
  '继续', '接着', '继续做', '接着做', '继续吧', 'continue', 'go on',
]);
const CONTINUATION_TRIGGERS = new Set(SEMANTIC_CONTINUATION_TRIGGERS);

// Structured source kinds the host may feed to the field. A direct caller that omits all source
// fields is accepted; engram-disclosure/injected markers are always excluded before this list.
export const SEMANTIC_FIELD_SOURCE_ALLOWLIST = Object.freeze([
  'conversation', 'user', 'assistant', 'tool', 'file', 'task', 'environment', 'host', 'pre-step', 'model.tool.call',
]);

const CONTENT_FIELDS = Object.freeze([
  'project', 'task', 'activeFiles', 'entities', 'latestUserIntent',
  'visibleAssistantFocus', 'latestToolFocus', 'currentTaskState', 'queryText',
]);
const SELF_SOURCE_MARKERS = Object.freeze([
  'engram-disclosure', 'engram-injected', 'engram-self', 'engram-self-injected', 'self-injected',
]);
const FORBIDDEN_ROLES = new Set(['system', 'developer']);
const EMPTY_CONTENT = Object.freeze({
  project: '',
  task: '',
  activeFiles: Object.freeze([]),
  entities: Object.freeze([]),
  latestUserIntent: '',
  visibleAssistantFocus: '',
  latestToolFocus: '',
  currentTaskState: '',
  queryText: '',
});

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function normalizeSourceToken(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').trim().toLowerCase();
}

function sourceCandidates(event) {
  const values = [];
  if (typeof event.sourceKind === 'string') values.push(event.sourceKind);
  if (typeof event.origin === 'string') values.push(event.origin);
  if (typeof event.source === 'string') values.push(event.source);
  else if (event.source && typeof event.source === 'object') {
    if (typeof event.source.kind === 'string') values.push(event.source.kind);
    if (typeof event.source.sourceKind === 'string') values.push(event.source.sourceKind);
  }
  return values.map(normalizeSourceToken).filter((value) => value.length > 0);
}

function isSelfInjectedSource(value) {
  return SELF_SOURCE_MARKERS.some((marker) => value === marker || value.startsWith(marker + '.')
    || value.startsWith(marker + ':') || value.startsWith(marker + '/') || value.startsWith(marker + '_') || value.startsWith(marker + '-'));
}

function isAllowlistedSource(value) {
  return SEMANTIC_FIELD_SOURCE_ALLOWLIST.some((root) => value === root || value.startsWith(root + '.')
    || value.startsWith(root + ':') || value.startsWith(root + '/') || value.startsWith(root + '_') || value.startsWith(root + '-'));
}

function truncateCodePoints(value, maxChars) {
  if (value.length <= maxChars) return value;
  let count = 0;
  let out = '';
  for (const ch of value) {
    if (count >= maxChars) break;
    out += ch;
    count += 1;
  }
  return out;
}

function cleanText(value, maxChars) {
  if (typeof value !== 'string' || maxChars <= 0) return '';
  // Bound the work before normalizing/trimming; the rest of a hostile huge string is dropped.
  const bounded = value.slice(0, maxChars * 4 + 64);
  let cleaned = bounded.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) return '';
  cleaned = truncateCodePoints(cleaned, maxChars).trim();
  if (/[\uD800-\uDBFF]$/.test(cleaned)) cleaned = cleaned.slice(0, -1);
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return '';
  return cleaned;
}

function firstText(value, alias, maxChars) {
  const primary = cleanText(value, maxChars);
  return primary || cleanText(alias, maxChars);
}

function continuationCandidate(value) {
  if (typeof value !== 'string') return '';
  // Bound the raw input BEFORE NFKC/replace/trim: the whole continuation test (including leading
  // blanks after folding) is constant work even for multi-megabyte messages. A blank-only raw
  // window means a longer whitespace prefix or a trigger past the window is not a continuation;
  // the previous focus is left untouched.
  let candidate = value.slice(0, CONTINUATION_RAW_WINDOW).normalize('NFKC').replace(/\s+/gu, ' ').trim();
  candidate = candidate.slice(0, 512).trim();
  candidate = candidate.replace(/^[\s"'“”‘’「」『』]+/u, '');
  candidate = candidate.replace(/[\s"'“”‘’「」『』。.!！?？~～,，、;；:：…]+$/u, '');
  return candidate.toLowerCase();
}

function sameStringArray(left, right) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}

function mergeBoundedSet(existing, incoming, maxItems, maxChars) {
  const kept = new Set(existing);
  if (Array.isArray(incoming)) {
    for (const raw of incoming) {
      const value = cleanText(raw, maxChars);
      if (!value || kept.has(value)) continue;
      if (kept.size < maxItems) {
        kept.add(value);
        continue;
      }
      let largest = null;
      for (const item of kept) if (largest === null || item > largest) largest = item;
      if (value < largest) {
        kept.delete(largest);
        kept.add(value);
      }
    }
  }
  return [...kept].sort();
}

function hasSemanticContent(content) {
  return content.latestUserIntent.length > 0 || content.project.length > 0 || content.task.length > 0
    || content.activeFiles.length > 0 || content.entities.length > 0
    || content.visibleAssistantFocus.length > 0 || content.latestToolFocus.length > 0
    || content.currentTaskState.length > 0 || content.queryText.length > 0;
}

function canonicalJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite numbers are not canonical JSON');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  throw new TypeError('unsupported canonical JSON value');
}

function snapshotHashOf(content) {
  // Hash only the semantic content fields: stepId and sourceSeqRange are bookkeeping and must
  // not change the hash when the semantic content is the same.
  const payload = {};
  for (const field of CONTENT_FIELDS) payload[field] = content[field];
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

function freezeRange(range) {
  return range === null ? null : Object.freeze({ from: range.from, to: range.to });
}

function ignoredReceipt(reason, hash, range) {
  return Object.freeze({
    status: 'ignored', accepted: false, changed: false, reason, continuation: false,
    fallbackUsed: false, snapshotHash: hash, sourceSeqRange: freezeRange(range),
  });
}

export class SemanticField {
  #content = EMPTY_CONTENT;
  #snapshotHash = null;
  #seqRange = null;
  #cache = null;
  #stepCounter = 0;

  observe(event) {
    if (!isPlainObject(event)) return ignoredReceipt('invalid-event', this.#snapshotHash, this.#seqRange);
    const rawSources = sourceCandidates(event);
    if (event.injected || event.selfInjected || event.isInjection
      || rawSources.some(isSelfInjectedSource)) {
      return ignoredReceipt('self-injected', this.#snapshotHash, this.#seqRange);
    }
    if (rawSources.length > 0 && !rawSources.every(isAllowlistedSource)) {
      return ignoredReceipt('source-not-allowlisted', this.#snapshotHash, this.#seqRange);
    }
    // An explicitly supplied but empty/non-string actorRole is not the same as an omitted one:
    // fail closed as an unverifiable source instead of silently treating it as a direct user call.
    const hasActorRole = Object.hasOwn(event, 'actorRole') && event.actorRole !== undefined;
    const hasRole = Object.hasOwn(event, 'role') && event.role !== undefined;
    const rawActorRole = hasActorRole ? event.actorRole : (hasRole ? event.role : undefined);
    if (rawActorRole !== undefined && (typeof rawActorRole !== 'string' || normalizeSourceToken(rawActorRole).length === 0)) {
      return ignoredReceipt('source-not-allowlisted', this.#snapshotHash, this.#seqRange);
    }
    const actorRole = rawActorRole === undefined ? '' : normalizeSourceToken(rawActorRole);
    const kind = normalizeSourceToken(event.kind);
    if (FORBIDDEN_ROLES.has(actorRole) || /^(?:system|developer)(?:[.:/_-]|$)/.test(kind)) {
      return ignoredReceipt('source-not-allowlisted', this.#snapshotHash, this.#seqRange);
    }

    const roleAbsent = actorRole.length === 0 && kind.length === 0;
    const isUser = actorRole === 'user' || /^user(?:[.:/_-]|$)/.test(kind) || roleAbsent;
    const isAssistant = actorRole === 'assistant' || /^assistant(?:[.:/_-]|$)/.test(kind);
    const isTool = actorRole === 'tool' || /^tool(?:[.:/_-]|$)/.test(kind);
    const hiddenAssistant = isAssistant && (event.visible === false || event.hidden === true
      || event.visibility === 'hidden' || /(?:^|[.:/_-])(?:reasoning|thinking|hidden|internal)(?:$|[.:/_-])/.test(kind));

    const previous = this.#content;
    const next = { ...previous };
    let changed = false;
    const assign = (field, value) => {
      if (value.length > 0 && next[field] !== value) {
        next[field] = value;
        changed = true;
      }
    };

    assign('project', firstText(event.project, event.projectId, SEMANTIC_FIELD_LIMITS.project));
    assign('task', firstText(event.task, event.taskId, SEMANTIC_FIELD_LIMITS.task));
    assign('latestUserIntent', cleanText(event.latestUserIntent, SEMANTIC_FIELD_LIMITS.latestUserIntent));
    assign('visibleAssistantFocus', hiddenAssistant ? '' : cleanText(event.visibleAssistantFocus, SEMANTIC_FIELD_LIMITS.visibleAssistantFocus));
    assign('latestToolFocus', cleanText(event.latestToolFocus, SEMANTIC_FIELD_LIMITS.latestToolFocus));
    assign('currentTaskState', cleanText(event.currentTaskState, SEMANTIC_FIELD_LIMITS.currentTaskState));
    assign('queryText', cleanText(event.queryText, SEMANTIC_FIELD_LIMITS.queryText));

    const mergedFiles = mergeBoundedSet(previous.activeFiles, event.activeFiles,
      SEMANTIC_FIELD_LIMITS.activeFiles.count, SEMANTIC_FIELD_LIMITS.activeFiles.item);
    if (!sameStringArray(mergedFiles, previous.activeFiles)) {
      next.activeFiles = Object.freeze(mergedFiles);
      changed = true;
    }
    const mergedEntities = mergeBoundedSet(previous.entities, event.entities,
      SEMANTIC_FIELD_LIMITS.entities.count, SEMANTIC_FIELD_LIMITS.entities.item);
    if (!sameStringArray(mergedEntities, previous.entities)) {
      next.entities = Object.freeze(mergedEntities);
      changed = true;
    }

    const rawText = typeof event.text === 'string' ? event.text : '';
    const text = cleanText(rawText, SEMANTIC_FIELD_LIMITS.latestUserIntent);
    let continuation = false;
    let fallbackUsed = false;
    if (text.length > 0) {
      if (isUser && CONTINUATION_TRIGGERS.has(continuationCandidate(rawText))) {
        // A bare "继续/接着做" carries no new intent text: keep the current project/task/tool
        // (and other) focus untouched so the same semantic hash can reuse the previous result.
        continuation = true;
        fallbackUsed = hasSemanticContent(previous);
      } else if (isUser) {
        assign('latestUserIntent', cleanText(event.latestUserIntent, SEMANTIC_FIELD_LIMITS.latestUserIntent) || text);
        assign('queryText', cleanText(event.queryText, SEMANTIC_FIELD_LIMITS.queryText) || text);
      } else if (isAssistant && !hiddenAssistant) {
        assign('visibleAssistantFocus', cleanText(event.visibleAssistantFocus, SEMANTIC_FIELD_LIMITS.visibleAssistantFocus) || text);
      } else if (isTool) {
        const toolName = cleanText(event.toolName, SEMANTIC_FIELD_LIMITS.project);
        const toolText = cleanText(event.latestToolFocus, SEMANTIC_FIELD_LIMITS.latestToolFocus)
          || (toolName.length > 0 ? (text.length > 0 ? toolName + ': ' + text : toolName) : text);
        assign('latestToolFocus', cleanText(toolText, SEMANTIC_FIELD_LIMITS.latestToolFocus));
      }
    }

    // sourceSeqRange tracks every accepted (non-self-injected) observed event, including events
    // that carry no new semantic content. It is deliberately not part of snapshotHash.
    let rangeFrom = this.#seqRange === null ? null : this.#seqRange.from;
    let rangeTo = this.#seqRange === null ? null : this.#seqRange.to;
    const addSeq = (value) => {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return;
      rangeFrom = rangeFrom === null ? value : Math.min(rangeFrom, value);
      rangeTo = rangeTo === null ? value : Math.max(rangeTo, value);
    };
    addSeq(event.seq);
    if (Array.isArray(event.sourceSeqRange) && event.sourceSeqRange.length === 2) {
      addSeq(event.sourceSeqRange[0]);
      addSeq(event.sourceSeqRange[1]);
    } else if (isPlainObject(event.sourceSeqRange)) {
      addSeq(event.sourceSeqRange.from);
      addSeq(event.sourceSeqRange.to);
    }
    if (rangeFrom !== null && rangeTo !== null) this.#seqRange = { from: rangeFrom, to: rangeTo };

    if (changed) {
      this.#content = next;
      if (hasSemanticContent(next)) {
        const hash = snapshotHashOf(next);
        if (hash !== this.#snapshotHash) {
          this.#snapshotHash = hash;
          if (this.#cache !== null && this.#cache.hash !== hash) this.#cache = null;
        }
      } else {
        this.#snapshotHash = null;
        this.#cache = null;
      }
    }

    return Object.freeze({
      status: 'ok', accepted: true, changed, continuation, fallbackUsed,
      snapshotHash: this.#snapshotHash, sourceSeqRange: freezeRange(this.#seqRange),
    });
  }

  step(options = {}) {
    const opts = options === undefined || options === null ? {} : options;
    if (!isPlainObject(opts)) throw new TypeError('semanticStep options must be a plain object');
    const compute = opts.compute;
    if (compute !== undefined && typeof compute !== 'function') throw new TypeError('semanticStep compute must be a function');
    let stepId;
    if (opts.stepId !== undefined) {
      if (typeof opts.stepId !== 'string' || opts.stepId.trim().length === 0 || opts.stepId.trim().length > 128) {
        throw new TypeError('semanticStep stepId must be a non-empty string up to 128 characters');
      }
      stepId = opts.stepId.trim();
    }
    if (opts.cacheKey !== undefined && (typeof opts.cacheKey !== 'string' || opts.cacheKey.length === 0 || opts.cacheKey.length > 512)) {
      throw new TypeError('semanticStep cacheKey must be a non-empty string up to 512 characters');
    }
    const cacheKey = opts.cacheKey ?? '';
    // Count every step that passed option validation, including caller-supplied stepIds,
    // abstentions, cache hits and steps without compute. A validation error above never counts.
    this.#stepCounter += 1;
    if (stepId === undefined) stepId = 'semantic-step:' + this.#stepCounter;
    if (!hasSemanticContent(this.#content)) {
      return Object.freeze({
        status: 'abstain', code: 'SEMANTIC_ABSTAIN', reason: 'no-semantic-content', stepId,
        snapshot: null, snapshotHash: null, reused: false, computed: false, result: null,
      });
    }
    const snapshot = this.#snapshot(stepId);
    const hash = this.#snapshotHash;
    if (this.#cache !== null && this.#cache.hash === hash && this.#cache.cacheKey === cacheKey) {
      return Object.freeze({
        status: 'ok', stepId, snapshot, snapshotHash: hash, reused: true, computed: false, result: this.#cache.result,
      });
    }
    if (compute === undefined) {
      return Object.freeze({
        status: 'ok', stepId, snapshot, snapshotHash: hash, reused: false, computed: false, result: null,
      });
    }
    const result = compute(snapshot);
    this.#cache = { hash, cacheKey, result };
    return Object.freeze({
      status: 'ok', stepId, snapshot, snapshotHash: hash, reused: false, computed: true, result,
    });
  }

  status() {
    return Object.freeze({
      version: SEMANTIC_FIELD_VERSION,
      hasSemantic: hasSemanticContent(this.#content),
      snapshotHash: this.#snapshotHash,
      sourceSeqRange: freezeRange(this.#seqRange),
      stepCount: this.#stepCounter,
      cached: this.#cache !== null && this.#cache.hash === this.#snapshotHash,
      limits: SEMANTIC_FIELD_LIMITS,
    });
  }

  #snapshot(stepId) {
    return Object.freeze({
      stepId,
      version: SEMANTIC_FIELD_VERSION,
      project: this.#content.project,
      task: this.#content.task,
      activeFiles: Object.freeze([...this.#content.activeFiles]),
      entities: Object.freeze([...this.#content.entities]),
      latestUserIntent: this.#content.latestUserIntent,
      visibleAssistantFocus: this.#content.visibleAssistantFocus,
      latestToolFocus: this.#content.latestToolFocus,
      currentTaskState: this.#content.currentTaskState,
      queryText: this.#content.queryText,
      sourceSeqRange: freezeRange(this.#seqRange),
      snapshotHash: this.#snapshotHash,
    });
  }
}
