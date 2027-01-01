import type {
  AssessJobFitInput,
  JudgeJobFitsInput,
  ResumeClaimCheckInput,
} from "../shared";
import { JobFitAssessmentSchema } from "../shared";
import {
  buildFitEvidenceInstructions,
  buildFitScoringInstructions,
  buildJobFitJudgingPrompt,
  buildJobFitJudgingResponseSchema,
} from "../fit-assessment/fit-model-instructions";
import {
  buildJobFitAssessmentPayload,
  buildJobFitJudgingRequest,
} from "../fit-assessment/fit-model-request";
import { normalizeJobFitJudgments } from "../fit-assessment/fit-model-result";
import {
  buildResumeClaimCheckPayload,
  buildResumeClaimCheckPrompt,
  normalizeResumeClaimChecks,
} from "./openai-compatible-resume-claims";
import { modelConversationKeys } from "../model-requests/model-request-identity";
import type { CompatibleClientState } from "./compatible-client-state";
import { isStableFitRoute } from "./environment-fit-and-browser";

export async function assessJobFit(
  state: CompatibleClientState,
  input: AssessJobFitInput,
) {
  const { withWarmExtractionCache, fetchModelJson, reasoningEffortFor } = state;
  const { signal, background, ...assessmentInput } = input;
  const request = buildJobFitAssessmentPayload(assessmentInput);
  const { profile, searchPreferences } = request;
  const systemPrompt = [
    "You assess how well a job fits the person whose profile is given.",
    buildFitEvidenceInstructions(),
    buildFitScoringInstructions(),
    "Return JSON only.",
    "Give 1-3 reasons and up to 3 gaps.",
    "Keep explanations specific to the provided profile and job.",
    "Include requirements for every explicit language and level, enrollment or availability window, education, portfolio, experience, and named tool in the full listing. Compare each with the profile; absence is missing or unknown, never support. A conflict needs explicit contradictory evidence. Use assessmentDate for availability windows.",
    "Each requirement has id, category (skill, experience, seniority, location, work_mode, work_authorization, domain), label, importance (required, preferred, inferred), status (supported, partial, missing, unknown, conflict), jobEvidence (quote from the listing), resumeEvidence (array of {sourceKind: profile_skill, experience, project, or profile; sourceId: string or null; label; detail}), and explanation. Use skill for languages and tools, experience for education, enrollment, availability and portfolio. Keep required country restrictions separate from remote work mode.",
    'Also return your verdict: recommendation (strong_fit, apply_with_original, review_before_applying, or skip); role ("exact" when it is the kind of work the person is looking for, "adjacent" for related work they could credibly do, "conflict" for a different occupation or a level far from theirs, "unknown"); roleExplanation (one plain sentence to the person); preferences ("aligned", "mixed", "conflict", "unknown", or "not_configured" against the saved goals for place, work mode, level, employment type and pay); preferencesExplanation (one sentence); and locationReach ("in_area", "remote_preferred", "outside_area", or "unknown"); listingClosed (true only when the listing itself says it is closed, filled or no longer accepting applications) with listingClosedEvidence quoting those words. Your score and recommendation stand as the assessment; nothing recomputes them.',
  ].join(" ");
  const stableLead = JSON.stringify({ profile, searchPreferences }).slice(
    0,
    -1,
  );
  const conversationKey = modelConversationKeys.listingReading(input.profile);
  const payload = await withWarmExtractionCache(
    JSON.stringify([conversationKey, systemPrompt, stableLead]),
    signal,
    () =>
      fetchModelJson("assessJobFit", systemPrompt, request, {
        conversationKey,
        promptCache: {
          stableSystem: systemPrompt,
          stableLead,
        },
        ...(signal ? { signal } : {}),
        reasoningEffort: reasoningEffortFor(
          background ? "fit_batch" : "listing_read",
        ),
      }),
  );
  return JobFitAssessmentSchema.parse(payload);
}

