import {
  type ApplyJobSkip,
  type ApplyEmployerNeedsYouNotice,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import type { readEmployerRowsHoldingApply } from "../../needs-you/employers/employer-needs-you-rows";
import {
  buildEmployerNeedsYouSummaryForJob,
  formatEmployerNeedsYouSkipDetail,
} from "../../needs-you/employers/employer-needs-you-summary";
import { normalizeEmployerKey as normalizeNeedsYouEmployerKey } from "../../needs-you/employers/employer-needs-you";
import {
  DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE,
  HAS_APPLY_READY_RESUME,
} from "../../resumes/resumes";
import type { ApplicationContext } from "../preparation/application-context";
import { readResumePostingResult } from "../../resumes/resume-row";
import type { queueBlockers } from "./application-queue-blockers";
import { formatSiteQuotaSkipDetail } from "../../sends/pacing/site-quota-rules";
import { formatEmployerPacingSkipDetail } from "../../sends/pacing/employer-pacing-rules";
export function queueEmployerNotices(
  sql: ApplicationContext["sql"],
  queuedJobIds: number[],
  openEmployerRows: ReturnType<typeof readEmployerRowsHoldingApply>,
) {
  const employerNeedsYouNotices: ApplyEmployerNeedsYouNotice[] = [];
  if (queuedJobIds.length > 0 && openEmployerRows.length > 0) {
    const queuedJobs = sql(
      `SELECT id, company FROM jobs WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`,
    ).all(JSON.stringify(queuedJobIds)) as Array<{
      id: number;
      company: string;
    }>;
    const noticeByEmployer = new Map<string, ApplyEmployerNeedsYouNotice>();
    for (const queuedJob of queuedJobs) {
      const employerKey = normalizeNeedsYouEmployerKey(queuedJob.company);
      if (!employerKey) continue;
      const summary = buildEmployerNeedsYouSummaryForJob(
        openEmployerRows,
        queuedJob.id,
        queuedJob.company,
      );
      if (!summary) continue;
      const existing = noticeByEmployer.get(employerKey);
      if (existing) {
        existing.queuedJobIds.push(queuedJob.id);
      } else {
        noticeByEmployer.set(employerKey, {
          ...summary,
          queuedJobIds: [queuedJob.id],
        });
      }
    }
    employerNeedsYouNotices.push(
      ...[...noticeByEmployer.values()].sort((a, b) => {
        if (b.openTaskCount !== a.openTaskCount)
          return b.openTaskCount - a.openTaskCount;
        return a.company.localeCompare(b.company);
      }),
    );
  }
  return employerNeedsYouNotices;
}
export function queueSkips(
  input: Pick<
    ReturnType<typeof queueBlockers>,
    "employerBlockedByJob" | "siteQuotaBlockedByJob" | "pacingBlockedByJob"
  > & {
    sql: ApplicationContext["sql"];
    queuedJobIds: number[];
    queued: number;
    total: number;
    reportAllIds: boolean;
    matchingWhere: string;
    selected: number[] | null;
    params: SQLInputValue[];
  },
) {
  const {
    employerBlockedByJob,
    siteQuotaBlockedByJob,
    pacingBlockedByJob,
    sql,
    queuedJobIds,
    queued,
    total,
    reportAllIds,
    matchingWhere,
    selected,
    params,
  } = input;
  let skipped: ApplyJobSkip[] = [];
  if (queued < total) {
    const skippedRows = sql(`SELECT j.id AS jobId, j.title, j.company,
              CASE
                WHEN a.posting_closed = 1 OR a.submitted_at IS NOT NULL
                  OR json_extract(a.submission_outcome_json, '$.outcome') = 'outcome_uncertain'
                  THEN 'application_exists'
                WHEN j.stage NOT IN ('shortlisted', 'resume') THEN 'job_moved'
                WHEN r.state = 'failed' THEN 'resume_failed'
                WHEN (r.level = 'aggressive' AND r.state = 'ready' AND r.approved_at IS NULL)
                  OR (
                    NOT (${HAS_APPLY_READY_RESUME})
                    AND COALESCE((SELECT write_resumes_on_shortlist FROM profile_settings WHERE id = 1), 1) = 0
                    AND (r.level = 'aggressive' OR (r.job_id IS NULL AND ${DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE}))
                  )
                  THEN 'resume_approval_required'
                WHEN NOT (${HAS_APPLY_READY_RESUME}) THEN 'resume_waiting'
                ELSE 'application_exists'
              END AS reason,
              CASE WHEN a.posting_closed = 1 THEN 'closed'
                WHEN json_extract(a.submission_outcome_json, '$.outcome') = 'outcome_uncertain' THEN 'uncertain'
                WHEN a.submitted_at IS NOT NULL THEN 'submitted'
                ELSE COALESCE(a.disposition, a.state) END AS applicationState,
              r.posting_result_json,
              CASE
                WHEN r.level = 'aggressive' AND r.state = 'ready' AND r.approved_at IS NULL
                  THEN 'Review the proposed assumptions and approve this Aggressive resume before applying.'
                WHEN NOT (${HAS_APPLY_READY_RESUME})
                  AND COALESCE((SELECT write_resumes_on_shortlist FROM profile_settings WHERE id = 1), 1) = 0
                  AND (r.level = 'aggressive' OR (r.job_id IS NULL AND ${DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE}))
                  THEN 'Write, review, and approve this Aggressive resume before applying.'
                WHEN NOT (${HAS_APPLY_READY_RESUME}) THEN r.error
                ELSE a.error
              END AS detail
              FROM jobs j
              LEFT JOIN resumes r ON r.job_id = j.id
              LEFT JOIN applications a ON a.job_id = j.id
              WHERE ${matchingWhere} AND j.id NOT IN (SELECT value FROM json_each(?))
              ORDER BY j.id`).all(
      ...params,
      JSON.stringify(queuedJobIds),
    ) as (Omit<ApplyJobSkip, "postingResult"> & {
      posting_result_json: string | null;
    })[];
    skipped = skippedRows.map(({ posting_result_json, ...entry }) => {
      const postingResult =
        entry.reason === "resume_failed"
          ? readResumePostingResult(posting_result_json, entry.detail)
          : undefined;
      return postingResult ? { ...entry, postingResult } : entry;
    });
    if (
      employerBlockedByJob.size > 0 ||
      siteQuotaBlockedByJob.size > 0 ||
      pacingBlockedByJob.size > 0
    ) {
      skipped = skipped.map((entry) => {
        // Only insertable or requeueable candidates enter these maps.
        const blocker = employerBlockedByJob.get(entry.jobId);
        if (blocker) {
          return {
            ...entry,
            applicationState: null,
            reason: "employer_needs_you" as const,
            detail: formatEmployerNeedsYouSkipDetail(blocker),
          };
        }
        const cooldown = siteQuotaBlockedByJob.get(entry.jobId);
        if (cooldown) {
          return {
            ...entry,
            applicationState: null,
            reason: "site_quota_cooldown" as const,
            detail: formatSiteQuotaSkipDetail(cooldown),
          };
        }
        const pacing = pacingBlockedByJob.get(entry.jobId);
        if (pacing) {
          return {
            ...entry,
            applicationState: null,
            reason: "employer_pacing_limit" as const,
            detail: formatEmployerPacingSkipDetail(
              pacing.company,
              pacing.limit,
            ),
          };
        }
        return entry;
      });
    }
    if (reportAllIds) {
      const handled = new Set([
        ...queuedJobIds,
        ...skipped.map(({ jobId }) => jobId),
      ]);
      for (const jobId of selected!)
        if (!handled.has(jobId))
          skipped.push({
            jobId,
            title: null,
            company: null,
            reason: "job_missing",
            applicationState: null,
            detail: null,
          });
    }
  }
  return skipped;
}
