// plan: DSH Host wiring core with injected DSH-only helpers; real runtime, fake ctx can exercise it.
import fs from 'node:fs';
import path from 'node:path';
import { ServerAdapter } from 'engram-server-adapter';
import { createEngramRuntime } from './src/index.js';
import { createPreStepHandler, createDshSessionCompletionSource, createDshSessionCaptureObserver, createDshLlmSleepExtractor, createCompactionEpochTracker, createHostExperienceTracker, experienceLessonsFromMaterials, experienceToolResultEnvelope, experienceSessionEndEnvelope, CAPTURE_CATEGORY_SWITCH_IDS } from './host-hooks.js';
import { createEngramSkillProvider } from './host-skill-provider.js';
import { externalStateFor, executeExternalSkillCommand, isExternalSkillAction, ExternalSkillError, EXTERNAL_SKILL_ACTIONS, readExternalState, writeExternalState } from './external-skill-manager.js';
export { externalStateFor, executeExternalSkillCommand, isExternalSkillAction, ExternalSkillError, EXTERNAL_SKILL_ACTIONS, readExternalState, writeExternalState };

export function createExternalDisclosurePort(external, { isEnabled = null } = {}) {
  if (!external || !Array.isArray(external.roots)) throw new TypeError('external disclosure needs roots');
  const enabled = () => typeof isEnabled !== 'function' || isEnabled() !== false;
  const EMPTY = Object.freeze({ entries: Object.freeze([]), diagnostics: Object.freeze([]), missingIds: Object.freeze([]), ignoredCount: 0, disabledCount: 0, activeCount: 0, changedCount: 0, shadowedCount: 0, invalidCount: 0, missingCount: 0, indexedCount: 0 });
  return Object.freeze({
    state() { return enabled() ? externalStateFor(external) : EMPTY; },
    read(entry) {
      if (!enabled()) throw new Error('external skills are disabled');
      if (!entry || typeof entry.sourcePath !== 'string') throw new Error('external skill source is unavailable');
      return fs.readFileSync(entry.sourcePath, 'utf8');
    },
  });
}

export const ENGRAM_VIEW_PATH = '/engram-api/view';
export const ENGRAM_COMMAND_PATH = '/engram-api/command';
// m8-P6: view names come from the runtime contribution registry; runtimes/fakes without a contribution lister
// (old host tests) fall back to the legacy built-in seven-name allowlist.
const LEGACY_VIEW_NAMES = new Set(['home', 'star-map', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls']);
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
function json(status, payload) { return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS }); }
/** Read the live contribution catalog once per view request (clientAdapter first, then uiShell); any failure -> null. */
function readContributionCatalog(rt) {
  try {
    const services = rt && rt.services ? rt.services : null; if (!services) return null;
    for (const source of [services.clientAdapter, services.uiShell]) {
      if (!source || typeof source.listContributions !== 'function') continue;
      const list = source.listContributions();
      if (Array.isArray(list)) return list;
    }
  } catch { /* optional metadata never fails the view */ }
  return null;
}
/** Whitelist projection: unknown fields and malformed entries never leave the host. */
function projectContributionCatalog(list) {
  if (!Array.isArray(list)) return null;
  const out = []; const seen = new Set();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (typeof entry.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(entry.id) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push({
      id: entry.id,
      title: typeof entry.title === 'string' ? entry.title.slice(0, 120) : '',
      view: typeof entry.view === 'string' ? entry.view.slice(0, 64) : '',
      switchId: typeof entry.switchId === 'string' ? entry.switchId.slice(0, 120) : '',
      readOnly: entry.readOnly === true,
      description: typeof entry.description === 'string' ? entry.description.slice(0, 300) : '',
      group: entry.group === 'system' ? 'system' : 'main',
      entryKind: entry.entryKind === 'standalone-entry' ? 'standalone-entry' : 'tab',
      enabled: entry.enabled === true,
    });
  }
  return out;
}
export function readExternalDigestState(file) { return readExternalState(file)?.digests ?? null; }
export function writeExternalDigestState(file, digests) { const prev = readExternalState(file); return writeExternalState(file, { digests, ignored: prev?.ignored ?? [], disabled: prev?.disabled ?? [] }); }

