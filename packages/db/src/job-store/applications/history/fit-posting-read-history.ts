import { normalizeEmployerKey } from "@nestor/contracts";
import { traceSafe } from "@nestor/core/run-trace";
import type { JobStore } from "../../shared/store";
import { toIso } from "../../shared/to-iso";
import { prepareFitEvidenceText, finishFitEvidenceText } from "./fit-evidence";
import { readResumePostingResult } from "../../resumes/resume-row";
import { type FitCompanyHistoryContext } from "./fit-company-history-context";
export function readFitPostingHistory(
  store: JobStore,
  context: Pick<
    FitCompanyHistoryContext,
    "matchesCompany" | "getFacts" | "safePostingUrl" | "safeApplyPostingUrl"
  >,
) {
  const { matchesCompany, getFacts, safePostingUrl, safeApplyPostingUrl } =
    context;
  // A posting can be checked before Apply ever creates a row. Keep the
  // reader's dated observation distinct from attempts and send outcomes.
  const reads = store
    .sql(
      `SELECT j.company, j.title, j.url, j.apply_url, r.updated_at,
              r.posting_result_json, r.error
         FROM resumes r JOIN jobs j ON j.id = r.job_id
        WHERE r.state = 'failed' AND r.recoverable_read = 0
        ORDER BY r.updated_at DESC, r.job_id DESC`,
    )
    .all() as {
    company: string;
    title: string;
    url: string;
    apply_url: string | null;
    updated_at: number;
    posting_result_json: string | null;
    error: string | null;
  }[];
  for (const row of reads) {
    const name = normalizeEmployerKey(row.company);
    if (!matchesCompany(name)) continue;
    const result = readResumePostingResult(row.posting_result_json, row.error);
    if (!result) continue;
    const url = safePostingUrl(row.url);
    getFacts(name).priorPostingReads.push({
      company: row.company,
      title: row.title,
      ...(url ? { url } : {}),
      applyUrl: safeApplyPostingUrl(row.apply_url),
      updatedAt: toIso(row.updated_at),
      category: result.category,
      reason: finishFitEvidenceText(
        String(traceSafe(prepareFitEvidenceText(result.reason))),
      ),
    });
  }
}
