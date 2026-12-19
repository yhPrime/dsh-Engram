import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  TOKENIZER_ID,
  TOKENIZER_ASSET_SHA256,
  TOKENIZER_ASSET_BYTES,
  TOKENIZER_BUNDLED_ASSET_PATH,
  TOKENIZER_CODES,
  TOKENIZER_ASSET_INFO,
  TOKENIZER_CACHE_DEFAULTS,
  TokenizerError,
  TokenizerUnavailableError,
  TokenizerInputError,
  createRealTokenizer,
  encodeDeepSeekText,
  inspectTokenizerAvailability,
} from '../continuity/tokenizer.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const FIXTURE_PATH = path.join(HERE, 'm2-tokenizer-reference.json');
const PROVENANCE_PATH = path.join(HERE, '../continuity/tokenizer-assets/deepseek-v4/PROVENANCE.json');
const FIXTURE = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
const ASSET = JSON.parse(fs.readFileSync(TOKENIZER_BUNDLED_ASSET_PATH, 'utf8'));

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

test('frozen official asset and official tokenizers 0.22.1 reference parity (all vectors)', () => {
  const raw = fs.readFileSync(TOKENIZER_BUNDLED_ASSET_PATH);
  assert.equal(raw.length, TOKENIZER_ASSET_BYTES);
  assert.equal(sha256(raw), TOKENIZER_ASSET_SHA256);
  assert.equal(FIXTURE.asset.sha256, TOKENIZER_ASSET_SHA256);
  assert.equal(FIXTURE.asset.bytes, TOKENIZER_ASSET_BYTES);
  assert.equal(FIXTURE.reference.library.startsWith('tokenizers'), true);
  assert.equal(FIXTURE.reference.version, '0.22.1');
  assert.equal(FIXTURE.reference.truncation, null);
  assert.equal(FIXTURE.reference.padding, null);
  assert.equal(FIXTURE.summary.vectors, FIXTURE.vectors.length);
  assert.equal(FIXTURE.summary.vectors, 591);
  assert.equal(FIXTURE.summary.tokens, 30976);
  assert.equal(FIXTURE.summary.chars, 35656);
  assert.equal(FIXTURE.allAddedTokensSingleTokenVerified, 1283);

  const tokenizer = createRealTokenizer();
  let idsCompared = 0;
  let tokensCompared = 0;
  let charsCompared = 0;
  for (const vector of FIXTURE.vectors) {
    const result = tokenizer.encode(vector.text);
    assert.deepEqual(result.ids, vector.ids, 'official IDs mismatch: ' + vector.id);
    assert.deepEqual(result.tokens, vector.tokens, 'official tokens mismatch: ' + vector.id);
    assert.equal(result.tokenCount, vector.ids.length, 'tokenCount mismatch: ' + vector.id);
    assert.equal(result.tokenizerId, TOKENIZER_ID);
    assert.equal(result.assetSha256, TOKENIZER_ASSET_SHA256);
    assert.ok(Number.isInteger(result.tokenCount) && result.tokenCount >= 0);
    for (const id of result.ids) assert.ok(Number.isInteger(id) && id >= 0);
    idsCompared += vector.ids.length;
    tokensCompared += vector.tokens.length;
    charsCompared += Array.from(vector.text).length;
  }
  assert.equal(idsCompared, FIXTURE.summary.tokens);
  assert.equal(tokensCompared, FIXTURE.summary.tokens);
  assert.equal(charsCompared, FIXTURE.summary.chars);

  // The categories requested for the audit are all represented in the fixture.
  for (const category of ['empty', 'cjk', 'english', 'numbers', 'whitespace', 'emoji',
    'unicode', 'control', 'special', 'added_token', 'long_mixed', 'fuzz', 'long_fuzz', 'structured_fuzz']) {
    assert.ok(FIXTURE.summary.categories[category], 'fixture category missing: ' + category);
  }
});

test('all 1283 added tokens are extracted literally with their declared IDs', () => {
  const tokenizer = createRealTokenizer();
  const seenIds = new Set();
  const seenContent = new Set();
  for (const entry of ASSET.added_tokens) {
    const result = tokenizer.encode(entry.content);
    assert.deepEqual(result.ids, [entry.id], 'added token id mismatch for ' + JSON.stringify(entry.content));
    assert.deepEqual(result.tokens, [entry.content], 'added token literal mismatch for ' + JSON.stringify(entry.content));
    assert.equal(result.tokenCount, 1);
    seenIds.add(entry.id);
    seenContent.add(entry.content);
  }
  assert.equal(seenIds.size, 1283);
  assert.equal(seenContent.size, 1283);

  // Added extraction happens before pretokenization and is not normalized away.
  const userToken = ASSET.added_tokens.find((entry) => entry.content === '<｜User｜>');
  const imageToken = ASSET.added_tokens.find((entry) => entry.content === '<image>');
  assert.ok(userToken && userToken.special === false && userToken.normalized === true);
  assert.ok(imageToken && imageToken.special === true);
  assert.deepEqual(tokenizer.encode('a<｜User｜>b').ids, [67, userToken.id, 68]);
  assert.deepEqual(tokenizer.encode('x<image>y').ids, [90, imageToken.id, 91]);
  assert.deepEqual(tokenizer.encode('<｜User malformed <image').ids.includes(userToken.id), false);
});