function switchEnabled(switches, id) {
  if (!switches || typeof switches.isEnabled !== 'function') return true;
  try { return switches.isEnabled(id) !== false; } catch (error) { if (error && error.code === 'SWITCH_UNKNOWN') return true; throw error; }
}
function skillCapabilities(rt) {
  const sw = rt && rt.services ? rt.services.featureSwitches : null;
  return { import: switchEnabled(sw, 'skill.import'), external: switchEnabled(sw, 'skill.external'), externalOverlay: switchEnabled(sw, 'skill.external.overlay'), externalFork: switchEnabled(sw, 'skill.external.fork') };
}
function parseImportRefs(reason) {
  // `\s` includes U+2028/U+2029 line separators; dotAll keeps a legal filename with those Unicode chars intact instead of dropping sourceHash too.
  const match = /^import:sha256:([0-9a-f]{64})(?::filename=(.*))?$/s.exec(typeof reason === 'string' ? reason : '');
  if (!match) return {};
  const filename = typeof match[2] === 'string' && /^[^\\/\u0000-\u001f\u007f]{1,120}$/.test(match[2]) ? match[2] : undefined;
  return { sourceHash: match[1], ...(filename !== undefined ? { filename } : {}) };
}
function parseSleepRefs(reason) {
  if (typeof reason !== 'string' || !reason.startsWith('sleep:')) return {};
  const raw = reason.slice(6); const hashIndex = raw.lastIndexOf('#'); if (hashIndex < 0) return {};
  const slashIndex = raw.lastIndexOf('/', hashIndex); if (slashIndex < 0) return {};
  const itemIndex = Number(raw.slice(hashIndex + 1)); if (!Number.isSafeInteger(itemIndex) || itemIndex < 0) return {};
  return { sourceId: raw.slice(0, slashIndex), batchId: raw.slice(slashIndex + 1, hashIndex), itemIndex };
}
/** Sleep provenance wins; otherwise the first real revision actor/reason proves only the recorded channel. */
function readSkillProvenance(rt, nodeId) {
  let record = null;
  const service = rt.services ? rt.services.sleepRuntime : null;
  if (service && typeof service.skillProvenance === 'function') record = service.skillProvenance(nodeId);
  let first = null;
  const pack = rt.services ? rt.services.skillPack : null;
  if (pack && typeof pack.history === 'function') { const history = pack.history(nodeId); if (Array.isArray(history) && history.length > 0) first = history[0]; }
  const actor = first && typeof first.actor === 'string' ? first.actor : null;
  const reason = first && typeof first.reason === 'string' ? first.reason : '';
  let origin = 'unknown'; const refs = {};
  if (record) {
    origin = 'sleep';
    Object.assign(refs, { sourceId: record.sourceId ?? null, batchId: record.batchId ?? null, itemIndex: record.itemIndex ?? null, status: record.status ?? null, time: record.createdAt ?? null });
  } else if (actor === 'external-fork' || reason.startsWith('fork:')) {
    origin = 'fork'; if (reason.startsWith('fork:')) refs.externalId = reason.slice(5);
  } else if (actor === 'skill-import' || reason.startsWith('import:')) {
    origin = 'import'; Object.assign(refs, parseImportRefs(reason));
  } else if (actor === 'sleep-runtime' || reason.startsWith('sleep:')) {
    origin = 'sleep'; Object.assign(refs, parseSleepRefs(reason));
  } else if (actor === 'skill-pack' || actor === 'ui:skill-manager') {
    origin = 'local';
  }
  if (record) { const { origin: _origin, ...rest } = record; return { ...rest, origin, refs }; }
  return { origin, refs };
}
function externalActionAllowed(action, capabilities) {
  if (!capabilities.external) return false;
  return action === 'external.fork' ? capabilities.externalFork : capabilities.externalOverlay;
}
function projectExternalDto(state, externalOptions, capabilities) {
  const entries = (state.entries || []).map((entry) => {
    if (!entry.shadowedBy) return entry;
    const winner = (state.entries || []).find((candidate) => candidate.id === entry.shadowedBy);
    return { ...entry, shadowedByName: winner ? (winner.name ?? null) : null };
  });
  const roots = (Array.isArray(externalOptions.roots) ? externalOptions.roots : []).map((root, index) => ({ index, path: typeof root === 'string' ? root : String(root), priority: index === 0 ? 'highest' : 'lower' }));
  const missing = (state.missingIds || []).map((id) => { const match = /^(\d+):(.+)$/.exec(String(id)); return match ? { id, rootIndex: Number(match[1]), displayPath: match[2], status: 'missing' } : { id, status: 'missing' }; });
  const shadow = entries.filter((entry) => entry.shadowedBy).map((entry) => ({ id: entry.id, shadowedBy: entry.shadowedBy, shadowedByName: entry.shadowedByName ?? null }));
  const actions = EXTERNAL_SKILL_ACTIONS.filter((definition) => externalActionAllowed(definition.action, capabilities));
  return { ...state, entries, missing, shadow, roots, actions };
}
function safeImportDiagnostics(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || typeof item.code !== 'string' || typeof item.message !== 'string') continue;
    if (item.severity !== 'error' && item.severity !== 'warning') continue;
    const entry = { severity: item.severity, code: item.code, message: item.message };
    if (typeof item.field === 'string') entry.field = item.field;
    if (Number.isSafeInteger(item.line) && item.line > 0) entry.line = item.line;
    if (Array.isArray(item.sameNameIds)) entry.sameNameIds = item.sameNameIds.filter((value) => typeof value === 'string').slice(0, 100);
    out.push(entry);
  }
  return out;
}
function safeImportExisting(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string') return null;
  return { id: value.id, name: typeof value.name === 'string' ? value.name : null, state: typeof value.state === 'string' ? value.state : null, revision: Number.isSafeInteger(value.revision) ? value.revision : null };
}
function safeFileDetails(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined;
  const out = {};
  for (const key of ['path', 'size', 'sha256', 'revHash', 'role', 'limit']) { const value = details[key]; if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) out[key] = value; }
  return Object.keys(out).length > 0 ? out : undefined;
}
function emptyExternalState() {
  return { entries: [], diagnostics: [], missingIds: [], ignoredCount: 0, disabledCount: 0, activeCount: 0, changedCount: 0, shadowedCount: 0, invalidCount: 0, missingCount: 0, indexedCount: 0 };
}

