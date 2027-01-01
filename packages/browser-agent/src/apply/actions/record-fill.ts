import { controlValueFingerprint } from "../../page/field-answers";
import type { ApplyExecutionOutcome } from "./execution";
import type { ApplyProposal } from "../types";
import type { DeferredFillRecord } from "../run/run-records";
import type { ApplyRun } from "../run/apply-run";
import { fieldKeyFor } from "../form-state/field-keys";
import { recordFormWrite } from "../form-state/record-writes";
import { isTrackedEmployerAuxTab } from "../tabs/helper-tabs";
import { observe } from "../observing/observe";
import type { ApplyFormObservation } from "../../page/page-types";

/** Remember an answer the page took, and tell the model what the field holds now. */
export function recordFill(
  run: ApplyRun,
  input: {
    before: ApplyFormObservation;
    outcome: Extract<ApplyExecutionOutcome, { kind: "filled" }>;
    onDeferredFill: ((record: DeferredFillRecord) => void) | undefined;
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
    deferredFill: boolean;
    activeAux:
      | {
          id: string;
          url: string;
          title: string;
          active: boolean;
          primary: boolean;
        }
      | undefined;
  },
) {
  const { before, outcome, onDeferredFill, proposal, activeAux } = input;
  let { deferredFill } = input;
  let content: string;
  const control = before.controls.find((c) => c.ref === outcome.filled.ref);
  const fieldKey = control
    ? fieldKeyFor(run, before, control)
    : outcome.filled.ref;
  const entry = { ...outcome.filled, fieldKey };
  const isDeferred = Boolean(outcome.observationDeferred && onDeferredFill);
  const afterControl = isDeferred
    ? undefined
    : outcome.observation.controls.find((c) => c.ref === entry.ref);
  const searchQueryOnly =
    proposal.tool === "type" &&
    !!proposal.text.trim() &&
    afterControl?.selectedItems?.length === 0 &&
    afterControl.value.trim().length > 0;
  if (!searchQueryOnly) {
    recordFormWrite(run, {
      observation: before,
      control,
      fieldKey,
      entry,
      deliberatelyCleared:
        (proposal.tool === "type" && !proposal.text.trim()) ||
        (proposal.tool === "set_checkbox" && !proposal.checked),
      nonReadable:
        outcome.valueReadability === "opaque" ||
        outcome.valueReadability === "unreadable",
    });
  }
  if (
    isDeferred &&
    (proposal.tool === "type" ||
      proposal.tool === "select" ||
      proposal.tool === "set_checkbox")
  ) {
    deferredFill = true;
    onDeferredFill!({
      before,
      proposal,
      ref: entry.ref,
      entry,
      control,
      valueReadability: outcome.valueReadability,
      stateNote: outcome.stateNote,
      activeAuxId: activeAux?.id,
    });
  } else {
    // The write supplies provenance. The ensuing observation can still
    // reflect a different value if the site changed or cleared the field.
    observe(run, outcome.observation);
  }
  const requestedValue =
    proposal.tool === "type"
      ? proposal.text
      : proposal.tool === "select"
        ? proposal.option
        : undefined;
  const requested =
    requestedValue !== undefined && requestedValue !== entry.answer.value
      ? ` (requested ${JSON.stringify(requestedValue)})`
      : "";
  // Exact sameness only: the write left the field as it was.
  const unchangedFp =
    control && afterControl ? controlValueFingerprint(afterControl) : "";
  const unchanged =
    requestedValue !== undefined &&
    unchangedFp !== "" &&
    control !== undefined &&
    controlValueFingerprint(control) === unchangedFp
      ? " The field showed this same value before the write; the write did not change it."
      : "";
  content =
    activeAux && !isTrackedEmployerAuxTab(run, before, activeAux.id)
      ? outcome.valueReadability === "opaque"
        ? "Updated the auxiliary tab field; its visible label could not be read."
        : outcome.valueReadability === "unreadable"
          ? "Updated the auxiliary tab field; the selection could not be read back."
          : searchQueryOnly
            ? "Entered search text in the auxiliary tab field; nothing selected yet."
            : !entry.answer.value.trim() && requestedValue?.trim()
              ? "Updated the auxiliary tab field; the field is now empty."
              : unchanged
                ? "Updated the auxiliary tab field; the field value did not change."
                : "Updated the auxiliary tab field."
      : outcome.valueReadability === "opaque"
        ? `${entry.label} holds an opaque internal value whose visible label could not be read${requestedValue !== undefined ? ` (requested ${JSON.stringify(requestedValue)})` : ""}.${outcome.stateNote ?? ""}`
        : outcome.valueReadability === "unreadable"
          ? `${entry.label} selection could not be read back from the custom control${requestedValue !== undefined ? ` (requested ${JSON.stringify(requestedValue)})` : ""}.${outcome.stateNote ?? ""}`
          : searchQueryOnly
            ? `${entry.label} has search text ${JSON.stringify(afterControl.value.trim())}; nothing selected yet.${outcome.stateNote ?? ""}`
            : !entry.answer.value.trim() && requestedValue?.trim()
              ? `${entry.label} is now empty (requested ${JSON.stringify(requestedValue)}).${outcome.stateNote ?? ""}`
              : `${entry.label} now holds ${JSON.stringify(entry.answer.value)}${requested}.${unchanged}${outcome.stateNote ?? ""}`;
  if (
    entry.answer.sourceKind === "answer_library" ||
    entry.answer.sourceKind === "profile"
  )
    content += ` Source recorded: ${entry.answer.sourceId}.`;
  return { deferredFill, content };
}
