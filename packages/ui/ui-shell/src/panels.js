// plan: K7d pure HTML workbench panels. No DOM globals, no Node built-ins; every DTO string is escaped.
import { STAR_MAP_DEFAULTS, themeColor } from './star-map.js';
// Shared rule-form vocabulary (the UI package stays dependency-light; the tier rule is the same pure mapping).
const RULE_RECALL_POSITIONS = Object.freeze(['session-assembly', 'task-before', 'topic-hit', 'this-session']);
const RULE_RECALL_TIER_LABELS = Object.freeze({ constitution: '宪法级', large: '大规则', small: '小规则', session: '单会话' });
function deriveRuleRecallTier(positions) {
  if (!Array.isArray(positions) || positions.length === 0) return null;
  if (positions.includes('this-session')) return 'session';
  if (positions.includes('session-assembly')) return 'constitution';
  if (positions.includes('task-before')) return 'large';
  if (positions.includes('topic-hit')) return 'small';
  return null;
}
import { UiShellError } from './errors.js';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function arr(value) { return Array.isArray(value) ? value : []; }
function stateBadge(item) { return '<span class="engram-state" data-state="' + escapeHtml(item.state) + '">' + escapeHtml(item.state) + '</span>'; }
const ACTION_LABELS = new Map([['promote', 'Promote'], ['reject', 'Reject'], ['retire', 'Retire'], ['verify', 'Verify'], ['activate', 'Activate'], ['deprecate', 'Deprecate'], ['restore', 'Restore'], ['revise', 'Revise']]);
const TYPE_ACTIONS = new Map([
  ['memory.fact', new Set(['promote', 'reject', 'retire'])],
  ['experience.lesson', new Set(['verify', 'activate', 'retire'])],
  ['skill.entry', new Set(['activate', 'retire'])],
  ['rule.directive', new Set(['activate', 'retire'])],
]);
const SKILL_ACTIONS = new Set(['activate', 'deprecate', 'retire', 'restore', 'revise']);
function actionLabel(action) { return ACTION_LABELS.get(action) ?? String(action); }
const REVIEWER_COMMANDS = new Set(['memory.promote', 'memory.reject', 'skill.activate', 'rule.activate']);
function commandFor(typeId, action) {
  const allowed = TYPE_ACTIONS.get(typeId);
  if (!allowed || !allowed.has(action)) return null;
  return ({ 'memory.fact': 'memory.', 'experience.lesson': 'experience.', 'skill.entry': 'skill.', 'rule.directive': 'rule.' })[typeId] + action;
}

export function renderKnowledgeTree(dto) {
  const themes = arr(dto?.themes);
  let html = '<section class="engram-panel" data-workbench="knowledge-tree" aria-labelledby="engram-knowledge-tree-title"><h2 id="engram-knowledge-tree-title">Knowledge tree</h2>';
  html += '<p class="engram-summary" data-theme-count="' + themes.length + '">' + themes.length + ' theme' + (themes.length === 1 ? '' : 's') + '</p>';
  if (!themes.length) return html + '<p class="engram-empty" data-empty="true">No knowledge yet.</p></section>';
  for (const theme of themes) {
    html += '<details class="engram-theme" data-theme-id="' + escapeHtml(theme.themeId) + '"><summary>' + escapeHtml(theme.label ?? theme.theme ?? 'Uncategorized') + ' <span class="engram-count">' + escapeHtml(theme.count ?? 0) + '</span></summary><div class="engram-theme-body">';
    for (const child of arr(theme.children)) {
      html += '<section class="engram-type-group" data-type-id="' + escapeHtml(child.typeId) + '"><h3>' + escapeHtml(child.label ?? child.typeId) + ' <span class="engram-count">' + escapeHtml(child.count ?? 0) + '</span></h3><ul class="engram-node-list">';
      for (const node of arr(child.nodes)) html += '<li data-node-id="' + escapeHtml(node.id) + '" data-state="' + escapeHtml(node.state) + '"><span class="engram-title">' + escapeHtml(node.title) + '</span> ' + stateBadge(node) + '<span class="engram-revision">rev ' + escapeHtml(node.revision ?? '') + '</span></li>';
      html += '</ul></section>';
    }
    html += '</div></details>';
  }
  return html + '</section>';
}

