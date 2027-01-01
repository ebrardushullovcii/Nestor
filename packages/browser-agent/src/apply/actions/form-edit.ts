import type { ApplyExecutionOutcome } from "./execution";
import {
  isApplicantAnswerControl,
  isBackingChoiceControl,
} from "../form-state/step-receipts";
import type { ApplyProposal } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { fieldKeyFor } from "../form-state/field-keys";
import { getOrCreateAuxTabForm, isPrivateAuxTab } from "../tabs/helper-tabs";
import { isSameAuxiliaryApplicationRoute } from "../tabs/tab-upload-state";
import type { ApplyFormObservation } from "../../page/page-types";
import { pressControls, isSameForm } from "../sends/send-evidence";
import { auxiliaryTab } from "../../page/page-view";

/** A fresh edit belongs to the current form; a refused one keeps the answer the site showed last. */
export function noteFormEdit(
  run: ApplyRun,
  input: {
    outcome: Extract<
      ApplyExecutionOutcome,
      {
        kind:
          | "observed"
          | "read"
          | "filled"
          | "attached"
          | "moved"
          | "refused"
          | "ready_to_send";
      }
    >;
    before: ApplyFormObservation;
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
  },
) {
  const { outcome, before, proposal } = input;
  // A fresh edit belongs to the current form, even while a previous
  // press is still open in the ledger.
  if (outcome.kind === "attached") {
    const activeAux = auxiliaryTab(before);
    if (!activeAux) {
      run.sendingForm = null;
      run.lastPrimaryPreActionSnapshot = null;
      run.lastClosedAuxPreActionSnapshot = null;
    } else if (run.sendingAuxiliaryTab?.tabId === activeAux.id)
      run.sendingAuxiliaryTab = null;
  }
  if (
    outcome.kind === "refused" &&
    proposal.tool === "type" &&
    proposal.text.trim()
  ) {
    const activeAux = auxiliaryTab(before);
    if (!activeAux || !isPrivateAuxTab(run, before, activeAux.id)) {
      const targetBucket = activeAux
        ? getOrCreateAuxTabForm(run, activeAux.id)
        : run.primaryBucket;
      const control = before.controls.find((c) => c.ref === proposal.ref);
      const fieldKey = control
        ? fieldKeyFor(run, before, control)
        : proposal.ref;
      const latest = targetBucket.reviewFilled.get(fieldKey);
      if (
        latest &&
        (!control ||
          (isApplicantAnswerControl(control) &&
            !isBackingChoiceControl(control, before.controls)))
      ) {
        targetBucket.siteRejectedFilled.set(fieldKey, latest);
      }
    }
  }
}

/** Whether this step only left a page the model was browsing; its filters are then no answers. */
export function forgetBrowsedPage(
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
    before: ApplyFormObservation;
    outcome: Extract<
      ApplyExecutionOutcome,
      {
        kind:
          | "observed"
          | "read"
          | "filled"
          | "attached"
          | "moved"
          | "refused"
          | "ready_to_send";
      }
    >;
    thenContinue: boolean;
  },
) {
  const { proposal, before, outcome, thenContinue } = input;
  // Browsing to a posting is not advancing a form. A shared origin alone
  // would carry directory defaults and filter edits into the send receipt.
  const action =
    proposal.tool === "click"
      ? pressControls(before).find((control) => control.ref === proposal.ref)
      : undefined;
  const formAction =
    action &&
    (action.formIndex !== undefined || action.scopeKey) &&
    before.controls.some((control) => isSameForm(control, action));
  const leftBrowsingPage =
    outcome.kind === "moved" &&
    !auxiliaryTab(before) &&
    !auxiliaryTab(outcome.observation) &&
    !run.sendingForm &&
    !outcome.openSendPress &&
    !thenContinue &&
    !before.step.label &&
    before.step.index === null &&
    !formAction &&
    Boolean(before.url && outcome.observation.url) &&
    !isSameAuxiliaryApplicationRoute(before.url, outcome.observation.url);
  if (leftBrowsingPage) {
    run.reviewFilled.clear();
    run.reviewLabels.clear();
    run.observedFields.clear();
    run.fieldOwners.clear();
    run.siteRejectedFilled.clear();
  }
  return leftBrowsingPage;
}
