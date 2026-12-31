import { normalizeEmployerKey } from "@nestor/contracts";
import type { StatementSync } from "node:sqlite";

export const EMPLOYER_PACING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function formatEmployerPacingSkipDetail(
  company: string,
  limit: number,
): string {
  return `Reached your per-employer limit (${limit} ${limit === 1 ? "application" : "applications"} to ${company} in 7 days). Change this in Settings > Applying.`;
}

export function toIso(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

/**
 * Counts applications per normalized employer key that consume weekly employer
 * pacing slots: submitted/uncertain within `windowMs` plus in-flight queued,
 * running, or submitting rows. Shared between `applyJobs` and Daily run pre-gating.
 */
export function readEmployerPacingUsageMap(
  sql: (query: string) => StatementSync,
  nowMs: number = Date.now(),
  windowMs: number = EMPLOYER_PACING_WINDOW_MS,
  queuedThisCycle: readonly number[] = [],
): Map<string, number> {
  const usedByEmployer = new Map<string, number>();
  const cutoff = nowMs - windowMs;
  const existingRows = sql(
    `SELECT j.company, a.state, a.submitted_at, a.updated_at
     FROM applications a JOIN jobs j ON j.id = a.job_id
     WHERE (a.state = 'submitted' AND COALESCE(a.submitted_at, a.updated_at) >= ?)
        OR (a.state = 'uncertain' AND a.updated_at >= ?)
        OR a.state IN ('queued', 'running', 'submitting')
        OR a.job_id IN (SELECT value FROM json_each(?))`,
  ).all(cutoff, cutoff, JSON.stringify(queuedThisCycle)) as Array<{
    company: string;
    state: string;
    submitted_at: number | null;
    updated_at: number;
  }>;
  for (const existing of existingRows) {
    const key = normalizeEmployerKey(existing.company);
    if (!key) continue;
    usedByEmployer.set(key, (usedByEmployer.get(key) ?? 0) + 1);
  }
  return usedByEmployer;
}