export function renderRuleForm(rule = {}, options = {}) {
  const r = rule && typeof rule === 'object' ? rule : {};
  const recall = r.recall && typeof r.recall === 'object' ? r.recall : null;
  const selected = new Set(Array.isArray(recall?.positions) ? recall.positions : []);
  const proposed = r.proposedRecall && typeof r.proposedRecall === 'object' ? r.proposedRecall : null;
  const mode = options.mode ?? (r.id ? 'edit' : 'create');
  const tier = recall ? deriveRuleRecallTier(recall.positions) : null;
  const editable = options.canCapture !== false && options.readOnly !== true;
  const disabledAttr = editable ? '' : ' disabled';
  const hasRecall = selected.size > 0 && typeof recall?.text === 'string' && recall.text.trim().length > 0;
  const blocked = Array.isArray(r.approvalBlockedReasons) && r.approvalBlockedReasons.length > 0;
  const canConfirm = r.state === 'draft' && options.canActivate === true && hasRecall && !blocked && typeof options.reviewer === 'string' && options.reviewer.trim().length > 0;
  let html = '<form class="engram-rule-form" data-engram-rule-form="' + escapeHtml(mode) + '" data-engram-rule-form-id="' + escapeHtml(r.id ?? 'new') + '" aria-label="' + (mode === 'create' ? 'Add rule' : 'Edit rule draft') + '">';
  html += '<p class="engram-meta" data-engram-rule-scope="true">' + escapeHtml(r.scope ?? '') + (r.environment ? ' · ' + escapeHtml(r.environment) : '') + '</p>';
  html += '<label>Title <input type="text" name="title" data-engram-rule-field="title" value="' + escapeHtml(r.title ?? '') + '"' + disabledAttr + '></label>';
  html += '<label>Rule text <textarea name="text" data-engram-rule-field="text"' + disabledAttr + '>' + escapeHtml(r.text ?? '') + '</textarea></label>';
  html += '<fieldset data-engram-rule-positions="true"><legend>Semantic recall positions</legend>';
  for (const position of RULE_RECALL_POSITIONS) {
    html += '<label><input type="checkbox" name="positions" value="' + escapeHtml(position) + '" data-engram-rule-position="' + escapeHtml(position) + '"' + (selected.has(position) ? ' checked' : '') + disabledAttr + '> ' + escapeHtml(position) + '</label>';
  }
  html += '</fieldset>';
  html += '<label>Recall text <textarea name="recall.text" data-engram-rule-recall-text="true"' + disabledAttr + '>' + escapeHtml(recall?.text ?? '') + '</textarea></label>';
  html += '<p class="engram-meta" data-engram-rule-tier="' + escapeHtml(tier ?? '') + '">Derived tier (read-only): ' + escapeHtml(tier ? (RULE_RECALL_TIER_LABELS[tier] ?? tier) : 'none') + '</p>';
  if (proposed) {
    html += '<aside data-engram-proposed-recall="suggestion-only" data-proposed-not-effective="true"><strong>Suggestion (not a condition; not applied)</strong> <span class="engram-meta" data-engram-proposed-recall-tier="' + escapeHtml(deriveRuleRecallTier(proposed.positions) ?? '') + '">' + escapeHtml((proposed.positions ?? []).join(', ')) + '</span><p>' + escapeHtml(proposed.text ?? '') + '</p></aside>';
  }
  html += '<p class="engram-meta">Optional bounds: <span data-engram-rule-optional-scope="' + escapeHtml(r.scope ?? '') + '"></span></p>';
  html += '<label>Scope <input type="text" name="scope" data-engram-rule-bound="scope" value="' + escapeHtml(r.scope ?? '') + '"' + disabledAttr + '></label>';
  html += '<label>Environment <input type="text" name="environment" data-engram-rule-bound="environment" value="' + escapeHtml(r.environment ?? '') + '"' + disabledAttr + '></label>';
  html += '<label>Conditional <input type="checkbox" name="conditional" data-engram-rule-bound="conditional"' + (r.conditional === true ? ' checked' : '') + disabledAttr + '></label>';
  html += '<label>Valid from <input type="text" name="validFrom" data-engram-rule-bound="validFrom" value="' + escapeHtml(r.validFrom ?? '') + '"' + disabledAttr + '></label>';
  html += '<label>Valid until <input type="text" name="validUntil" data-engram-rule-bound="validUntil" value="' + escapeHtml(r.validUntil ?? '') + '"' + disabledAttr + '></label>';
  html += '<label>Reviewer <input type="text" name="reviewer" autocomplete="off" data-engram-rule-form-reviewer="true"></label>';
  if (editable) html += '<button type="button" data-engram-rule-save="true" data-engram-rule-save-mode="' + (mode === 'create' ? 'create' : 'edit') + '" data-node-id="' + escapeHtml(r.id ?? '') + '" data-revision="' + escapeHtml(r.revision ?? '') + '">Save draft</button>';
  if (r.state === 'draft') {
    html += '<button type="button" data-command="rule.activate" data-engram-rule-confirm="true" data-node-id="' + escapeHtml(r.id ?? '') + '" data-revision="' + escapeHtml(r.revision ?? '') + '" data-confirmation-digest="' + escapeHtml(r.confirmationDigest ?? '') + '" data-requires-reviewer="true"' + (canConfirm ? '' : ' disabled') + '>Confirm this version</button>';
    if (!canConfirm) html += '<p class="engram-hint" data-engram-rule-confirm-disabled="true">' + escapeHtml(blocked ? 'Resolve the recorded rule conflict before activation.' : (!hasRecall ? 'Fill recall positions and recall text before activation.' : 'Activation is unavailable until this draft can be confirmed with a reviewer.')) + '</p>';
  }
  html += '</form>';
  return html;
}

