import type { SubmissionOutcomeRecord } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { isSpecificApplyUrl, normalizeUrl } from "../../postings/urls";
import { extractAuthoritativeSendUrl } from "../../postings/recorded-urls";
import {
  employerApplyTarget,
  recordApplyTarget,
} from "../../postings/apply-targets";

/**
 * Records the authoritative live employer requisition URL an application
 * actually submitted on when `jobs.apply_url` is unset or non-specific,
 * adding ONLY that authoritative URL's canonical key without overwriting an
 * existing specific `jobs.apply_url` or registering intermediate receipts.
 */
export function recordAppliedRequisitionUrlFromStore(
  sql: JobStore["sql"],
  jobId: number,
  applicationId: number,
  receipt: SubmissionOutcomeRecord,
): void {
  const detail = sql(
    "SELECT execution_json, review_json FROM application_details WHERE application_id = ?",
  ).get(applicationId) as
    | { execution_json: string | null; review_json: string | null }
    | undefined;
  const receiptJson = JSON.stringify(receipt);
  const receiptDestinationUrl = extractAuthoritativeSendUrl({
    outcomeJson: receiptJson,
  });
  const authoritativeUrl =
    receiptDestinationUrl ??
    extractAuthoritativeSendUrl({
      executionJson: detail?.execution_json,
      reviewJson: detail?.review_json,
      outcomeJson: receiptJson,
    });
  if (!authoritativeUrl) return;
  const job = sql("SELECT url, apply_url FROM jobs WHERE id = ?").get(jobId) as
    | { url: string; apply_url: string | null }
    | undefined;
  if (!job) return;
  const hasSpecificStoredApplyUrl = Boolean(
    job.apply_url && isSpecificApplyUrl(job.apply_url),
  );
  if (
    !hasSpecificStoredApplyUrl ||
    (receiptDestinationUrl !== null &&
      normalizeUrl(job.apply_url!) !== normalizeUrl(receiptDestinationUrl))
  ) {
    sql("UPDATE jobs SET apply_url = ? WHERE id = ?").run(
      authoritativeUrl,
      jobId,
    );
  }
  const target = employerApplyTarget(job.url, authoritativeUrl);
  if (target) recordApplyTarget(sql, target, jobId);
}
