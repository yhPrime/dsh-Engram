// plan: stable schema-registry error codes independent of kernel/domain packages.

export class SchemaRegistryError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'SchemaRegistryError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
