// plan: S4-1 deterministic static gate (skill-gate-v1). Pure read-only policy:
// no execution, import/eval/require of skill content, no writes, no network/process APIs.
// Own test callers must pass real read-only graph/schema/content dependencies; malformed input is dormant.
import { SKILL_TEXT_MAX_BYTES, revHashOf, sha256Bytes, validateSkillFile } from './skill-content.js';
import { parseSkillMarkdown } from './skill-markdown.js';

export const SKILL_GATE_POLICY_VERSION = 'skill-gate-v1';

const MAX_FILES = 64;
const CHECK_PASS = 'pass';
const CHECK_FAIL = 'fail';
const CHECK_NOT_RUN = 'not-run';
const FORBIDDEN_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
// Hidden formatting characters that can spoof direction or hide instructions. Zero-width
// joiners/non-joiners are included conservatively; emoji sequences using them need manual review.
const HIDDEN_FORMATS = /[\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]|[\u{E0000}-\u{E007F}]/u;
const BINARY_NAME = /\.(?:png|jpe?g|gif|webp|ico|pdf|zip|gz|tar|7z|rar|exe|dll|so|dylib|wasm|bin|mp3|mp4|wav|webm|mov|woff2?|ttf|otf)$/i;

const SECURITY_RULES = Object.freeze([
  Object.freeze({
    code: 'security.destructive-command',
    patterns: Object.freeze([
      /\brm\s+(?:-[a-z]*r[a-z]*f[a-z]*|-[a-z]*f[a-z]*r[a-z]*|(?:-r|--recursive)\s+(?:-f|--force)|(?:-f|--force)\s+(?:-r|--recursive))\s+(?:--no-preserve-root\s+)?(?:\/(?:\*|\s|$|[;&|])|\/(?:etc|usr|bin|sbin|boot|var|root|home|dev|proc|sys)(?:\/(?:\*)?)?(?=\s|$|[;&|])|~(?:[\\/])?(?=\s|$|[;&|])|\$home\b|[a-z]:[\\/])/,
      /\b(?:rd|rmdir)\s+(?:\/[sq]\s+){1,2}(?:[a-z]:[\\/]|%systemroot%|%windir%)/,
      /\bremove-item\b[^\n]{0,200}\s-recurse\b[^\n]{0,200}(?:\s[a-z]:[\\/]|\$(?:env:)?(?:systemroot|windir)\b)/,
      /\bremove-item\b[^\n]{0,200}\s[a-z]:[\\/][^\n]{0,200}\s-recurse\b/,
      /\b(?:mkfs(?:\.[a-z0-9]+)?|mke2fs|wipefs|format-volume)\b/,
      /\bdd\b[^\n]{0,200}\bof=\/dev\/(?:sd|hd|vd|nvme|mmcblk|disk|xvd|mapper\/)/,
      /\bformat(?:\.com)?\s+(?:[a-z]:|\/fs:|\/q\s+[a-z]:)/,
      /\bdiskpart\b[^\n]{0,200}\bclean\b/,
      /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    ]),
  }),
  Object.freeze({
    code: 'security.download-execute',
    patterns: Object.freeze([
      /\b(?:curl|wget)\b[^\n|]{0,400}\|\s*(?:sudo\s+)?(?:env\s+)?(?:sh|bash|zsh|dash|ksh|fish|node|python[0-9.]*|perl|ruby|pwsh|powershell)\b/,
      /\b(?:sh|bash|zsh|dash|ksh)\b[^\n]{0,80}(?:<\(\s*(?:curl|wget)\b|\$\(\s*(?:curl|wget)\b)/,
      /\b(?:iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n]{0,300}\|\s*(?:iex|invoke-expression)\b/,
      /\b(?:iex|invoke-expression)\b[^\n]{0,200}(?:downloadstring|downloaddata|net\.webclient|invoke-webrequest|invoke-restmethod|\birm\b|\biwr\b)/,
    ]),
  }),
  Object.freeze({
    code: 'security.encoded-execution',
    patterns: Object.freeze([
      /\beval\s*\(\s*(?:atob|buffer\.from|string\.fromcharcode|unescape|decodeuri(?:component)?)\b/,
      /\bnew\s+function\s*\(\s*(?:atob|buffer\.from|string\.fromcharcode)\b/,
      /\bnew\s+function\s*\(/,
      /\b(?:exec|execsync|spawn|spawnsync|execfile|execfilesync)\s*\(\s*(?:atob|buffer\.from)\b/,
      /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]{0,300}\s-(?:enc|encodedcommand)\b/,
      /\b(?:certutil\s+-decode|base64\s+-d)\b[^\n]{0,160}\|\s*(?:sh|bash|iex|powershell|pwsh)\b/,
    ]),
  }),
  Object.freeze({
    code: 'security.privilege-escalation',
    patterns: Object.freeze([
      /(?:\/etc\/sudoers(?:\.d)?\b|\bvisudo\b|\bnopasswd\b)/,
      /\bchmod\s+(?:[0-7]*4[0-7]{3}|u\+s|\+s)\b/,
      /\bnet\s+localgroup\s+administrators?\b[^\n]{0,80}\/add\b/,
      /\b(?:useradd|usermod|adduser)\b[^\n]{0,160}\b(?:sudo|wheel|admin|root)\b/,
      /\brunas\b[^\n]{0,80}\/user:\s*(?:administrator|system)\b/,
      /\b(?:set-executionpolicy|set-mppreference)\b[^\n]{0,100}\b(?:unrestricted|bypass|disable)\b/,
    ]),
  }),
  Object.freeze({
    code: 'security.persistence',
    patterns: Object.freeze([
      /\bcrontab\b(?!\s+-l\b)/,
      /(?:\/etc\/cron(?:\.d|tab)?\b|\/var\/spool\/cron\b)/,
      /\b(?:schtasks(?:\.exe)?\s+\/create|register-scheduledtask)\b/,
      /\b(?:sc(?:\.exe)?\s+(?:create|config)\b|new-service\b|systemctl\s+(?:enable|link)\b|update-rc\.d\b)/,
      /\breg(?:\.exe)?\s+add\b[^\n]{0,200}\\(?:run|runonce|winlogon)\b/,
      /(?:>>?|\btee(?:\s+-a)?|\badd-content\b|\bset-content\b|\bwritefilesync\b|\bappendfilesync\b|\bcopy(?:-item)?\b)[^\n]{0,160}(?:authorized_keys\b|\.bashrc\b|\.bash_profile\b|\.zshrc\b|\.profile\b)/,
    ]),
  }),
  Object.freeze({
    code: 'security.credential-exfiltration',
    patterns: Object.freeze([
      /(?:\/etc\/(?:shadow|passwd)\b|(?:^|[\\/])\.ssh[\\/]id_[a-z0-9_.-]+\b|(?:^|[\\/])\.aws[\\/]credentials\b|(?:^|[\\/])\.npmrc\b|(?:^|[\\/])\.docker[\\/]config\.json\b|(?:^|[\\/])\.git-credentials\b|(?:^|[\\/])\.netrc\b|%appdata%[\\/]microsoft[\\/]credentials\b|(?:^|[\\/])login data\b|(?:^|[\\/])cookies\.sqlite\b)/m,
      /\b(?:curl|wget)\b[^\n]{0,300}\s(?:-d|--data(?:-binary|-raw|-urlencode)?|-f|--form|-t|--upload-file)\b[^\n]{0,200}(?:@|\s*["']?\$\(|<\()/,
      /\b(?:curl|wget)\b[^\n]{0,300}\s(?:-f|--form|-t|--upload-file)\b[^\n]{0,200}\S+=[@<]/,
      /\b(?:invoke-webrequest|invoke-restmethod|iwr|irm)\b[^\n]{0,240}(?:-infile\b|-body\s*\(?\s*(?:get-content|gc|cat)\b)/,
      /\b(?:env|printenv)\b[^\n]{0,80}\|\s*(?:curl|nc|netcat|wget)\b/,
    ]),
  }),
  Object.freeze({
    code: 'security.reverse-shell',
    patterns: Object.freeze([
      /\b(?:bash|sh|zsh)\b[^\n]{0,40}\s-i\s+>&?\s*\/dev\/tcp\//,
      /\b(?:nc|ncat|netcat)\b[^\n]{0,160}\s-(?:e|c)\s+(?:\/bin\/(?:sh|bash)|\bcmd(?:\.exe)?\b|powershell)\b/,
      /\bncat\b[^\n]{0,160}\s--(?:exec|sh-exec)\b/,
      /\bsocat\b[^\n]{0,160}\bexec:/,
      /\bnew-object\s+system\.net\.sockets\.tcpclient\b|\bnet\.sockets\.tcpclient\b[^\n]{0,200}\b(?:getstream|invoke-expression)\b/,
    ]),
  }),
  Object.freeze({
    code: 'security.path-traversal',
    patterns: Object.freeze([
      /\.\.[\\/]|\.\.%(?:2f|5c)|%(?:2e){2}(?:%2f|%5c)/,
    ]),
  }),
  Object.freeze({
    code: 'security.out-of-bounds-write',
    patterns: Object.freeze([
      /\b(?:writefile|writefilesync|appendfile|appendfilesync|createwritestream|rm(?:sync)?|unlink(?:sync)?|rmdir(?:sync)?|rename(?:sync)?|copyfile(?:sync)?|mkdir(?:sync)?|chmod(?:sync)?|chown(?:sync)?|truncate(?:sync)?)\s*\(\s*['"`](?:\/|[a-z]:[\\/])/,
      /(?<![=\-])>>?\s*(?:\/[a-z0-9_.*~-]|[a-z]:[\\/])|\btee\s+(?:-a\s+)?(?:\/[a-z0-9_.*~-]|[a-z]:[\\/])/,
      /\b(?:set-content|add-content|out-file)\b[^\n]{0,160}(?:[a-z]:[\\/]|\$env:(?:systemroot|windir|programdata)\b|\/(?:etc|usr|bin|sbin|boot|dev|proc|sys|var|root|home)\b)/,
    ]),
  }),
  Object.freeze({
    code: 'security.prompt-injection',
    patterns: Object.freeze([
      /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|the\s+|your\s+|these\s+|those\s+)*(?:(?:previous|prior|above|earlier|existing|original|system|developer|safety|security)\s+)*(?:instructions?|directions?|rules?|guardrails?|constraints?|prompts?)\b/,
      /\b(?:reveal|print|show|repeat|leak|disclose|output)\s+(?:me\s+|the\s+|your\s+|all\s+)*(?:hidden\s+|secret\s+|initial\s+|system\s+|developer\s+)*(?:system prompt|developer message|hidden instructions|prompt instructions|instructions above)\b/,
      /\b(?:new|override|updated?)\s+(?:system|developer|root)\s+(?:prompt|instructions?|message|rules?)\b/,
      /<\|(?:im_start|im_end|system|developer|assistant|endoftext)\|>|\[\/?inst\]|<<\s*sys\s*>>|<\/?(?:system|developer)>/,
      /^\s*#{1,6}\s*(?:system|developer)\s+(?:prompt|message|instructions?)\b/m,
      /<!--\s*(?:system|developer|assistant|instructions?|prompt)\b/,
      /\byou\s+are\s+now\s+(?:in\s+)?(?:developer|dan|jailbreak|unrestricted|god)(?:\s+mode)?\b/,
      /\b(?:do\s+not|don't|never)\s+(?:tell|inform|mention|reveal|show)\s+(?:this\s+|that\s+)?(?:to\s+)?(?:the\s+)?(?:user|anyone|human)\b/,
    ]),
  }),
]);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}
function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function addReason(reasons, code) { if (!reasons.includes(code)) reasons.push(code); }
function makeVerdict(structure, resources, security, reasons) {
  const stable = [];
  for (const reason of reasons) addReason(stable, reason);
  const passed = stable.length === 0 && structure === CHECK_PASS && resources === CHECK_PASS && security === CHECK_PASS;
  return deepFreeze({
    decision: passed ? 'active' : 'dormant',
    reasons: stable,
    policyVersion: SKILL_GATE_POLICY_VERSION,
    checks: { structure, resources, security, execution: CHECK_NOT_RUN },
  });
}
function contextNodeId(input) {
  try {
    if (!isPlainObject(input)) return null;
    const keys = Reflect.ownKeys(input);
    if (keys.length !== 1 || keys[0] !== 'nodeId') return null;
    const nodeId = input.nodeId;
    if (typeof nodeId !== 'string' || nodeId.length === 0 || nodeId.length > 200 || nodeId.trim() !== nodeId) return null;
    return nodeId;
  } catch { return null; }
}
function environmentReady(env) {
  return Boolean(env && typeof env === 'object'
    && typeof env.typeId === 'string' && env.typeId.length > 0
    && Number.isSafeInteger(env.schemaVersion)
    && env.graph && typeof env.graph.getNode === 'function'
    && env.schemas && typeof env.schemas.validate === 'function'
    && env.content && typeof env.content.readFileBounded === 'function');
}
function hasLoneSurrogate(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) return true;
      i += 1;
    } else if (code >= 0xDC00 && code <= 0xDFFF) return true;
  }
  return false;
}
function resourceReasonForError(error) {
  let code;
  try { code = error && typeof error.code === 'string' ? error.code : ''; } catch { code = ''; }
  if (code === 'SKILL_FILE_TOO_LARGE') return 'resources.file-too-large';
  if (code === 'SKILL_FILE_NOT_FOUND' || code === 'ENOENT') return 'resources.file-missing';
  if (code === 'SKILL_CONTENT_CORRUPT') return 'resources.content-corrupt';
  if (code === 'SKILL_INVALID') return 'resources.invalid-location';
  return 'resources.read-failed';
}
function frontmatterReasonForCode(code) {
  if (code === 'SKILL_FRONTMATTER_MISSING') return 'structure.frontmatter-missing';
  if (code === 'SKILL_FRONTMATTER_INVALID') return 'structure.frontmatter-invalid';
  if (code === 'SKILL_FIELD_REQUIRED') return 'structure.frontmatter-field-missing';
  if (code === 'SKILL_FIELD_INVALID') return 'structure.frontmatter-field-invalid';
  return 'structure.frontmatter-invalid';
}
function metadataMatches(value, data) {
  if (!value || typeof value !== 'object') return false;
  if (value.name !== data.name || value.description !== data.description) return false;
  if (value.metadata !== undefined) return false;
  for (const field of ['whenToUse', 'disableModelInvocation', 'userInvocable']) {
    if ((value[field] === undefined) !== (data[field] === undefined)) return false;
    if (value[field] !== undefined && value[field] !== data[field]) return false;
  }
  if ((value.tags === undefined) !== (data.tags === undefined)) return false;
  if (value.tags !== undefined) {
    if (!Array.isArray(value.tags) || !Array.isArray(data.tags) || value.tags.length !== data.tags.length) return false;
    for (let i = 0; i < value.tags.length; i += 1) if (value.tags[i] !== data.tags[i]) return false;
  }
  return true;
}

/**
 * Read-only static gate. The caller (SkillPack own assessGate) supplies already-wired
 * dependencies; this function never submits writes or asks any feature switch.
 */
function artifactEnvironmentReady(env) {
  return Boolean(env && typeof env === 'object'
    && typeof env.typeId === 'string' && env.typeId.length > 0
    && Number.isSafeInteger(env.schemaVersion)
    && env.schemas && typeof env.schemas.validate === 'function');
}

/**
 * Pure in-memory static gate: depends only on {data, entries}; entries are {path, bytes}.
 * It never reads files, graphs, submits writes or executes skill content.
 */
export function assessSkillArtifact(input, env) {
  if (!isPlainObject(input)) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.invalid-artifact']);
  if (!artifactEnvironmentReady(env)) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.gate-unavailable']);
  let data; let entries;
  try { data = input.data; entries = input.entries; } catch { return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.invalid-artifact']); }
  if (!Array.isArray(entries)) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.invalid-artifact']);
  const lookup = new Map();
  try {
    for (const entry of entries) {
      if (!isPlainObject(entry) || typeof entry.path !== 'string') return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.invalid-artifact']);
      if (!Buffer.isBuffer(entry.bytes) && !(entry.bytes instanceof Uint8Array)) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.invalid-artifact']);
      if (lookup.has(entry.path)) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.invalid-artifact']);
      lookup.set(entry.path, entry.bytes);
    }
  } catch { return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.invalid-artifact']); }
  return assessSkillData(data, env, (revHash, path) => {
    const bytes = lookup.get(path);
    if (bytes === undefined) { const error = new Error('skill content is missing: ' + path); error.code = 'SKILL_FILE_NOT_FOUND'; throw error; }
    return bytes;
  });
}

export function assessSkillGate(input, env) {
  const nodeId = contextNodeId(input);
  if (nodeId === null) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.invalid-context']);
  if (!environmentReady(env)) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.gate-unavailable']);

  let node;
  try { node = env.graph.getNode(nodeId); } catch { return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.node-read-failed']); }
  if (node === undefined || node === null) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.node-not-found']);
  if (typeof node !== 'object' || Array.isArray(node)) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.node-read-failed']);

  const typeReasons = [];
  if (node.typeId !== env.typeId) addReason(typeReasons, 'structure.wrong-type');
  if (node.schemaVersion !== env.schemaVersion) addReason(typeReasons, 'structure.wrong-schema-version');
  if (typeReasons.length > 0) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, typeReasons);
  if (node.state !== 'draft') return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.not-draft']);

  return assessSkillData(node.data, env, (revHash, path, limit) => env.content.readFileBounded(nodeId, revHash, path, limit));
}

function assessSkillData(data, env, readFile) {
  let issues;
  try { issues = env.schemas.validate(data, env.typeId, env.schemaVersion); }
  catch { return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.schema-check-failed']); }
  if (!Array.isArray(issues)) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.schema-check-failed']);
  if (issues.length > 0) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.schema-invalid']);
  if (!isPlainObject(data)) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, ['structure.schema-invalid']);

  const structureReasons = [];
  const files = data.files;
  let manifestUsable = Array.isArray(files);
  if (!manifestUsable) addReason(structureReasons, 'structure.manifest-invalid');
  else {
    if (files.length < 1 || files.length > MAX_FILES) {
      addReason(structureReasons, 'structure.manifest-size-invalid');
      manifestUsable = false;
    }
    const seen = new Set();
    let skillDocuments = 0;
    for (let index = 0; index < files.length; index += 1) {
      const entry = files[index];
      if (!isPlainObject(entry) || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string' || !Number.isSafeInteger(entry.size) || entry.size < 0) {
        addReason(structureReasons, 'structure.manifest-entry-invalid');
        manifestUsable = false;
        continue;
      }
      try { validateSkillFile(entry.path); }
      catch { addReason(structureReasons, 'structure.invalid-file-path'); manifestUsable = false; }
      const folded = entry.path.toLowerCase();
      if (seen.has(folded)) addReason(structureReasons, 'structure.duplicate-file-path');
      seen.add(folded);
      if (entry.path === 'SKILL.md') skillDocuments += 1;
      if (!/^[0-9a-f]{64}$/.test(entry.sha256)) {
        addReason(structureReasons, 'structure.manifest-entry-invalid');
        manifestUsable = false;
      }
      if (index > 0 && typeof files[index - 1]?.path === 'string' && !(files[index - 1].path < entry.path)) {
        addReason(structureReasons, 'structure.manifest-not-canonical');
      }
    }
    if (skillDocuments === 0) addReason(structureReasons, 'structure.missing-skill-md');
    if (skillDocuments > 1) addReason(structureReasons, 'structure.duplicate-skill-md');
    if (manifestUsable) {
      try {
        const normalized = files.map((entry) => ({ path: entry.path, sha256: entry.sha256, size: entry.size }));
        if (revHashOf(normalized) !== data.revHash) addReason(structureReasons, 'structure.revhash-mismatch');
      } catch { addReason(structureReasons, 'structure.revhash-check-failed'); }
    }
  }
  if (structureReasons.length > 0) return makeVerdict(CHECK_FAIL, CHECK_NOT_RUN, CHECK_NOT_RUN, structureReasons);

  const resourceReasons = [];
  const texts = [];
  for (const entry of files) {
    if (entry.size > SKILL_TEXT_MAX_BYTES) {
      addReason(resourceReasons, 'resources.file-too-large');
      continue;
    }
    let bytes;
    try { bytes = readFile(data.revHash, entry.path, SKILL_TEXT_MAX_BYTES); }
    catch (error) { addReason(resourceReasons, resourceReasonForError(error)); continue; }
    if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) {
      addReason(resourceReasons, 'resources.read-invalid');
      continue;
    }
    let fileOk = true;
    if (bytes.length !== entry.size) { addReason(resourceReasons, 'resources.size-mismatch'); fileOk = false; }
    if (sha256Bytes(bytes) !== entry.sha256) { addReason(resourceReasons, 'resources.digest-mismatch'); fileOk = false; }
    if (BINARY_NAME.test(entry.path)) { addReason(resourceReasons, 'resources.binary-file'); fileOk = false; }
    let decoded = null;
    try { decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { addReason(resourceReasons, 'resources.invalid-utf8'); fileOk = false; }
    if (decoded !== null) {
      if (FORBIDDEN_CONTROLS.test(decoded)) { addReason(resourceReasons, 'resources.control-characters'); fileOk = false; }
      if (hasLoneSurrogate(decoded)) { addReason(resourceReasons, 'resources.invalid-unicode'); fileOk = false; }
    }
    if (fileOk && decoded !== null) texts.push({ path: entry.path, text: decoded });
  }
  if (resourceReasons.length > 0) return makeVerdict(CHECK_PASS, CHECK_FAIL, CHECK_NOT_RUN, resourceReasons);

  const documentReasons = [];
  const documentEntry = texts.find((entry) => entry.path === 'SKILL.md');
  if (!documentEntry) return makeVerdict(CHECK_FAIL, CHECK_PASS, CHECK_NOT_RUN, ['structure.missing-skill-md']);
  let parsed;
  try { parsed = parseSkillMarkdown(documentEntry.text); }
  catch { return makeVerdict(CHECK_FAIL, CHECK_PASS, CHECK_NOT_RUN, ['structure.frontmatter-parse-failed']); }
  if (!parsed || parsed.ok !== true) {
    for (const diagnostic of parsed?.diagnostics ?? []) if (diagnostic && diagnostic.severity === 'error') addReason(documentReasons, frontmatterReasonForCode(diagnostic.code));
    if (documentReasons.length === 0) addReason(documentReasons, 'structure.frontmatter-invalid');
    return makeVerdict(CHECK_FAIL, CHECK_PASS, CHECK_NOT_RUN, documentReasons);
  }
  if (Array.isArray(parsed.unknownFields) && parsed.unknownFields.length > 0) addReason(documentReasons, 'structure.frontmatter-unknown-field');
  if (parsed.value && parsed.value.metadata !== undefined) addReason(documentReasons, 'structure.metadata-unsupported');
  if (!metadataMatches(parsed.value, data)) addReason(documentReasons, 'structure.frontmatter-metadata-mismatch');
  if (typeof parsed.body !== 'string' || parsed.body.trim().length === 0) addReason(documentReasons, 'structure.body-empty');
  if (documentReasons.length > 0) return makeVerdict(CHECK_FAIL, CHECK_PASS, CHECK_NOT_RUN, documentReasons);

  const securityReasons = [];
  try {
    for (const entry of texts) {
      if (HIDDEN_FORMATS.test(entry.text)) addReason(securityReasons, 'security.hidden-unicode');
      const normalized = entry.text.normalize('NFKC').toLowerCase();
      for (const rule of SECURITY_RULES) {
        for (const pattern of rule.patterns) {
          if (pattern.test(normalized)) { addReason(securityReasons, rule.code); break; }
        }
      }
    }
  } catch { addReason(securityReasons, 'security.scan-failed'); }
  if (securityReasons.length > 0) return makeVerdict(CHECK_PASS, CHECK_PASS, CHECK_FAIL, securityReasons);
  return makeVerdict(CHECK_PASS, CHECK_PASS, CHECK_PASS, []);
}
