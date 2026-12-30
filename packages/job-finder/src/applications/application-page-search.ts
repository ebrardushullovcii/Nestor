import { applicationIdentity } from "./application-identity";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ApplicationRow } from "@nestor/contracts";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { verifyApplicationPreparedResume } from "./prepared-resume-verification";

export function* findPriorApplicationPage(state: {
  browser: BrowserSessionRuntime;
  row: ApplicationRow;
  current: (row: ApplicationRow) => boolean;
  signal: AbortSignal;
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof verifyApplicationPreparedResume>>
  >["previous"];
}) {
  const { browser, row, current, signal, previous } = state;

  let sourceAttempt: number | null = null;
  if (browser.hasApplicationPageBinding) {
    for (let attempt = row.attempt - 1; attempt >= 1; attempt -= 1) {
      if (
        yield* waitFor(
          browser.hasApplicationPageBinding(
            "target_site",
            applicationIdentity(row.id, attempt).resultId,
          ),
        )
      ) {
        sourceAttempt = attempt;
        break;
      }
      if (!current(row) || signal.aborted) return;
    }
  } else if (
    row.attempt > 1 &&
    (!previous ||
      !["failed", "unsupported", "submitted"].includes(
        previous.execution.state,
      ))
  ) {
    // Non-native runtimes predating the binding query retain their old transfer path.
    sourceAttempt = previous?.attempt ?? row.attempt - 1;
  }
  if (!current(row) || signal.aborted) return;
  return { sourceAttempt };
}
