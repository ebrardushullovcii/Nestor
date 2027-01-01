import type { ApplicationUploadInvalidation } from "@nestor/contracts";
import { screenKey } from "../form-state/form-replay";
import { questionPrompt } from "../form-state/question-text";
import type { ApplyAgentResult, PriorUploadReceipt } from "../types";
import {
  headingSignatureOf,
  sameNonEmptyPrompt,
  type LiveUploadStatus,
  type RetainedAttachmentSeen,
  type TrackedAttemptedAttachment,
} from "./tracked-attachment";
import { textShowsFileNamePositively } from "../../page/file-names-in-text";
import { observedAttachmentLifecycle } from "./upload-state";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

export interface UploadCheckInput {
  observation: ApplyFormObservation;
  sendingFormActive: boolean;
  /**
   * Field keys from the matching waiting send intent's pre-press attachment
   * snapshot when the current primary observation matches that intent's bound
   * verification form (`observedVerificationForm`).
   */
  preservedVerificationFieldKeys?: ReadonlySet<string>;
  activeTabId?: string | undefined;
  fieldKeyFor: (
    observation: ApplyFormObservation,
    control: ApplyFormControl,
  ) => string;
  attemptedAttachments: Map<string, TrackedAttemptedAttachment>;
  reviewAttachments: Map<string, ApplyAgentResult["attachments"][number]>;
  retainedAttachmentsSeen: Map<string, RetainedAttachmentSeen>;
  screenUploadStatuses: Map<string, LiveUploadStatus[]>;
  uploadResets: RetainedAttachmentSeen[];
  priorUploadReceipts?: Set<PriorUploadReceipt>;
  invalidatedUploads?: Map<string, ApplicationUploadInvalidation>;
  onAuxiliaryAttachmentInvalidated?: (
    tabId: string,
    key: string,
    attempt: TrackedAttemptedAttachment,
  ) => void;
}

/** One look at the page's file fields, next to the uploads the run has tried. */
export class UploadCheck {
  readonly screen: string;
  readonly headings: string;
  readonly fileControls: readonly ApplyFormControl[];
  readonly fields: ReadonlyMap<string, ApplyFormControl>;
  readonly liveStatuses: LiveUploadStatus[] = [];

  constructor(readonly input: UploadCheckInput) {
    const { observation } = input;
    this.screen = screenKey(observation);
    this.headings = headingSignatureOf(observation.headings);
    this.fileControls = observation.controls.filter(
      (control) => control.kind === "file",
    );
    this.fields = new Map(
      this.fileControls.map((control) => [this.fieldKey(control), control]),
    );
  }

  fieldKey(control: ApplyFormControl): string {
    return this.input.fieldKeyFor(this.input.observation, control);
  }
}

/** While a send is under way, only uploads that were confirmed before it are looked at. */
export function isLeftAlone(check: UploadCheck, key: string): boolean {
  const { sendingFormActive, reviewAttachments, retainedAttachmentsSeen } =
    check.input;
  return (
    sendingFormActive &&
    !reviewAttachments.has(key) &&
    !retainedAttachmentsSeen.has(key)
  );
}

/** The same file field the upload went to: the same element, the same key, or the only one in its slot. */
export function sameFileField(
  check: UploadCheck,
  key: string,
  attempt: TrackedAttemptedAttachment,
  onItsScreen = attempt.screen === check.screen,
): ApplyFormControl | undefined {
  const sameRef =
    onItsScreen && attempt.ref
      ? check.fileControls.find(
          (control) =>
            control.ref === attempt.ref &&
            JSON.stringify(control.frame) === attempt.frame,
        )
      : undefined;
  if (sameRef) return sameRef;
  const sameKey = check.fields.get(key);
  if (sameKey) return sameKey;
  const sameSlot = attempt.controlKey
    ? check.fileControls.filter(
        (control) => control.fileControlKey === attempt.controlKey,
      )
    : [];
  return sameSlot.length === 1 ? sameSlot[0] : undefined;
}

