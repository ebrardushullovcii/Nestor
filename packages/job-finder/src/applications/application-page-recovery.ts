import { applicationIdentity } from "./application-identity";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ApplicationRow } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { transferPriorApplicationPage } from "./application-page-transfer";

type RecoverPriorApplicationPageInput = {
  browser: BrowserSessionRuntime;
  sourceKey: NonNullable<
    ApplicationStepResult<ReturnType<typeof transferPriorApplicationPage>>
  >["sourceKey"];
  current: (row: ApplicationRow) => boolean;
  row: ApplicationRow;
  signal: AbortSignal;
  sourceAttempt: number;
  identity: ReturnType<typeof applicationIdentity>;
  applications: ApplicationStore;
};

export function* recoverPriorApplicationPage(
  state: RecoverPriorApplicationPageInput,
) {
  const {
    browser,
    sourceKey,
    current,
    row,
    signal,
    sourceAttempt,
    identity,
    applications,
  } = state;

  const sourcePageState = yield* waitFor(
    browser
      .getApplicationPageState?.("target_site", sourceKey)
      .catch(() => null),
  );
  if (sourcePageState?.state === "reopenable") {
    // A saved/hibernated snapshot with no live open tab cannot hold a
    // person's Send press. Release the failed snapshot and fall through
    // to fresh preparation or prepared-snapshot replay.
    yield* waitFor(
      browser
        .releaseApplicationPageBinding?.("target_site", sourceKey)
        .catch(() => undefined),
    );
    if (!current(row) || signal.aborted) return;
    let remaining: number | null = null;
    for (let attempt = sourceAttempt - 1; attempt >= 1; attempt -= 1) {
      const live = yield* waitFor(
        browser.hasApplicationPageBinding?.(
          "target_site",
          applicationIdentity(row.id, attempt).resultId,
        ),
      );
      if (!current(row) || signal.aborted) return;
      if (live) {
        remaining = attempt;
        break;
      }
    }
    return { remaining };
  }
  const adopted = yield* waitFor(
    browser
      .adoptApplicationPageOwnership?.(
        "target_site",
        sourceKey,
        identity.resultId,
      )
      .catch(() => false),
  );
  if (!current(row) || signal.aborted) return;
  if (!adopted) {
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "failed",
      error:
        "The earlier application page is still open and a send may have been pressed there. Check the site before continuing. Nestor has not opened or sent another application.",
    });
    return;
  }
  applications.finishPreparation({
    id: row.id,
    attempt: row.attempt,
    state: "failed",
    error:
      "Nestor could not attach automation to the retained application page. The page and recorded answers are kept. Retry when the connection is available.",
  });
  return;
}
