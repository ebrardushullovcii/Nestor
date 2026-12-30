import type { ApplyExecutionResult } from "@nestor/contracts";
import { waitFor } from "./application-step-runner";

import type { ExecuteApplicationFormInput } from "./application-form-execution-input";
import { buildExecutionFormInput } from "./application-form-preparation";
export function* executeApplicationForm(state: ExecuteApplicationFormInput) {
  const {
    executeApplicationFlow,
    signal,
    persistProgressAndConfirmedUsage,
    settleOpenPresses,
  } = state;

  let result: ApplyExecutionResult;
  try {
    result = yield* waitFor(
      executeApplicationFlow("target_site", buildExecutionFormInput(state), {
        signal,
      }),
    );
  } finally {
    persistProgressAndConfirmedUsage();
    // A Stop reaches the press through its signal, and the press records
    // its own outcome; only a run that ended by itself leaves one open.
    if (!signal.aborted) yield* waitFor(settleOpenPresses());
  }
  return { result };
}