/** Authenticated read-only View JSON route; no command/state mutation here. */
export function createViewResource({ getRuntime, external = {} }) {
  return async (request) => {
    let name; let nodeId = null; let file = null;
    try { const url = new URL(request.url); name = url.searchParams.get('name'); nodeId = url.searchParams.get('nodeId'); file = url.searchParams.get('file'); } catch { return json(400, { ok: false, error: 'ENGRAM_VIEW_INVALID_URL' }); }
    if (!name) return json(400, { ok: false, error: 'ENGRAM_VIEW_UNKNOWN' });
    if (nodeId !== null && ((name !== 'skill-manager' && name !== 'knowledge-tree') || nodeId.trim().length === 0)) return json(400, { ok: false, error: 'ENGRAM_VIEW_INVALID_OPTIONS' });
    if (file !== null && (name !== 'skill-manager' || nodeId === null || nodeId.trim().length === 0 || file.length === 0)) return json(400, { ok: false, error: 'ENGRAM_VIEW_INVALID_OPTIONS' });
    try {
      const rt = await getRuntime();
      if (!rt) return json(503, { ok: false, error: 'ENGRAM_RUNTIME_NOT_READY' });
      // m8-P6: name validation runs against the live registry catalog (same read feeds the response contributions).
      // Behavior change: an unknown name while the runtime is not ready now returns 503 instead of 400.
      const contributionView = projectContributionCatalog(readContributionCatalog(rt));
      const allowedNames = contributionView === null ? LEGACY_VIEW_NAMES : new Set(contributionView.map((entry) => entry.id));
      if (!allowedNames.has(name)) return json(400, { ok: false, error: 'ENGRAM_VIEW_UNKNOWN' });
      if (name === 'skill-manager' && file !== null) {
        const gate = rt.services.clientAdapter.getView(name, {}) ?? null;
        if (!gate || gate.enabled === false) return json(403, { ok: false, error: 'ENGRAM_VIEW_DISABLED' });
        try {
          const result = rt.services.skillPack.readText({ nodeId, path: file });
          return json(200, { ok: true, file: result });
        } catch (error) {
          const code = error && typeof error.code === 'string' ? error.code : null;
          const details = safeFileDetails(error && error.details);
          const payloadFor = (status) => json(status, { ok: false, error: code, ...(details ? { details } : {}) });
          if (code === 'SKILL_FILE_NOT_FOUND' || code === 'SKILL_NODE_NOT_FOUND') return payloadFor(404);
          if (code === 'SKILL_INVALID') return json(400, { ok: false, error: code });
          if (code === 'SKILL_FILE_NOT_TEXT') return payloadFor(422);
          if (code === 'SKILL_FILE_TOO_LARGE') return payloadFor(413);
          if (code === 'SKILL_CONTENT_CORRUPT') return payloadFor(409);
          throw error;
        }
      }
      const view = rt.services.clientAdapter.getView(name, nodeId === null ? {} : { nodeId }) ?? null;
      let viewOut = view;
      if (name === 'skill-manager' && viewOut && typeof viewOut === 'object' && viewOut.enabled !== false && viewOut.data && typeof viewOut.data === 'object') {
        viewOut = { ...viewOut, data: { ...viewOut.data, capabilities: skillCapabilities(rt) } };
      }
      if (name === 'skill-manager' && viewOut && typeof viewOut === 'object' && viewOut.enabled !== false && viewOut.data && Array.isArray(viewOut.data.items)) {
        viewOut = { ...viewOut, data: { ...viewOut.data, items: viewOut.data.items.map((item) => ({ ...item, origin: readSkillProvenance(rt, item.id).origin })) } };
      }
      const activeSkillView = name === 'skill-manager' && viewOut && typeof viewOut === 'object' && viewOut.enabled !== false && viewOut.data && typeof viewOut.data === 'object';
      if (activeSkillView && Array.isArray(external.roots) && external.roots.length > 0) {
        const caps = skillCapabilities(rt);
        if (caps.external === true) {
          try {
            const state = externalStateFor(external);
            viewOut = { ...viewOut, external: projectExternalDto(state, external, caps) };
          } catch (error) {
            // An external scan/write failure must not take down the self-managed skill list or detail view.
            const code = error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : 'EXTERNAL_SCAN_FAILED';
            const degraded = projectExternalDto({ ...emptyExternalState(), diagnostics: [{ code }] }, external, caps);
            viewOut = { ...viewOut, external: { ...degraded, actions: [] } };
          }
        } else {
          // No scan, no baseline write, no root paths or entries while the external master switch is off.
          viewOut = { ...viewOut, external: { ...emptyExternalState(), roots: [], missing: [], shadow: [], actions: [], disabled: true, disabledReason: 'skill.external' } };
        }
      }
      if (name === 'skill-manager' && nodeId !== null && viewOut && typeof viewOut === 'object' && viewOut.enabled !== false && viewOut.data && viewOut.data.detail) {
        const detail = { ...viewOut.data.detail };
        try {
          const read = rt.services.skillPack.read({ nodeId });
          const document = read ? read.content : null;
          if (typeof document === 'string') {
            const match = document.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n(?:\r?\n)?/);
            const body = match ? document.slice(match[0].length) : document;
            detail.markdown = document; detail.body = body;
            if (body.trim().length === 0) detail.bodyError = 'SKILL_BODY_EMPTY';
          } else detail.bodyError = 'SKILL_BODY_UNAVAILABLE';
        } catch { detail.bodyError = 'SKILL_BODY_UNAVAILABLE'; }
        viewOut = { ...viewOut, data: { ...viewOut.data, detail: { ...detail, provenance: readSkillProvenance(rt, nodeId) } } };
      }
      if (name === 'star-map' && view && typeof view === 'object' && view.enabled !== false) {
        const hub = rt.services.featureSwitches;
        if (hub && typeof hub.snapshot === 'function') {
          const switches = hub.snapshot().filter((entry) => typeof entry.id === 'string' && entry.id.startsWith('ui.star-map.')).map((entry) => ({ id: entry.id, enabled: entry.enabled === true }));
          viewOut = { ...view, starSwitches: switches };
        }
      }
      // m8-P4: every view (enabled or disabled) carries the read-only UI switch list so the client can gate
      // navigation without an extra request. Hub missing or failing is tolerated: the field is simply omitted.
      if (viewOut && typeof viewOut === 'object') {
        try {
          const uiHub = rt.services.featureSwitches;
          if (uiHub && typeof uiHub.snapshot === 'function') {
            const uiSwitches = uiHub.snapshot().filter((entry) => entry && typeof entry.id === 'string' && entry.id.startsWith('ui.')).map((entry) => ({ id: entry.id, enabled: entry.enabled === true }));
            viewOut = { ...viewOut, uiSwitches };
          }
        } catch { /* optional UI switch manifest never fails the view */ }
      }
      // m8-P6: every view (enabled or disabled) carries the whitelisted contribution catalog so the client can build
      // navigation from the registry without an extra request. Missing lister or failing metadata omits the field.
      if (viewOut && typeof viewOut === 'object' && contributionView !== null) {
        viewOut = { ...viewOut, contributions: contributionView };
      }
      return json(200, { ok: true, view: viewOut });
    } catch (error) {
      return json(500, { ok: false, error: 'ENGRAM_VIEW_FAILED' });
    }
  };
}

