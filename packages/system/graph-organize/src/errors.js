export class GraphOrganizeError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'GraphOrganizeError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
