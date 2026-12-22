// plan: immutable SHA-256 content-addressed blob store under <dataRoot>/raw/blobs/sha256.
// Writes are temp-file + rename; reads re-hash bytes. No update/delete API exists.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateBlobRef } from 'engram-contracts';

const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

export class ContentFsError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'ContentFsError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function toBuffer(input) {
  if (typeof input === 'string') return Buffer.from(input, 'utf8');
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  throw new ContentFsError('BLOB_INVALID_INPUT', 'blob input must be a string, Buffer, Uint8Array or ArrayBuffer');
}

function publicRef(digest, size) {
  return Object.freeze({ algorithm: 'sha256', digest, size });
}

function isMissing(error) {
  return error && typeof error === 'object' && error.code === 'ENOENT';
}

export class ContentFs {
  #dataRoot;
  #blobRoot;

  constructor(options) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new ContentFsError('CONTENT_INVALID_OPTIONS', 'ContentFs options must be an object');
    }
    const { dataRoot } = options;
    if (typeof dataRoot !== 'string' || dataRoot.trim().length === 0) {
      throw new ContentFsError('CONTENT_INVALID_OPTIONS', 'dataRoot must be a non-empty string');
    }
    this.#dataRoot = path.resolve(dataRoot);
    this.#blobRoot = path.join(this.#dataRoot, 'raw', 'blobs', 'sha256');
  }

  get dataRoot() { return this.#dataRoot; }
  get blobRoot() { return this.#blobRoot; }

  blobPath(digest) {
    if (typeof digest !== 'string' || !DIGEST_PATTERN.test(digest)) {
      throw new ContentFsError('BLOB_DIGEST_INVALID', 'digest must be 64 lowercase hexadecimal characters');
    }
    return path.join(this.#blobRoot, digest.slice(0, 2), digest.slice(2, 4), digest);
  }

  #inputRef(input) {
    if (typeof input === 'string') {
      if (!DIGEST_PATTERN.test(input)) {
        throw new ContentFsError('BLOB_REF_INVALID', 'blob digest must be 64 lowercase hexadecimal characters');
      }
      return { digest: input, size: undefined };
    }
    const issues = validateBlobRef(input);
    if (issues.length > 0) {
      throw new ContentFsError('BLOB_REF_INVALID', `invalid blob reference: ${issues.join('; ')}`, { issues });
    }
    return { digest: input.digest, size: input.size };
  }

  #verifyTarget(target, expected) {
    const bytes = fs.readFileSync(target);
    if (sha256(bytes) !== expected.digest || bytes.length !== expected.size) {
      throw new ContentFsError('BLOB_CORRUPT', `stored blob does not match its digest: ${expected.digest}`);
    }
  }

  putBlob(input) {
    const bytes = toBuffer(input);
    const digest = sha256(bytes);
    const ref = publicRef(digest, bytes.length);
    const target = this.blobPath(digest);
    if (fs.existsSync(target)) {
      this.#verifyTarget(target, ref);
      return ref;
    }

    const directory = path.dirname(target);
    fs.mkdirSync(directory, { recursive: true });
    const temp = path.join(directory, `.tmp-${digest}-${process.pid}-${randomBytes(6).toString('hex')}`);
    let wroteTemp = false;
    try {
      const fd = fs.openSync(temp, 'wx', 0o600);
      wroteTemp = true;
      try {
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, target);
      wroteTemp = false;
      return ref;
    } catch (error) {
      if (fs.existsSync(target)) {
        this.#verifyTarget(target, ref);
        return ref;
      }
      throw error;
    } finally {
      if (wroteTemp) {
        try { fs.rmSync(temp, { force: true }); } catch { /* best effort temp cleanup */ }
      }
    }
  }

  readBlob(input) {
    const expected = this.#inputRef(input);
    const target = this.blobPath(expected.digest);
    let bytes;
    try {
      bytes = fs.readFileSync(target);
    } catch (error) {
      if (isMissing(error)) {
        throw new ContentFsError('BLOB_NOT_FOUND', `blob not found: ${expected.digest}`);
      }
      throw error;
    }
    if (sha256(bytes) !== expected.digest || (expected.size !== undefined && bytes.length !== expected.size)) {
      throw new ContentFsError('BLOB_CORRUPT', `stored blob does not match its digest: ${expected.digest}`);
    }
    return bytes;
  }

  statBlob(input) {
    const expected = this.#inputRef(input);
    const target = this.blobPath(expected.digest);
    let stat;
    try {
      stat = fs.statSync(target);
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
    if (expected.size !== undefined && stat.size !== expected.size) {
      throw new ContentFsError('BLOB_CORRUPT', `stored blob size does not match its reference: ${expected.digest}`);
    }
    // Verification is deliberately delegated to readBlob; statBlob is metadata only.
    return publicRef(expected.digest, stat.size);
  }
}
