import type { EmployerPageLocationEvidence } from "@nestor/contracts";
import type { JobStore } from "@nestor/db/job-store";

/**
 * Call this when Apply has a model-reported location or residence rule from
 * the employer page for this vacancy. Pass the observed page URL and the
 * employer's exact words. Keep the original board evidence alongside it.
 */
export function recordEmployerPageLocation(
  store: Pick<JobStore, "recordEmployerPageLocation">,
  jobId: number,
  { pageUrl, quote, location, eligibilityNote }: EmployerPageLocationEvidence,
): void {
  const url = new URL(pageUrl);
  store.recordEmployerPageLocation(jobId, {
    pageUrl: url.origin + url.pathname,
    quote,
    ...(eligibilityNote?.trim() ? { eligibilityNote: eligibilityNote.trim() } : {}),
    ...(location?.trim() ? { location: location.trim() } : {}),
  });
}