function renderRuleReview(rules) {
  const items = arr(rules.items);
  const counts = rules.counts && typeof rules.counts === 'object' ? rules.counts : {};
  const capabilities = rules.capabilities && typeof rules.capabilities === 'object' ? rules.capabilities : {};
  const total = rules.total ?? items.length;
  const canActivate = capabilities.canActivate === true;
  const canRetire = capabilities.canRetire === true;
  const canCapture = capabilities.canCapture === true;
  let html = '<section class="engram-panel" data-workbench="rule-review" data-engram-rule-review="true" aria-labelledby="engram-rule-review-title"><h2 id="engram-rule-review-title">Rule review</h2>';
  const shownCount = items.length === Number(total) ? escapeHtml(total) + ' rule' + (Number(total) === 1 ? '' : 's') + ' shown' : escapeHtml(items.length) + ' of ' + escapeHtml(total) + ' rules shown';
  html += '<p class="engram-summary" data-rule-total="' + escapeHtml(total) + '" data-rule-counts-draft="' + escapeHtml(counts.draft ?? 0) + '" data-rule-counts-active="' + escapeHtml(counts.active ?? 0) + '" data-rule-counts-superseded="' + escapeHtml(counts.superseded ?? 0) + '" data-rule-counts-retired="' + escapeHtml(counts.retired ?? 0) + '">' + shownCount + ' · draft ' + escapeHtml(counts.draft ?? 0) + ' · active ' + escapeHtml(counts.active ?? 0) + ' · superseded ' + escapeHtml(counts.superseded ?? 0) + ' · retired ' + escapeHtml(counts.retired ?? 0) + '</p>';
  if (canCapture) html += '<section data-engram-rule-create="true"><h3>Add rule</h3>' + renderRuleForm({}, { mode: 'create', canCapture: true, canActivate }) + '</section>';
  if (!items.length) return html + '<p class="engram-empty" data-engram-rules-empty="true">No rules yet.</p></section>';
  html += '<ul class="engram-card-list engram-rule-list">';
  for (const rule of items) {
    const actions = arr(rule.actions);
    const conditional = rule.conditional === true;
    const state = rule.state;
    html += '<li class="engram-card engram-rule-card" data-rule-id="' + escapeHtml(rule.id) + '" data-workbench-item="rule-review" data-state="' + escapeHtml(state) + '" data-revision="' + escapeHtml(rule.revision ?? '') + '" data-confirmation-digest="' + escapeHtml(rule.confirmationDigest ?? '') + '" data-conditional="' + (conditional ? 'true' : 'false') + '">';
    html += '<h3>' + escapeHtml(rule.title ?? rule.id) + '</h3><p class="engram-meta">rule.directive ' + stateBadge(rule) + ' <span class="engram-revision">rev ' + escapeHtml(rule.revision ?? '') + '</span></p>';
    if (rule.scope) html += '<p class="engram-rule-scope" data-rule-scope="true">Scope: ' + escapeHtml(rule.scope) + '</p>';
    if (rule.environment) html += '<p class="engram-rule-environment" data-rule-environment="true">Environment: ' + escapeHtml(rule.environment) + '</p>';
    if (rule.validFrom || rule.validUntil) html += '<p class="engram-meta" data-rule-validity="true">Valid: ' + escapeHtml(rule.validFrom ?? 'any time') + ' → ' + escapeHtml(rule.validUntil ?? 'no end') + '</p>';
    html += '<p class="engram-meta" data-rule-conditional="' + (conditional ? 'true' : 'false') + '">' + (conditional ? 'Conditional rule' : 'Unconditional rule') + '</p>';
    html += '<p class="engram-excerpt engram-rule-text" data-rule-text="true" style="white-space:pre-wrap">' + escapeHtml(rule.text ?? '') + '</p>';
    html += '<p class="engram-meta engram-mono" data-rule-digest="true">confirmationDigest ' + escapeHtml(rule.confirmationDigest ?? '') + '</p>';
    if (state === 'active') {
      const confirmation = rule.confirmation && typeof rule.confirmation === 'object' ? rule.confirmation : null;
      if (confirmation) html += '<p class="engram-meta" data-rule-confirmation="confirmed">Confirmed by ' + escapeHtml(confirmation.reviewer ?? '') + ' at ' + escapeHtml(confirmation.confirmedAt ?? '') + ' (draft rev ' + escapeHtml(confirmation.draftRevision ?? '') + ')</p>';
      else html += '<p class="engram-meta" data-rule-confirmation="none">No verified user confirmation is recorded for this active rule.</p>';
    }
    if (actions.includes('activate') && canActivate) html += '<label class="engram-reviewer">Reviewer <input type="text" name="reviewer" autocomplete="off" data-reviewer-input="true" data-rule-reviewer-input="true" aria-label="Reviewer for ' + escapeHtml(rule.id) + '"></label>';
    const enabledActions = actions.filter((action) => (action === 'activate' && canActivate) || (action === 'retire' && canRetire));
    if (enabledActions.length) {
      html += '<div class="engram-actions">';
      for (const action of enabledActions) {
        html += '<button type="button" class="engram-action" data-command="rule.' + escapeHtml(action) + '" data-node-id="' + escapeHtml(rule.id) + '" data-revision="' + escapeHtml(rule.revision ?? '') + '" data-requires-reviewer="' + (action === 'activate' ? 'true' : 'false') + '"' + (action === 'activate' ? ' data-confirmation-digest="' + escapeHtml(rule.confirmationDigest ?? '') + '"' : '') + '>' + escapeHtml(actionLabel(action)) + '</button>';
      }
      html += '</div>';
    }
    if (actions.includes('activate') && !canActivate) html += '<p class="engram-hint" data-rule-activation-disabled="true">Activation is disabled because rule.review is off.</p>';
    if (actions.includes('retire') && !canRetire) html += '<p class="engram-hint" data-rule-retirement-disabled="true">Retirement is disabled because rule.lifecycle is off.</p>';
    if (rule.recall) html += '<p class="engram-meta" data-rule-recall-tier="' + escapeHtml(rule.recallTier ?? '') + '">Recall tier: ' + escapeHtml(RULE_RECALL_TIER_LABELS[rule.recallTier] ?? rule.recallTier ?? 'none') + '</p>';
    if (rule.proposedRecall) html += '<aside data-engram-rule-proposed="suggestion-only"><strong>Suggestion (not a condition; not applied)</strong> ' + escapeHtml((rule.proposedRecall.positions ?? []).join(', ')) + ' — ' + escapeHtml(rule.proposedRecall.text ?? '') + '</aside>';
    if (Number(rule.supportCount) > 0) html += '<p class="engram-meta" data-rule-support-count="' + escapeHtml(rule.supportCount) + '">Independent supports: ' + escapeHtml(rule.supportCount) + '</p>';
    if (arr(rule.evidence).length) html += '<ul data-rule-evidence="true">' + arr(rule.evidence).map((ev) => '<li data-stance="' + escapeHtml(ev.stance) + '">' + escapeHtml(ev.stance) + ': ' + escapeHtml(ev.excerpt ?? '') + '</li>').join('') + '</ul>';
    if (arr(rule.conflictsWith).length) html += '<p class="engram-hint" data-rule-conflicts-with="' + escapeHtml(arr(rule.conflictsWith).join(',')) + '">Conflicts with: ' + escapeHtml(arr(rule.conflictsWith).join(', ')) + '</p>';
    if (rule.duplicateOf) html += '<p class="engram-meta" data-rule-duplicate-of="' + escapeHtml(rule.duplicateOf) + '">Duplicate of: ' + escapeHtml(rule.duplicateOf) + '</p>';
    if (arr(rule.approvalBlockedReasons).length) html += '<p class="engram-hint" data-rule-approval-blocked="' + escapeHtml(arr(rule.approvalBlockedReasons).join(',')) + '">Approval blocked: ' + escapeHtml(arr(rule.approvalBlockedReasons).join(', ')) + '</p>';
    if (state === 'draft' && canCapture) html += renderRuleForm(rule, { mode: 'edit', canCapture, canActivate });
    html += '</li>';
  }
  return html + '</ul></section>';
}

