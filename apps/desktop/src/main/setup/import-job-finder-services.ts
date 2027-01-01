import { scheduler } from "node:timers/promises";

export async function importJobFinderServices() {
  // The CJS build evaluates each import synchronously. Load the runtime's
  // required dependencies in separate turns so Electron can handle input
  // and IPC between them. Only startJobFinderRuntime starts the queues.
  await scheduler.yield();
  await import("../services/resumes");
  await scheduler.yield();
  await import("../services/applications");
  await scheduler.yield();
  await import("@nestor/job-finder/profile-service");
  await scheduler.yield();
  return import("../services/job-finder/startup/runtime");
}
