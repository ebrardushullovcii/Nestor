import {
  safePageUrl,
  pressControls,
  isSameForm,
  isSendControl,
} from "./send-evidence";
import { scopeConflictsWithPress } from "../attachments/post-verification-attachments";
import type { PressControl } from "../run/run-records";
import type { ApplyRun } from "../run/apply-run";
import {
  verificationControl,
  observedVerificationForm,
} from "./verification-form";
import type { ApplyFormObservation } from "../../page/page-types";
import { auxiliaryTab } from "../../page/page-view";

// A model may cite either the tool call or the sendCallId returned for
// that press. They identify the same event, including its form snapshot.
export function ledgerIdFor(run: ApplyRun, id: string) {
  return run.pressedSends.has(id) ? id : (run.sendToolCalls.get(id) ?? id);
}

export function openSendForPress(
  run: ApplyRun,
  observation: ApplyFormObservation,
  ref: string,
  purpose: "continuation" | "uncertain",
) {
  if (run.receiptOnly && purpose === "continuation") return undefined;
  const tabId = auxiliaryTab(observation)?.id;
  if (tabId && purpose === "continuation") return undefined;
  const control = pressControls(observation).find((entry) => entry.ref === ref);
  if (!control) return undefined;
  return [...run.pressedSends].reverse().find(([id, press]) => {
    const outcome = run.sendDecisions.get(id);
    if (press.tabId !== tabId) return false;
    const matchesForm = (form: { url: string | null; control: PressControl }) =>
      safePageUrl(observation.url) === safePageUrl(form.url) &&
      isSameForm(control, form.control);
    if (purpose === "continuation") {
      if (outcome === "waiting") {
        if (matchesForm(press.verificationForm ?? press)) return true;
        const code = verificationControl(observation);
        const expectedForm = press.verificationForm ?? press;
        if (
          code &&
          safePageUrl(observation.url) === safePageUrl(expectedForm.url) &&
          isSameForm(control, code) &&
          !scopeConflictsWithPress(code, expectedForm.control)
        ) {
          return true;
        }
        return false;
      }
      const verification =
        outcome === "uncertain"
          ? observedVerificationForm(observation, press)
          : undefined;
      return (
        verification &&
        isSameForm(control, verification.control) &&
        [...observation.actions, ...observation.clickables].some(
          (action) => action.ref === ref,
        )
      );
    }
    return (
      outcome === "uncertain" &&
      safePageUrl(observation.url) === safePageUrl(press.url) &&
      isSendControl(control, press.control)
    );
  })?.[0];
}