test('encode returns copies, integer counts and bounded caches that never poison results', () => {
  const tokenizer = createRealTokenizer();
  const text = 'cache behavior: 忆痕 tokenizer 123456789 😀';
  const referenceTokenzier = createRealTokenizer({ cache: false });
  const expected = referenceTokenzier.encode(text);
  assert.ok(Number.isInteger(expected.tokenCount));
  assert.equal(expected.tokenCount, expected.ids.length);
  assert.equal(expected.tokens.length, expected.ids.length);

  const first = tokenizer.encode(text);
  assert.deepEqual(first.ids, expected.ids);
  assert.deepEqual(first.tokens, expected.tokens);
  first.ids[0] = -999;
  first.tokens[0] = 'POISONED';
  assert.equal(tokenizer.countTokens(text), expected.ids.length);
  const second = tokenizer.encode(text);
  assert.deepEqual(second.ids, expected.ids);
  assert.deepEqual(second.tokens, expected.tokens);
  let stats = tokenizer.cacheStats();
  assert.equal(stats.textMisses, 1);
  assert.equal(stats.textHits, 2); // countTokens hit + second encode hit
  assert.equal(stats.textEntries, 1);
  assert.ok(stats.pieceEntries > 0 && stats.pieceMisses > 0 && stats.pieceHits > 0);

  tokenizer.clearCache();
  stats = tokenizer.cacheStats();
  assert.equal(stats.textEntries, 0);
  assert.equal(stats.pieceEntries, 0);
  assert.deepEqual(tokenizer.encode(text).ids, expected.ids);

  const tiny = createRealTokenizer({ cache: { maxTextEntries: 2, maxTextChars: 1000, maxPieceEntries: 4, maxPieceChars: 1024 } });
  const samples = ['alpha one', 'beta two', 'gamma three', 'delta four', 'epsilon five', 'alpha one again'];
  for (const sample of samples) {
    assert.deepEqual(tiny.encode(sample).ids, referenceTokenzier.encode(sample).ids);
    const tinyStats = tiny.cacheStats();
    assert.ok(tinyStats.textEntries <= 2, 'text entry cap');
    assert.ok(tinyStats.textChars <= 1000, 'text char cap');
    assert.ok(tinyStats.pieceEntries <= 4, 'piece entry cap');
    assert.ok(tinyStats.pieceChars <= 1000, 'piece char cap');
  }

  const charCap = createRealTokenizer({ cache: { maxTextEntries: 100, maxTextChars: 8 } });
  const longForCap = '123456789012345';
  assert.deepEqual(charCap.encode(longForCap).ids, referenceTokenzier.encode(longForCap).ids);
  assert.equal(charCap.cacheStats().textEntries, 0);
  assert.equal(charCap.cacheStats().textHits, 0);

  const disabled = createRealTokenizer({ cache: false });
  assert.deepEqual(disabled.encode(samples[0]).ids, referenceTokenzier.encode(samples[0]).ids);
  assert.deepEqual(disabled.cacheStats(), {
    textEntries: 0, textChars: 0, pieceEntries: 0, pieceChars: 0,
    textHits: 0, textMisses: 1, pieceHits: 0, pieceMisses: disabled.cacheStats().pieceMisses,
  });
});

test('large mixed text parity and full-text cache hits (cached path equals uncached path)', () => {
  const vector = FIXTURE.vectors.find((entry) => entry.id === 'long_mixed_paragraphs');
  assert.ok(vector && vector.text.length > 3000);
  const cached = createRealTokenizer();
  const uncached = createRealTokenizer({ cache: false });
  const first = cached.encode(vector.text);
  assert.deepEqual(first.ids, vector.ids);
  assert.deepEqual(first.tokens, vector.tokens);
  let stats = cached.cacheStats();
  assert.equal(stats.textMisses, 1);
  assert.equal(stats.textEntries, 1);
  const second = cached.encode(vector.text);
  assert.deepEqual(second.ids, vector.ids);
  assert.deepEqual(second.tokens, vector.tokens);
  assert.notStrictEqual(first.ids, second.ids);
  stats = cached.cacheStats();
  assert.equal(stats.textHits, 1);
  assert.equal(stats.textMisses, 1);
  const uncachedResult = uncached.encode(vector.text);
  assert.deepEqual(uncachedResult.ids, vector.ids);

  // Long contiguous single pieces (no whitespace/punctuation to split them) work.
  for (const text of ['忆痕记忆自主'.repeat(160), 'abcdefghij'.repeat(160), '0123456789'.repeat(80)]) {
    const a = cached.encode(text);
    const b = uncached.encode(text);
    assert.deepEqual(a.ids, b.ids);
    assert.deepEqual(a.tokens, b.tokens);
    assert.ok(Number.isInteger(a.tokenCount) && a.tokenCount === a.ids.length);
  }
});

