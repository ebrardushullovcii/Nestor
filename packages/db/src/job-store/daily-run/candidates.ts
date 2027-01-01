import { normalizeEmployerKey } from "@nestor/contracts";
import type { JobStore } from "../shared/store";
import { readResumePostingResult } from "../resumes/resume-row";
import {
  findMatchingSiteQuotaCooldown,
  normalizeHttpOrigin,
  readActiveSiteQuotaCooldowns,
} from "../sends/pacing/site-quota-rules";
import { readEmployerPacingUsageMap } from "../sends/pacing/employer-pacing-rules";
import type {
  DailyRunEligibleJobCandidate,
  DailyRunEligibleFoundJobsInput,
  DailyRunPreGateDecision,
} from "./records";
import { DAILY_INTAKE } from "./intake";
import type { createDailySendUsage } from "./send-usage";

/** The found jobs a run may shortlist, and the checks before it starts. */
export function createDailyRunCandidates(
  store: JobStore,
  {
    readLedger,
  }: { readLedger: ReturnType<typeof createDailySendUsage>["readLedger"] },
) {
  const { sql } = store;

  /**
   * Prospective picks, not permission to shortlist. A deferred fit seen in
   * this search can request a refresh regardless of the earlier verdict.
   * For unseen backlog the earlier ranking remains a hint for what to view.
   * Refreshed jobs and unfinished Daily shortlists must match current `minFit`,
   * fit-model eligibility verdict, and `postedWithin` window (honoring
   * active-openings employer catalogs where open requisitions carry older
   * `posted_at` dates), ordered highest fit first.
   */
  function findEligibleFoundJobCandidatesForCycle(
    input: DailyRunEligibleFoundJobsInput,
  ): DailyRunEligibleJobCandidate[] {
    const rows = sql(
      `SELECT j.id, j.stage, j.company, j.url, j.apply_url, j.posted_at, j.fit_score,
                d.fit_json, d.facts_json,
                r.state AS resume_state, r.recoverable_read AS resume_recoverable_read,
                r.posting_result_json AS resume_posting_result_json, r.error AS resume_error,
                (j.stage = 'found' AND j.fit_stale = 4 AND
                  (j.found_by = ? OR j.last_seen_by = ?)) AS rediscovered
         FROM jobs j
         JOIN job_details d ON d.job_id = j.id
         LEFT JOIN daily_run_shortlist own ON own.job_id = j.id
         LEFT JOIN resumes r ON r.job_id = j.id
         WHERE ${DAILY_INTAKE}
           ${input.wave ? "AND own.cycle_id = ? AND j.id IN (SELECT value FROM json_each(?))" : ""}
           AND j.hide_owner IS NOT 'closed_listing'
           AND coalesce(j.stage_note, '') NOT LIKE 'Closed:%'
           AND (rediscovered OR ? IS NULL OR j.fit_score >= ?)
           AND j.fit_stale IN (0, 4)
           AND j.fit_score >= 0
         ORDER BY j.fit_score DESC, CASE WHEN j.posted_at > 0 THEN j.posted_at ELSE j.found_at END DESC, j.found_at DESC, j.id DESC`,
    ).all(
      input.searchId ?? null,
      input.searchId ?? null,
      ...(input.wave
        ? [input.wave.cycleId, JSON.stringify(input.wave.ids)]
        : []),
      input.minFit,
      input.minFit,
    ) as Array<{
      id: number;
      stage: string;
      company: string;
      url: string;
      apply_url: string | null;
      posted_at: number;
      rediscovered: number | null;
      fit_score: number;
      fit_json: string | null;
      facts_json: string | null;
      resume_state: string | null;
      resume_recoverable_read: number | null;
      resume_posting_result_json: string | null;
      resume_error: string | null;
    }>;

    const postedAfterMs =
      typeof input.postedAfterMs === "number" &&
      Number.isFinite(input.postedAfterMs)
        ? input.postedAfterMs
        : null;

    const readJobCatalogUrls = (
      jobId: number,
    ): { sightingUrls: string[]; sourceUrls: string[] } => {
      const sightingRows = sql(
        `SELECT js.url, js.apply_url, s.url AS source_url
           FROM job_sightings js
           LEFT JOIN job_sites s ON CAST(s.id AS TEXT) = js.source_id
           WHERE js.job_id = ?`,
      ).all(jobId) as Array<{
        url: string;
        apply_url: string | null;
        source_url: string | null;
      }>;
      const sightingUrls: string[] = [];
      const sourceUrls: string[] = [];
      for (const sighting of sightingRows) {
        if (sighting.url) sightingUrls.push(sighting.url);
        if (sighting.apply_url) sightingUrls.push(sighting.apply_url);
        if (sighting.source_url) sourceUrls.push(sighting.source_url);
      }
      return { sightingUrls, sourceUrls };
    };

    const { sentOrUnsettled } = readLedger();
    const eligible: DailyRunEligibleJobCandidate[] = [];
    for (const row of rows) {
      if (
        !input.wave &&
        row.stage === "shortlisted" &&
        row.resume_state === "failed" &&
        row.resume_recoverable_read === 0 &&
        readResumePostingResult(
          row.resume_posting_result_json,
          row.resume_error,
        )
      ) {
        continue;
      }
      let fitClosed = false;
      let eligibilityLimited = false;
      if (row.fit_json) {
        try {
          const parsed = JSON.parse(row.fit_json) as {
            closed?: boolean;
            limit?: { kind?: string };
            eligibility?: { assessment?: string };
          };
          fitClosed = parsed.closed === true;
          eligibilityLimited =
            parsed.limit?.kind === "eligibility" ||
            parsed.eligibility?.assessment === "blocked";
        } catch {
          // Keep when fit_json is unreadable; score already passed.
        }
      }
      if (!row.rediscovered && (fitClosed || eligibilityLimited)) continue;
      let absentFromActiveFeed = false;
      if (row.facts_json) {
        try {
          const facts = JSON.parse(row.facts_json) as {
            activeFeedEvidence?: { absentFromLatestCompleteRead?: boolean };
          };
          absentFromActiveFeed =
            facts.activeFeedEvidence?.absentFromLatestCompleteRead === true;
        } catch {
          // Ignore malformed facts_json here.
        }
      }
      if (
        postedAfterMs !== null &&
        row.posted_at > 0 &&
        row.posted_at < postedAfterMs
      ) {
        const isActiveOpenings =
          !absentFromActiveFeed && input.isActiveOpeningsJob
            ? input.isActiveOpeningsJob({
                url: row.url,
                applyUrl: row.apply_url,
                ...readJobCatalogUrls(row.id),
              })
            : false;
        if (!isActiveOpenings) continue;
      }
      if (sentOrUnsettled.has(String(row.id))) continue;
      eligible.push({
        id: row.id,
        company: row.company,
        url: row.url,
        applyUrl: row.apply_url,
        ...(row.rediscovered &&
        (fitClosed ||
          eligibilityLimited ||
          (input.minFit !== null && row.fit_score < input.minFit))
          ? { refreshOnly: true }
          : {}),
      });
    }
    return eligible;
  }

  return {
    findEligibleFoundJobCandidatesForCycle,

    /**
     * Snapshot existing sends, site cooldowns and weekly employer usage.
     * A step left open on a different job belongs in Apply's history.
     */
    createCyclePreGate(options?: {
      nowMs?: number;
      employerWeeklyLimit?: number | null;
      queuedThisCycle?: readonly number[];
    }): {
      evaluate(
        candidate: DailyRunEligibleJobCandidate,
        reserve?: boolean,
      ): DailyRunPreGateDecision;
    } {
      const nowMs = options?.nowMs ?? Date.now();
      const rawLimit = options?.employerWeeklyLimit;
      const employerLimit =
        typeof rawLimit === "number" &&
        Number.isInteger(rawLimit) &&
        rawLimit >= 1
          ? rawLimit
          : null;
      const activeCooldowns = readActiveSiteQuotaCooldowns(sql, nowMs);
      const usedByEmployer =
        employerLimit !== null
          ? readEmployerPacingUsageMap(
              sql,
              nowMs,
              undefined,
              options?.queuedThisCycle,
            )
          : new Map<string, number>();
      const reservations = new Map<string, number>();
      const { sentOrUnsettled } = readLedger();

      return {
        evaluate: (
          candidate: DailyRunEligibleJobCandidate,
          reserve = true,
        ): DailyRunPreGateDecision => {
          const current = sql(
            `SELECT 1 FROM jobs j
             LEFT JOIN daily_run_shortlist own ON own.job_id = j.id
             WHERE j.id = ? AND ${DAILY_INTAKE}`,
          ).get(candidate.id);
          if (!current) {
            return "not_found_or_applied";
          }
          if (sentOrUnsettled.has(String(candidate.id))) {
            return "uncertain";
          }
          if (activeCooldowns.length > 0) {
            const targetOrigin =
              normalizeHttpOrigin(candidate.applyUrl) ??
              normalizeHttpOrigin(candidate.url);
            if (
              findMatchingSiteQuotaCooldown(
                activeCooldowns,
                targetOrigin,
                candidate.company,
              )
            ) {
              return "site_quota_cooldown";
            }
          }
          if (employerLimit !== null) {
            const key = normalizeEmployerKey(candidate.company);
            if (key) {
              const used = usedByEmployer.get(key) ?? 0;
              if (used >= employerLimit) {
                return "employer_pacing_limit";
              }
              const reserved = reservations.get(key) ?? 0;
              if (used + reserved >= employerLimit) return "employer_reserved";
              if (reserve) reservations.set(key, reserved + 1);
            }
          }
          return "allow";
        },
      };
    },

    /**
     * IDs for the same prospective wave, including fits still to request.
     */
    findEligibleFoundJobsForCycle(
      input: DailyRunEligibleFoundJobsInput,
    ): number[] {
      return findEligibleFoundJobCandidatesForCycle(input).map(
        (candidate) => candidate.id,
      );
    },
  };
}
