// Pure-JavaScript DeepSeek V4 BPE tokenizer adapter (offline, synchronous).
// The frozen official tokenizer.json is data, not executable code. No Python,
// network, native addon or third-party npm dependency is needed at runtime.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const TOKENIZER_ID = 'deepseek-v4-tokenizer';
export const TOKENIZER_ASSET_FILENAME = 'tokenizer.json';
export const TOKENIZER_ASSET_SHA256 = '89085f12ef79460ac5f66d1119325ddfc694b4ab209d80bbd81d35f081dc9614';
export const TOKENIZER_ASSET_BYTES = 6367096;
export const TOKENIZER_ASSET_URL = 'https://cdn.deepseek.com/api-docs/deepseek_v4_tokenizer.zip';
export const TOKENIZER_BUNDLED_ASSET_PATH = fileURLToPath(new URL('./tokenizer-assets/deepseek-v4/tokenizer.json', import.meta.url));
export const TOKENIZER_ASSET_INFO = Object.freeze({
  tokenizerId: TOKENIZER_ID,
  filename: TOKENIZER_ASSET_FILENAME,
  sha256: TOKENIZER_ASSET_SHA256,
  bytes: TOKENIZER_ASSET_BYTES,
  bundledPath: TOKENIZER_BUNDLED_ASSET_PATH,
  distributionUrl: TOKENIZER_ASSET_URL,
});

export const TOKENIZER_CODES = Object.freeze({
  ASSET_MISSING: 'TOKENIZER_ASSET_MISSING',
  ASSET_UNREADABLE: 'TOKENIZER_ASSET_UNREADABLE',
  ASSET_HASH_MISMATCH: 'TOKENIZER_ASSET_HASH_MISMATCH',
  ASSET_INVALID: 'TOKENIZER_ASSET_INVALID',
  INPUT_INVALID: 'TOKENIZER_INPUT_INVALID',
});

export const TOKENIZER_CACHE_DEFAULTS = Object.freeze({
  maxTextEntries: 128,
  maxTextChars: 1_000_000,
  maxPieceEntries: 32768,
  maxPieceChars: 1024,
});

