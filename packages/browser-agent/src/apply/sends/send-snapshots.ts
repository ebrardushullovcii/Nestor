import { redactVerificationText } from "@nestor/core/run-trace";
import { buildAuxiliarySendPrePressSnapshot } from "../tabs/tab-attachments";
import { buildEmployerAuxiliaryPrePressSnapshot } from "./employer-auxiliary-send";
import type {
  ApplyProposal,
  ApplyAttachedDocument,
  ApplyFilledControl,
} from "../types";
import type { PressControl } from "../run/run-records";
import type { ApplyRun } from "../run/apply-run";
import { isSafeReviewEntry } from "../form-state/review-answers";
import { isPrivateReviewValue } from "./send-outcome-state";
import { fieldKeyFor } from "../form-state/field-keys";
import { primaryCandidateUrls, auxiliaryPrivacy } from "../tabs/helper-tabs";
import type { TrackedAttemptedAttachment } from "../attachments/tracked-attachment";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";
import type { AuxiliaryTabFormState } from "../tabs/review-form";

/** What the form held right before the press, as the send ledger keeps it. */
export function buildSendSnapshots(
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
    inSendingForm: (key: string) => boolean;
    prePress: ApplyFormObservation;
    sendControl: PressControl | undefined;
    sendFrame: string;
    trackedAuxTabState: AuxiliaryTabFormState | null;
    submitReviewAttachments: ApplyAttachedDocument[];
    prePressBackingRefs: Set<string>;
    sendEffectiveOrigin: string | undefined;
    includeInSendForm: (key: string) => boolean;
    includeActiveAuxAttachment: (
      key: string,
      tracked: TrackedAttemptedAttachment,
    ) => boolean;
    activeAuxiliaryTab:
      | {
          id: string;
          url: string;
          title: string;
          active: boolean;
          primary: boolean;
        }
      | undefined;
    submitReviewFilled: ApplyFilledControl[];
    url: URL | null;
    fieldNames: (predicate: (control: ApplyFormControl) => boolean) => string[];
  },
) {
  const {
    proposal,
    inSendingForm,
    prePress,
    sendControl,
    sendFrame,
    trackedAuxTabState,
    submitReviewAttachments,
    prePressBackingRefs,
    sendEffectiveOrigin,
    includeInSendForm,
    includeActiveAuxAttachment,
    activeAuxiliaryTab,
    submitReviewFilled,
    url,
    fieldNames,
  } = input;
  const savedResume =
    proposal.tool === "submit_application" ? proposal.savedResume : undefined;
  const includeReceiptControl = (control: ApplyFormControl) => {
    if (!inSendingForm(fieldKeyFor(run, prePress, control))) return false;
    if (
      control.kind === "file" &&
      sendControl?.formIndex !== undefined &&
      (control.formIndex !== sendControl.formIndex ||
        JSON.stringify(control.frame) !== sendFrame)
    ) {
      return false;
    }
    return true;
  };
  const employerAuxPrePress = trackedAuxTabState
    ? buildEmployerAuxiliaryPrePressSnapshot({
        savedResume,
        tabState: trackedAuxTabState,
        prePress,
        submitReviewAttachments,
        attemptedAttachments: run.attemptedAttachments,
        isSafeValue: (entry) => isSafeReviewEntry(run, entry),
        redactText: redactVerificationText,
        backingRefs: prePressBackingRefs,
        effectiveOrigin: sendEffectiveOrigin,
        includeFieldKey: includeInSendForm,
        includeAttachment: (entry, tracked) =>
          includeActiveAuxAttachment(entry.fieldKey ?? "", tracked),
        includeControl: includeReceiptControl,
      })
    : null;
  const primaryAttachmentReceipt = !activeAuxiliaryTab
    ? run.primaryUploadTracker.buildReceipt({
        savedResume,
        observation: prePress,
        attachments: submitReviewAttachments,
        filled: submitReviewFilled,
        includeControl: includeReceiptControl,
        isPrivateValue: (...args) => isPrivateReviewValue(run, ...args),
        redactText: redactVerificationText,
      })
    : undefined;
  const prePressSnapshot =
    url && ["http:", "https:"].includes(url.protocol) && !activeAuxiliaryTab
      ? {
          observation: {
            pageUrl: url.origin + url.pathname,
            headings: prePress.headings.map(({ text }) =>
              redactVerificationText(text),
            ),
            step: prePress.step,
            answeredFields: fieldNames((control) => control.answered),
            missingRequiredFields: fieldNames(
              (control) => control.required && !control.answered,
            ),
            invalidFields: fieldNames((control) => control.invalid),
          },
          review: {
            reviewFilled: submitReviewFilled,
            reviewAttachments: submitReviewAttachments,
            reviewObservedFieldKeys: [...run.observedFields],
            ...(primaryAttachmentReceipt
              ? { attachmentReceipt: primaryAttachmentReceipt }
              : {}),
          },
        }
      : activeAuxiliaryTab
        ? (employerAuxPrePress?.prePressSnapshot ??
          buildAuxiliarySendPrePressSnapshot({
            isolateReceipt: auxiliaryPrivacy(
              run,
              prePress,
              activeAuxiliaryTab.id,
            ).isolateReceipt,
            prePressUrl: prePress.url,
            primaryCandidateUrls: primaryCandidateUrls(run, prePress),
            attachments: submitReviewAttachments,
            attachmentReceipt: {
              mode:
                submitReviewAttachments.length > 0
                  ? "file_uploaded"
                  : "upload_unconfirmed",
              fileInputObserved: true,
              uploadsAttempted: submitReviewAttachments.length,
            },
          }))
        : undefined;
  return { employerAuxPrePress, primaryAttachmentReceipt, prePressSnapshot };
}
