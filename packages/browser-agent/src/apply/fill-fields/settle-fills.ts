import { controlValueFingerprint } from "../../page/field-answers";
import { recordAgentControlWrite } from "../form-state/record-writes";
import { saveProgress } from "../observing/save-progress";
import {
  isTrackedEmployerAuxTab,
  isTrackedFormPage,
  tabScreenKey,
} from "../tabs/helper-tabs";
import {
  markEntryFailed,
  type FillBatch,
  type PendingFill,
} from "./fill-batch";
import { readPage } from "../observing/observe";
import { noteStallControl } from "../attempts/note-stall-press";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

const isReadable = (readability: ApplyFormControl["valueReadability"]) =>
  readability !== "opaque" && readability !== "unreadable";

/** Read back every answer written since the last page read, and correct its line where the page shows something else. */
export async function settlePendingFills(
  batch: FillBatch,
  alreadyObserved?: ApplyFormObservation | null,
): Promise<void> {
  const { run } = batch;
  if (batch.pendingFills.length === 0) return;
  const pending = batch.pendingFills.splice(0, batch.pendingFills.length);
  batch.pendingRefs.clear();
  const fresh = alreadyObserved ?? (await readPage(run));
  batch.pageFresh = Boolean(run.page);
  for (const fill of pending) settleFill(batch, fill, fresh);
  saveProgress(run, fresh);
}

function settleFill(
  batch: FillBatch,
  fill: PendingFill,
  fresh: ApplyFormObservation,
) {
  const { run, lines } = batch;
  recordAgentControlWrite(run, fill.before, fresh, fill.ref, {
    requireChange: false,
    fromClick: false,
  });
  const afterControl = fresh.controls.find((c) => c.ref === fill.ref);
  const readability = afterControl
    ? afterControl.valueReadability
    : fill.valueReadability;
  const redrawnNote =
    fill.plannedRef && fill.plannedRef !== fill.ref
      ? ` (planned as ${fill.plannedRef}; the page redrew that field)`
      : "";
  const revertedReason =
    fill.proposal.tool === "select" &&
    afterControl &&
    !afterControl.answered &&
    isReadable(readability)
      ? `The picker did not keep "${fill.proposal.option}" selected.`
      : undefined;
  if (isTrackedFormPage(run, fill.before)) {
    noteStallControl(run.interactionLoops, {
      beforeScreen: tabScreenKey(fill.before),
      afterScreen: tabScreenKey(fresh),
      tool: fill.proposal.tool,
      before: fill.before,
      after: isTrackedFormPage(run, fresh) ? fresh : null,
      ref: fill.ref,
      label: fill.control?.label,
      refused: revertedReason !== undefined,
      ...(revertedReason ? { reason: revertedReason } : {}),
    });
  }
  if (revertedReason) {
    markEntryFailed(batch, fill.entryNumber);
    lines[fill.lineIndex] =
      `${fill.entryNumber}. select ${fill.ref}${redrawnNote}: ${revertedReason}`;
    return;
  }
  if (!afterControl) return;
  const line = describeSettledValue(batch, fill, afterControl, readability);
  if (line)
    lines[fill.lineIndex] =
      `${fill.entryNumber}. ${fill.proposal.tool} ${fill.ref}${redrawnNote}: ${line}`;
}

function observedValue(fill: PendingFill, control: ApplyFormControl) {
  if (fill.proposal.tool === "type") return control.value;
  if (fill.proposal.tool !== "select") return undefined;
  return (
    control.selectedOptionLabel.trim() ||
    (control.selectedItems?.length
      ? control.selectedItems.join(", ").trim()
      : "") ||
    control.value
  );
}

/** What the field holds now, when it is not simply what was asked for. */
function describeSettledValue(
  { run }: FillBatch,
  fill: PendingFill,
  control: ApplyFormControl,
  readability: ApplyFormControl["valueReadability"],
): string | null {
  const { answer, label } = fill.entry;
  const requested =
    fill.proposal.tool === "type"
      ? fill.proposal.text
      : fill.proposal.tool === "select"
        ? fill.proposal.option
        : undefined;
  const observed = observedValue(fill, control);
  const valueChanged =
    observed !== undefined &&
    isReadable(readability) &&
    observed !== answer.value;
  const fingerprint = controlValueFingerprint(control);
  const unchanged =
    requested !== undefined &&
    fingerprint !== "" &&
    fill.control !== undefined &&
    controlValueFingerprint(fill.control) === fingerprint;
  if (!valueChanged && !unchanged) return null;
  const shown = observed ?? answer.value;
  const nowEmpty = !shown.trim() && Boolean(requested?.trim());
  if (
    fill.activeAuxId &&
    !isTrackedEmployerAuxTab(run, fill.before, fill.activeAuxId)
  ) {
    if (nowEmpty)
      return "Updated the auxiliary tab field; the field is now empty.";
    return unchanged
      ? "Updated the auxiliary tab field; the field value did not change."
      : "Updated the auxiliary tab field.";
  }
  const source =
    answer.sourceKind === "answer_library" || answer.sourceKind === "profile"
      ? ` Source recorded: ${answer.sourceId}.`
      : "";
  if (nowEmpty)
    return `${label} is now empty (requested ${JSON.stringify(requested)}).${fill.stateNote ?? ""}${source}`;
  const requestedNote =
    requested !== undefined && requested !== shown
      ? ` (requested ${JSON.stringify(requested)})`
      : "";
  const unchangedNote = unchanged
    ? " The field showed this same value before the write; the write did not change it."
    : "";
  return `${label} now holds ${JSON.stringify(shown)}${requestedNote}.${unchangedNote}${fill.stateNote ?? ""}${source}`;
}
