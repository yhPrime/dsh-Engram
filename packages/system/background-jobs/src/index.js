// Public M5-3a background-jobs package surface; wired into the dsh-engram default adapter manifest by M5-4b.
export {
  BackgroundJobs, BackgroundJobsError, BACKGROUND_JOBS_MIGRATION,
  BACKGROUND_JOBS_SWITCH_ID, BACKGROUND_JOBS_SWITCHES, BACKGROUND_JOBS_DEFAULTS,
} from './background-jobs.js';
export { backgroundJobsPlugin, BACKGROUND_JOBS_SERVICE, registerBackgroundJobsDefinition } from './plugin.js';
