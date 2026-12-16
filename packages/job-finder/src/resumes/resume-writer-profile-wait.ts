import type { JobStore } from "@nestor/db/job-store";

// The writer parks the entire queue before taking a lease. In that state
// there may be no resume row for Daily to observe, even on a later cycle.
export const resumeWriterWaitingForProfileStores = new WeakSet<JobStore>();

export function resumeWriterWaitingForProfile(store: JobStore): boolean {
  return resumeWriterWaitingForProfileStores.has(store);
}
