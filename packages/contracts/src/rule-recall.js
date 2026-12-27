// Pure, read-only recall vocabulary and tier derivation for rule directives (M7.2a1).
// No storage: tiers are derived from recall.positions on every read and are never persisted.

export const RULE_RECALL_POSITIONS = Object.freeze([
  'session-assembly', 'task-before', 'topic-hit', 'this-session',
]);

export const RULE_RECALL_TIERS = Object.freeze({
  'session-assembly': 'constitution',
  'task-before': 'large',
  'topic-hit': 'small',
  'this-session': 'session',
});

export const RULE_RECALL_TIER_LABELS = Object.freeze({
  constitution: '宪法级',
  large: '大规则',
  small: '小规则',
  session: '单会话',
});

// Read-only derivation. Order of input positions is irrelevant; duplicates are tolerated.
// Invalid/empty input returns null (no tier) instead of throwing.
export function deriveRuleRecallTier(positions) {
  if (!Array.isArray(positions) || positions.length === 0) return null;
  if (positions.some((position) => typeof position !== 'string' || !Object.prototype.hasOwnProperty.call(RULE_RECALL_TIERS, position))) return null;
  if (positions.includes('this-session')) return 'session';
  if (positions.includes('session-assembly')) return 'constitution';
  if (positions.includes('task-before')) return 'large';
  return 'small';
}
