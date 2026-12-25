// plan: K8c-17 shared strict Markdown frontmatter parser for external skills and SKILL.md import.
// Supported subset only: literal key: value lines (quoted JSON strings, single-quoted strings, booleans, JSON tags).
export const SKILL_NAME_MAX = 80;
export const SKILL_DESCRIPTION_MAX = 500;
export const SKILL_WHEN_MAX = 1000;
export const SKILL_TAGS_MAX = 16;
export const SKILL_TAG_MAX = 40;

const KNOWN = new Set(['name', 'description', 'whenToUse', 'tags', 'metadata', 'disable-model-invocation', 'user-invocable']);

function diagnostic(severity, code, message, extra = {}) { return { severity, code, message, ...extra }; }
function parseScalar(raw) {
  const value = raw.trim();
  if (value.startsWith('"') || value.startsWith("'")) {
    if (value.startsWith('"')) return JSON.parse(value);
    if (!value.endsWith("'")) throw new Error('bad quoted value');
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}
function parseBool(raw, key) {
  const value = raw.trim().toLowerCase();
  if (value === 'true') return true; if (value === 'false') return false;
  throw new Error(key + ' must be true or false');
}
/** Fields are stored as single-line text: reject C0/C1 controls and lone UTF-16 surrogates after JSON decoding. */
function hasUnsafeFieldText(value) {
  if (typeof value !== 'string') return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7F && code <= 0x9F)) return true;
    if (code >= 0xD800 && code <= 0xDBFF) { const next = value.charCodeAt(i + 1); if (!(next >= 0xDC00 && next <= 0xDFFF)) return true; i += 1; }
    else if (code >= 0xDC00 && code <= 0xDFFF) return true;
  }
  return false;
}

/** Parse the strict literal frontmatter subset. Collects every independently checkable diagnostic. */
export function parseSkillMarkdown(titleText) {
  const text = String(titleText);
  const diagnostics = [];
  if (text.startsWith('\uFEFF')) { diagnostics.push(diagnostic('error', 'SKILL_FRONTMATTER_INVALID', 'BOM is not accepted in skill frontmatter', { line: 1 })); return { ok: false, value: null, body: '', diagnostics, unknownFields: [] }; }
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m) { diagnostics.push(diagnostic('error', 'SKILL_FRONTMATTER_MISSING', 'frontmatter must start with --- and close with ---')); return { ok: false, value: null, body: '', diagnostics, unknownFields: [] }; }
  const fields = new Map(); const fieldLines = new Map(); const unknownFields = []; const seen = new Set();
  const rawLines = m[1].split(/\r?\n/);
  for (let i = 0; i < rawLines.length; i += 1) {
    const rawLine = rawLines[i]; const lineNumber = i + 2;
    if (rawLine.trim() === '' || rawLine.trimStart().startsWith('#')) continue;
    const line = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/.exec(rawLine);
    if (!line) { diagnostics.push(diagnostic('error', 'SKILL_FRONTMATTER_INVALID', 'invalid frontmatter line', { line: lineNumber })); continue; }
    const key = line[1];
    if (seen.has(key)) { diagnostics.push(diagnostic('error', 'SKILL_FRONTMATTER_INVALID', 'duplicate frontmatter key: ' + key, { field: key, line: lineNumber })); continue; }
    seen.add(key);
    if (!KNOWN.has(key)) { unknownFields.push({ key, line: lineNumber }); continue; }
    fields.set(key, line[2]); fieldLines.set(key, lineNumber);
  }
  let name, description, whenToUse, tags, metadata, disableModelInvocation, userInvocable;
  if (!fields.has('name')) diagnostics.push(diagnostic('error', 'SKILL_FIELD_REQUIRED', 'name is required', { field: 'name' }));
  if (!fields.has('description')) diagnostics.push(diagnostic('error', 'SKILL_FIELD_REQUIRED', 'description is required', { field: 'description' }));
  const invalid = (field, message) => diagnostics.push(diagnostic('error', 'SKILL_FIELD_INVALID', message, { field, ...(fieldLines.has(field) ? { line: fieldLines.get(field) } : {}) }));
  if (fields.has('name')) {
    try { name = parseScalar(fields.get('name')); } catch (error) { invalid('name', error.message); }
    if (name !== undefined && (typeof name !== 'string' || name.trim().length === 0 || name.length > SKILL_NAME_MAX || hasUnsafeFieldText(name))) invalid('name', 'name must be 1..80 characters without control characters or unpaired surrogates');
  }
  if (fields.has('description')) {
    try { description = parseScalar(fields.get('description')); } catch (error) { invalid('description', error.message); }
    if (description !== undefined && (typeof description !== 'string' || description.trim().length === 0 || description.length > SKILL_DESCRIPTION_MAX || hasUnsafeFieldText(description))) invalid('description', 'description must be 1..500 characters without control characters or unpaired surrogates');
  }
  if (fields.has('whenToUse')) {
    try { whenToUse = parseScalar(fields.get('whenToUse')); } catch (error) { invalid('whenToUse', error.message); }
    if (whenToUse !== undefined && (typeof whenToUse !== 'string' || whenToUse.trim().length === 0 || whenToUse.length > SKILL_WHEN_MAX || hasUnsafeFieldText(whenToUse))) invalid('whenToUse', 'whenToUse must be 1..1000 non-blank characters without control characters or unpaired surrogates');
  }
  if (fields.has('tags')) {
    try { tags = JSON.parse(fields.get('tags')); } catch { invalid('tags', 'tags must be a JSON array'); }
    if (tags !== undefined && (!Array.isArray(tags) || tags.length > SKILL_TAGS_MAX || tags.some((t) => typeof t !== 'string' || t.trim().length === 0 || t.length > SKILL_TAG_MAX || hasUnsafeFieldText(t)))) invalid('tags', 'tags must be up to 16 short non-blank strings without control characters or unpaired surrogates');
  }
  if (fields.has('metadata')) { const raw = fields.get('metadata'); try { metadata = JSON.parse(raw); } catch { try { metadata = parseScalar(raw); } catch { invalid('metadata', 'metadata is not parseable'); } } }
  if (fields.has('disable-model-invocation')) { try { disableModelInvocation = parseBool(fields.get('disable-model-invocation'), 'disable-model-invocation'); } catch (error) { invalid('disable-model-invocation', error.message); } }
  if (fields.has('user-invocable')) { try { userInvocable = parseBool(fields.get('user-invocable'), 'user-invocable'); } catch (error) { invalid('user-invocable', error.message); } }
  const ok = diagnostics.every((entry) => entry.severity !== 'error');
  if (!ok) return { ok: false, value: null, body: '', diagnostics, unknownFields, fieldLines: Object.fromEntries(fieldLines) };
  const value = { name, description, ...(whenToUse !== undefined ? { whenToUse } : {}), ...(tags !== undefined ? { tags } : {}), ...(metadata !== undefined ? { metadata } : {}), ...(disableModelInvocation !== undefined ? { disableModelInvocation } : {}), ...(userInvocable !== undefined ? { userInvocable } : {}) };
  return { ok: true, value, body: text.slice(m[0].length), diagnostics, unknownFields, fieldLines: Object.fromEntries(fieldLines) };
}