const BODY_LIMIT = 64 * 1024;
function send(jsonErr, res, status, payload) { res.writeHead(status, JSON_HEADERS); res.end(JSON.stringify(payload)); }
/** Auth is enforced by the webServer route declaration; this handler only validates method/body and delegates. */
function featureKnownAndEnabled(switches, id) {
  try { return switches.isEnabled(id); }
  catch (error) { if (error && error.code === 'SWITCH_UNKNOWN') return true; throw error; }
}
export function createCommandHandler({ getRuntime, external = null, getTrustedSessionId = null }) {
  return async (req, res) => {
    if (req.method !== 'POST') { res.setHeader?.('allow', 'POST'); res.writeHead(405, JSON_HEADERS); res.end(JSON.stringify({ ok: false, error: 'ENGRAM_COMMAND_METHOD_NOT_ALLOWED' })); return; }
    if (!String(req.headers?.['content-type'] || '').toLowerCase().startsWith('application/json')) { send(null, res, 415, { ok: false, error: 'ENGRAM_COMMAND_JSON_REQUIRED' }); return; }
    let bytes = 0; const chunks = [];
    try { for await (const chunk of req) { const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); bytes += buf.length; if (bytes > BODY_LIMIT) { send(null, res, 413, { ok: false, error: 'ENGRAM_COMMAND_BODY_TOO_LARGE' }); return; } chunks.push(buf); } }
    catch { send(null, res, 400, { ok: false, error: 'ENGRAM_COMMAND_BODY_INVALID' }); return; }
    let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { send(null, res, 400, { ok: false, error: 'ENGRAM_COMMAND_BODY_INVALID' }); return; }
    if (!body || typeof body !== 'object' || Array.isArray(body)) { send(null, res, 400, { ok: false, error: 'ENGRAM_COMMAND_BODY_INVALID' }); return; }
    try {
      const rt = await getRuntime(); if (!rt) { send(null, res, 503, { ok: false, error: 'ENGRAM_RUNTIME_NOT_READY' }); return; }
      let result;
      if (isExternalSkillAction(body.action)) {
        if (!external || !Array.isArray(external.roots) || external.roots.length === 0) throw new ExternalSkillError('COMMAND_UNKNOWN', 'unknown action: ' + body.action);
        const switches = rt.services.featureSwitches;
        if (switches && typeof switches.isEnabled === 'function') {
          if (!featureKnownAndEnabled(switches, 'ui.shell')) throw new ExternalSkillError('COMMAND_FEATURE_DISABLED', 'ui.shell is disabled');
          if (!featureKnownAndEnabled(switches, 'ui.skill-manager')) throw new ExternalSkillError('COMMAND_FEATURE_DISABLED', 'ui.skill-manager is disabled');
        }
        result = executeExternalSkillCommand({ external, runtime: rt, action: body.action, input: body.input ?? {} });
      } else {
        // The channel attribution is injected by the trusted host adapter, never read from the browser body.
        const isRuleAction = body.action === 'rule.activate' || body.action === 'rule.retire' || body.action === 'rule.capture';
        const actor = isRuleAction ? 'ui:inbox' : 'ui:skill-manager';
        const context = { actor };
        if (body.action === 'rule.capture') {
          context.reason = 'ui:rule.capture';
          if (typeof getTrustedSessionId === 'function') {
            const trustedSessionId = await getTrustedSessionId(req);
            if (trustedSessionId !== undefined && trustedSessionId !== null) context.sessionId = trustedSessionId;
          }
        } else if (body.action === 'skill.reviewBatch') {
          // Batch review uses the same trusted host channel as the other skill commands; the browser never supplies actor/reason.
          context.reason = 'ui:skill.reviewBatch';
        }
        result = rt.services.commandApi.execute(body.action, body.input ?? {}, context);
      }
      send(null, res, 200, { ok: true, result });
    } catch (error) {
      const code = error && typeof error.code === 'string' ? error.code : null;
      const errorDetails = error && error.details && typeof error.details === 'object' ? error.details : {};
      if (code === 'RULE_CONFIRMATION_REQUIRED' || code === 'RULE_CONFIRMATION_INVALID' || code === 'RULE_REVIEW_REQUIRED' || code === 'RULE_INVALID' || code === 'RULE_RECALL_INVALID' || code === 'RULE_RECALL_REQUIRED' || code === 'COMMAND_CAPTURE_CONTEXT_REQUIRED' || code === 'WRITE_VALIDATION_FAILED') send(null, res, 400, { ok: false, error: code });
      else if (code === 'RULE_CONFLICT_UNRESOLVED') send(null, res, 409, { ok: false, error: code, details: { conflictNodeIds: Array.isArray(errorDetails.conflictNodeIds) ? errorDetails.conflictNodeIds.filter((id) => typeof id === 'string').slice(0, 100) : [] } });
      else if (code === 'RULE_DUPLICATE_TOPIC') send(null, res, 409, { ok: false, error: code, details: { existingId: typeof errorDetails.existingId === 'string' ? errorDetails.existingId : null, title: typeof errorDetails.title === 'string' ? errorDetails.title : null, revision: errorDetails.revision ?? null } });
      else if (code === 'RULE_CONFIRMATION_STALE' || code === 'RULE_CONFIRMATION_CONFLICT' || code === 'RULE_STATE_INVALID' || code === 'RULE_FEATURE_DISABLED' || code === 'RULE_WRONG_TYPE' || code === 'WRITE_REVISION_CONFLICT' || code === 'WRITE_TRANSITION_DENIED') send(null, res, 409, { ok: false, error: code });
      else if (code === 'RULE_NODE_NOT_FOUND') send(null, res, 404, { ok: false, error: code });
      else if (code === 'SKILL_IMPORT_INVALID') send(null, res, 422, { ok: false, error: code, details: { diagnostics: safeImportDiagnostics(errorDetails.diagnostics) } });
      else if (code === 'SKILL_IMPORT_TOO_LARGE') send(null, res, 413, { ok: false, error: code, details: { diagnostics: safeImportDiagnostics(errorDetails.diagnostics) } });
      else if (code === 'SKILL_IMPORT_DUPLICATE') { const existing = safeImportExisting(errorDetails.existing); send(null, res, 409, { ok: false, error: code, details: { diagnostics: [], ...(existing ? { existing } : {}) } }); }
      else if (code === 'SKILL_FEATURE_DISABLED') send(null, res, 409, { ok: false, error: 'COMMAND_FEATURE_DISABLED' });
      else if (code === 'SKILL_GATE_FAILED') send(null, res, 422, { ok: false, error: code });
      else if (code === 'COMMAND_UNKNOWN' || code === 'COMMAND_INVALID' || code === 'EXTERNAL_SKILL_INVALID') send(null, res, 400, { ok: false, error: code });
      else if (code === 'COMMAND_REVIEW_BATCH_CONTEXT_REQUIRED') send(null, res, 400, { ok: false, error: code });
      else if (code === 'COMMAND_FEATURE_DISABLED') send(null, res, 409, { ok: false, error: code });
      else if (code === 'EXTERNAL_SKILL_NOT_FOUND') send(null, res, 404, { ok: false, error: code });
      else if (code === 'EXTERNAL_SKILL_NOT_ACTIVE' || code === 'EXTERNAL_SKILL_CHANGED' || code === 'EXTERNAL_STATE_UNAVAILABLE') send(null, res, 409, { ok: false, error: code });
      else if (code === 'EXTERNAL_SKILL_UNAVAILABLE') send(null, res, 503, { ok: false, error: code });
      else send(null, res, 500, { ok: false, error: 'ENGRAM_COMMAND_FAILED' });
    }
  };
}

