// plan: the single SHA-256 blob descriptor shape shared by content providers.
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}

export const BLOB_REF_REQUIRED_FIELDS = Object.freeze(['algorithm', 'digest', 'size']);

export const BLOB_REF_SCHEMA = deepFreeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Engram SHA-256 Blob Reference',
  type: 'object',
  required: BLOB_REF_REQUIRED_FIELDS,
  additionalProperties: false,
  properties: {
    algorithm: { const: 'sha256' },
    digest: { type: 'string', pattern: '^[0-9a-f]{64}$' },
    size: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  },
});

export function validateBlobRef(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return ['blob reference must be an object'];
  }
  const issues = [];
  if (value.algorithm !== 'sha256') issues.push('algorithm must be sha256');
  if (typeof value.digest !== 'string' || !DIGEST_PATTERN.test(value.digest)) {
    issues.push('digest must be 64 lowercase hexadecimal characters');
  }
  if (!Number.isSafeInteger(value.size) || value.size < 0) {
    issues.push('size must be a non-negative safe integer');
  }
  for (const key of Object.keys(value)) {
    if (!BLOB_REF_REQUIRED_FIELDS.includes(key)) issues.push(`unexpected field: ${key}`);
  }
  return issues;
}