/** The file field on the page that an upload of the main tab belongs to now. */
export function primaryField(
  check: UploadCheck,
  key: string,
  attempt: TrackedAttemptedAttachment,
  onItsScreen = attempt.screen === check.screen,
): ApplyFormControl | undefined {
  const { attemptedAttachments } = check.input;
  const same = sameFileField(check, key, attempt, onItsScreen);
  if (same) return same;
  const sameNamed = attempt.observedWithoutControl
    ? check.fileControls.filter(
        (control) =>
          sameNonEmptyPrompt(
            questionPrompt(control),
            attempt.entry.controlLabel,
          ) && !attemptedAttachments.has(check.fieldKey(control)),
      )
    : [];
  if (sameNamed.length === 1) return sameNamed[0];
  // A multi-step wizard on the same URL (e.g. Step 1 "Autofill with Resume"
  // followed by Step 3 "Resume/CV") can mount a distinct file control that
  // visibly displays the uploaded file. Bind only when uniquely matched and
  // not owned by another tracked attachment.
  const otherOwnedKeys = new Set<string>();
  const otherOwnedControlKeys = new Set<string>();
  for (const [otherKey, other] of attemptedAttachments) {
    if (otherKey === key || other.auxiliaryTabId !== undefined) continue;
    otherOwnedKeys.add(otherKey);
    if (other.controlKey) otherOwnedControlKeys.add(other.controlKey);
  }
  const showingSameFile = check.fileControls.filter((control) => {
    if (
      otherOwnedKeys.has(check.fieldKey(control)) ||
      (control.fileControlKey &&
        otherOwnedControlKeys.has(control.fileControlKey))
    ) {
      return false;
    }
    const upload = control.upload;
    if (!upload || upload.error || upload.ariaInvalid) return false;
    const { fileName } = attempt.entry;
    return (
      upload.fileName?.toLowerCase() === fileName.toLowerCase() ||
      inputHoldsFile(control, fileName) ||
      uploadTextShowsFile(control, fileName)
    );
  });
  return showingSameFile.length === 1 ? showingSameFile[0] : undefined;
}

function inputHoldsFile(control: ApplyFormControl, fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return Boolean(
    control.upload?.inputFiles?.some(
      (file) => file.name.toLowerCase() === lower,
    ),
  );
}

/** Whether the words at a file field name this file as attached. */
export function uploadTextShowsFile(
  control: ApplyFormControl | undefined,
  fileName: string,
): boolean {
  const upload = control?.upload;
  return Boolean(
    upload &&
    textShowsFileNamePositively(
      `${upload.described}\n${upload.nearby}`,
      fileName,
      {
        allowTruncated: true,
        allowServerRenamed: true,
        excludeInProgress: true,
      },
    ),
  );
}

/** Whether the field now holds a different file. */
export function holdsOtherFile(
  field: ApplyFormControl | undefined,
  fileName: string,
): boolean {
  const upload = field?.upload;
  if (!field || !upload) return false;
  return Boolean(
    (upload.fileName &&
      upload.fileName.toLowerCase() !== fileName.toLowerCase()) ||
    (upload.inputFiles?.length && !inputHoldsFile(field, fileName)),
  );
}

export function primaryLifecycle(
  check: UploadCheck,
  attempt: TrackedAttemptedAttachment,
  field: ApplyFormControl | undefined,
): ReturnType<typeof observedAttachmentLifecycle> {
  const { sameNameReplacementBaseline } = attempt;
  return observedAttachmentLifecycle(
    check.input.observation,
    attempt.entry.fileName,
    field,
    sameNameReplacementBaseline ? { sameNameReplacementBaseline } : undefined,
  );
}

/** Whether the run already counted this file as attached. */
export function wasConfirmed(
  check: UploadCheck,
  key: string,
  attempt: TrackedAttemptedAttachment,
): boolean {
  return (
    check.input.reviewAttachments.get(key)?.fileName.toLowerCase() ===
    attempt.entry.fileName.toLowerCase()
  );
}

/** Whether the same page has moved on to another step since the upload. */
export function stepHasChanged(
  check: UploadCheck,
  attempt: TrackedAttemptedAttachment,
  field: ApplyFormControl | undefined,
): boolean {
  return Boolean(
    attempt.screen === check.screen &&
    !field &&
    attempt.stepHeadingSignature &&
    check.headings &&
    attempt.stepHeadingSignature !== check.headings,
  );
}

/** Records the file as attached, under the field's own label when it has one. */
export function confirmAttached(
  check: UploadCheck,
  key: string,
  attempt: TrackedAttemptedAttachment,
  field: ApplyFormControl | undefined,
): void {
  const label = !attempt.preserveControlLabel && field && questionPrompt(field);
  const controlLabel =
    label && label.toLowerCase() !== attempt.entry.fileName.toLowerCase()
      ? label
      : undefined;
  check.input.reviewAttachments.set(key, {
    ...attempt.entry,
    ...(controlLabel ? { controlLabel } : {}),
  });
  check.input.retainedAttachmentsSeen.set(key, {
    screen: check.screen,
    field: controlLabel ?? attempt.entry.controlLabel ?? attempt.entry.fileName,
    fileName: attempt.entry.fileName,
  });
}