export class TokenizerError extends Error {
  constructor(code, message, details = {}, options = {}) {
    super(message, options);
    this.name = 'TokenizerError';
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

/** The tokenizer cannot be used (missing/tampered/unsupported asset). Callers must
 * not silently substitute a heuristic token count or a preflight estimate. */
export class TokenizerUnavailableError extends TokenizerError {
  constructor(code, message, details = {}, options = {}) {
    super(code, message, details, options);
    this.name = 'TokenizerUnavailableError';
  }
}

export class TokenizerInputError extends TokenizerError {
  constructor(code, message, details = {}, options = {}) {
    super(code, message, details, options);
    this.name = 'TokenizerInputError';
  }
}

// ---------------------------------------------------------------------------
// Frozen asset loading and structural validation
// ---------------------------------------------------------------------------

const EXPECTED_MODEL_VOCAB_SIZE = 128000;
const EXPECTED_MODEL_MERGES = 127741;
const EXPECTED_ADDED_TOKENS = 1283;
const STEP1_REFERENCE_PATTERN = '\\p{N}{1,3}';
const STEP2_REFERENCE_PATTERN = '[\u4e00-\u9fa5\u3040-\u309f\u30a0-\u30ff]+';
const STEP3_REFERENCE_PATTERN = "[!\"#$%&'()*+,\\-./:;<=>?@\\[\\\\\\]^_`{|}~][A-Za-z]+|[^\r\n\\p{L}\\p{P}\\p{S}]?[\\p{L}\\p{M}]+| ?[\\p{P}\\p{S}]+[\r\n]*|\\s*[\r\n]+|\\s+(?!\\S)|\\s+";

function invalidAsset(reason, details = {}) {
  throw new TokenizerUnavailableError(
    TOKENIZER_CODES.ASSET_INVALID,
    `tokenizer asset is structurally invalid or unsupported: ${reason}`,
    { expectedSha256: TOKENIZER_ASSET_SHA256, reason, ...details },
  );
}

function resolveAssetPath(options) {
  if (options === undefined || options === null) return TOKENIZER_BUNDLED_ASSET_PATH;
  if (typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('tokenizer options must be a plain object');
  }
  if (options.assetPath === undefined) return TOKENIZER_BUNDLED_ASSET_PATH;
  if (typeof options.assetPath !== 'string' || options.assetPath.trim().length === 0) {
    throw new TypeError('tokenizer options.assetPath must be a non-empty string');
  }
  return path.resolve(options.assetPath);
}

function readVerifiedAsset(assetPath) {
  let buffer;
  try {
    buffer = fs.readFileSync(assetPath);
  } catch (error) {
    const missing = error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
    throw new TokenizerUnavailableError(
      missing ? TOKENIZER_CODES.ASSET_MISSING : TOKENIZER_CODES.ASSET_UNREADABLE,
      missing
        ? `DeepSeek tokenizer asset is missing at ${assetPath}; real token counting is unavailable`
        : `DeepSeek tokenizer asset could not be read at ${assetPath}; real token counting is unavailable`,
      {
        assetPath,
        expectedSha256: TOKENIZER_ASSET_SHA256,
        expectedBytes: TOKENIZER_ASSET_BYTES,
        causeCode: error && error.code ? String(error.code) : null,
      },
      { cause: error },
    );
  }
  const actualSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  if (actualSha256 !== TOKENIZER_ASSET_SHA256) {
    throw new TokenizerUnavailableError(
      TOKENIZER_CODES.ASSET_HASH_MISMATCH,
      `DeepSeek tokenizer asset hash mismatch at ${assetPath}; refusing to tokenize with an unverified vocabulary`,
      {
        assetPath,
        expectedSha256: TOKENIZER_ASSET_SHA256,
        actualSha256,
        expectedBytes: TOKENIZER_ASSET_BYTES,
        actualBytes: buffer.length,
      },
    );
  }
  return buffer;
}

// GPT-2 / ByteLevel bijection used by the vocabulary.
function bytesToUnicode() {
  const bytes = [];
  for (let b = 33; b <= 126; b += 1) bytes.push(b);
  for (let b = 161; b <= 172; b += 1) bytes.push(b);
  for (let b = 174; b <= 255; b += 1) bytes.push(b);
  const chars = bytes.slice();
  let extra = 256;
  const present = new Set(bytes);
  for (let b = 0; b < 256; b += 1) {
    if (!present.has(b)) {
      bytes.push(b);
      chars.push(extra);
      extra += 1;
    }
  }
  const glyphs = new Array(256);
  for (let i = 0; i < bytes.length; i += 1) glyphs[bytes[i]] = String.fromCodePoint(chars[i]);
  return Object.freeze(glyphs);
}
const BYTE_GLYPHS = bytesToUnicode();

const WS = '\\p{White_Space}';
const STEP1_REGEX = new RegExp(STEP1_REFERENCE_PATTERN, 'gu');
const STEP2_REGEX = new RegExp(STEP2_REFERENCE_PATTERN, 'gu');
// Rust regex's Unicode \\s/\\S are White_Space; JavaScript \\s differs on
// U+0085 (excluded) and U+FEFF (included), so spell out the same property.
const STEP3_REGEX = new RegExp(
  "[!\"#$%&'()*+,\\-./:;<=>?@\\[\\\\\\]^_`{|}~][A-Za-z]+" +
  "|[^\\r\\n\\p{L}\\p{P}\\p{S}]?[\\p{L}\\p{M}]+" +
  "| ?[\\p{P}\\p{S}]+[\\r\\n]*" +
  `|${WS}*[\\r\\n]+` +
  `|${WS}+(?![^${WS}])` +
  `|${WS}+`,
  'gu',
);
const SPLIT_REGEXES = Object.freeze([STEP1_REGEX, STEP2_REGEX, STEP3_REGEX]);

function assertPlainObject(value, what) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    invalidAsset(`${what} must be an object`);
  }
}

