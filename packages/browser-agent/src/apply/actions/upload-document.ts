import { createHash } from "node:crypto";
import type { ApplyWriteResult } from "@nestor/contracts";
import { inferActionKind } from "../../page/control-classification";
import { questionPrompt } from "../form-state/question-text";
import type { ApplyDocument, ApplyProposal } from "../types";
import {
  refused,
  type ActionStep,
  type ApplyExecutionOutcome,
} from "./execution";
import { failedWriteText } from "./write-facts";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

type UploadProposal = Extract<ApplyProposal, { tool: "upload" }>;

/** Uploads to a file field the page lists as one. */
export async function uploadToField(
  step: ActionStep,
  proposal: UploadProposal,
  control: ApplyFormControl,
  prepared: ApplyDocument | undefined,
): Promise<ApplyExecutionOutcome> {
  const document = prepared ?? documentById(step, proposal.documentId);
  if (!document) return refuseUnknownDocument(step, proposal);
  const { result, savedSha256 } = await giveFile(step, proposal, document);
  const after = await step.config.hands.observe();
  if (!result.ok) {
    return refused(step, result.error, {
      observation: after,
      uploadFailed: true,
    });
  }
  return attached(step, document, savedSha256, questionPrompt(control), {
    result,
    after,
  });
}

/** Uploads to a button or drop zone, which can be a live file field under another name. */
export async function uploadToElement(
  step: ActionStep,
  proposal: UploadProposal,
): Promise<ApplyExecutionOutcome> {
  const { observation } = step;
  if (submitsTheForm(observation, proposal.ref)) {
    return refused(
      step,
      "This control submits the form and cannot be used as a file upload target. Use submit_application for final submission, or upload on the file input or dropzone.",
      { uploadFailed: true },
    );
  }
  const document = documentById(step, proposal.documentId);
  if (!document) return refuseUnknownDocument(step, proposal);
  const { result, savedSha256 } = await giveFile(step, proposal, document);
  const after = await step.config.hands.observe();
  if (!result.ok) {
    return refused(
      step,
      failedWriteText(result, after, proposal.ref, {
        query: undefined,
        storeContextPart: step.deps.storeContextPart,
      }),
      { observation: after, uploadFailed: true },
    );
  }
  const label = uploadTargetLabel(
    observation,
    proposal.ref,
    result.attachedControlRef,
  );
  return attached(step, document, savedSha256, label, { result, after });
}

const documentById = ({ config }: ActionStep, id: string) =>
  config.sources.documents.find((document) => document.id === id);

function refuseUnknownDocument(step: ActionStep, proposal: UploadProposal) {
  return refused(
    step,
    `No document with id ${proposal.documentId} is available. Inspect list_application_documents or create a document.`,
    { uploadFailed: true },
  );
}

async function giveFile(
  { config }: ActionStep,
  proposal: UploadProposal,
  document: ApplyDocument,
): Promise<{ result: ApplyWriteResult; savedSha256: string }> {
  const bytes = await document.loadBytes();
  config.signal?.throwIfAborted();
  const result = await config.hands.uploadFile(proposal.ref, {
    name: document.fileName,
    mimeType: document.mimeType,
    bytes,
    ...(proposal.method ? { method: proposal.method } : {}),
  });
  return {
    result,
    savedSha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function attached(
  step: ActionStep,
  document: ApplyDocument,
  savedSha256: string,
  controlLabel: string,
  outcome: {
    result: Extract<ApplyWriteResult, { ok: true }>;
    after: ApplyFormObservation;
  },
): ApplyExecutionOutcome {
  const { attachedControlRef } = outcome.result;
  step.deps.guardState.hasWritten = true;
  return {
    kind: "attached",
    attachment: {
      documentId: document.id,
      savedSha256,
      fileName: document.fileName,
      label: document.label,
      controlLabel,
      at: step.at,
      ...(document.reviewText ? { reviewText: document.reviewText } : {}),
    },
    ...(attachedControlRef ? { attachedControlRef } : {}),
    observation: outcome.after,
  };
}

function submitsTheForm(
  observation: ApplyFormObservation,
  ref: string,
): boolean {
  const action = observation.actions.find((entry) => entry.ref === ref);
  const clickable = observation.clickables.find((entry) => entry.ref === ref);
  return Boolean(
    (action && (action.submitsForm || action.kind === "final")) ||
    (clickable && inferActionKind(clickable.label) === "final"),
  );
}

function uploadTargetLabel(
  observation: ApplyFormObservation,
  ref: string,
  attachedControlRef: string | undefined,
): string {
  const field = attachedControlRef
    ? observation.controls.find(
        (entry) => entry.kind === "file" && entry.ref === attachedControlRef,
      )
    : undefined;
  const element = [
    ...observation.actions,
    ...observation.clickables,
    ...observation.links,
  ].find((entry) => entry.ref === ref);
  return (
    (field && questionPrompt(field)) || element?.label.trim() || "Attachment"
  );
}
