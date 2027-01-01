import {
  FitRecommendationSchema,
  MatchLocationReachSchema,
  PreferenceAlignmentStateSchema,
  RoleSuitabilityStateSchema,
} from "@nestor/contracts";
import type { JobFitJudgmentResult } from "../shared";

function text(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

function texts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => text(entry, 240))
    .filter((entry): entry is string => entry !== null)
    .slice(0, 3);
}

/**
 * Reads the model's answer. An entry for a job that was not asked about, or
 * without a usable score or recommendation, is dropped; that job simply stays
 * unjudged until the next pass.
 */
export function normalizeJobFitJudgments(
  payload: unknown,
  askedJobIds: ReadonlySet<string>,
): JobFitJudgmentResult[] {
  const judgments =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as { judgments?: unknown }).judgments
      : null;
  const entries = Array.isArray(judgments)
    ? judgments
    : judgments && typeof judgments === "object"
      ? Object.entries(judgments as Record<string, unknown>).flatMap(
          ([jobId, value]) =>
            value && typeof value === "object" && !Array.isArray(value)
              ? [{ ...value, jobId }]
              : [],
        )
      : [];
  const results = new Map<string, JobFitJudgmentResult>();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    // Models name the id key in a few ways; any of them identifies the job.
    const jobId = text(raw.jobId ?? raw.job_id ?? raw.id, 200);
    if (!jobId || !askedJobIds.has(jobId) || results.has(jobId)) continue;
    const score =
      typeof raw.score === "number"
        ? raw.score
        : typeof raw.score === "string"
          ? Number(raw.score)
          : Number.NaN;
    const recommendation = FitRecommendationSchema.safeParse(
      raw.recommendation,
    );
    if (!Number.isFinite(score) || !recommendation.success) continue;
    results.set(jobId, {
      jobId,
      score: Math.max(0, Math.min(100, Math.round(score))),
      recommendation: recommendation.data,
      role: RoleSuitabilityStateSchema.catch("unknown").parse(raw.role),
      roleExplanation: text(raw.roleExplanation, 320),
      preferences: PreferenceAlignmentStateSchema.catch("unknown").parse(
        raw.preferences,
      ),
      preferencesExplanation: text(raw.preferencesExplanation, 320),
      locationReach: MatchLocationReachSchema.catch("unknown").parse(
        raw.locationReach,
      ),
      reasons: texts(raw.reasons),
      gaps: texts(raw.gaps),
      summary: text(raw.summary, 320),
      listingClosed: raw.listingClosed === true,
      listingClosedEvidence:
        raw.listingClosed === true
          ? text(raw.listingClosedEvidence, 240)
          : null,
    });
  }
  return [...results.values()];
}