function validateAndCompileAsset(buffer) {
  let parsed;
  try {
    parsed = JSON.parse(buffer.toString('utf8'));
  } catch (error) {
    invalidAsset(`JSON parse failed: ${error.message}`);
  }
  assertPlainObject(parsed, 'tokenizer root');
  if (parsed.version !== '1.0') invalidAsset(`unsupported version ${JSON.stringify(parsed.version)}`);
  if (parsed.truncation !== null || parsed.padding !== null) {
    invalidAsset('truncation/padding must be null (offline counter encodes whole text without truncation)');
  }
  if (!parsed.normalizer || parsed.normalizer.type !== 'Sequence' ||
      !Array.isArray(parsed.normalizer.normalizers) || parsed.normalizer.normalizers.length !== 0) {
    invalidAsset('normalizer must be the empty Sequence');
  }

  const pre = parsed.pre_tokenizer;
  if (!pre || pre.type !== 'Sequence' || !Array.isArray(pre.pretokenizers) ||
      pre.pretokenizers.length !== 4) {
    invalidAsset('pre_tokenizer must be the four-stage Sequence');
  }
  const expectedSplits = [STEP1_REFERENCE_PATTERN, STEP2_REFERENCE_PATTERN, STEP3_REFERENCE_PATTERN];
  for (let i = 0; i < 3; i += 1) {
    const stage = pre.pretokenizers[i];
    if (!stage || stage.type !== 'Split' || stage.behavior !== 'Isolated' || stage.invert !== false ||
        !stage.pattern || stage.pattern.Regex !== expectedSplits[i]) {
      invalidAsset(`pre_tokenizer split stage ${i + 1} differs from the frozen adapter profile`);
    }
  }
  const bl = pre.pretokenizers[3];
  if (!bl || bl.type !== 'ByteLevel' || bl.add_prefix_space !== false ||
      bl.trim_offsets !== true || bl.use_regex !== false) {
    invalidAsset('pre_tokenizer ByteLevel stage differs from the frozen adapter profile');
  }
  const post = parsed.post_processor;
  if (!post || post.type !== 'ByteLevel' || post.add_prefix_space !== true ||
      post.trim_offsets !== false || post.use_regex !== true) {
    invalidAsset('post_processor differs from the frozen profile (no implicit special tokens expected)');
  }
  const decoder = parsed.decoder;
  if (!decoder || decoder.type !== 'ByteLevel' || decoder.add_prefix_space !== true ||
      decoder.trim_offsets !== true || decoder.use_regex !== true) {
    invalidAsset('decoder differs from the frozen profile');
  }

  const model = parsed.model;
  if (!model || model.type !== 'BPE' || model.dropout !== null || model.unk_token !== null ||
      model.continuing_subword_prefix !== null || model.end_of_word_suffix !== null ||
      model.fuse_unk !== false || model.byte_fallback !== false) {
    invalidAsset('BPE model settings differ from the frozen profile');
  }
  assertPlainObject(model.vocab, 'model.vocab');
  const entries = Object.entries(model.vocab);
  if (entries.length !== EXPECTED_MODEL_VOCAB_SIZE) {
    invalidAsset(`vocab length ${entries.length} != ${EXPECTED_MODEL_VOCAB_SIZE}`);
  }
  const vocab = new Map();
  const idToToken = new Array(entries.length);
  for (const [token, id] of entries) {
    if (!Number.isInteger(id) || id < 0 || id >= entries.length || vocab.has(token)) {
      invalidAsset('vocab contains duplicate token or invalid id');
    }
    if (idToToken[id] !== undefined) invalidAsset(`duplicate vocab id ${id}`);
    vocab.set(token, id);
    idToToken[id] = token;
  }
  for (const glyph of BYTE_GLYPHS) {
    if (!vocab.has(glyph)) invalidAsset('ByteLevel alphabet is missing from vocab');
  }

  if (!Array.isArray(model.merges) || model.merges.length !== EXPECTED_MODEL_MERGES) {
    invalidAsset(`merges length differs from ${EXPECTED_MODEL_MERGES}`);
  }
  const mergeRanks = new Map();
  for (let i = 0; i < model.merges.length; i += 1) {
    const merge = model.merges[i];
    if (typeof merge !== 'string') invalidAsset(`merge ${i} is not a string`);
    const sep = merge.indexOf(' ');
    if (sep <= 0 || sep !== merge.lastIndexOf(' ') || sep === merge.length - 1) {
      invalidAsset(`merge ${i} is not exactly two space-separated symbols`);
    }
    const left = merge.slice(0, sep);
    const right = merge.slice(sep + 1);
    const key = left + '\u0000' + right;
    if (mergeRanks.has(key)) invalidAsset(`duplicate merge pair at ${i}`);
    if (!vocab.has(left + right)) invalidAsset(`merged token for merge ${i} is missing from vocab`);
    mergeRanks.set(key, i);
  }

  if (!Array.isArray(parsed.added_tokens) || parsed.added_tokens.length !== EXPECTED_ADDED_TOKENS) {
    invalidAsset(`added_tokens length differs from ${EXPECTED_ADDED_TOKENS}`);
  }
  const addedContents = new Set();
  const addedIds = new Set();
  const added = [];
  for (const raw of parsed.added_tokens) {
    if (!raw || typeof raw !== 'object') invalidAsset('added token entry is not an object');
    if (typeof raw.content !== 'string' || raw.content.length === 0) invalidAsset('added token content must be non-empty string');
    if (!Number.isInteger(raw.id) || raw.id < 0) invalidAsset('added token id must be a non-negative integer');
    if (raw.single_word !== false || raw.lstrip !== false || raw.rstrip !== false) {
      invalidAsset('added token single_word/lstrip/rstrip modes are unsupported by the frozen profile');
    }
    if (typeof raw.normalized !== 'boolean' || typeof raw.special !== 'boolean') {
      invalidAsset('added token flags must be boolean');
    }
    if (addedContents.has(raw.content)) invalidAsset(`duplicate added token content ${raw.content}`);
    if (addedIds.has(raw.id)) invalidAsset(`duplicate added token id ${raw.id}`);
    addedContents.add(raw.content);
    addedIds.add(raw.id);
    added.push(Object.freeze({
      id: raw.id,
      content: raw.content,
      special: raw.special,
      normalized: raw.normalized,
    }));
  }

  // Prefix trie over UTF-16 code units. There are no overlapping/contained
  // added tokens in the frozen asset; longest-prefix matching is still used.
  const trie = new Map();
  for (const token of added) {
    let node = trie;
    for (let i = 0; i < token.content.length; i += 1) {
      const unit = token.content.charCodeAt(i);
      let next = node.get(unit);
      if (!next) {
        next = new Map();
        node.set(unit, next);
      }
      node = next;
    }
    let terminalMap = node.get(-1);
    if (terminalMap !== undefined) invalidAsset('added token trie collision');
    node.set(-1, token);
  }

  return Object.freeze({
    vocab,
    idToToken: Object.freeze(idToToken),
    mergeRanks,
    added: Object.freeze(added),
    addedTrie: trie,
  });
}

