import { getApplicationStore } from "./job-finder/applications/application-store";
import { readApplicationRecord } from "./application-record";

/** The record of the most recent application sent for a job, or null. */
export async function readLatestSentApplication(jobId: number) {
  const store = getApplicationStore();
  const sent = store
    .forJobs([jobId])
    .filter((row) => row.submittedAt !== null)
    .sort((a, b) => Date.parse(b.submittedAt!) - Date.parse(a.submittedAt!));
  for (const row of sent) {
    const record = await readApplicationRecord(store, row.id);
    if (record?.details) return record.details;
  }
  return null;
}