export function renderInbox(dto) {
  const items = arr(dto?.items);
  let html = '<section class="engram-panel" data-workbench="inbox" aria-labelledby="engram-inbox-title"><h2 id="engram-inbox-title">Review inbox</h2><p class="engram-summary" data-total="' + escapeHtml(dto?.total ?? items.length) + '">' + escapeHtml(dto?.total ?? items.length) + ' pending</p>';
  if (!items.length) html += '<p class="engram-empty" data-empty="true">Nothing to review.</p>';
  else {
    html += '<ul class="engram-card-list">';
    for (const item of items) {
      const actions = arr(item.actions); const pairs = actions.map((action) => ({ action, command: commandFor(item.typeId, action) })).filter((pair) => Boolean(pair.command)); const needsReviewer = pairs.some((pair) => REVIEWER_COMMANDS.has(pair.command));
      html += '<li class="engram-card" data-workbench-item="inbox" data-node-id="' + escapeHtml(item.id) + '" data-type-id="' + escapeHtml(item.typeId) + '" data-state="' + escapeHtml(item.state) + '">';
      html += '<h3>' + escapeHtml(item.title) + '</h3><p class="engram-meta">' + escapeHtml(item.typeId) + ' ' + stateBadge(item) + ' <span class="engram-revision">rev ' + escapeHtml(item.revision ?? '') + '</span></p>';
      if (item.theme) html += '<p class="engram-theme-name">' + escapeHtml(item.theme) + '</p>';
      if (item.excerpt) html += '<p class="engram-excerpt">' + escapeHtml(item.excerpt) + '</p>';
      if (!pairs.length) { html += '<p class="engram-no-actions">No actions available.</p></li>'; continue; }
      html += '<div class="engram-actions">';
      if (needsReviewer) html += '<label class="engram-reviewer">Reviewer <input type="text" name="reviewer" autocomplete="off" data-reviewer-input="true" aria-label="Reviewer for ' + escapeHtml(item.id) + '"></label>';
      for (const pair of pairs) html += '<button type="button" class="engram-action" data-command="' + escapeHtml(pair.command) + '" data-node-id="' + escapeHtml(item.id) + '" data-revision="' + escapeHtml(item.revision ?? '') + '" data-requires-reviewer="' + (REVIEWER_COMMANDS.has(pair.command) ? 'true' : 'false') + '">' + escapeHtml(actionLabel(pair.action)) + '</button>';
      html += '</div></li>';
    }
    html += '</ul>';
  }
  html += '</section>';
  const rules = dto && dto.rules && typeof dto.rules === 'object' && !Array.isArray(dto.rules) ? dto.rules : null;
  return rules ? html + renderRuleReview(rules) : html;
}