let compiledAsset = null; // immutable compiled form, only after the hash passed

function loadCompiledAsset(options) {
  const assetPath = resolveAssetPath(options);
  const buffer = readVerifiedAsset(assetPath);
  if (compiledAsset === null) compiledAsset = validateAndCompileAsset(buffer);
  return { assetPath, model: compiledAsset };
}

// ---------------------------------------------------------------------------
// Pretokenization and BPE
// ---------------------------------------------------------------------------

function splitKeepMatches(text, regex) {
  regex.lastIndex = 0;
  const pieces = [];
  let previous = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const matched = match[0];
    if (matched.length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    if (match.index > previous) pieces.push(text.slice(previous, match.index));
    pieces.push(matched);
    previous = match.index + matched.length;
  }
  if (previous < text.length) pieces.push(text.slice(previous));
  return pieces;
}

function pretokenize(text) {
  let pieces = [text];
  for (const regex of SPLIT_REGEXES) {
    const next = [];
    for (const piece of pieces) {
      const split = splitKeepMatches(piece, regex);
      for (const item of split) next.push(item);
    }
    pieces = next;
  }
  return pieces;
}

function encodePieceWithBpe(piece, model) {
  const bytes = Buffer.from(piece, 'utf8');
  let symbols = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) symbols[i] = BYTE_GLYPHS[bytes[i]];
  const ranks = model.mergeRanks;
  while (symbols.length > 1) {
    let bestRank = Infinity;
    let bestIndex = -1;
    for (let i = 0; i < symbols.length - 1; i += 1) {
      const rank = ranks.get(symbols[i] + '\u0000' + symbols[i + 1]);
      if (rank !== undefined && rank < bestRank) {
        bestRank = rank;
        bestIndex = i;
      }
    }
    if (bestIndex < 0) break;
    const left = symbols[bestIndex];
    const right = symbols[bestIndex + 1];
    const merged = left + right;
    // Byte-pair BPE merges every non-overlapping occurrence of the chosen
    // lowest-rank pair in this pass, then recomputes ranks on the new word.
    const next = [];
    for (let i = 0; i < symbols.length; i += 1) {
      if (i + 1 < symbols.length && symbols[i] === left && symbols[i + 1] === right) {
        next.push(merged);
        i += 1;
      } else {
        next.push(symbols[i]);
      }
    }
    symbols = next;
  }
  const ids = new Array(symbols.length);
  for (let i = 0; i < symbols.length; i += 1) {
    const id = model.vocab.get(symbols[i]);
    if (id === undefined) {
      // Reaching here would imply a broken frozen vocabulary; never guess ids.
      throw new TokenizerError(
        TOKENIZER_CODES.ASSET_INVALID,
        `BPE produced a symbol absent from vocab: ${symbols[i]}`,
        { tokenizerId: TOKENIZER_ID, assetSha256: TOKENIZER_ASSET_SHA256 },
      );
    }
    ids[i] = id;
  }
  return { ids: Object.freeze(ids), tokens: Object.freeze(symbols) };
}

