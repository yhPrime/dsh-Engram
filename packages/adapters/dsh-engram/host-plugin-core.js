// plan: DSH Host wiring core with injected DSH-only helpers; real runtime, fake ctx can exercise it.
import fs from 'node:fs';
import path from 'node:path';
import { ServerAdapter } from 'engram-server-adapter';
import { createEngramRuntime } from './src/index.js';
import { createPreStepHandler, createDshSessionCompletionSource, createDshLlmSleepExtractor } from './host-hooks.js';
import { createEngramSkillProvider } from './host-skill-provider.js';
import { externalStateFor, executeExternalSkillCommand, isExternalSkillAction, ExternalSkillError, EXTERNAL_SKILL_ACTIONS, readExternalState, writeExternalState } from './external-skill-manager.js';
export { externalStateFor, executeExternalSkillCommand, isExternalSkillAction, ExternalSkillError, EXTERNAL_SKILL_ACTIONS, readExternalState, writeExternalState };

export function createExternalDisclosurePort(external) {
  if (!external || !Array.isArray(external.roots)) throw new TypeError('external disclosure needs roots');
  return Object.freeze({
    state() { return externalStateFor(external); },
    read(entry) { if (!entry || typeof entry.sourcePath !== 'string') throw new Error('external skill source is unavailable'); return fs.readFileSync(entry.sourcePath, 'utf8'); },
  });
}

export const ENGRAM_VIEW_PATH = '/engram-api/view';
export const ENGRAM_COMMAND_PATH = '/engram-api/command';
const WORKBENCH_VIEWS = new Set(['star-map', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls']);
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
function json(status, payload) { return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS }); }
export function readExternalDigestState(file) { return readExternalState(file)?.digests ?? null; }
export function writeExternalDigestState(file, digests) { const prev = readExternalState(file); return writeExternalState(file, { digests, ignored: prev?.ignored ?? [], disabled: prev?.disabled ?? [] }); }

/** Sleep owns the engram_sleep_items schema; the host only consumes its read-only service. */
function readSkillProvenance(rt, nodeId) {
  const service = rt.services ? rt.services.sleepRuntime : null;
  if (!service || typeof service.skillProvenance !== 'function') return { origin: 'unknown' };
  const record = service.skillProvenance(nodeId);
  if (!record) return { origin: 'local' };
  const { origin: _ignored, ...rest } = record;
  return { origin: 'sleep', ...rest };
}