export function renderSkillManager(dto) {
  const items = arr(dto?.items);
  let html = '<section class="engram-panel" data-workbench="skill-manager" aria-labelledby="engram-skill-manager-title"><h2 id="engram-skill-manager-title">Skill manager</h2><p class="engram-summary" data-total="' + escapeHtml(dto?.total ?? items.length) + '">' + escapeHtml(dto?.total ?? items.length) + ' skill' + ((dto?.total ?? items.length) === 1 ? '' : 's') + '</p>';
  if (!items.length) return html + '<p class="engram-empty" data-empty="true">No skills yet.</p></section>';
  html += '<ul class="engram-card-list">';
  for (const item of items) {
    const actions = arr(item.actions).filter((a) => SKILL_ACTIONS.has(a)); const commands = actions.map((a) => 'skill.' + a);
    html += '<li class="engram-card" data-workbench-item="skill-manager" data-node-id="' + escapeHtml(item.id) + '" data-state="' + escapeHtml(item.state) + '">';
    html += '<h3>' + escapeHtml(item.name ?? item.id) + '</h3><p class="engram-meta">' + stateBadge(item) + ' <span class="engram-revision">rev ' + escapeHtml(item.revision ?? '') + '</span></p>';
    if (item.description) html += '<p class="engram-description">' + escapeHtml(item.description) + '</p>';
    if (item.revHash) html += '<p class="engram-meta">revHash ' + escapeHtml(item.revHash) + '</p>';
    if (item.ageDays !== undefined && item.ageDays !== null) html += '<p class="engram-meta" data-skill-age-days="' + escapeHtml(item.ageDays) + '">Draft age ' + escapeHtml(item.ageDays) + ' days</p>';
    if (item.staleAdvice && typeof item.staleAdvice === 'object') html += '<p class="engram-hint" data-skill-stale-advice="' + escapeHtml(item.staleAdvice.reason ?? '') + '" data-skill-stale-threshold="' + escapeHtml(item.staleAdvice.thresholdDays ?? '') + '" data-skill-stale-days="' + escapeHtml(item.staleAdvice.ageDays ?? '') + '">Retire suggested (advice only): draft age ' + escapeHtml(item.staleAdvice.ageDays ?? '') + ' days reached threshold ' + escapeHtml(item.staleAdvice.thresholdDays ?? '') + ' days.</p>';
    if (arr(item.tags).length) html += '<ul class="engram-tags" aria-label="Tags">' + arr(item.tags).map((tag) => '<li>' + escapeHtml(tag) + '</li>').join('') + '</ul>';
    html += '<p class="engram-meta">' + arr(item.files).length + ' file' + (arr(item.files).length === 1 ? '' : 's') + '</p>';
    if (commands.length) {
      html += '<div class="engram-actions">';
      if (commands.includes('skill.activate')) html += '<label class="engram-reviewer">Reviewer <input type="text" name="reviewer" autocomplete="off" data-reviewer-input="true" aria-label="Reviewer for ' + escapeHtml(item.id) + '"></label>';
      actions.forEach((action, index) => { const command = commands[index]; html += '<button type="button" class="engram-action" data-command="' + escapeHtml(command) + '" data-node-id="' + escapeHtml(item.id) + '" data-revision="' + escapeHtml(item.revision ?? '') + '" data-requires-reviewer="' + (REVIEWER_COMMANDS.has(command) ? 'true' : 'false') + '"' + (action === 'revise' ? ' data-needs-form="true"' : '') + '>' + escapeHtml(actionLabel(action)) + '</button>'; });
      html += '</div>'; if (actions.includes('revise')) html += '<p class="engram-hint">Revise opens an editor form for name, description, body and tags.</p>';
    }
    html += '</li>';
  }
  return html + '</ul></section>';
}

