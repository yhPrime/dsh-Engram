/**
 * M4 protected rules provider (assembler.rulesProvider).
 *
 * Read-only, synchronous, no model/network/write. The assembler calls this on every
 * valid pre-step; we open ONE read-only SQLite snapshot handle lazily and reuse it.
 * Only rules that are genuinely active + live + presence=always and whose effective
 * version is the stored active_version_id are ever returned. Pending, staged, stale,
 * superseded, withdrawn or merely pinned memories never reach the stable prefix.
 *
 * Failure policy: a genuine store fault (corrupt marker, broken M4 schema, SQLite
 * read error) is thrown so the assembler records protected-rules-unavailable; it is
 * never silently downgraded to an empty rule list. A store that predates M4 simply
 * has no protected rules yet -> {rules: []}.
 */
import { readStoreState } from '../persistence/paths.js';
import { openM4ReadIndex } from '../persistence/m4-read-index.js';
import { normalizeWorkspaceKey } from './bind.js';

export const M4_RULES_PROVIDER_VERSION = 'm4-protected-rules-provider-v1';
export const M4_RULES_SCHEMA_VERSION = 5;

function compareText(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

function normalizedScopeOf(entry) {
  try {
    const scope = typeof entry.scope === 'string' ? JSON.parse(entry.scope) : entry.scope;
    if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return null;
    return { kind: scope.kind, key: scope.key };
  } catch { return null; }
}

function contextWorkspaceKey(ctx) {
  if (!ctx || typeof ctx.workspaceKey !== 'string' || ctx.workspaceKey.trim() === '') return null;
  try { return normalizeWorkspaceKey(ctx.workspaceKey); } catch { return null; }
}

function versionHashOf(entry) {
  return 'v' + entry.revision + '-' + entry.confirmedTextHash;
}

/**
 * @param {{dataDir: string, clock?: () => number, onError?: (error: unknown, info: object) => void}} options
 * @returns {((ctx: object) => {rules: Array<{id: string, versionHash: string, text: string, presence: 'always'}>}) & {getLastSelection: () => object|null, close: () => void, version: string}}
 */
export function createProtectedRulesProvider(options = {}) {
  const { dataDir, onError } = options;
  if (typeof dataDir !== 'string' || dataDir.trim() === '') throw new TypeError('createProtectedRulesProvider requires a dataDir string');
  if (onError !== undefined && typeof onError !== 'function') throw new TypeError('onError must be a function when provided');
  let reader = null;
  let readerFailed = false;
  let lastSelection = null;

  function noteError(error, info) {
    if (typeof onError === 'function') {
      try { onError(error, info); } catch { /* diagnostics must never mask the store fault */ }
    }
  }

  function provider(ctx) {
    const baseInfo = { version: M4_RULES_PROVIDER_VERSION, sessionId: ctx && ctx.sessionId || null, workspaceProvided: Boolean(contextWorkspaceKey(ctx)) };
    let marker;
    try {
      marker = readStoreState(dataDir);
    } catch (error) {
      lastSelection = { ...baseInfo, state: 'unavailable', ruleCount: 0, errorCode: error && error.code || 'STORE_STATE_INVALID' };
      noteError(error, { ...baseInfo, stage: 'store-state' });
      throw error;
    }
    // Pre-sqlite or pre-M4 stores have no governed rules yet. Nothing to deliver.
    if (!marker || marker.backend !== 'sqlite' || Number(marker.schemaVersion || 0) < M4_RULES_SCHEMA_VERSION) {
      lastSelection = { ...baseInfo, state: 'migrations-not-applied', schemaVersion: marker && marker.schemaVersion || null, migrated: false, ruleCount: 0 };
      return { rules: [] };
    }
    try {
      if (readerFailed) {
        // A previous open failed (e.g. handle interrupted); retry opening once per call
        // so a repaired store can recover without a process restart.
        readerFailed = false; reader = null;
      }
      if (!reader) {
        const opened = openM4ReadIndex(dataDir);
        const status = typeof opened.status === 'function' ? opened.status() : null;
        const usable = status ? (status.migrated === undefined ? status.schemaVersion !== undefined : status.migrated !== false) : true;
        if (status && status.schemaVersion !== undefined && Number(status.schemaVersion) < M4_RULES_SCHEMA_VERSION) {
          lastSelection = { ...baseInfo, state: 'migrations-not-applied', schemaVersion: status.schemaVersion, migrated: false, ruleCount: 0 };
          return { rules: [] };
        }
        reader = opened;
      }
      const workspaceKey = contextWorkspaceKey(ctx);
      let snapshotInfo = null;
      const selected = [];
      const skipped = [];
      reader.withSnapshot((snapshot) => {
        const entries = snapshot && snapshot.m4 && typeof snapshot.m4.listActiveRules === 'function' ? snapshot.m4.listActiveRules() : null;
        if (!Array.isArray(entries)) throw new TypeError('M4 read snapshot did not expose listActiveRules()');
        snapshotInfo = { asOfSeq: snapshot.asOfSeq ?? null, generation: snapshot.generation ?? null, schemaVersion: snapshot.schemaVersion ?? null };
        for (const entry of entries) {
          if (!entry || typeof entry.ruleId !== 'string' || !entry.ruleId) continue;
          if (entry.activationState !== 'active' || entry.state !== 'live' || entry.presence !== 'always') { skipped.push({ ruleId: entry.ruleId, reason: 'not-active-live-always' }); continue; }
          if (typeof entry.confirmedText !== 'string' || entry.confirmedText === '') { skipped.push({ ruleId: entry.ruleId, reason: 'empty-confirmed-text' }); continue; }
          const scope = normalizedScopeOf(entry);
          if (!scope) { skipped.push({ ruleId: entry.ruleId, reason: 'invalid-scope' }); continue; }
          let applies = false;
          if (scope.kind === 'user') applies = true;
          else if (scope.kind === 'workspace' || scope.kind === 'project') {
            let ruleWorkspace = null;
            try { ruleWorkspace = typeof scope.key === 'string' && scope.key.trim() ? normalizeWorkspaceKey(scope.key) : null; } catch { ruleWorkspace = null; }
            applies = Boolean(ruleWorkspace && workspaceKey && ruleWorkspace === workspaceKey);
          }
          if (!applies) { skipped.push({ ruleId: entry.ruleId, reason: 'scope-mismatch-or-unknown-workspace' }); continue; }
          selected.push({ id: entry.ruleId, versionHash: versionHashOf(entry), text: entry.confirmedText, presence: 'always' });
        }
      });
      selected.sort((a, b) => compareText(a.id, b.id) || compareText(a.versionHash, b.versionHash));
      // Defensive dedupe by rule id: one effective version per rule.
      const unique = [];
      for (const rule of selected) { if (!unique.length || unique[unique.length - 1].id !== rule.id) unique.push(rule); }
      lastSelection = { ...baseInfo, state: 'ok', ...snapshotInfo, ruleCount: unique.length, ruleIds: unique.map((r) => r.id), skipped };
      return { rules: unique };
    } catch (error) {
      readerFailed = true;
      try { if (reader && typeof reader.close === 'function') reader.close(); } catch { /* ignore close failure */ }
      reader = null;
      lastSelection = { ...baseInfo, state: 'unavailable', ruleCount: 0, errorCode: error && error.code || 'M4_RULES_READ_FAILED' };
      noteError(error, { ...baseInfo, stage: 'read-snapshot' });
      throw error;
    }
  }

  provider.getLastSelection = () => lastSelection;
  provider.close = () => { try { if (reader && typeof reader.close === 'function') reader.close(); } catch { /* ignore */ } reader = null; };
  provider.version = M4_RULES_PROVIDER_VERSION;
  return provider;
}

export default createProtectedRulesProvider;
