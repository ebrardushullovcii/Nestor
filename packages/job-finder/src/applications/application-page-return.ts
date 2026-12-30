import type { ApplicationContinuationPage } from "./application-continuation-page-state";
import type { applicationIdentity } from "./application-identity";
import type { ApplicationRow, NeedsYouTask } from "@nestor/contracts";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { waitFor } from "./application-step-runner";

type ResumeApplicationAccessPageInput = {
  reviewRefill: boolean;
  page: ApplicationContinuationPage;

  siteStep: NeedsYouTask | undefined;
  personSend: boolean;

  deps: ApplicationServiceDeps;
  row: ApplicationRow;
  identity: ReturnType<typeof applicationIdentity>;
  current: (row: ApplicationRow) => boolean;
  signal: AbortSignal;
  target: string;
  instructions: string[];
};

export function* resumeApplicationAccessPage(
  state: ResumeApplicationAccessPageInput,
) {
  const {
    reviewRefill,

    siteStep,
    personSend,

    deps,
    row,
    identity,
    current,
    signal,
    target,
    instructions,
  } = state;

  // The address recorded on a review card survives the browser process.
  // Only an actual binding transfer makes this a continuation of a live tab.
  if (reviewRefill && !state.page.keptPage && state.page.startingUrl)
    state.page.reopenFromAddress = true;
  if (siteStep && !state.page.keptPage && !personSend) {
    // A task reopened by the person can carry their completed challenge,
    // but never proves earlier files and answers survived. A recorded
    // address alone is a fresh visit and has no page binding to require.
    const claimed =
      state.page.reopenedAccessPage ||
      (yield* waitFor(
        deps.claimReopenedAccessPage?.(row, siteStep.id, identity.resultId),
      ));
    if (!current(row) || signal.aborted) return;
    if (claimed) state.page.startingUrl ??= target;
    state.page.reopenFromAddress = !claimed && !!state.page.startingUrl;
    instructions.push(
      claimed
        ? "The person reopened this step and handed this tab back. Inspect the current page for their changes. Earlier answers and uploads may be missing."
        : "The earlier tab is gone. This is a fresh visit. Check what the page retained before continuing.",
    );
  }
  if (siteStep && state.page.keptPage && !personSend) {
    instructions.push(
      "Inspect this application’s current tab before navigating. The person may have completed the step here or signed in on another tab at this site. Preserve edits and uploads. If this tab still shows an old sign-in screen, check the session from this job’s own posting as needed.",
    );
  }
  return true;
}