export function renderRuntimeTrace(dto) {
  const runs = arr(dto?.runs); const outbox = arr(dto?.outbox);
  let html = '<section class="engram-panel" data-workbench="runtime-trace" aria-labelledby="engram-runtime-trace-title"><h2 id="engram-runtime-trace-title">Runtime trace</h2>';
  html += '<h3>Governance runs <span class="engram-count">' + runs.length + '</span></h3>';
  if (!runs.length) html += '<p class="engram-empty" data-empty="true" data-empty-of="runs">No runs yet.</p>';
  else { html += '<table class="engram-table" data-table="runs"><thead><tr><th scope="col">Run</th><th scope="col">Kind</th><th scope="col">Status</th><th scope="col">Started</th></tr></thead><tbody>'; for (const run of runs) html += '<tr data-run-id="' + escapeHtml(run.id) + '" data-status="' + escapeHtml(run.status) + '"><td>' + escapeHtml(run.id) + '</td><td>' + escapeHtml(run.kind) + '</td><td>' + escapeHtml(run.status) + '</td><td>' + escapeHtml(run.startedAt ?? '') + '</td></tr>'; html += '</tbody></table>'; }
  html += '<h3>GAM outbox <span class="engram-count">' + outbox.length + '</span></h3>';
  if (!outbox.length) html += '<p class="engram-empty" data-empty="true" data-empty-of="outbox">No outbox events.</p>';
  else { html += '<table class="engram-table" data-table="outbox"><thead><tr><th scope="col">Event</th><th scope="col">Subject</th><th scope="col">Rev</th><th scope="col">Processed</th></tr></thead><tbody>'; for (const row of outbox) html += '<tr data-outbox-id="' + escapeHtml(row.id) + '"><td>' + escapeHtml(row.eventType) + '</td><td>' + escapeHtml(row.subjectId) + '</td><td>' + escapeHtml(row.revision) + '</td><td>' + (row.processedAt ? escapeHtml(row.processedAt) : 'pending') + '</td></tr>'; html += '</tbody></table>'; }
  return html + '</section>';
}

export function renderControls(dto) {
  const switches = arr(dto?.switches);
  let html = '<section class="engram-panel" data-workbench="controls" aria-labelledby="engram-controls-title"><h2 id="engram-controls-title">Controls</h2><p class="engram-summary">' + escapeHtml(dto?.enabled ?? 0) + ' enabled · ' + escapeHtml(dto?.disabled ?? 0) + ' disabled</p>';
  if (!switches.length) return html + '<p class="engram-empty" data-empty="true">No switches registered.</p></section>';
  html += '<ul class="engram-switch-list">';
  for (const sw of switches) {
    html += '<li class="engram-switch" data-switch-id="' + escapeHtml(sw.id) + '" data-enabled="' + (sw.enabled ? 'true' : 'false') + '" data-override="' + (sw.override === null || sw.override === undefined ? '' : escapeHtml(sw.override)) + '">';
    html += '<label><input type="checkbox" data-command="controls.setEnabled" data-switch-id="' + escapeHtml(sw.id) + '" data-enabled="' + (sw.enabled ? 'true' : 'false') + '"' + (sw.enabled ? ' checked' : '') + ' aria-label="' + escapeHtml(sw.title ?? sw.id) + '"> <span class="engram-switch-title">' + escapeHtml(sw.title ?? sw.id) + '</span></label>';
    html += '<p class="engram-meta">' + escapeHtml(sw.id) + ' · owner ' + escapeHtml(sw.owner ?? '') + ' · default ' + (sw.default ? 'on' : 'off') + ' · override ' + (sw.override === null || sw.override === undefined ? 'none' : (sw.override ? 'on' : 'off')) + ' · ' + (sw.enabled ? 'enabled' : 'disabled') + '</p></li>';
  }
  return html + '</ul></section>';
}

export function renderStarMapPanel(dto, options = {}) {
  const themes = arr(dto?.themes); const nodes = arr(dto?.nodes); const edges = arr(dto?.edges); const width = options.width ?? STAR_MAP_DEFAULTS.width; const height = options.height ?? STAR_MAP_DEFAULTS.height; const layout = options.layout ?? STAR_MAP_DEFAULTS.layout;
  let html = '<section class="engram-panel" data-workbench="star-map" aria-labelledby="engram-star-map-title"><h2 id="engram-star-map-title">Knowledge star map</h2>';
  html += '<canvas class="engram-star-map" data-engram-star-map="true" data-layout="' + escapeHtml(layout) + '" width="' + escapeHtml(width) + '" height="' + escapeHtml(height) + '" tabindex="0" role="img" aria-label="Knowledge star map with ' + nodes.length + ' nodes in ' + themes.length + ' themes. Theme list below gives a text alternative."></canvas>';
  html += '<p class="engram-meta">' + nodes.length + ' nodes · ' + edges.length + ' relations · ' + themes.length + ' themes</p><details class="engram-star-map-details"><summary>Theme legend</summary><ul class="engram-legend">';
  for (const theme of themes) html += '<li data-theme-id="' + escapeHtml(theme.id) + '"><span class="engram-swatch" style="background-color:' + escapeHtml(themeColor(theme.id)) + '"></span>' + escapeHtml(theme.label ?? theme.theme ?? 'Uncategorized') + ' <span class="engram-count">' + escapeHtml(theme.count ?? 0) + '</span></li>';
  html += '</ul></details></section>';
  return html;
}