test('encodeDeepSeekText produces real integer IDs and availability/provenance are frozen', () => {
  const result = encodeDeepSeekText('Hello, world! 中文 😀');
  assert.equal(result.tokenizerId, TOKENIZER_ID);
  assert.equal(result.assetSha256, TOKENIZER_ASSET_SHA256);
  assert.ok(Number.isInteger(result.tokenCount) && result.tokenCount === result.ids.length);
  assert.equal(result.ids.every((id) => Number.isInteger(id) && id >= 0), true);
  assert.deepEqual(encodeDeepSeekText('Hello, world!').ids, [19923, 14, 2058, 3]);
  const custom = encodeDeepSeekText('Hello, world!', { cache: false });
  assert.deepEqual(custom.ids, [19923, 14, 2058, 3]);

  const availability = inspectTokenizerAvailability();
  assert.equal(availability.available, true);
  assert.equal(availability.tokenizerId, TOKENIZER_ID);
  assert.equal(availability.assetSha256, TOKENIZER_ASSET_SHA256);
  assert.equal(availability.assetBytes, TOKENIZER_ASSET_BYTES);
  assert.equal(availability.vocabSize, 128000);
  assert.equal(availability.merges, 127741);
  assert.equal(availability.addedTokens, 1283);
  assert.equal(availability.assetPath, TOKENIZER_BUNDLED_ASSET_PATH);
  assert.equal(TOKENIZER_ASSET_INFO.sha256, TOKENIZER_ASSET_SHA256);
  assert.equal(TOKENIZER_CACHE_DEFAULTS.maxTextEntries, 128);

  const provenance = JSON.parse(fs.readFileSync(PROVENANCE_PATH, 'utf8'));
  assert.equal(provenance.sha256, TOKENIZER_ASSET_SHA256);
  assert.equal(provenance.bytes, TOKENIZER_ASSET_BYTES);
  assert.equal(provenance.distribution.downloadUrl, 'https://cdn.deepseek.com/api-docs/deepseek_v4_tokenizer.zip');
  assert.equal(provenance.distribution.zipSha256, 'e7310d1dafe0a86d8a5629fe78a7c763760f651db9b8682718a1781dcd6fe495');
  assert.equal(provenance.license.status, 'not-stated-in-inspected-artifacts');
  assert.match(provenance.license.note, /no LICENSE/i);
  assert.match(provenance.version.ambiguity, /V4\.1 Flash/);
});