function normalizeCacheOptions(cache) {
  if (cache === false) {
    return Object.freeze({ maxTextEntries: 0, maxTextChars: 0, maxPieceEntries: 0, maxPieceChars: 0 });
  }
  if (cache === undefined) return TOKENIZER_CACHE_DEFAULTS;
  if (cache === null || typeof cache !== 'object' || Array.isArray(cache)) {
    throw new TypeError('tokenizer options.cache must be false or an object');
  }
  const merged = { ...TOKENIZER_CACHE_DEFAULTS, ...cache };
  for (const key of Object.keys(TOKENIZER_CACHE_DEFAULTS)) {
    const value = merged[key];
    if (!Number.isInteger(value) || value < 0) {
      throw new TypeError(`tokenizer cache option ${key} must be a non-negative integer`);
    }
  }
  return Object.freeze(merged);
}

/**
 * Load, hash-verify and compile the bundled DeepSeek V4 tokenizer. Synchronous.
 * Throws TokenizerUnavailableError if asset is absent, unreadable, tampered or
 * structurally incompatible. There is deliberately no fallback estimator.
 */
export function createRealTokenizer(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('createRealTokenizer options must be an object');
  }
  const cacheOptions = normalizeCacheOptions(options.cache);
  const loaded = loadCompiledAsset(options);
  const model = loaded.model;
  const textCache = new Map();
  let textCacheChars = 0;
  const pieceCache = new Map();
  let pieceCacheChars = 0;
  const counters = { textHits: 0, textMisses: 0, pieceHits: 0, pieceMisses: 0 };

  function cacheText(text, entry) {
    if (cacheOptions.maxTextEntries === 0 || cacheOptions.maxTextChars === 0) return;
    if (entry.chars > cacheOptions.maxTextChars) return;
    if (textCache.has(text)) {
      textCacheChars -= textCache.get(text).chars;
      textCache.delete(text);
    }
    textCache.set(text, entry);
    textCacheChars += entry.chars;
    while (textCache.size > cacheOptions.maxTextEntries || textCacheChars > cacheOptions.maxTextChars) {
      const oldestText = textCache.keys().next().value;
      if (oldestText === undefined) break;
      textCacheChars -= textCache.get(oldestText).chars;
      textCache.delete(oldestText);
    }
  }

  function encodePiece(piece) {
    const cached = pieceCache.get(piece);
    if (cached !== undefined) {
      counters.pieceHits += 1;
      pieceCache.delete(piece);
      pieceCache.set(piece, cached);
      return cached;
    }
    counters.pieceMisses += 1;
    const encoded = encodePieceWithBpe(piece, model);
    if (cacheOptions.maxPieceEntries > 0 && piece.length <= cacheOptions.maxPieceChars) {
      pieceCache.set(piece, encoded);
      pieceCacheChars += piece.length;
      while (pieceCache.size > cacheOptions.maxPieceEntries || pieceCacheChars > cacheOptions.maxTextChars) {
        const oldestPiece = pieceCache.keys().next().value;
        if (oldestPiece === undefined) break;
        pieceCacheChars -= oldestPiece.length;
        pieceCache.delete(oldestPiece);
      }
    }
    return encoded;
  }

  function encodeUncached(text) {
    const ids = [];
    const tokens = [];
    const trie = model.addedTrie;
    let plainStart = 0;
    let index = 0;
    while (index < text.length) {
      let node = trie;
      let best = null;
      let bestEnd = index;
      for (let cursor = index; cursor < text.length; cursor += 1) {
        node = node.get(text.charCodeAt(cursor));
        if (node === undefined) break;
        const terminal = node.get(-1);
        if (terminal !== undefined) {
          best = terminal;
          bestEnd = cursor + 1;
        }
      }
      if (best !== null) {
        if (index > plainStart) {
          for (const piece of pretokenize(text.slice(plainStart, index))) {
            const encoded = encodePiece(piece);
            for (const id of encoded.ids) ids.push(id);
            for (const token of encoded.tokens) tokens.push(token);
          }
        }
        ids.push(best.id);
        tokens.push(best.content);
        index = bestEnd;
        plainStart = index;
      } else {
        index += 1;
      }
    }
    if (plainStart < text.length) {
      for (const piece of pretokenize(text.slice(plainStart))) {
        const encoded = encodePiece(piece);
        for (const id of encoded.ids) ids.push(id);
        for (const token of encoded.tokens) tokens.push(token);
      }
    }
    return Object.freeze({
      ids: Object.freeze(ids),
      tokens: Object.freeze(tokens),
      chars: text.length,
    });
  }

  function assertInput(text) {
    if (typeof text !== 'string') {
      throw new TypeError('tokenizer input must be a string');
    }
    if (typeof text.isWellFormed === 'function' ? !text.isWellFormed() : /[\uD800-\uDFFF]/.test(text)) {
      throw new TokenizerInputError(
        TOKENIZER_CODES.INPUT_INVALID,
        'tokenizer input must be a well-formed UTF-16 string (lone surrogates are not accepted)',
        { tokenizerId: TOKENIZER_ID, assetSha256: TOKENIZER_ASSET_SHA256 },
      );
    }
  }

  function getEncoded(text) {
    assertInput(text);
    const cached = textCache.get(text);
    if (cached !== undefined) {
      counters.textHits += 1;
      textCache.delete(text);
      textCache.set(text, cached);
      return cached;
    }
    counters.textMisses += 1;
    const encoded = encodeUncached(text);
    cacheText(text, encoded);
    return encoded;
  }

  function encode(text) {
    const encoded = getEncoded(text);
    return {
      ids: encoded.ids.slice(),
      tokens: encoded.tokens.slice(),
      tokenizerId: TOKENIZER_ID,
      assetSha256: TOKENIZER_ASSET_SHA256,
      tokenCount: encoded.ids.length,
    };
  }

  function countTokens(text) {
    return getEncoded(text).ids.length;
  }

  function clearCache() {
    textCache.clear();
    textCacheChars = 0;
    pieceCache.clear();
    pieceCacheChars = 0;
  }

  function cacheStats() {
    return {
      textEntries: textCache.size,
      textChars: textCacheChars,
      pieceEntries: pieceCache.size,
      pieceChars: pieceCacheChars,
      ...counters,
    };
  }

  return Object.freeze({
    tokenizerId: TOKENIZER_ID,
    assetSha256: TOKENIZER_ASSET_SHA256,
    assetPath: loaded.assetPath,
    encode,
    countTokens,
    clearCache,
    cacheStats,
  });
}