export async function judgeJobFits(
  state: CompatibleClientState,
  input: JudgeJobFitsInput,
) {
  const {
    validatedOptions,
    withWarmExtractionCache,
    fetchModelJson,
    reasoningEffortFor,
  } = state;
  const { signal, ...rest } = input;
  if (rest.jobs.length === 0) {
    return [];
  }
  // Short request-local ids avoid repeating opaque workspace ids in both
  // directions. Only ids in this batch can be mapped back to a saved job.
  const jobs = rest.jobs.map((job, index) => ({
    ...job,
    jobId: String(index),
  }));
  const structured =
    validatedOptions !== null &&
    isStableFitRoute({
      ...validatedOptions,
      apiMode: validatedOptions.apiMode ?? "chat_completions",
    });
  const request = buildJobFitJudgingRequest({ ...rest, jobs });
  const { person, goals, savedAnswers } = request;
  const systemPrompt = buildJobFitJudgingPrompt(structured);
  const stableLead = JSON.stringify({
    person,
    goals,
    ...(savedAnswers ? { savedAnswers } : {}),
  }).slice(0, -1);
  const conversationKey = modelConversationKeys.fitJudging(input.profile);
  const payload = await withWarmExtractionCache(
    JSON.stringify([conversationKey, systemPrompt, stableLead]),
    signal,
    () =>
      fetchModelJson("judgeJobFits", systemPrompt, request, {
        conversationKey,
        promptCache: {
          stableSystem: systemPrompt,
          stableLead,
        },
        ...(signal ? { signal } : {}),
        reasoningEffort: reasoningEffortFor("fit_batch"),
        ...(structured
          ? { jsonSchema: buildJobFitJudgingResponseSchema() }
          : {}),
      }),
  );
  const jobIds = new Map(
    jobs.map((job, index) => [job.jobId, rest.jobs[index]!.jobId]),
  );
  return normalizeJobFitJudgments(payload, new Set(jobIds.keys())).map(
    (judgment) => ({
      ...judgment,
      jobId: jobIds.get(judgment.jobId)!,
    }),
  );
}

export async function checkResumeClaims(
  state: CompatibleClientState,
  input: ResumeClaimCheckInput,
) {
  const { fetchModelJson, reasoningEffortFor } = state;
  const { signal, timeoutMs, ...rest } = input;
  if (rest.claims.length === 0) {
    return [];
  }
  // These are reference keys, not candidate facts. Short request-local
  // IDs avoid making the checker read and repeat hundreds of opaque
  // persistence IDs. Keep their source identity alongside the complete
  // text, and restore the original IDs before any verdict is stored.
  const evidenceIds = new Map(
    rest.evidence.map((entry, index) => [String(index + 1), entry.id]),
  );
  const modelInput = {
    ...rest,
    evidence: rest.evidence.map((entry, index) => ({
      ...entry,
      id: String(index + 1),
      sourceId: entry.id,
    })),
  };
  const claimPayload = buildResumeClaimCheckPayload(modelInput);
  const { evidence, importedResume } = claimPayload;
  const systemPrompt = buildResumeClaimCheckPrompt();
  const payload = await fetchModelJson(
    "checkResumeClaims",
    systemPrompt,
    claimPayload,
    {
      conversationKey: modelConversationKeys.resumeClaimChecking(rest.evidence),
      promptCache: {
        stableSystem: systemPrompt,
        stableLead: JSON.stringify({
          evidence,
          ...(importedResume ? { importedResume } : {}),
        }).slice(0, -1),
      },
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(signal ? { signal } : {}),
      reasoningEffort: reasoningEffortFor("claim_check"),
    },
  );
  return normalizeResumeClaimChecks(payload, modelInput).map((check) => ({
    ...check,
    evidenceIds: check.evidenceIds.flatMap((id) => {
      const original = evidenceIds.get(id);
      return original === undefined ? [] : [original];
    }),
  }));
}
