import type { AgentLoopToolOutcome } from "@nestor/agent-runtime";
import type { ApplicationAfterPressObservation } from "@nestor/contracts";
import type { ApplyExecutionOutcome } from "../policy-executor";
import type { ApplyFormObservation } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { saveAfterPress } from "../sends/after-press";
import { describeView } from "../page/describe-view";
import { readPage } from "../page/read-page";

/** Press again for a send that is still open, such as a second confirmation. */
export async function continueOpenSend(
  run: ApplyRun,
  input: {
    callId: string;
    continuingSend: string;
    outcome: Extract<ApplyExecutionOutcome, { kind: "ready_to_send" }>;
  },
) {
  const { callId, continuingSend, outcome } = input;
  run.sendToolCalls.set(callId, continuingSend);
  run.pageObservationFresh = false;
  const result = await run.config.hands.clickElement(outcome.finalActionRef, {
    applicationSend: true,
  });
  let afterPress: ApplyFormObservation | null = null;
  let facts: ApplicationAfterPressObservation | undefined;
  try {
    afterPress = await readPage(run, continuingSend);
  } finally {
    facts = saveAfterPress(
      run,
      continuingSend,
      "submit_application",
      result.clickFacts?.requestsAfterClick ?? [],
      afterPress,
    );
  }
  return {
    stop: {
      kind: "ok",
      status: result.ok ? "done" : "failed",
      progress: result.ok,
      content: `Continued sendCallId=${continuingSend}. Press result: ${result.ok ? result.observedValue : result.error}. After-press facts: ${JSON.stringify(facts && { ...facts, pageText: undefined })}. Inspect the page and record the outcome on that sendCallId.\n\n${run.page ? describeView(run, run.page) : "Page unavailable."}`,
    } satisfies AgentLoopToolOutcome,
  };
}