test('missing, unreadable and same-length tampered assets fail typed with no fallback count', (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-tokenizer-assets-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  const missing = path.join(tempRoot, 'missing-tokenizer.json');
  for (const invoke of [
    () => createRealTokenizer({ assetPath: missing }),
    () => encodeDeepSeekText('Hello', { assetPath: missing }),
  ]) {
    assert.throws(invoke, (error) => {
      assert.ok(error instanceof TokenizerUnavailableError);
      assert.ok(error instanceof TokenizerError);
      assert.equal(error.name, 'TokenizerUnavailableError');
      assert.equal(error.code, TOKENIZER_CODES.ASSET_MISSING);
      assert.equal(error.details.assetPath, missing);
      assert.equal(error.details.expectedSha256, TOKENIZER_ASSET_SHA256);
      assert.match(error.message, /missing/i);
      return true;
    });
  }
  const missingAvailability = inspectTokenizerAvailability({ assetPath: missing });
  assert.equal(missingAvailability.available, false);
  assert.equal(missingAvailability.error.code, TOKENIZER_CODES.ASSET_MISSING);
  assert.equal(missingAvailability.error.details.assetPath, missing);
  assert.equal(Object.hasOwn(missingAvailability, 'ids'), false);
  assert.equal(Object.hasOwn(missingAvailability, 'tokenCount'), false);

  const directoryAsset = path.join(tempRoot, 'is-a-directory');
  fs.mkdirSync(directoryAsset);
  const unreadableAvailability = inspectTokenizerAvailability({ assetPath: directoryAsset });
  assert.equal(unreadableAvailability.available, false);
  assert.equal(unreadableAvailability.error.code, TOKENIZER_CODES.ASSET_UNREADABLE);

  const tampered = path.join(tempRoot, 'tampered-tokenizer.json');
  fs.copyFileSync(TOKENIZER_BUNDLED_ASSET_PATH, tampered);
  const original = fs.readFileSync(tampered);
  const handle = fs.openSync(tampered, 'r+');
  const originalByte = original[1000];
  const changed = originalByte ^ 0xff;
  fs.writeSync(handle, Buffer.from([changed]), 0, 1, 1000);
  fs.closeSync(handle);
  const tamperedBytes = fs.readFileSync(tampered);
  assert.equal(tamperedBytes.length, original.length);
  const actualSha = sha256(tamperedBytes);
  assert.notEqual(actualSha, TOKENIZER_ASSET_SHA256);
  assert.throws(() => createRealTokenizer({ assetPath: tampered }), (error) => {
    assert.ok(error instanceof TokenizerUnavailableError);
    assert.equal(error.code, TOKENIZER_CODES.ASSET_HASH_MISMATCH);
    assert.equal(error.details.assetPath, tampered);
    assert.equal(error.details.expectedSha256, TOKENIZER_ASSET_SHA256);
    assert.equal(error.details.actualSha256, actualSha);
    assert.equal(error.details.expectedBytes, TOKENIZER_ASSET_BYTES);
    assert.equal(error.details.actualBytes, TOKENIZER_ASSET_BYTES);
    assert.match(error.message, /hash mismatch/i);
    return true;
  });
  const tamperedAvailability = inspectTokenizerAvailability({ assetPath: tampered });
  assert.equal(tamperedAvailability.available, false);
  assert.equal(tamperedAvailability.error.code, TOKENIZER_CODES.ASSET_HASH_MISMATCH);
  assert.equal(tamperedAvailability.error.details.actualSha256, actualSha);
  assert.equal(Object.hasOwn(tamperedAvailability, 'tokenCount'), false);

  // A previously verified process cache must not mask later tampering on disk.
  const freshValidCopy = path.join(tempRoot, 'valid-copy.json');
  fs.copyFileSync(TOKENIZER_BUNDLED_ASSET_PATH, freshValidCopy);
  assert.deepEqual(createRealTokenizer({ assetPath: freshValidCopy }).encode('Hello, world!').ids, [19923, 14, 2058, 3]);
  const h2 = fs.openSync(freshValidCopy, 'r+');
  fs.writeSync(h2, Buffer.from([0]), 0, 1, 2000);
  fs.closeSync(h2);
  assert.throws(() => createRealTokenizer({ assetPath: freshValidCopy }),
    (error) => error.code === TOKENIZER_CODES.ASSET_HASH_MISMATCH);

  // Restoring original frozen bytes makes the same path usable again.
  fs.copyFileSync(TOKENIZER_BUNDLED_ASSET_PATH, tampered);
  assert.deepEqual(createRealTokenizer({ assetPath: tampered }).encode('Hello, world!').ids, [19923, 14, 2058, 3]);
});

test('invalid inputs and options fail explicitly, including lone surrogates', () => {
  const tokenizer = createRealTokenizer();
  for (const bad of [undefined, null, 123, {}, ['text'], new String('Hello')]) {
    assert.throws(() => tokenizer.encode(bad), TypeError);
    assert.throws(() => tokenizer.countTokens(bad), TypeError);
  }
  for (const lone of ['a\ud800b', '\udfff', '\ud800', 'abc\udc00', '中文\ud83d']) {
    assert.throws(() => tokenizer.encode(lone), (error) => {
      assert.ok(error instanceof TokenizerInputError);
      assert.ok(error instanceof TokenizerError);
      assert.equal(error.code, TOKENIZER_CODES.INPUT_INVALID);
      assert.equal(error.name, 'TokenizerInputError');
      return true;
    });
    assert.throws(() => tokenizer.countTokens(lone),
      (error) => error.code === TOKENIZER_CODES.INPUT_INVALID);
  }
  assert.throws(() => createRealTokenizer({ assetPath: '   ' }), TypeError);
  assert.throws(() => createRealTokenizer(null), TypeError);
  assert.throws(() => createRealTokenizer({ cache: { maxTextEntries: -1 } }), TypeError);
  assert.throws(() => createRealTokenizer({ cache: { maxPieceEntries: 1.5 } }), TypeError);
  assert.throws(() => createRealTokenizer({ cache: 'no' }), TypeError);
  // Well-formed non-BMP input remains valid real encode, not a length heuristic.
  const emoji = tokenizer.encode('😀🚀👨‍👩‍👧‍👦');
  assert.equal(emoji.tokenCount, emoji.ids.length);
  assert.equal(emoji.ids.every(Number.isInteger), true);
});