let defaultTokenizer = null;

/**
 * Convenience synchronous API using one process-local cached tokenizer instance.
 * Optional options are only forwarded when explicitly supplied (for custom
 * assetPath/cache settings); normal calls reuse the default loaded vocabulary.
 */
export function encodeDeepSeekText(text, options) {
  if (options !== undefined) return createRealTokenizer(options).encode(text);
  if (defaultTokenizer === null) defaultTokenizer = createRealTokenizer();
  return defaultTokenizer.encode(text);
}

/**
 * Non-throwing availability probe. Never invents a count on failure.
 * Returns {available:true, tokenizerId, assetSha256, assetBytes, assetPath, ...}
 * or {available:false, tokenizerId, assetSha256, error:{name,code,message,details}}.
 */
export function inspectTokenizerAvailability(options = {}) {
  try {
    const loaded = loadCompiledAsset(options);
    return Object.freeze({
      available: true,
      tokenizerId: TOKENIZER_ID,
      assetSha256: TOKENIZER_ASSET_SHA256,
      assetBytes: TOKENIZER_ASSET_BYTES,
      assetPath: loaded.assetPath,
      vocabSize: loaded.model.vocab.size,
      addedTokens: loaded.model.added.length,
      merges: loaded.model.mergeRanks.size,
    });
  } catch (error) {
    if (!(error instanceof TokenizerUnavailableError)) throw error;
    return Object.freeze({
      available: false,
      tokenizerId: TOKENIZER_ID,
      assetSha256: TOKENIZER_ASSET_SHA256,
      error: Object.freeze({
        name: error.name,
        code: error.code,
        message: error.message,
        details: error.details,
      }),
    });
  }
}

export default {
  TOKENIZER_ID,
  TOKENIZER_ASSET_SHA256,
  TOKENIZER_ASSET_BYTES,
  createRealTokenizer,
  encodeDeepSeekText,
  inspectTokenizerAvailability,
};
