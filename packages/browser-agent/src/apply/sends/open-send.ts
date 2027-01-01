import { safePageUrl } from "./send-evidence";
import { scopeConflictsWithPress } from "../attachments/post-verification-attachments";
import type { ApplyFormObservation } from "../types";
import type { PressControl } from "../run/run-records";
import type { ApplyRun } from "../run/apply-run";
import { auxiliaryTab } from "../tabs/helper-tabs";
import {
  pressControls,
  isSameForm,
  isSendControl,
  verificationControl,
  observedVerificationForm,
} from "./verification-form";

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
  const tabId = auxiliaryTab(run, observation)?.id;
  if (tabId && purpose === "continuation") return undefined;
  const control = pressControls(run, observation).find(
    (entry) => entry.ref === ref,
  );
  if (!control) return undefined;
  return [...run.pressedSends].reverse().find(([id, press]) => {
    const outcome = run.sendDecisions.get(id);
    if (press.tabId !== tabId) return false;
    const matchesForm = (form: { url: string | null; control: PressControl }) =>
      safePageUrl(observation.url) === safePageUrl(form.url) &&
      isSameForm(run, control, form.control);
    if (purpose === "continuation") {
      if (outcome === "waiting") {
        if (matchesForm(press.verificationForm ?? press)) return true;
        const code = verificationControl(run, observation);
        const expectedForm = press.verificationForm ?? press;
        if (
          code &&
          safePageUrl(observation.url) === safePageUrl(expectedForm.url) &&
          isSameForm(run, control, code) &&
          !scopeConflictsWithPress(code, expectedForm.control)
        ) {
          return true;
        }
        return false;
      }
      const verification =
        outcome === "uncertain"
          ? observedVerificationForm(run, observation, press)
          : undefined;
      return (
        verification &&
        isSameForm(run, control, verification.control) &&
        [...observation.actions, ...observation.clickables].some(
          (action) => action.ref === ref,
        )
      );
    }
    return (
      outcome === "uncertain" &&
      safePageUrl(observation.url) === safePageUrl(press.url) &&
      isSendControl(run, control, press.control)
    );
  })?.[0];
}
