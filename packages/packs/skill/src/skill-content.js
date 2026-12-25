// plan: immutable content files for self-managed skills at content/skills/<skillId>/<revHash>/...
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SkillPackError } from './errors.js';

const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const REV_HASH = /^[0-9a-f]{64}$/;
export const SKILL_TEXT_MAX_BYTES = 256 * 1024;
export function skillFileRole(filePath) {
  if (filePath === 'SKILL.md') return 'document';
  if (typeof filePath === 'string' && filePath.startsWith('scripts/')) return 'script';
  if (typeof filePath === 'string' && filePath.startsWith('references/')) return 'reference';
  return 'other';
}

export function sha256Bytes(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

export function validateSkillFile(pathText) {
  if (typeof pathText !== 'string' || pathText.length === 0 || pathText.length > 200) throw new SkillPackError('SKILL_INVALID', 'file path must be 1..200 characters');
  if (pathText.includes('\\') || pathText.includes('\0') || pathText.startsWith('/') || /^[A-Za-z]:/.test(pathText)) throw new SkillPackError('SKILL_INVALID', 'file path must be a safe relative POSIX path');
  const parts = pathText.split('/');
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..' || !SEGMENT.test(part))) throw new SkillPackError('SKILL_INVALID', 'file path contains an unsafe segment');
  return pathText;
}

export function buildManifest(entries) {
  const seen = new Set();
  const manifest = entries.map((entry) => {
    const filePath = validateSkillFile(entry.path);
    const fold = filePath.toLowerCase();
    if (seen.has(fold)) throw new SkillPackError('SKILL_INVALID', 'duplicate file path (case-insensitive): ' + filePath);
    seen.add(fold);
    const bytes = Buffer.isBuffer(entry.bytes) ? entry.bytes : Buffer.from(entry.bytes);
    return Object.freeze({ path: filePath, sha256: sha256Bytes(bytes), size: bytes.length });
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return Object.freeze(manifest);
}

export function revHashOf(manifest) { return sha256Bytes(Buffer.from(JSON.stringify(manifest), 'utf8')); }

function validateDirSegment(value, label) {
  if (typeof value !== 'string' || !SEGMENT.test(value)) throw new SkillPackError('SKILL_INVALID', label + ' is not a safe path segment');
  return value;
}

export class SkillContentStore {
  #root;

  constructor({ dataRoot }) {
    if (typeof dataRoot !== 'string' || dataRoot.trim().length === 0) throw new SkillPackError('SKILL_INVALID', 'SkillContentStore needs dataRoot');
    this.#root = path.join(path.resolve(dataRoot), 'content', 'skills');
  }

  get root() { return this.#root; }

  versionDir(skillId, revHash) {
    validateDirSegment(skillId, 'skillId');
    if (typeof revHash !== 'string' || !REV_HASH.test(revHash)) throw new SkillPackError('SKILL_INVALID', 'revHash must be 64 lowercase hex characters');
    return path.join(this.#root, skillId, revHash);
  }

  #verifiedExisting(dir, files) {
    for (const entry of files) {
      const target = path.join(dir, ...entry.path.split('/'));
      let bytes;
      try { bytes = fs.readFileSync(target); } catch (error) { throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill content is missing: ' + entry.path); }
      if (sha256Bytes(bytes) !== entry.sha256 || bytes.length !== entry.size) throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'existing skill content does not match: ' + entry.path);
    }
  }

  writeVersion({ skillId, revHash, files }) {
    const dir = this.versionDir(skillId, revHash);
    if (!Array.isArray(files) || files.length === 0) throw new SkillPackError('SKILL_INVALID', 'content files must be a non-empty array');
    const entries = files.map((file) => {
      const bytes = Buffer.isBuffer(file.bytes) ? file.bytes : Buffer.from(file.bytes);
      return { path: validateSkillFile(file.path), bytes, sha256: sha256Bytes(bytes), size: bytes.length };
    });
    if (new Set(entries.map((e) => e.path.toLowerCase())).size !== entries.length) throw new SkillPackError('SKILL_INVALID', 'duplicate content file path (case-insensitive)');
    if (fs.existsSync(dir)) {
      this.#verifiedExisting(dir, entries);
      return { directory: dir, created: false };
    }
    const parent = path.dirname(dir);
    fs.mkdirSync(parent, { recursive: true });
    const temp = path.join(parent, '.tmp-' + randomBytes(6).toString('hex'));
    try {
      fs.mkdirSync(temp, { recursive: true });
      for (const entry of entries) {
        const target = path.join(temp, ...entry.path.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const fd = fs.openSync(target, 'wx', 0o600);
        try { fs.writeFileSync(fd, entry.bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      try {
        fs.renameSync(temp, dir);
        return { directory: dir, created: true };
      } catch (renameError) {
        if (fs.existsSync(dir)) {
          this.#verifiedExisting(dir, entries);
          return { directory: dir, created: false };
        }
        throw renameError;
      }
    } catch (error) {
      try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 2, retryDelay: 20 }); } catch {}
      this.#pruneParent(parent);
      throw error;
    }
  }

  #pruneParent(parent) {
    try { fs.rmdirSync(parent); } catch {}
  }

  removeVersion(skillId, revHash) {
    const dir = this.versionDir(skillId, revHash);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 20 });
    this.#pruneParent(path.dirname(dir));
    return dir;
  }

  readFile(skillId, revHash, relativePath) {
    validateSkillFile(relativePath);
    const target = path.join(this.versionDir(skillId, revHash), ...relativePath.split('/'));
    try { return fs.readFileSync(target); } catch (error) {
      if (error && error.code === 'ENOENT') throw new SkillPackError('SKILL_FILE_NOT_FOUND', 'skill file not found: ' + relativePath);
      throw error;
    }
  }

  /** Bounded read for the read-only text viewer: no arbitrary paths, no symlinks, never returns a truncated body. */
  readFileBounded(skillId, revHash, relativePath, maxBytes = SKILL_TEXT_MAX_BYTES) {
    validateSkillFile(relativePath);
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > SKILL_TEXT_MAX_BYTES) throw new SkillPackError('SKILL_INVALID', 'maxBytes must be an integer 1..' + SKILL_TEXT_MAX_BYTES);
    const dir = this.versionDir(skillId, revHash);
    const target = path.join(dir, ...relativePath.split('/'));
    let linkStat;
    try { linkStat = fs.lstatSync(target); } catch (error) {
      if (error && error.code === 'ENOENT') throw new SkillPackError('SKILL_FILE_NOT_FOUND', 'skill file not found: ' + relativePath);
      throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill content is unreadable: ' + relativePath);
    }
    if (linkStat.isSymbolicLink() || !linkStat.isFile()) throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill content is not a regular file: ' + relativePath);
    let realRoot; let realDir; let realTarget;
    try { realRoot = fs.realpathSync(this.#root); realDir = fs.realpathSync(dir); realTarget = fs.realpathSync(target); } catch { throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill content is unavailable: ' + relativePath); }
    // The version directory itself must resolve to this exact skillId/revHash under the content root;
    // a junction cannot retarget it to another skill or another revision in the same root.
    if (path.resolve(realDir) !== path.resolve(realRoot, skillId, revHash)) throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill version directory resolves outside its content location: ' + relativePath);
    if (!realTarget.startsWith(realDir + path.sep)) throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill content escapes the version directory: ' + relativePath);
    let fd;
    try { fd = fs.openSync(target, 'r'); } catch (error) {
      if (error && error.code === 'ENOENT') throw new SkillPackError('SKILL_FILE_NOT_FOUND', 'skill file not found: ' + relativePath);
      throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill content is unreadable: ' + relativePath);
    }
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill content is not a regular file: ' + relativePath);
      if (stat.size > maxBytes) throw new SkillPackError('SKILL_FILE_TOO_LARGE', 'skill file exceeds the text preview limit: ' + relativePath);
      const buffer = Buffer.alloc(Math.min(stat.size, maxBytes) + 1);
      let total = 0;
      while (total < buffer.length) { const read = fs.readSync(fd, buffer, total, buffer.length - total, null); if (read <= 0) break; total += read; }
      if (total > maxBytes) throw new SkillPackError('SKILL_FILE_TOO_LARGE', 'skill file exceeds the text preview limit: ' + relativePath);
      if (total > stat.size) throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill content changed while it was read: ' + relativePath);
      let after; try { after = fs.fstatSync(fd); } catch { throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill content is unreadable: ' + relativePath); }
      if (after.size !== stat.size) throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill content changed while it was read: ' + relativePath);
      return Buffer.from(buffer.subarray(0, total));
    } finally { try { fs.closeSync(fd); } catch {} }
  }
}
