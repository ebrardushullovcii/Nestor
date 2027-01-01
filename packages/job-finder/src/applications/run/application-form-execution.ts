import type { ApplyExecutionResult } from "@nestor/contracts";

import type { ExecuteApplicationFormInput } from "./application-form-execution-input";
import { buildExecutionFormInput } from "../preparation/application-form-preparation";
export async function executeApplicationForm(
  state: ExecuteApplicationFormInput,
) {
  const {
    executeApplicationFlow,
    signal,
    persistProgressAndConfirmedUsage,
    settleOpenPresses,
  } = state;

  let result: ApplyExecutionResult;
  try {
    result = await executeApplicationFlow(
      "target_site",
      buildExecutionFormInput(state),
      {
        signal,
      },
    );
  } finally {
    persistProgressAndConfirmedUsage();
    // A Stop reaches the press through its signal, and the press records
    // its own outcome; only a run that ended by itself leaves one open.
    if (!signal.aborted) await settleOpenPresses();
  }
  return { result };
}
