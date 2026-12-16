import {
  normalizeCompanyName,
  normalizeEmployerKey,
  type JobDetail,
} from "@nestor/contracts";
import { normalizeJobIdentityUrl } from "@nestor/job-list-policy/identity";

export const applicationIdentity = (id: number, attempt: number) => ({
  applicationRecordId: `application_${id}`,
  runId: `application_run_${id}`,
  resultId: `application_${id}_attempt_${attempt}`,
});

/** Scheduling only. A shared title or form never establishes that a job was sent. */
export function applicationPostingKeys(
  job: Pick<JobDetail, "company" | "title" | "url" | "applyUrl">,
): string[] {
  const urls = new Set([job.url, job.applyUrl]);
  const keys: string[] = [];
  for (const url of urls) {
    if (url) keys.push(normalizeJobIdentityUrl(url));
  }
  const employer = normalizeEmployerKey(job.company);
  // Keep non-Latin letters and the distinction between C, C# and C++.
  const title = normalizeCompanyName(job.title.normalize("NFKC"));
  if (employer && title) keys.push(JSON.stringify([employer, title]));
  return keys;
}
