import { applicationIdentity } from "./application-identity";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ApplicationRow } from "@nestor/contracts";
import { waitFor } from "./application-step-runner";

export function* findOlderApplicationPageAfterTransfer(state: {
  sourceAttempt: number;
  browser: BrowserSessionRuntime;
  row: ApplicationRow;
  current: (row: ApplicationRow) => boolean;
  signal: AbortSignal;
}) {
  const { sourceAttempt, browser, row, current, signal } = state;

  let remaining: number | null = null;
  for (let attempt = sourceAttempt - 1; attempt >= 1; attempt -= 1) {
    const live = yield* waitFor(
      browser.hasApplicationPageBinding!(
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
