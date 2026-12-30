import type {
  ApplyExecutionResult,
  CheckUncertainSendResult,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { bindReceiptCheckPage } from "./receipt-check-page";
import type { createReceiptCheckBrowserFlow } from "./receipt-check-browser-flow";

export function* runReceiptCheckBrowserFlow(state: {
  runCheckFlow: NonNullable<
    ReturnType<typeof createReceiptCheckBrowserFlow>
  >["runCheckFlow"];
  usedRetainedPage: NonNullable<
    ApplicationStepResult<ReturnType<typeof bindReceiptCheckPage>>
  >["usedRetainedPage"];
  isDetachedPreparedPageError: (error: unknown) => boolean;
  signal: AbortSignal;
  checkedReceipt: SubmissionOutcomeRecord | null;
  superseded: () => CheckUncertainSendResult | null;
}) {
  const { runCheckFlow, isDetachedPreparedPageError, signal, superseded } =
    state;

  let result: ApplyExecutionResult;
  try {
    result = yield* waitFor(runCheckFlow(state.usedRetainedPage));
  } catch (error) {
    if (
      state.usedRetainedPage &&
      isDetachedPreparedPageError(error) &&
      !signal.aborted &&
      !state.checkedReceipt &&
      !superseded()
    ) {
      state.usedRetainedPage = false;
      result = yield* waitFor(runCheckFlow(false));
    } else {
      throw error;
    }
  }
  return { result };
}
