import {
  applicationPageUrl,
  ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS,
  eligibilityConflictConfirmKey,
  formatEligibilityConflictConfirmPrompt,
  normalizeEmployerKey,
} from "@nestor/contracts";
import {
  readFitCompanyApplicationHistory,
  readSameUrlSendLedgerMatches,
  readSavedCountryOptionFallbacks,
  readSavedFitAnswers,
} from "@nestor/db/applications";
import {
  createResumeListingReader,
  PostingClosedError,
  PostingIneligibleError,
  PostingMismatchError,
} from "../resumes/read-resume-listing";
import { createBrowserPostingReader } from "../job-search/browser-listing-read";
import { readPriorApplicationVerdict } from "./prior-application-verdict";
import { waitFor } from "./application-step-runner";

import type { RefreshApplicationPostingAndResumeInput } from "./application-posting-refresh-input";

export function* readLiveApplicationPosting(
  state: RefreshApplicationPostingAndResumeInput,
) {
  const {
    jobs,
    resumes,
    browser,
    deps,
    getHttpPageReader,
    row,
    eligibilityConflictPolicy,
    signal,
  } = state;
  try {
    state.job = yield* waitFor(
      createResumeListingReader({
        store: jobs,
        resumes,
        ...(browser.runAgentDiscovery
          ? {
              readPosting: createBrowserPostingReader({
                browserRuntime: browser,
                aiClient: deps.aiClient,
                readInputs: () => deps.readInputs(),
                readHttpPage: getHttpPageReader(),
                readCompanyHistory: (company) =>
                  readFitCompanyApplicationHistory(jobs, [company]).get(
                    normalizeEmployerKey(company),
                  ),
                readSameUrlSendLedgerMatches: (urls) =>
                  readSameUrlSendLedgerMatches(jobs, {
                    urls,
                    excludeApplicationId: row.id,
                  }),
                readSavedAnswers: () => readSavedFitAnswers(jobs),
                readCountryOptionFallbacks: (currentCountry) =>
                  readSavedCountryOptionFallbacks(jobs, currentCountry),
                resolveEligibilityConflictPolicy: () =>
                  eligibilityConflictPolicy,
                readPriorApplication: readPriorApplicationVerdict({
                  jobs,
                  row,
                }),
              }),
            }
          : {}),
      })(state.job, signal, {
        fallbackToSavedOnReadError: true,
      }),
    );
  } catch (error) {
    return handlePostingRefreshFailure(state, error);
  }
  return true;
}

function handlePostingRefreshFailure(
  state: RefreshApplicationPostingAndResumeInput,
  error: unknown,
) {
  const { signal, current, row, applications } = state;
  if (error instanceof PostingClosedError) {
    signal.throwIfAborted();
    if (!current(row)) return;
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "closed",
      error: error.message,
    });
    return;
  } else if (error instanceof PostingIneligibleError) {
    signal.throwIfAborted();
    if (!current(row)) return;
    return handlePostingEligibilityConflict(state, error);
  } else if (error instanceof PostingMismatchError) {
    signal.throwIfAborted();
    if (!current(row)) return;
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "failed",
      error: error.message,
    });
    return;
  } else {
    throw error;
  }
}

function handlePostingEligibilityConflict(
  state: RefreshApplicationPostingAndResumeInput,
  error: PostingIneligibleError,
) {
  const {
    row,
    applications,
    eligibilityConflictPolicy,
    isDailyRun,
    current,
    waiting,
  } = state;
  const isConfirmableConflict =
    error.postingResult.category === "place" ||
    (error.postingResult.category === "person_exclusion" &&
      error.exclusionKind === "language");
  if (
    isConfirmableConflict &&
    !isDailyRun &&
    eligibilityConflictPolicy === "always_apply"
  ) {
    // The person already authorized applying with honest answers on
    // this selection; keep the saved listing so Apply can open the
    // live form rather than skipping on a pre-writer place/language
    // verdict.
    return true;
  } else if (
    isConfirmableConflict &&
    !isDailyRun &&
    eligibilityConflictPolicy === "ask_once"
  ) {
    const confirmKey = eligibilityConflictConfirmKey(row.id);
    const rawOrigin =
      URL.parse(applicationPageUrl(state.job))?.origin ??
      URL.parse(state.job.url)?.origin ??
      "";
    const targetOrigin = rawOrigin === "null" ? "" : rawOrigin;
    applications.needsYou.request(
      {
        applicationId: row.id,
        attempt: row.attempt,
        fieldKey: confirmKey,
        kind: "question",
        key: confirmKey,
        scope: { siteOrigin: targetOrigin },
        prompt: formatEligibilityConflictConfirmPrompt({
          requirement: error.postingResult.reason,
        }),
        input: "choice",
        options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
        reusePrompt: false,
        answerScope: "employer",
        askReason: {
          kind: "no_source",
          check: "eligibility_conflict_confirmation",
          eligibilityConflict: {
            kind: error.exclusionKind === "language" ? "language" : "place",
            requirement: error.postingResult.reason,
          },
          detail: error.message,
        },
      },
      { reuseAnswers: false, degradeOnConflict: true },
    );
    if (applications.getApplication(row.id)?.state === "needs_you") {
      waiting.set(row.id, row.attempt);
    }
    return;
  } else {
    if (!applications.skip(row.id, row.attempt, error.message) && current(row))
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "failed",
        error: error.message,
      });
    return;
  }
}