export function createHostPlugin({ defineTool, createUserMessage, isAgentLoopRequest = null, createRuntime = createEngramRuntime }) {
  if (typeof defineTool !== 'function' || typeof createUserMessage !== 'function') throw new TypeError('host plugin needs defineTool and createUserMessage');
  if (typeof createRuntime !== 'function') throw new TypeError('host plugin createRuntime must be a function');
  return {
    name: 'dsh-engram',
    inject: ['tools', 'skills'],
    apply(ctx, config = {}) {
      let readyRuntime = null; let liveRuntime = null;
      // K11 L0 capture switch gate: each category reads its own registered capture switch from the
      // live runtime hub (which already includes persisted overrides). Before the runtime is ready
      // there is no authoritative switch value, so the startup window fails closed for every
      // category (including capture.assistant, whose default is on) until the hub is readable.
      const captureCategoryEnabled = (category) => {
        const switchId = CAPTURE_CATEGORY_SWITCH_IDS[category];
        if (switchId === undefined) return false;
        const sw = liveRuntime && liveRuntime.services ? liveRuntime.services.featureSwitches : null;
        if (!sw || typeof sw.isEnabled !== 'function') return false;
        try { return sw.isEnabled(switchId) === true; }
        catch (error) {
          if (error && error.code === 'SWITCH_UNKNOWN') return false;
          try { ctx.logger?.warn?.('dsh-engram capture switch unavailable', { switchId, category, code: error && typeof error.code === 'string' ? error.code : null }); } catch { /* logging must not break host events */ }
          return false;
        }
      };
      const captureObserver = createDshSessionCaptureObserver({ getRuntime: async () => readyRuntime, isEnabled: captureCategoryEnabled, logger: ctx.logger });
      const externalOptions = { roots: config.externalSkillRoots, disabledSkills: config.disabledExternalSkills, maxDepth: config.externalSkillMaxDepth, stateFile: Array.isArray(config.externalSkillRoots) && config.externalSkillRoots.length > 0 && typeof config.dataRoot === 'string' && config.dataRoot.length > 0 ? path.join(config.dataRoot, 'external-skill-state.json') : undefined, acceptChanges: config.externalAcceptChanges === true };
      const sessionSource = createDshSessionCompletionSource({ isCaptureEnabled: captureCategoryEnabled });
      let sleepExtractor = null; let autoSleepBusy = false; let shuttingDown = false; const autoSleepTasks = new Set();
      const customSleep = config.sleepConfig && typeof config.sleepConfig === 'object' && !Array.isArray(config.sleepConfig) ? config.sleepConfig : null;
      const autoSleep = config.autoSleep !== false;
      const sleepConfig = autoSleep ? { ...(customSleep || {}), source: customSleep?.source ?? sessionSource, extractor: customSleep?.extractor ?? { extract(request) { if (!sleepExtractor) throw new Error('host default model is not available for Engram sleep'); return sleepExtractor.extract(request); } } } : (customSleep ?? undefined);
      const hasExternalRoots = Array.isArray(externalOptions.roots) && externalOptions.roots.length > 0;
      const externalEnabled = () => { const sw = liveRuntime && liveRuntime.services ? liveRuntime.services.featureSwitches : null; return switchEnabled(sw, 'skill.external'); };
      const disclosureConfig = hasExternalRoots ? { ...((config.disclosureConfig && typeof config.disclosureConfig === 'object' && !Array.isArray(config.disclosureConfig)) ? config.disclosureConfig : {}), externalSkills: createExternalDisclosurePort(externalOptions, { isEnabled: externalEnabled }) } : undefined;
      const explicitSkillProvider = createEngramSkillProvider({ getRuntime: async () => readyRuntime, ...(hasExternalRoots ? { getExternalState: async () => { const rt = await readyRuntime; const sw = rt && rt.services ? rt.services.featureSwitches : null; if (!switchEnabled(sw, 'skill.external')) return { entries: [] }; return externalStateFor(externalOptions); }, readExternalBody: (e) => fs.readFileSync(e.sourcePath, 'utf8') } : {}) });
      ctx.effect(() => {
        let disposed = false; let runtime = null;
        const ready = createRuntime({ dataRoot: config.dataRoot, ...(sleepConfig !== undefined ? { sleepConfig } : {}), ...(disclosureConfig !== undefined ? { disclosureConfig } : {}) }).then((rt) => {
          if (disposed) return rt.dispose();
          runtime = rt; liveRuntime = rt; return undefined;
        }, (error) => { if (!disposed) ctx.logger?.error?.('dsh-engram runtime failed', error); });
        readyRuntime = ready.then(() => runtime);
        return async () => {
          disposed = true; shuttingDown = true;
          await Promise.allSettled([...autoSleepTasks]);
          try { captureObserver.close(); await captureObserver.drain(); } catch (error) { ctx.logger?.warn?.('dsh-engram session capture drain failed', error); }
          liveRuntime = null;
          if (runtime) await runtime.dispose(); else await ready.catch(() => {});
        };
      });
      const lazyAdapter = Object.create(ServerAdapter.prototype);
      const agentAuditContexts = new WeakMap();
      lazyAdapter.callTool = async (toolName, args, exec) => {
        const rt = await readyRuntime;
        if (!rt) throw new Error('Engram runtime is not available');
        const agent = exec && typeof exec === 'object' ? exec.agent : null;
        const audit = agent && typeof agent === 'object' ? agentAuditContexts.get(agent) : undefined;
        return rt.services.serverAdapter.callTool(toolName, args, audit);
      };
      // Register once, synchronously. The real shell composition always includes the organize
      // pipeline; sleep is advertised only when this wiring actually supplies a sleepConfig.
      // Every execute still resolves the one readyRuntime and delegates to its concrete adapter.
      const lazyCapabilities = { sleep: sleepConfig !== undefined, organize: true };
      for (const definition of ServerAdapter.prototype.buildToolDefinitions.call(lazyAdapter, defineTool, lazyCapabilities)) ctx.tools.register(definition);
      // Default-off: the official skill catalog would otherwise expose Engram skills in full before T0 is replaced.
      let invalidateSkillCache = null;
      if (config.replaceOfficialSkills === true) {
        ctx.skills.registerProvider((control) => {
          invalidateSkillCache = control && typeof control.invalidate === 'function' ? () => control.invalidate() : null;
          return explicitSkillProvider;
        });
      }
      const compactionTracker = createCompactionEpochTracker();
      // M7.2c1-fix: the real host feed drives the auto-production experience outcome observer.
      // Recall materials track which experience lessons were exposed in a session+epoch; tool/call
      // names plus real tool/results become used/outcome observations; turn/end and session/disposed
      // close the observed session. Nothing is observed when no lesson was recalled.
      const experienceTracker = createHostExperienceTracker();
      const toolCallNames = new Map();
      const rememberToolCallName = (key, name) => {
        if (toolCallNames.has(key)) toolCallNames.delete(key);
        toolCallNames.set(key, name);
        while (toolCallNames.size > 4096) toolCallNames.delete(toolCallNames.keys().next().value);
      };
      const sessionIdOf = (session) => {
        // Malformed or hostile session objects (throwing id getters) are simply not observable:
        // the experience observer stays transparent and never turns an unusable identity into a warning.
        try {
          const value = session && typeof session.id === 'string' ? session.id.trim() : '';
          return value.length > 0 ? value : null;
        } catch { return null; }
      };
      const experienceObserverOf = (rt) => {
        const auto = rt && rt.services ? rt.services.autoProduction : null;
        if (auto && auto.experienceOutcomeObserver) return auto.experienceOutcomeObserver;
        try { return rt && rt.kernel && rt.kernel.ctx && typeof rt.kernel.ctx.get === 'function' ? rt.kernel.ctx.get('experienceOutcomeObserver') ?? null : null; }
        catch { return null; }
      };
      const observeExperienceTelemetry = (session, event) => {
        if (!event || typeof event !== 'object') return;
        const sessionId = sessionIdOf(session);
        if (sessionId === null) return;
        const type = event.type;
        const data = event.data && typeof event.data === 'object' ? event.data : {};
        const callKey = (callId) => sessionId + '\u0000' + String(callId);
        if (type === 'tool/call') {
          if (typeof data.callId === 'string' && data.callId.length > 0 && typeof data.name === 'string' && data.name.length > 0) rememberToolCallName(callKey(data.callId), data.name);
          return;
        }
        const observer = experienceObserverOf(liveRuntime);
        if (type === 'turn/end') {
          const endEnvelope = experienceSessionEndEnvelope(sessionId);
          if (endEnvelope && observer && typeof observer.sessionEnded === 'function') observer.sessionEnded(endEnvelope);
          return;
        }
        if (type !== 'tool/result' || !observer || typeof observer.observeToolResult !== 'function') return;
        const message = data.message && typeof data.message === 'object' ? data.message : null;
        if (!message || message.role !== 'tool') return;
        const callId = typeof message.toolCallId === 'string' && message.toolCallId.length > 0
          ? message.toolCallId
          : (message.source && typeof message.source.callId === 'string' && message.source.callId.length > 0 ? message.source.callId : null);
        const toolName = callId === null ? null : (toolCallNames.get(callKey(callId)) ?? null);
        if (callId !== null) toolCallNames.delete(callKey(callId));
        if (toolName === null) return;
        const epoch = compactionTracker.epochFor(sessionId);
        const isError = message.isError === true || (data.error !== undefined && data.error !== null);
        const lessonIds = experienceTracker.recalledFor({ sessionId, epoch }).map((item) => item.lessonId);
        const envelope = experienceToolResultEnvelope({ sessionId, event, toolName, callId, epoch, lessonIds });
        if (!envelope) return;
        const used = observer.observeToolResult(envelope);
        if (used && used.status === 'observed' && Array.isArray(used.events)) {
          experienceTracker.markUsed({ sessionId, epoch, lessonIds: used.events.map((item) => item.lessonId) });
        }
        // A real execution result after a recalled lesson was actually used is the only outcome
        // signal: failure is hurt, success is helped. Recall tools themselves are not outcomes.
        if (typeof observer.observeOutcome !== 'function' || /^(engram|experience)[._-]/u.test(toolName)) return;
        for (const item of experienceTracker.pendingOutcome({ sessionId, epoch })) {
          const observation = observer.observeOutcome({ lessonId: item.lessonId, sessionId, epoch, outcome: isError ? 'hurt' : 'helped', evidenceKind: 'tool-result', observed: true, sourceRef: envelope.sourceRef });
          if (observation && observation.status === 'observed') experienceTracker.markOutcome({ sessionId, epoch, lessonId: item.lessonId });
        }
      };
      const preStep = createPreStepHandler({
        getRuntime: async () => readyRuntime,
        createUserMessage, logger: ctx.logger, auditContexts: agentAuditContexts, compactionTracker,
        onSemanticRecall: ({ sessionId, epoch, materials }) => {
          experienceTracker.recordRecalled({ sessionId, epoch, lessons: experienceLessonsFromMaterials(materials) });
        },
      });
      ctx.on('agent/pre-step', async (payload, next) => {
        try { invalidateSkillCache?.(); } catch { /* provider cache invalidation is best-effort */ }
        return preStep(payload, next);
      });
      // M6-3 metadata observers are transparent and fail closed. They never alter persistence
      // or the model stream. Durable delivery is exact-id over the user/message event; adoption
      // is the main-loop request-entry observation, not proof of provider receipt or model use.
      ctx.on('session/event', (session, event) => {
        try {
          const message = event && event.type === 'user/message' ? event.data : null;
          if (!message || message.role !== 'user' || !message.source || message.source.kind !== 'engram-disclosure') return;
          const gate = liveRuntime && liveRuntime.services ? liveRuntime.services.disclosureGate : null;
          if (gate && typeof gate.recordSemanticCardDelivered === 'function') gate.recordSemanticCardDelivered(message.id);
        } catch (error) { ctx.logger?.warn?.('dsh-engram delivered observer failed', error); }
      });
      ctx.on('session/event', (session, event) => {
        try { compactionTracker.observe(session, event); }
        catch (error) { ctx.logger?.warn?.('dsh-engram compaction epoch observer failed', error); }
      });
      ctx.on('session/event', (session, event) => {
        try { observeExperienceTelemetry(session, event); }
        catch (error) { ctx.logger?.warn?.('dsh-engram experience telemetry observer failed', error); }
      });
      ctx.on('session/event', (session, event) => {
        try { captureObserver.observe(session, event); }
        catch (error) { ctx.logger?.warn?.('dsh-engram session capture observer failed', error); }
      });
      ctx.on('session/disposed', (session) => {
        try {
          const sessionId = sessionIdOf(session);
          if (sessionId === null) return;
          const observer = experienceObserverOf(liveRuntime);
          const endEnvelope = experienceSessionEndEnvelope(sessionId);
          if (endEnvelope && observer && typeof observer.sessionEnded === 'function') observer.sessionEnded(endEnvelope);
          experienceTracker.forget(sessionId);
        } catch (error) { ctx.logger?.warn?.('dsh-engram experience session-ended observer failed', error); }
      });
      ctx.on('llm/stream', (options, next) => {
        try {
          const gate = liveRuntime && liveRuntime.services ? liveRuntime.services.disclosureGate : null;
          if (gate && typeof gate.recordSemanticCardAdopted === 'function' && typeof isAgentLoopRequest === 'function' && isAgentLoopRequest(options) === true && Array.isArray(options.messages)) {
            for (const message of options.messages) if (message && typeof message.id === 'string') gate.recordSemanticCardAdopted(message.id);
          }
        } catch (error) { ctx.logger?.warn?.('dsh-engram adopted observer failed', error); }
        return next();
      });
      if (typeof ctx.inject === 'function') {
        if (autoSleep) {
          ctx.inject(['llm', 'agentDefaultModel'], (llmCtx) => {
            sleepExtractor = createDshLlmSleepExtractor({ getLlm: async () => llmCtx.llm, getSelection: () => llmCtx.agentDefaultModel.currentSelection() });
          });
          ctx.inject(['sessions'], (sessionCtx) => {
            sessionCtx.on('session/event', (session, event) => {
              if (!sessionSource.observe(session, event) || autoSleepBusy || shuttingDown) return;
              autoSleepBusy = true;
              const task = (async () => { try { const rt = await readyRuntime; if (rt) { try { await rt.services.sleepRuntime.run({ trigger: 'session-end', sourceId: 'dsh-session' }); } catch (error) { ctx.logger?.warn?.('dsh-engram auto sleep failed', error); } } } catch (error) { ctx.logger?.warn?.('dsh-engram auto sleep task failed', error); } finally { autoSleepBusy = false; autoSleepTasks.delete(task); } })();
              autoSleepTasks.add(task);
            });
          });
        }
      }
      // Optional explicit /engram entry: works even when the official tool-skill consumer is disabled.
      if (typeof ctx.inject === 'function') {
        ctx.inject(['commands'], (commandCtx) => {
          if (!commandCtx.commands || typeof commandCtx.commands.register !== 'function') return;
          commandCtx.effect(() => commandCtx.commands.register({
            name: 'engram',
            description: 'List or show Engram skills, or search Engram memory/experience/skill metadata',
            input: { hint: '[search <intent> | show <name>]' },
            recordInput: false,
            handler: async ({ rawInput }) => {
              const text = typeof rawInput === 'string' ? rawInput.trim() : '';
              const rt = await readyRuntime;
              if (!rt) return { kind: 'error', text: 'Engram runtime is not ready' };
              if (text.startsWith('search ')) {
                const intent = text.slice(7).trim();
                if (!intent) return { kind: 'error', text: 'usage: /engram search <intent>' };
                try {
                  const found = rt.services.disclosureGate.find({ intent });
                  if (found.status !== 'ok') return { kind: 'error', text: 'Engram search unavailable: ' + String(found.code || found.status) };
                  if (!found.results.length) return { kind: 'success', text: 'Engram: no matching entries' };
                  const lines = found.results.slice(0, 20).map((r) => '- [' + r.kind + '] ' + (r.metadata?.title || r.metadata?.name || 'untitled') + (r.metadata?.state ? ' (' + r.metadata.state + ')' : '') + (r.source === 'external' ? ' [' + r.source + ']' : ''));
                  return { kind: 'success', text: 'Engram matches:\n' + lines.join('\n') };
                } catch (error) { return { kind: 'error', text: 'Engram search failed: ' + String(error && error.code || error && error.message || error) }; }
              }
              if (text.startsWith('show ')) {
                const wanted = text.slice(5).trim();
                if (!wanted) return { kind: 'error', text: 'usage: /engram show <skill name or alias>' };
                try {
                  const all = await explicitSkillProvider.list();
                  const usable = all.filter((candidate) => candidate.invocation?.userInvocable !== false);
                  let pool = usable.filter((candidate) => candidate.name === wanted);
                  if (!pool.length) pool = usable.filter((candidate) => String(candidate.metadata?.engramName || '').toLowerCase() === wanted.toLowerCase());
                  if (!pool.length) {
                    const blocked = all.some((candidate) => String(candidate.metadata?.engramName || '').toLowerCase() === wanted.toLowerCase());
                    return { kind: 'error', text: blocked ? 'Engram skill is not user-invocable: ' + wanted : 'Engram skill not found: ' + wanted };
                  }
                  if (pool.length > 1) return { kind: 'error', text: 'Engram skill name is ambiguous: ' + wanted + ' (aliases: ' + pool.map((candidate) => candidate.name).join(', ') + ')' };
                  const loaded = await explicitSkillProvider.get(pool[0]);
                  if (!loaded) return { kind: 'error', text: 'Engram skill changed or is no longer active: ' + wanted };
                  return { kind: 'success', text: 'Engram skill ' + String(loaded.metadata?.engramName || loaded.name) + ' [' + loaded.source + ']:\n' + String(loaded.content || '') };
                } catch (error) { return { kind: 'error', text: 'Engram skill load failed: ' + String(error && error.code || error && error.message || error) }; }
              }
              if (text.length > 0) return { kind: 'error', text: 'usage: /engram [search <intent> | show <name>]' };
              try {
                const all = await explicitSkillProvider.list();
                const skills = all.filter((candidate) => candidate.invocation?.userInvocable !== false);
                if (!skills.length) return { kind: 'success', text: 'Engram: no active skills' };
                return { kind: 'success', text: 'Engram active skills:\n' + skills.slice(0, 50).map((candidate) => '- ' + String(candidate.name) + ' — ' + String(candidate.metadata?.engramName || candidate.name) + ' [' + String(candidate.source) + ']').join('\n') };
              } catch (error) { return { kind: 'error', text: 'Engram skill list failed: ' + String(error && error.code || error && error.message || error) }; }
            },
          }));
        });
      }
      // Optional: SDK/headless profiles have no webServer and must not be forced to mount one.
      if (typeof ctx.inject === 'function') {
        ctx.inject(['webServer'], (webCtx) => {
          webCtx.effect(() => webCtx.webServer.register({
            kind: 'exact', path: ENGRAM_VIEW_PATH, auth: 'required',
            resource: createViewResource({ getRuntime: async () => readyRuntime, external: externalOptions }),
          }));
          webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: ENGRAM_COMMAND_PATH, auth: 'required', handler: createCommandHandler({ getRuntime: async () => readyRuntime, external: externalOptions }) }));
        });
      }
    },
  };
}
