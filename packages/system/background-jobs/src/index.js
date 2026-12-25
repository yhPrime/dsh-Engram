// Public M5-3a background-jobs package surface (standalone; adapter wiring is a later slice).
export {
  BackgroundJobs, BackgroundJobsError, BACKGROUND_JOBS_MIGRATION,
  BACKGROUND_JOBS_SWITCH_ID, BACKGROUND_JOBS_SWITCHES, BACKGROUND_JOBS_DEFAULTS,
} from './background-jobs.js';
export { backgroundJobsPlugin, BACKGROUND_JOBS_SERVICE, registerBackgroundJobsDefinition } from './plugin.js';