/** Authenticated read-only View JSON route; no command/state mutation here. */
export function createViewResource({ getRuntime, external = {} }) {
  return async (request) => {
    let name; let nodeId = null;
    try { const url = new URL(request.url); name = url.searchParams.get('name'); nodeId = url.searchParams.get('nodeId'); } catch { return json(400, { ok: false, error: 'ENGRAM_VIEW_INVALID_URL' }); }
    if (!name || !WORKBENCH_VIEWS.has(name)) return json(400, { ok: false, error: 'ENGRAM_VIEW_UNKNOWN' });
    if (nodeId !== null && ((name !== 'skill-manager' && name !== 'knowledge-tree') || nodeId.trim().length === 0)) return json(400, { ok: false, error: 'ENGRAM_VIEW_INVALID_OPTIONS' });
    try {
      const rt = await getRuntime();
      if (!rt) return json(503, { ok: false, error: 'ENGRAM_RUNTIME_NOT_READY' });
      const view = rt.services.clientAdapter.getView(name, nodeId === null ? {} : { nodeId }) ?? null;
      let viewOut = view;
      if (name === 'skill-manager' && viewOut && typeof viewOut === 'object' && viewOut.enabled !== false && viewOut.data && Array.isArray(viewOut.data.items)) {
        viewOut = { ...viewOut, data: { ...viewOut.data, items: viewOut.data.items.map((item) => ({ ...item, origin: readSkillProvenance(rt, item.id).origin })) } };
      }
      if (name === 'skill-manager' && Array.isArray(external.roots) && external.roots.length > 0) {
        const state = externalStateFor(external);
        viewOut = viewOut && typeof viewOut === 'object' ? { ...viewOut, external: { ...state, actions: EXTERNAL_SKILL_ACTIONS } } : viewOut;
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
export function createCommandHandler({ getRuntime, external = null }) {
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
        result = rt.services.commandApi.execute(body.action, body.input ?? {});
      }
      send(null, res, 200, { ok: true, result });
    } catch (error) {
      const code = error && typeof error.code === 'string' ? error.code : null;
      if (code === 'COMMAND_UNKNOWN' || code === 'COMMAND_INVALID' || code === 'EXTERNAL_SKILL_INVALID') send(null, res, 400, { ok: false, error: code });
      else if (code === 'COMMAND_FEATURE_DISABLED') send(null, res, 409, { ok: false, error: code });
      else if (code === 'EXTERNAL_SKILL_NOT_FOUND') send(null, res, 404, { ok: false, error: code });
      else if (code === 'EXTERNAL_SKILL_NOT_ACTIVE' || code === 'EXTERNAL_SKILL_CHANGED' || code === 'EXTERNAL_STATE_UNAVAILABLE') send(null, res, 409, { ok: false, error: code });
      else if (code === 'EXTERNAL_SKILL_UNAVAILABLE') send(null, res, 503, { ok: false, error: code });
      else send(null, res, 500, { ok: false, error: 'ENGRAM_COMMAND_FAILED' });
    }
  };
}

export function createHostPlugin({ defineTool, createUserMessage }) {
  if (typeof defineTool !== 'function' || typeof createUserMessage !== 'function') throw new TypeError('host plugin needs defineTool and createUserMessage');
  return {
    name: 'dsh-engram',
    inject: ['tools', 'skills'],
    apply(ctx, config = {}) {
      let readyRuntime = null;
      const externalOptions = { roots: config.externalSkillRoots, disabledSkills: config.disabledExternalSkills, maxDepth: config.externalSkillMaxDepth, stateFile: Array.isArray(config.externalSkillRoots) && config.externalSkillRoots.length > 0 && typeof config.dataRoot === 'string' && config.dataRoot.length > 0 ? path.join(config.dataRoot, 'external-skill-state.json') : undefined, acceptChanges: config.externalAcceptChanges === true };
      const sessionSource = createDshSessionCompletionSource();
      let sleepExtractor = null; let autoSleepBusy = false; let shuttingDown = false; const autoSleepTasks = new Set();
      const customSleep = config.sleepConfig && typeof config.sleepConfig === 'object' && !Array.isArray(config.sleepConfig) ? config.sleepConfig : null;
      const autoSleep = config.autoSleep !== false;
      const sleepConfig = autoSleep ? { ...(customSleep || {}), source: customSleep?.source ?? sessionSource, extractor: customSleep?.extractor ?? { extract(request) { if (!sleepExtractor) throw new Error('host default model is not available for Engram sleep'); return sleepExtractor.extract(request); } } } : (customSleep ?? undefined);
      const hasExternalRoots = Array.isArray(externalOptions.roots) && externalOptions.roots.length > 0;
      const disclosureConfig = hasExternalRoots ? { ...((config.disclosureConfig && typeof config.disclosureConfig === 'object' && !Array.isArray(config.disclosureConfig)) ? config.disclosureConfig : {}), externalSkills: createExternalDisclosurePort(externalOptions) } : undefined;
      const explicitSkillProvider = createEngramSkillProvider({ getRuntime: async () => readyRuntime, ...(hasExternalRoots ? { getExternalState: async () => externalStateFor(externalOptions), readExternalBody: (e) => fs.readFileSync(e.sourcePath, 'utf8') } : {}) });
      ctx.effect(() => {
        let disposed = false; let runtime = null;
        const ready = createEngramRuntime({ dataRoot: config.dataRoot, ...(sleepConfig !== undefined ? { sleepConfig } : {}), ...(disclosureConfig !== undefined ? { disclosureConfig } : {}) }).then((rt) => {
          if (disposed) return rt.dispose();
          runtime = rt; return undefined;
        }, (error) => { if (!disposed) ctx.logger?.error?.('dsh-engram runtime failed', error); });
        readyRuntime = ready.then(() => runtime);
        return async () => { disposed = true; shuttingDown = true; await Promise.allSettled([...autoSleepTasks]); if (runtime) await runtime.dispose(); else await ready.catch(() => {}); };
      });
      const lazyAdapter = Object.create(ServerAdapter.prototype);
      lazyAdapter.callTool = async (toolName, args) => {
        const rt = await readyRuntime;
        if (!rt) throw new Error('Engram runtime is not available');
        return rt.services.serverAdapter.callTool(toolName, args);
      };
      for (const definition of ServerAdapter.prototype.buildToolDefinitions.call(lazyAdapter, defineTool)) ctx.tools.register(definition);
      // Default-off: the official skill catalog would otherwise expose Engram skills in full before T0 is replaced.
      let invalidateSkillCache = null;
      if (config.replaceOfficialSkills === true) {
        ctx.skills.registerProvider((control) => {
          invalidateSkillCache = control && typeof control.invalidate === 'function' ? () => control.invalidate() : null;
          return explicitSkillProvider;
        });
      }
      const preStep = createPreStepHandler({
        getAdapter: async () => { const rt = await readyRuntime; return rt ? rt.services.serverAdapter : null; },
        createUserMessage, logger: ctx.logger,
      });
      ctx.on('agent/pre-step', async (payload, next) => {
        try { invalidateSkillCache?.(); } catch { /* provider cache invalidation is best-effort */ }
        return preStep(payload, next);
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
