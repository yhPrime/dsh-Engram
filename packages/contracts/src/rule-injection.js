// M7.2a3 rule recall T3 message block + strict witness. Pure functions, no I/O or state.
import { RULE_RECALL_POSITIONS, RULE_RECALL_TIERS } from './rule-recall.js';

export const RULE_RECALL_POLICY_VERSION = 'rule-semantic-recall-v1';
export const RULE_RECALL_MESSAGE_VERSION = 1;
export const RULE_RECALL_WITNESS_KIND = 'engram-rule-recall';
export const RULE_RECALL_SOURCE_KIND = 'engram-rule-recall';
const HEADER = '[engram-rule-recall:v1]';
const END = '[end-engram-rule-recall:v1]';
const DIGEST_RE = /^[0-9a-f]{64}$/u;
const ID_RE = /^[^\u0000-\u001F\u007F]+$/u;
const TIERS = new Set(Object.values(RULE_RECALL_TIERS));

function isPlain(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function validId(value) {
  return typeof value === 'string' && value.length > 0 && [...value].length <= 256 && ID_RE.test(value);
}
function codePoints(value) { return [...value].length; }
function validPosition(value) { return typeof value === 'string' && RULE_RECALL_POSITIONS.includes(value); }
function validTier(value) { return value === null || value === undefined || TIERS.has(value); }

export function renderRuleRecallBlock({ ruleId, revision, contentDigest, title, text, position, recallTier = null } = {}) {
  if (!validId(ruleId)) throw new TypeError('rule recall ruleId must be a non-empty control-free string up to 256 characters');
  if (!Number.isSafeInteger(revision) || revision < 1) throw new TypeError('rule recall revision must be a positive safe integer');
  if (typeof contentDigest !== 'string' || !DIGEST_RE.test(contentDigest)) throw new TypeError('rule recall contentDigest must be 64 lowercase hex characters');
  if (typeof title !== 'string' || title.length === 0 || codePoints(title) > 120) throw new TypeError('rule recall title must be a non-empty string up to 120 code points');
  if (typeof text !== 'string' || text.length === 0 || codePoints(text) > 4000) throw new TypeError('rule recall text must be a non-empty string up to 4000 code points');
  if (!validPosition(position)) throw new TypeError('rule recall position must be one of the four rule recall positions');
  if (!validTier(recallTier)) throw new TypeError('rule recall recallTier is not a derived rule tier');
  const header = HEADER + ' ruleId=' + ruleId + ' revision=' + String(revision) + ' position=' + position
    + ' digest=' + contentDigest + ' titleLength=' + String(title.length) + ' textLength=' + String(text.length)
    + (recallTier === null || recallTier === undefined ? '' : ' recallTier=' + recallTier);
  // Length framing keeps title/text byte-for-byte (including marker-like lines), while the
  // header and the reconstruction check keep arbitrary user text from becoming a witness.
  return header + '\n' + title + '\n' + text + '\n' + END;
}

function contentOfMessage(message) {
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content) && message.content.length === 1) {
    const block = message.content[0];
    if (isPlain(block) && block.type === 'text' && typeof block.text === 'string') return block.text;
  }
  return null;
}

export function readRuleRecallWitness(messageOrContent) {
  let content = messageOrContent;
  if (isPlain(messageOrContent)) {
    const source = messageOrContent.source;
    if (!isPlain(source) || source.kind !== RULE_RECALL_SOURCE_KIND) return null;
    content = contentOfMessage(messageOrContent);
    if (typeof content !== 'string') return null;
  }
  if (typeof content !== 'string') return null;
  const newline = content.indexOf('\n');
  if (newline <= 0) return null;
  const header = content.slice(0, newline);
  const match = /^\[engram-rule-recall:v1\] ruleId=([^\n]+?) revision=([1-9]\d*) position=([a-z-]+) digest=([0-9a-f]{64}) titleLength=(0|[1-9]\d*) textLength=(0|[1-9]\d*)(?: recallTier=([a-z]+))?$/u.exec(header);
  if (!match) return null;
  const [, ruleId, revisionText, position, contentDigest, titleLengthText, textLengthText, recallTierText] = match;
  const revision = Number(revisionText);
  const titleLength = Number(titleLengthText);
  const textLength = Number(textLengthText);
  if (!Number.isSafeInteger(revision) || revision < 1 || String(revision) !== revisionText) return null;
  if (!validId(ruleId) || !validPosition(position) || !DIGEST_RE.test(contentDigest)) return null;
  if (!Number.isSafeInteger(titleLength) || !Number.isSafeInteger(textLength)) return null;
  const bodyStart = newline + 1;
  if (content.length !== bodyStart + titleLength + 1 + textLength + 1 + END.length) return null;
  if (content.slice(-END.length) !== END || content.charAt(content.length - END.length - 1) !== '\n') return null;
  const title = content.slice(bodyStart, bodyStart + titleLength);
  if (content.charAt(bodyStart + titleLength) !== '\n') return null;
  const textStart = bodyStart + titleLength + 1;
  const text = content.slice(textStart, textStart + textLength);
  if (content.charAt(textStart + textLength) !== '\n') return null;
  const recallTier = recallTierText === undefined ? null : recallTierText;
  if (!validTier(recallTier)) return null;
  let canonical;
  try { canonical = renderRuleRecallBlock({ ruleId, revision, contentDigest, title, text, position, recallTier }); }
  catch { return null; }
  if (canonical !== content) return null;
  const witness = Object.freeze({
    kind: RULE_RECALL_WITNESS_KIND, version: RULE_RECALL_MESSAGE_VERSION,
    ruleId, revision, contentDigest, title, text, position, recallTier,
  });
  if (isPlain(messageOrContent)) {
    const claimed = messageOrContent.source.ruleWitness;
    if (claimed !== undefined) {
      const allowedKeys = ['kind', 'version', 'ruleId', 'revision', 'contentDigest', 'position'];
      if (!isPlain(claimed) || Object.keys(claimed).some((key) => !allowedKeys.includes(key))
        || Object.keys(claimed).length !== allowedKeys.length
        || claimed.kind !== witness.kind || claimed.version !== witness.version
        || !isRuleRecallWitnessFor(claimed, witness) || claimed.position !== witness.position) return null;
    }
  }
  return witness;
}

export function isRuleRecallWitnessFor(witness, expected) {
  if (!isPlain(witness) || !isPlain(expected)) return false;
  return witness.ruleId === expected.ruleId && witness.revision === expected.revision && witness.contentDigest === expected.contentDigest;
}
