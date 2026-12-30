import {
  AiBehaviorPreferenceSchema,
  ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS,
  eligibilityConflictConfirmKey,
  formatEligibilityConflictConfirmPrompt,
  type ApplicationRow,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { ApplicationServiceDeps } from "./application-service-deps";
import type { sanitizeApplicationResult } from "./application-result-evidence";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { readApplicationAdmission } from "./application-admission";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { readApplicationRunAttachments } from "./application-run-attachments";
import type { readApplicationFinalResult } from "./application-final-result";

type RecordApplicationEligibilityFollowupInput = {
  prepared: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["prepared"];
  eligibilityConflictPolicy: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["eligibilityConflictPolicy"];
  isDailyRun: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["isDailyRun"];
  deps: ApplicationServiceDeps;
  applications: ApplicationStore;
  row: ApplicationRow;
  target: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["target"];
  origin: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["origin"];
  sanitizedResult: NonNullable<
    ReturnType<typeof sanitizeApplicationResult>
  >["sanitizedResult"];
  current: (row: ApplicationRow) => boolean;
  closePage: (id: number, attempt: number) => Promise<void>;
};

export function* recordApplicationEligibilityFollowup(
  state: RecordApplicationEligibilityFollowupInput,
) {
  const {
    prepared,
    eligibilityConflictPolicy,
    isDailyRun,
    deps,
    applications,
    row,
    target,
    origin,
    sanitizedResult,
    current,
    closePage,
  } = state;

  let switchedToAlwaysApplyMidRun = false;
  if (prepared?.eligibilityConflictConfirmation) {
    const conflict = prepared.eligibilityConflictConfirmation;
    let effectiveEligibilityConflictPolicy = eligibilityConflictPolicy;
    if (!isDailyRun && effectiveEligibilityConflictPolicy === "ask_once") {
      try {
        const latestInputs = yield* waitFor(deps.readInputs());
        const latestBehavior = AiBehaviorPreferenceSchema.parse(
          latestInputs.settings.aiBehavior ?? {},
        ).applying.eligibilityConflictBehavior;
        if (
          latestBehavior === "always_apply" ||
          applications.isEligibilityConflictConfirmed(row.id)
        ) {
          effectiveEligibilityConflictPolicy = "always_apply";
          switchedToAlwaysApplyMidRun = true;
        } else if (latestBehavior === "skip") {
          effectiveEligibilityConflictPolicy = "skip";
        }
      } catch {
        // Keep the policy captured at attempt start when settings cannot be reread.
      }
    }
    if (!isDailyRun && effectiveEligibilityConflictPolicy === "ask_once") {
      const confirmKey = eligibilityConflictConfirmKey(row.id);
      function readConflictPostingOrigin() {
        return URL.parse(prepared!.finalUrl ?? target)?.origin ?? origin;
      }
      const rawConfirmOrigin = readConflictPostingOrigin();
      function readConflictConfirmationOrigin() {
        return rawConfirmOrigin === "null" ? "" : rawConfirmOrigin;
      }
      const confirmOrigin = readConflictConfirmationOrigin();
      applications.needsYou.request(
        {
          applicationId: row.id,
          attempt: row.attempt,
          fieldKey: confirmKey,
          kind: "question",
          key: confirmKey,
          scope: { siteOrigin: confirmOrigin },
          prompt: formatEligibilityConflictConfirmPrompt(conflict),
          input: "choice",
          options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
          reusePrompt: false,
          answerScope: "employer",
          askReason: {
            kind: "no_source",
            check: "eligibility_conflict_confirmation",
            eligibilityConflict: conflict,
            detail:
              sanitizedResult.detail?.trim() ||
              [conflict.requirement, conflict.applicantFact]
                .map((part) => {
                  const trimmed = part.replace(/\s+/gu, " ").trim();
                  if (!trimmed) return "";
                  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
                })
                .filter(Boolean)
                .join(" "),
          },
        },
        { reuseAnswers: false, degradeOnConflict: true },
      );
    } else if (isDailyRun || effectiveEligibilityConflictPolicy === "skip") {
      const conflictSkipReason = [
        isDailyRun
          ? "Daily skipped this job because of an eligibility requirement."
          : "Your eligibility preference is set to skip this job.",
        conflict.requirement,
        conflict.applicantFact,
      ].join(" ");
      if (
        !applications.skip(row.id, row.attempt, conflictSkipReason) &&
        current(row)
      ) {
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "failed",
          error: conflictSkipReason,
        });
      }
      yield* waitFor(closePage(row.id, row.attempt));
      return;
    }
  }
  return { switchedToAlwaysApplyMidRun };
}
