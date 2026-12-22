// plan: stable Skill Pack errors shared by the domain service and content helper.
export class SkillPackError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'SkillPackError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