function renderHome(dto) {
  const todos = dto && typeof dto.todos === 'object' && !Array.isArray(dto.todos) ? dto.todos : {};
  const items = arr(todos.items); const counts = todos.counts && typeof todos.counts === 'object' && !Array.isArray(todos.counts) ? todos.counts : {};
  const todoTotal = Number.isFinite(todos.total) ? todos.total : items.length;
  const domains = dto && dto.domains && typeof dto.domains === 'object' && !Array.isArray(dto.domains) ? dto.domains : {};
  const switches = dto && dto.switches && typeof dto.switches === 'object' && !Array.isArray(dto.switches) ? dto.switches : {};
  const criticalOff = arr(switches.criticalOff);
  const anomalies = dto && dto.anomalies && typeof dto.anomalies === 'object' && !Array.isArray(dto.anomalies) ? dto.anomalies : {};
  const jobs = anomalies.jobs && typeof anomalies.jobs === 'object' && !Array.isArray(anomalies.jobs) ? anomalies.jobs : {};
  const failedJobs = arr(jobs.failed); const anomalyRuns = arr(anomalies.items);
  let html = '<section class="engram-panel" data-workbench="home" aria-labelledby="engram-home-title"><h2 id="engram-home-title">Overview</h2>';
  html += '<h3>To-dos <span class="engram-count" data-home-todos-total="' + escapeHtml(todoTotal) + '">' + escapeHtml(todoTotal) + '</span></h3>';
  if (!items.length) html += '<p class="engram-empty" data-empty="true" data-empty-of="todos">Nothing needs attention.</p>';
  else {
    html += '<ul class="engram-card-list" data-home-todos="true">';
    for (const item of items) html += '<li class="engram-card" data-workbench-item="home" data-home-todo="' + escapeHtml(item.id) + '" data-home-todo-kind="' + escapeHtml(item.kind) + '" data-home-todo-reason="' + escapeHtml(item.reason) + '"><h3>' + escapeHtml(item.title) + '</h3><p class="engram-meta">' + escapeHtml(item.kind) + ' · ' + escapeHtml(item.reason) + '</p></li>';
    html += '</ul>';
  }
  html += '<p class="engram-meta" data-home-counts="true">rule ' + escapeHtml(counts.rule ?? 0) + ' · skill ' + escapeHtml(counts.skill ?? 0) + ' · experience ' + escapeHtml(counts.experience ?? 0) + ' · memory ' + escapeHtml(counts.memory ?? 0) + ' · jobs ' + escapeHtml(counts.jobs === null || counts.jobs === undefined ? 'unavailable' : counts.jobs) + '</p>';
  html += '<h3>Domains</h3><ul class="engram-card-list" data-home-domains="true">';
  for (const key of ['memory', 'experience', 'skill', 'rule']) {
    const value = domains[key] && typeof domains[key] === 'object' && !Array.isArray(domains[key]) ? domains[key] : {};
    html += '<li class="engram-card" data-home-domain="' + key + '" data-home-domain-total="' + escapeHtml(value.total ?? 0) + '" data-home-domain-active="' + escapeHtml(value.active ?? 0) + '" data-home-domain-pending="' + escapeHtml(value.pending ?? 0) + '">' + key + ' · total ' + escapeHtml(value.total ?? 0) + ' · active ' + escapeHtml(value.active ?? 0) + ' · pending ' + escapeHtml(value.pending ?? 0) + '</li>';
  }
  html += '</ul>';
  html += '<h3>Switches <span class="engram-count">' + escapeHtml(switches.total ?? 0) + '</span></h3>';
  html += '<p class="engram-meta" data-home-switches-summary="true">enabled ' + escapeHtml(switches.enabled ?? 0) + ' · disabled ' + escapeHtml(switches.disabled ?? 0) + ' · overridden ' + escapeHtml(switches.overridden ?? 0) + '</p>';
  if (!criticalOff.length) html += '<p class="engram-empty" data-empty="true" data-empty-of="critical-off">Every critical capability is on.</p>';
  else {
    html += '<ul class="engram-switch-list" data-home-critical-off="true">';
    for (const entry of criticalOff) html += '<li class="engram-switch" data-home-switch="' + escapeHtml(entry.id) + '" data-home-switch-state="' + escapeHtml(entry.state) + '">' + escapeHtml(entry.title ?? entry.id) + ' · ' + escapeHtml(entry.id) + ' · ' + escapeHtml(entry.group ?? '') + ' · ' + escapeHtml(entry.state) + '</li>';
    html += '</ul>';
  }
  html += '<h3>Anomalies <span class="engram-count" data-home-anomalies-total="' + escapeHtml(anomalies.total ?? 0) + '">' + escapeHtml(anomalies.total ?? 0) + '</span></h3>';
  if (jobs.status === 'unavailable') html += '<p class="engram-meta" data-home-jobs-status="unavailable">Background jobs status is unavailable.</p>';
  else if (jobs.status === 'paused') html += '<p class="engram-meta" data-home-jobs-status="paused">Background jobs are paused.</p>';
  if (failedJobs.length) {
    html += '<ul class="engram-card-list" data-home-failed-jobs="true">';
    for (const job of failedJobs) html += '<li class="engram-card" data-home-job="' + escapeHtml(job.id) + '" data-home-job-status="' + escapeHtml(job.status) + '">Job ' + escapeHtml(job.id) + ' · ' + escapeHtml(job.status) + '</li>';
    html += '</ul>';
  }
  if (!anomalyRuns.length && !failedJobs.length) html += '<p class="engram-empty" data-empty="true" data-empty-of="anomalies">No failed jobs or runs.</p>';
  if (anomalyRuns.length) {
    html += '<table class="engram-table" data-table="home-anomalies"><thead><tr><th scope="col">Run</th><th scope="col">Kind</th><th scope="col">Status</th><th scope="col">Started</th></tr></thead><tbody>';
    for (const run of anomalyRuns) html += '<tr data-home-run="' + escapeHtml(run.id) + '"><td>' + escapeHtml(run.id) + '</td><td>' + escapeHtml(run.kind ?? '') + '</td><td>' + escapeHtml(run.status) + '</td><td>' + escapeHtml(run.startedAt ?? '') + '</td></tr>';
    html += '</tbody></table>';
  }
  html += '</section>';
  return html;
}

