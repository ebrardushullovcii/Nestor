import { candidateZoneOffsets } from "@nestor/core";
import {
  JobPostingSchema,
  type CandidateProfile,
  type JobSearchPreferences,
} from "@nestor/contracts";
import type { AssessJobFitInput, JudgeJobFitsInput } from "../shared";
import {
  compactPerson,
  compactGoals,
  buildFullFitPerson,
} from "./fit-candidate-evidence";
import { computeListingAgeFacts, compactJob } from "./fit-job-evidence";

/**
 * The model judges how well each job fits the person (ADR 0041). Many jobs go
 * in one call, so a search that finds sixty jobs costs three calls rather than
 * sixty. The model gets the person's background and goals and the jobs as the
 * search read them, and decides role, preference and place fit, a score and a
 * recommendation. Nothing here second-guesses what it returns.
 */

export const JOB_FIT_JUDGING_BATCH_SIZE = 20;

/**
 * Everything about the person and their goals that a fit verdict is given,
 * by a batch or a full read (the batch's excerpts are cut from these same
 * fields). A verdict goes stale when this changes, and only then: a new
 * phone number or saved answer does not ask the model again.
 */
export function buildFitVerdictContext(
  profile: CandidateProfile,
  preferences: JobSearchPreferences,
) {
  return {
    person: buildFullFitPerson(profile),
    goals: compactGoals(preferences),
  };
}

function canonicalizeStableValue<T>(
  value: T,
  seen: WeakSet<object> = new WeakSet(),
): T {
  if (value instanceof Date) {
    return (Number.isFinite(value.getTime()) ? value.toISOString() : null) as T;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]" as T;
    seen.add(value);
    try {
      return value.map((entry: unknown) =>
        canonicalizeStableValue(entry, seen),
      ) as T;
    } finally {
      seen.delete(value);
    }
  }
  if (value && typeof value === "object") {
    if (seen.has(value)) return "[Circular]" as T;
    seen.add(value);
    try {
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonicalizeStableValue(entry, seen)]);
      return Object.fromEntries(entries) as T;
    } finally {
      seen.delete(value);
    }
  }
  return value;
}

export function buildJobFitAssessmentPayload(
  input: Omit<AssessJobFitInput, "signal">,
) {
  const { job, profile, searchPreferences, ...rest } = input;
  const parsedJob = JobPostingSchema.omit({
    sourceIntelligence: true,
    listingDetailFetch: true,
  }).parse(job);
  const ageFacts = computeListingAgeFacts(
    parsedJob.postedAt,
    rest.assessmentDate,
  );
  // The person and their goals lead and the listing comes last, so reads of
  // different listings share a prefix the AI service can reuse.
  return {
    profile: canonicalizeStableValue(buildFullFitPerson(profile)),
    searchPreferences: canonicalizeStableValue(compactGoals(searchPreferences)),
    ...rest,
    ...candidateZoneOffsets(profile.timeZone, rest.assessmentDate),
    // SavedJob callers also carry prior sightings and assessment history.
    // The full fit read needs the current listing, not discovery diagnostics.
    job: {
      ...parsedJob,
      ...ageFacts,
    },
  };
}

export function buildJobFitJudgingPayload(
  input: Omit<JudgeJobFitsInput, "signal"> & {
    postedWithin?: "week" | "month" | "any";
  },
) {
  return {
    person: canonicalizeStableValue(compactPerson(input.profile)),
    goals: canonicalizeStableValue(compactGoals(input.searchPreferences)),
    ...(input.savedAnswers?.length
      ? { savedAnswers: canonicalizeStableValue(input.savedAnswers) }
      : {}),
    assessmentDate: input.assessmentDate,
    ...candidateZoneOffsets(input.profile.timeZone, input.assessmentDate),
    ...(input.postedWithin ? { postedWithin: input.postedWithin } : {}),
    jobs: input.jobs.map((job) =>
      compactJob(
        job.jobId,
        job.posting,
        input.assessmentDate,
        input.postedWithin,
      ),
    ),
  };
}

const CANONICAL_JOB_FIT_COLUMNS = [
  "jobId",
  "title",
  "company",
  "location",
  "canonicalUrl",
  "producingPageUrl",
  "source",
  "atsProvider",
  "workMode",
  "seniority",
  "employmentType",
  "salaryText",
  "postedAt",
  "postedAtText",
  "ageDays",
  "olderThanPostedWithin",
  "keySkills",
  "detailQuality",
  "responsibilities",
  "requirements",
  "preferredQualifications",
  "description",
  "evidenceOmitted",
] as const;

/** Lossless wire representation: repeated field names travel once per batch in canonical order. */
export function buildJobFitJudgingRequest(
  input: Parameters<typeof buildJobFitJudgingPayload>[0],
) {
  const { jobs, ...context } = buildJobFitJudgingPayload(input);
  const presentKeys = new Set<string>();
  for (const job of jobs) {
    for (const key of Object.keys(job)) {
      presentKeys.add(key);
    }
  }
  const jobColumns = [
    ...CANONICAL_JOB_FIT_COLUMNS.filter((col) => presentKeys.has(col)),
    ...[...presentKeys]
      .filter(
        (key) =>
          !(CANONICAL_JOB_FIT_COLUMNS as readonly string[]).includes(key),
      )
      .sort(),
  ] as Array<keyof (typeof jobs)[number]>;
  return {
    ...context,
    jobColumns,
    jobs: jobs.map((job) =>
      jobColumns.map((column) =>
        job[column] === undefined ? null : job[column],
      ),
    ),
  };
}
