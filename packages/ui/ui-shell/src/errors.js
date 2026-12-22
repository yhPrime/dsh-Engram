// plan: dependency-free UiShellError shared by the shell, panels and local page (browser-safe).
export class UiShellError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'UiShellError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