const RENDERERS = new Map([
  ['home', renderHome],
  ['knowledge-tree', renderKnowledgeTree], ['inbox', renderInbox], ['skill-manager', renderSkillManager],
  ['runtime-trace', renderRuntimeTrace], ['controls', renderControls],
]);
export function renderWorkbench(name, dto, options = {}) {
  if (name === 'star-map') return renderStarMapPanel(dto, options);
  const render = RENDERERS.get(name);
  if (!render) throw new UiShellError('UI_UNKNOWN_VIEW', 'unknown view: ' + String(name));
  return render(dto);
}
// M7.2c3 pure trial observation presentation contract. UI layout/visual work stays in m8.
const EXPERIENCE_SUPERVISION_ACTIONS = new Set(['experience.weaken', 'experience.retire', 'experience.supersede']);
const EXPERIENCE_TRIAL_LABEL = '待验证经验（观察试用，未生效）';
const EXPERIENCE_TRIAL_NOTICE = 'Unverified experience candidates under observation (trial only; not active, not yet verified):';
function frozenSupervisionExits(list) {
  const out = [];
  for (const entry of Array.isArray(list) ? list : []) {
    if (!entry || typeof entry !== 'object' || !EXPERIENCE_SUPERVISION_ACTIONS.has(entry.action)) continue;
    if (out.some((item) => item.action === entry.action)) continue;
    out.push(Object.freeze({ action: entry.action, label: typeof entry.label === 'string' && entry.label.length > 0 ? entry.label : entry.action, kind: 'supervision' }));
  }
  return Object.freeze(out);
}
export function experienceObservationPresentation(dto) {
  if (!dto || typeof dto !== 'object' || Array.isArray(dto)) throw new UiShellError('UI_INVALID', 'experience observation DTO must be an object');
  const trial = dto.trial && typeof dto.trial === 'object' ? dto.trial : {};
  const disabled = trial.disabled === true || trial.enabled === false || dto.disabled === true;
  const reason = disabled ? (typeof trial.reason === 'string' && trial.reason.length > 0 ? trial.reason : 'experience.trial') : null;
  const label = typeof trial.label === 'string' && trial.label.length > 0 ? trial.label : EXPERIENCE_TRIAL_LABEL;
  const notice = typeof trial.notice === 'string' && trial.notice.length > 0 ? trial.notice : EXPERIENCE_TRIAL_NOTICE;
  const topExits = frozenSupervisionExits(dto.exits);
  const items = (Array.isArray(dto.items) ? dto.items : []).map((item) => {
    const safe = item && typeof item === 'object' ? item : {};
    const itemExits = frozenSupervisionExits(safe.exits);
    return Object.freeze({
      lessonId: typeof safe.lessonId === 'string' ? safe.lessonId : null,
      title: typeof safe.title === 'string' ? safe.title : '',
      state: 'candidate', stage: 'trial', authoritative: false, effective: false,
      label: disabled ? 'Trial observation is disabled' : (typeof safe.label === 'string' && safe.label.length > 0 ? safe.label : label),
      notice, disabled, reason,
      telemetry: safe.telemetry && typeof safe.telemetry === 'object' ? Object.freeze({ ...safe.telemetry }) : null,
      blockers: Object.freeze(Array.isArray(safe.blockers) ? [...safe.blockers] : []),
      exits: itemExits.length > 0 ? itemExits : topExits,
      approvalRequired: false,
    });
  });
  return Object.freeze({
    kind: 'experience-observations', version: 'experience-observation-v1', readOnly: true,
    disabled, reason, stage: 'trial', authoritative: false, effective: false,
    label, notice, items: Object.freeze(items), exits: topExits, approvalRequired: false,
  });
}
