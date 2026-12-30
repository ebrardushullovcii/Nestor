import type {
  ApplyExecutionResult,
  CheckUncertainSendResult,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { bindReceiptCheckPage } from "./receipt-check-page";
import type { createReceiptCheckBrowserFlow } from "./receipt-check-browser-flow";

export async function runReceiptCheckBrowserFlow(state: {
  runCheckFlow: NonNullable<
    ReturnType<typeof createReceiptCheckBrowserFlow>
  >["runCheckFlow"];
  usedRetainedPage: NonNullable<
    Awaited<ReturnType<typeof bindReceiptCheckPage>>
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
    result = await runCheckFlow(state.usedRetainedPage);
  } catch (error) {
    if (
      state.usedRetainedPage &&
      isDetachedPreparedPageError(error) &&
      !signal.aborted &&
      !state.checkedReceipt &&
      !superseded()
    ) {
      state.usedRetainedPage = false;
      result = await runCheckFlow(false);
    } else {
      throw error;
    }
  }
  return { result };
}
