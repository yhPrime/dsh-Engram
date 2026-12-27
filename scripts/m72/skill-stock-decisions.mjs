// M7.2b3 per-item stock skill decision ledger validation. Suggestions are display-only.
// A ledger decision never approves or activates a skill; only retire/needs-rewrite/defer are valid.
import {
  STOCK_DECISION_SCHEMA, STOCK_DISPOSITIONS, SkillStockError, validateSkillDecision, buildDecisionTemplate,
  decisionLedgerDigest, normalizeDecisionLedger, planStockDecisions, sourceSuggestionFor,
  RETIRE_SUGGESTIONS, NEEDS_REWRITE_SUGGESTIONS,
} from './skill-stock-core.mjs';

export {
  STOCK_DECISION_SCHEMA, STOCK_DISPOSITIONS, validateSkillDecision, buildDecisionTemplate, decisionLedgerDigest,
  normalizeDecisionLedger, planStockDecisions, sourceSuggestionFor, RETIRE_SUGGESTIONS, NEEDS_REWRITE_SUGGESTIONS,
};

export function buildDecisionLedgerTemplate(inv) {
  return buildDecisionTemplate(inv);
}

export function serializeDecisionLedger(lines) {
  if (!Array.isArray(lines)) throw new Error('decision ledger must be an array');
  return lines.map((line) => JSON.stringify(line)).join('\n') + (lines.length > 0 ? '\n' : '');
}

export function parseDecisionLedgerText(text) {
  if (typeof text !== 'string') throw new Error('decision ledger text must be a string');
  const rawLines = text.split(/\r?\n/u).filter((line) => line.trim().length > 0);
  if (rawLines.length === 0) throw new Error('decision ledger is empty');
  let entries;
  try {
    entries = rawLines.map((line) => JSON.parse(line));
  } catch (error) {
    throw new SyntaxError('decision ledger JSON invalid: ' + error.message);
  }
  if (!entries[0] || entries[0].schema !== STOCK_DECISION_SCHEMA) throw new Error('decision ledger schema mismatch');
  return entries;
}

export function parseDecisionLedger(text, inv) {
  const lines = parseDecisionLedgerText(text);
  return normalizeDecisionLedger(lines, inv);
}

export function validateDecisionLedger(lines, inv) {
  try {
    const ledger = normalizeDecisionLedger(lines, inv);
    return { valid: true, ...ledger };
  } catch (error) {
    return { valid: false, errors: [error.message] };
  }
}

// Seals the decision body with a digest so a reviewed ledger cannot change silently.
export function sealDecisionLedger(lines) {
  if (!Array.isArray(lines) || lines.length === 0) throw new Error('decision ledger must be a non-empty array');
  const copy = lines.map((line) => ({ ...line }));
  copy[0].decisionsSha256 = decisionLedgerDigest(copy.slice(1));
  return copy;
}

// Parse a decision file strictly as JSONL and bind it to the inventory.
export function readDecisionText(text, inv) {
  try {
    return parseDecisionLedger(text, inv);
  } catch (error) {
    throw new SkillStockError('decision ledger invalid: ' + error.message, 3, 'SKILL_STOCK_DECISIONS_INVALID');
  }
}
