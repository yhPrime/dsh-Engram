// M7.2a2 rule governance policy: topic identity, open-draft conflict, cooldown and constitution protection.
// Pure functions only: no I/O, no storage and no write authority. Tiers are derived, never stored.
import { createHash } from 'node:crypto';
import { deriveRuleRecallTier } from 'engram-contracts';

export const RULE_GOVERNANCE_POLICY_VERSION = 'rule-governance-v1';
export const RULE_SYSTEM_PROPOSAL_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

function normalize(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ') : '';
}
function field(data, key) { return data && typeof data === 'object' ? data[key] : undefined; }
export function normalizeRuleTopicText(value) { return normalize(value); }
// Topic includes normalized title, text and optional scope/environment; positions and tier are never part of it.
export function ruleTopicKey(data) {
  const normalized = [field(data, 'title'), field(data, 'text'), field(data, 'scope'), field(data, 'environment')].map(normalize);
  return 'rule-topic:' + createHash('sha256').update(normalized.join('\u0000'), 'utf8').digest('hex');
}
export function ruleOpenDraftConflict(nodes, data) {
  const key = ruleTopicKey(data);
  const list = Array.isArray(nodes) ? nodes : [];
  for (const node of list) {
    if (!node || node.typeId !== 'rule.directive' || node.state !== 'draft') continue;
    if (ruleTopicKey(node.data ?? {}) === key) return { existingId: node.id, title: typeof node.data?.title === 'string' ? node.data.title : node.id, revision: node.revision, topicKey: key };
  }
  return null;
}
export function ruleProposalCooldown(nodes, data, now) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const key = ruleTopicKey(data);
  let latest = null;
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!node || node.typeId !== 'rule.directive' || node.state === 'retired' || node.state === 'superseded' || node.state === 'rejected') continue;
    if (ruleTopicKey(node.data ?? {}) !== key) continue;
    const stamp = Date.parse(String(node.updatedAt ?? node.createdAt ?? ''));
    if (!Number.isFinite(stamp)) continue;
    if (latest === null || stamp > latest) latest = stamp;
  }
  if (latest !== null && Number.isFinite(nowMs) && nowMs - latest < RULE_SYSTEM_PROPOSAL_COOLDOWN_MS) {
    return { allow: false, suppressed: true, reason: 'proposal-cooldown', topicKey: key, since: new Date(latest).toISOString(), until: new Date(latest + RULE_SYSTEM_PROPOSAL_COOLDOWN_MS).toISOString() };
  }
  return { allow: true, suppressed: false, reason: null, topicKey: key, since: latest === null ? null : new Date(latest).toISOString(), until: null };
}
export function ruleProposalTierProtected(node) {
  const positions = node?.data?.recall?.positions;
  return Array.isArray(positions) && deriveRuleRecallTier(positions) === 'constitution';
}
