import {
  normalizeFormQuestionPrompt,
  profileTargetFitsInput,
  type ApplicationRow,
  type ApplyExecutionResult,
  type CandidateProfile,
  type JobDetail,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import { createHash } from "node:crypto";
import type { describeFormQuestion } from "../../applying/review/application-form-questions";
import {
  eligibilityQuestionContext,
  type FormQuestion,
} from "../../applying/review/application-form-questions";
import type { createFormProgress } from "../attempts/application-attempt-state";

type RecordApplicationQuestionBatchInput = {
  result: ApplyExecutionResult;
  jobs: JobStore;
  describeForRun: (
    question: FormQuestion,
  ) => ReturnType<typeof describeFormQuestion>;
  job: JobDetail;
  profile: CandidateProfile;
  applications: ApplicationStore;
  row: ApplicationRow;
  formProgress: ReturnType<typeof createFormProgress>;
  target: string;
};

export function recordApplicationQuestionBatch(
  state: RecordApplicationQuestionBatchInput,
) {
  const {
    result,
    jobs,
    describeForRun,
    job,
    profile,
    applications,
    row,
    target,
  } = state;

  const pendingBatch = result.questions.filter(
    (q) => q.status === "detected" && !q.submittedAnswer,
  );
  const sharedDetailCounts = countSharedQuestionDetails(
    pendingBatch,
    result.detail,
  );
  if (pendingBatch.length > 0) {
    jobs.transaction(() => {
      for (const question of pendingBatch) {
        const known = describeForRun(question);
        function readQuestionRequestReason() {
          const rawReason = question.askReason ?? {
            kind: "no_source" as const,
            detail: result.detail,
          };
          const rawDetail = rawReason.detail.trim();
          const duplicatedLongSummary =
            pendingBatch.length > 1 &&
            rawDetail.length > 240 &&
            (rawDetail === result.detail.trim() ||
              (sharedDetailCounts.get(rawDetail) ?? 0) > 1);
          const concisePrompt = question.prompt.replace(/\s+/gu, " ").trim();
          const conciseLabel =
            concisePrompt.length <= 120
              ? concisePrompt
              : `${concisePrompt.slice(0, 117).trimEnd()}…`;
          const description = question.description
            ?.replace(/\s+/gu, " ")
            .trim();
          const baseAskReason = duplicatedLongSummary
            ? {
                ...rawReason,
                detail:
                  description &&
                  description.length <= 240 &&
                  description !== rawDetail
                    ? description
                    : `Needs your answer for "${conciseLabel}". See the application summary for full run context.`,
              }
            : rawReason;
          const eligibility = eligibilityQuestionContext(
            question,
            job,
            profile,
          );
          const eligibilityCountry =
            eligibility?.country && /^[A-Z]{2}$/u.test(eligibility.country)
              ? eligibility.country
              : null;
          const askReason =
            eligibility && !baseAskReason.eligibilityContext
              ? {
                  ...baseAskReason,
                  eligibilityContext: {
                    kind: eligibility.kind,
                    country: eligibilityCountry,
                    fingerprint: createHash("sha256")
                      .update(
                        JSON.stringify({
                          kind: eligibility.kind,
                          country: eligibilityCountry,
                          jobId: eligibility.jobId,
                          location: eligibilityCountry
                            ? null
                            : normalizeFormQuestionPrompt(job.location),
                        }),
                      )
                      .digest("hex"),
                    jobId: eligibility.jobId,
                  },
                }
              : baseAskReason;
          // A country-scoped or job-conditional eligibility question must never
          // overwrite the global Profile sponsorship boolean.

          return {
            askReason,
            eligibility,
            eligibilityCountry,
          };
        }
        const { askReason, eligibility, eligibilityCountry } =
          readQuestionRequestReason();
        const validProfileTarget =
          question.profileTarget &&
          profileTargetFitsInput(question.profileTarget, known.input) &&
          !(
            eligibility &&
            question.profileTarget === "workEligibility.requiresVisaSponsorship"
          )
            ? question.profileTarget
            : undefined;
        applications.needsYou.request(
          {
            applicationId: row.id,
            attempt: row.attempt,
            fieldKey: question.id,
            kind: "question",
            key: known.key,
            scope: {
              ...(eligibilityCountry ? { country: eligibilityCountry } : {}),
              siteOrigin: new URL(
                question.currentFieldBinding?.pageUrl ??
                  state.formProgress.agent?.finalUrl ??
                  target,
              ).origin,
            },
            prompt: question.prompt,
            input: known.input,
            options: known.options,
            reusePrompt: known.reusePrompt,
            existingQuestionId: question.existingQuestionId,
            consolidateQuestionIds: question.consolidateQuestionIds,
            ...(question.answerScope
              ? { answerScope: question.answerScope }
              : {}),
            ...(validProfileTarget
              ? { profileTarget: validProfileTarget }
              : {}),
            ...(question.factKey ? { factKey: question.factKey } : {}),
            ...(question.sameAsTaskId
              ? { sameAsTaskId: question.sameAsTaskId }
              : {}),
            askReason: question.roleSpecific
              ? { ...askReason, roleSpecific: true }
              : askReason,
          },
          { reuseAnswers: false, degradeOnConflict: true },
        );
      }
    });
  }
}

function countSharedQuestionDetails(
  pendingBatch: ApplyExecutionResult["questions"],
  summary: string,
) {
  const sharedDetailCounts = new Map<string, number>();
  if (pendingBatch.length > 1) {
    for (const question of pendingBatch) {
      const detail = (question.askReason?.detail ?? summary).trim();
      if (detail)
        sharedDetailCounts.set(
          detail,
          (sharedDetailCounts.get(detail) ?? 0) + 1,
        );
    }
  }

  return sharedDetailCounts;
}
