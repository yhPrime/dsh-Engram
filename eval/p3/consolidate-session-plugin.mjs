// Temporary host probe: real session -> ingest -> boundary -> LLM consolidator -> graph.
import fs from 'node:fs';
import path from 'node:path';
import { hostChat } from '../../channel/host.mjs';
import { listSessions, readSession, toUtterances } from '../../kernel/source/session-source.js';
import { openIngest, ingestUtterances } from '../../kernel/consolidate/ingest.js';
import { openConsolidator } from '../../kernel/consolidate/consolidator.js';
import { openGraphStore } from '../../kernel/graph/graph-store.js';

export const name = 'gam-consolidate-session-probe';
export const inject = ['llm', 'agentDefaultModel'];

function writeResult(out, value) {
  try { fs.mkdirSync(path.dirname(out), { recursive: true }); } catch {}
  fs.writeFileSync(out, JSON.stringify(value, null, 2));
}

export function apply(ctx) {
  const delayMs = Number(process.env.GAM_PROBE_DELAY_MS || 3000);
  const out = process.env.GAM_PROBE_OUT || 'gam-consolidate-result.json';
  setTimeout(async () => {
    let ingest = null;
    let graph = null;
    try {
      const wanted = String(process.env.GAM_SESSION_ID || '');
      const sessions = listSessions({ cwd: process.cwd() });
      const session = wanted === '' ? sessions[0] : sessions.find((item) => item.sessionId === wanted);
      if (!session) throw new Error('session not found; candidates=' + sessions.map((item) => item.sessionId).join(','));
      const read = readSession(session.file);
      if (!read.ok) throw new Error('session read failed: ' + read.status + ' ' + read.reason);
      const utterances = toUtterances(read.events);
      const maxUtterances = Math.max(1, Math.min(Number(process.env.GAM_MAX_UTTERANCES || 20), utterances.length));
      const picked = utterances.slice(0, maxUtterances);
      const llmService = ctx.get('llm');
      const defaults = ctx.get('agentDefaultModel');
      const selection = defaults && typeof defaults.currentSelection === 'function' ? defaults.currentSelection() : null;
      const root = path.resolve(process.env.GAM_WORK_ROOT || '_tmp/p3/real-work');
      if (process.env.GAM_RESET_ROOT === '1') fs.rmSync(root, { recursive: true, force: true });
      ingest = openIngest({ root, sessionId: session.sessionId, maxTokens: Number(process.env.GAM_MAX_TOKENS || 2048), threshold: 0.5 });
      const pushes = await ingestUtterances(ingest, picked);
      const flush = ingest.flush('review');
      graph = openGraphStore({ root, resolveRef: (ref) => (ref && ref.kind === 'page' ? ingest.pageStore.has(ref.id) : true) });
      const calls = [];
      const llm = async (prompt) => {
        const startedAt = Date.now();
        try {
          const response = await hostChat(ctx, { user: prompt, maxTokens: 16000, timeoutMs: 300000, llm: llmService, provider: selection && selection.provider, model: selection && selection.model });
          calls.push({ ok: true, promptChars: prompt.length, textLength: response.text.length, head: response.text.slice(0, 300), usage: response.usage, finish: response.finish, latencyMs: Date.now() - startedAt });
          return response.text;
        } catch (error) {
          calls.push({ ok: false, promptChars: prompt.length, name: error && error.name, code: error && error.code, message: error && error.message, latencyMs: Date.now() - startedAt });
          throw error;
        }
      };
      const consolidator = openConsolidator({ root, ingest, graph, llm });
      const startedAt = Date.now();
      const consolidated = await consolidator.consolidatePending({ limit: Number(process.env.GAM_CONSOLIDATE_LIMIT || 10) });
      const edges = graph.listEdges({ limit: 200 }).items;
      writeResult(out, {
        ok: true,
        sessionId: session.sessionId,
        file: session.file,
        read: { events: read.eventCount, utterances: utterances.length, picked: picked.length },
        pushed: pushes.length,
        flush,
        pending: ingest.pending().length,
        consolidated,
        calls,
        elapsedMs: Date.now() - startedAt,
        graph: graph.stats(),
        edgeRoles: edges.reduce((acc, edge) => { acc[edge.role] = (acc[edge.role] || 0) + 1; return acc; }, {}),
        edges,
      });
    } catch (error) {
      writeResult(out, { ok: false, name: error && error.name, code: error && error.code, message: error && error.message, stack: error && error.stack });
    } finally {
      try { if (graph) graph.close(); } catch {}
      try { if (ingest) ingest.close(); } catch {}
      process.exit(0);
    }
  }, delayMs);
}
