import { trackUpload } from "../timing/apply-clock";
import { screenKey } from "../form-state/form-replay";
import {
  currentUploadControl,
  describeUnconfirmedUploadResult,
} from "../attachments/attachment-facts";
import { buildAuxiliaryAttachmentReceiptMeta } from "../tabs/tab-attachments";
import type { ApplyExecutionOutcome } from "./execution";
import type { ApplyProposal } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { fieldKeyFor } from "../form-state/field-keys";
import {
  getOrCreateAuxTabForm,
  isPrivateAuxTab,
  auxiliaryPrivacy,
} from "../tabs/helper-tabs";
import { observe } from "../observing/observe";
import { buildTrackedAttemptedAttachment } from "../attachments/tracked-attachment";
import {
  buildSameNameReplacementBaseline,
  clearSupersededAttachmentsOnUpload,
} from "../attachments/replaced-uploads";
import { supersedeAuxiliarySlotOnUpload } from "../tabs/tab-form";
import { countPositiveNonEditableFileMentionsBySurface } from "../attachments/files-on-page";
import type { ApplyFormObservation } from "../../page/page-types";
import { auxiliaryTab } from "../../page/page-view";

/** Remember an attached file, and tell the model whether the page shows it. */
export function recordAttachment(
  run: ApplyRun,
  input: {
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
    outcome: Extract<ApplyExecutionOutcome, { kind: "attached" }>;
  },
) {
  const { before, proposal, outcome } = input;
  const activeAux = auxiliaryTab(before);
  const control =
    ("ref" in proposal
      ? before.controls.find((c) => c.ref === proposal.ref)
      : undefined) ??
    (outcome.attachedControlRef
      ? (before.controls.find(
          (c) => c.kind === "file" && c.ref === outcome.attachedControlRef,
        ) ??
        outcome.observation.controls.find(
          (c) => c.kind === "file" && c.ref === outcome.attachedControlRef,
        ))
      : undefined);
  const defaultFieldKey = control
    ? fieldKeyFor(run, before, control)
    : `${screenKey(before)}|dropzone:${"ref" in proposal ? proposal.ref : "0"}|${outcome.attachment.controlLabel}`;
  const auxPrivacy = activeAux
    ? auxiliaryPrivacy(run, before, activeAux.id)
    : undefined;
  const auxMeta =
    activeAux && auxPrivacy
      ? buildAuxiliaryAttachmentReceiptMeta({
          isolateReceipt: auxPrivacy.isolateReceipt,
          privateMailbox: auxPrivacy.privateMailbox,
          primaryUrl: auxPrivacy.primaryUrl,
          fallbackFieldKey: defaultFieldKey,
          fallbackControlLabel: outcome.attachment.controlLabel,
          controlRef:
            control?.ref ?? ("ref" in proposal ? proposal.ref : undefined),
          documentId: outcome.attachment.documentId,
          fileName: outcome.attachment.fileName,
          tabOrigin: before.origin,
          tabUrl: before.url,
        })
      : undefined;
  const fieldKey = auxMeta?.fieldKey ?? defaultFieldKey;
  const entryOrigin = auxMeta?.preserveControlLabel
    ? auxMeta.receiptOrigin
    : (auxMeta?.receiptOrigin ??
      control?.frame?.origin ??
      before.origin ??
      undefined);
  const entry = {
    ...outcome.attachment,
    fieldKey,
    ...(auxMeta ? { controlLabel: auxMeta.controlLabel } : {}),
    ...(entryOrigin ? { origin: entryOrigin } : {}),
  };
  run.attachments.push(entry);
  run.awaitingConfirmation.set(entry, trackUpload(run.timingRecord));
  const screen = screenKey(before);
  const dropzoneTarget =
    !control && "ref" in proposal
      ? (before.actions.find((a) => a.ref === proposal.ref) ??
        before.clickables.find((c) => c.ref === proposal.ref) ??
        before.links.find((l) => l.ref === proposal.ref))
      : undefined;
  const frame = JSON.stringify(control?.frame ?? dropzoneTarget?.frame);
  const sameNameReplacementBaseline = buildSameNameReplacementBaseline({
    before,
    control,
    fieldKey,
    entry,
    isAuxiliary: Boolean(activeAux),
    attemptedAttachments: run.attemptedAttachments,
    reviewAttachments: run.reviewAttachments,
    retainedAttachmentsSeen: run.retainedAttachmentsSeen,
  });
  const pendingReplaced = clearSupersededAttachmentsOnUpload({
    fieldKey,
    entry,
    screen,
    origin: before.origin,
    ...(auxMeta?.receiptOrigin ? { receiptOrigin: auxMeta.receiptOrigin } : {}),
    ...(activeAux ? { auxiliaryTabId: activeAux.id } : {}),
    frame,
    documentCatalog: run.documentCatalog,
    attemptedAttachments: run.attemptedAttachments,
    reviewAttachments: run.reviewAttachments,
    retainedAttachmentsSeen: run.retainedAttachmentsSeen,
    priorUploadReceipts: run.priorUploadReceipts,
  });
  const existingAttempt = run.attemptedAttachments.get(fieldKey);
  const reusingSameConfirmedDoc = Boolean(
    activeAux &&
    existingAttempt &&
    existingAttempt.entry.documentId === entry.documentId &&
    existingAttempt.entry.savedSha256 === entry.savedSha256 &&
    existingAttempt.sawVisibleEvidence &&
    existingAttempt.baselineChipCounts,
  );
  const baselineChipCounts = reusingSameConfirmedDoc
    ? existingAttempt!.baselineChipCounts!
    : countPositiveNonEditableFileMentionsBySurface(
        before,
        outcome.attachment.fileName,
        { allowTruncated: true, allowServerRenamed: true },
      );
  run.attemptedAttachments.set(
    fieldKey,
    buildTrackedAttemptedAttachment({
      entry,
      screen,
      headings: before.headings,
      origin: before.origin,
      url: before.url,
      frame,
      controlKey: control?.fileControlKey,
      ref: control?.ref ?? "",
      auxiliaryTabId: activeAux?.id,
      privateMailbox: auxPrivacy?.privateMailbox,
      nativeControlLabel: outcome.attachment.controlLabel,
      nativeFieldKey: defaultFieldKey,
      auxMeta,
      baselineChipCount: baselineChipCounts.max,
      baselineChipCounts,
      sameNameReplacementBaseline,
      pendingReplaced,
    }),
  );
  const isNonPrivateAuxUpload = Boolean(
    activeAux && !isPrivateAuxTab(run, before, activeAux.id),
  );
  if (isNonPrivateAuxUpload && activeAux) {
    const tabState = getOrCreateAuxTabForm(run, activeAux.id);
    tabState.fileInputObserved = true;
    tabState.uploadsAttempted += 1;
    tabState.hasFormWork = true;
    tabState.lastWorkOrder = ++run.auxWorkOrder;
  } else if (!activeAux) {
    run.primaryUploadTracker.recordUpload(before.origin);
  }
  observe(run, outcome.observation);
  const retained = run.reviewAttachments.get(fieldKey);
  const attachedThisUpload = Boolean(
    retained &&
    retained.fileName.toLowerCase() === entry.fileName.toLowerCase() &&
    retained.documentId === entry.documentId &&
    retained.savedSha256 === entry.savedSha256,
  );
  if (attachedThisUpload && isNonPrivateAuxUpload && activeAux) {
    supersedeAuxiliarySlotOnUpload({
      tabState: getOrCreateAuxTabForm(run, activeAux.id),
      tabId: activeAux.id,
      fieldKey,
      controlLabel: outcome.attachment.controlLabel,
      controlKey: control?.fileControlKey,
      controlRef: control?.ref,
      frame,
      previousDocumentId:
        pendingReplaced?.previousControlAttempt?.entry.documentId,
      attemptedAttachments: run.attemptedAttachments,
      reviewAttachments: run.reviewAttachments,
      retainedAttachmentsSeen: run.retainedAttachmentsSeen,
    });
  }
  const afterFileControl = currentUploadControl(outcome.observation, control);
  const held = afterFileControl?.upload;
  const selectionDetail =
    held?.network === "accepted"
      ? " The site accepted the upload request."
      : held?.fileName === entry.fileName
        ? held.formSubmits
          ? " The native file input holds the file for submission with the form."
          : " The browser holds the selected file. No separate upload receipt was observed."
        : "";
  return attachedThisUpload
    ? `Attached ${entry.fileName} to ${entry.controlLabel}.${selectionDetail}`
    : describeUnconfirmedUploadResult({
        fileName: entry.fileName,
        controlLabel: entry.controlLabel,
        observation: outcome.observation,
        afterControl: afterFileControl,
        beforeControl: control,
        method: proposal.tool === "upload" ? proposal.method : undefined,
        existingName: Boolean(sameNameReplacementBaseline),
      });
}
