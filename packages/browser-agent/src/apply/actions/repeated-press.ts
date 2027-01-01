import type { AgentLoopToolOutcome } from "@nestor/agent-runtime";
import type { ApplyProposal } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { verificationControl } from "../sends/verification-form";
import { openSendForPress } from "../sends/open-send";
import { describeView } from "../observing/describe-view";
import type { ApplyFormObservation } from "../../page/page-types";
import { pressControls, isSameForm } from "../sends/send-evidence";
import { auxiliaryTab } from "../../page/page-view";

/** A press that would repeat a send, or that a check-only run may not make, is answered instead of made. */
export function refuseRepeatedPress(
  run: ApplyRun,
  input: {
    proposal: Extract<
      ApplyProposal,
      {
        tool:
          | "observe"
          | "inspect_pickers"
          | "read_text"
          | "navigate"
          | "follow_link"
          | "click"
          | "type"
          | "select"
          | "set_checkbox"
          | "upload"
          | "scroll"
          | "wait"
          | "go_back"
          | "submit_application";
      }
    >;
    callId: string;
    before: ApplyFormObservation;
    includePage: boolean;
  },
): AgentLoopToolOutcome | null {
  const { proposal, callId, before, includePage } = input;
  const usedClick =
    proposal.tool === "click" ? run.sendToolCalls.get(callId) : undefined;
  if (usedClick)
    return {
      kind: "ok",
      content: `This tool call already belongs to sendCallId=${usedClick}. Inspect the page and record its outcome on that sendCallId.\n\n${describeView(run, before)}`,
    };
  if (run.receiptOnly && proposal.tool === "click" && !auxiliaryTab(before)) {
    const code = verificationControl(before);
    const clicked = pressControls(before).find(
      (entry) => entry.ref === proposal.ref,
    );
    const isVerificationFormAction =
      Boolean(code && clicked && isSameForm(clicked, code)) &&
      [...before.actions, ...before.clickables].some(
        (action) => action.ref === proposal.ref,
      );
    const matchesUncertainSend = Boolean(
      openSendForPress(run, before, proposal.ref, "uncertain"),
    );
    if (isVerificationFormAction || matchesUncertainSend) {
      return {
        kind: "ok",
        status: "failed",
        content: `Verification-only check: do not submit, re-send, or press a verification continuation control. Inspect the employer site and signed-in mailbox, then call record_send_investigation and record_send_outcome.${includePage ? `\n\n${describeView(run, before)}` : ""}`,
      };
    }
  }
  if (
    proposal.tool === "click" &&
    !openSendForPress(run, before, proposal.ref, "continuation")
  ) {
    const uncertainSend = openSendForPress(
      run,
      before,
      proposal.ref,
      "uncertain",
    );
    if (uncertainSend)
      return {
        kind: "ok",
        status: "failed",
        content: `Send ledger: sendCallId=${uncertainSend} remains uncertain. Inspect the employer site or mailbox and record its outcome. If you decide to press Send again, use submit_application so the new press gets its own intent.${includePage ? `\n\n${describeView(run, before)}` : ""}`,
      };
  }
  return null;
}
