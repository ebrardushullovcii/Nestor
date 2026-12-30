import type { ApplicationContinuationPage } from "./application-continuation-page-state";
import type { applicationIdentity } from "./application-identity";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ApplicationRow, NeedsYouTask } from "@nestor/contracts";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { verifyApplicationPreparedResume } from "./prepared-resume-verification";
import type { transferPriorApplicationPage } from "./application-page-transfer";

type RecordApplicationPageTransferInput = {
  current: (row: ApplicationRow) => boolean;
  row: ApplicationRow;
  signal: AbortSignal;
  transferred: NonNullable<
    ApplicationStepResult<ReturnType<typeof transferPriorApplicationPage>>
  >["transferred"];
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof verifyApplicationPreparedResume>>
  >["previous"];
  sourceAttempt: number;
  page: ApplicationContinuationPage;
  browser: BrowserSessionRuntime;
  identity: ReturnType<typeof applicationIdentity>;

  siteStep: NeedsYouTask | undefined;
  target: string;
};

export function* recordApplicationPageTransfer(
  state: RecordApplicationPageTransferInput,
) {
  const {
    current,
    row,
    signal,
    transferred,
    sourceAttempt,
    browser,
    identity,
    siteStep,
    target,
  } = state;

  if (!current(row) || signal.aborted) return;
  // A newer failed attempt ran on a different page. Its replay and attachment claims cannot describe this older live tab.
  if (transferred && state.previous && state.previous.attempt > sourceAttempt)
    state.previous = null;
  if (transferred) {
    state.page.transferredPage =
      (yield* waitFor(
        browser
          .readApplicationPageBinding?.("target_site", identity.resultId)
          .catch(() => null),
      )) ?? null;
    state.page.startingUrl =
      state.page.transferredPage?.url ?? state.page.startingUrl;
  }
  // The person may already have advanced past verification and edited
  // the form. A GET here would discard that document before observation.
  state.page.reopenedAccessPage = Boolean(
    transferred &&
    browser.isReopenedAccessPage?.("target_site", identity.resultId),
  );
  state.page.keptPage = Boolean(transferred) && !state.page.reopenedAccessPage;
  if (transferred && siteStep) state.page.startingUrl ??= target;
  return true;
}
