import type { ApplicationAttemptProgress } from "@nestor/contracts";
import { holdsAnswer } from "../../page/field-answers";

export { sanitizeUploadPageUrl } from "../tabs/tab-upload-state";
import { screenKey } from "../form-state/form-replay";
import { questionPrompt } from "../form-state/question-text";
import type { ApplyAgentResult } from "../types";
import {
  type TrackedAttemptedAttachment,
  type LiveUploadStatus,
  sameNonEmptyPrompt,
  pageUrlFromFieldKey,
  uploadedFrom,
} from "./tracked-attachment";
import { observedAttachmentLifecycle } from "./upload-state";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

function originOf(url: string | undefined): string | undefined {
  return url === undefined ? undefined : URL.parse(url)?.origin;
}

/**
 * Serialize `reviewAttachments` into `ApplicationAttemptProgress["uploadedFiles"]`,
 * preserving each upload's own verified origin/pageUrl whenever the primary
 * page has navigated away from where that file was uploaded.
 */
export function serializeProgressUploadedFiles(input: {
  reviewAttachments: ReadonlyMap<
    string,
    ApplyAgentResult["attachments"][number]
  >;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  currentPageUrl: string;
}): ApplicationAttemptProgress["uploadedFiles"] {
  const { reviewAttachments, attemptedAttachments, currentPageUrl } = input;
  const currentOrigin = originOf(currentPageUrl);
  const files: ApplicationAttemptProgress["uploadedFiles"] = [];
  for (const [key, entry] of reviewAttachments) {
    const tracked = attemptedAttachments.get(key);
    const from = tracked ? uploadedFrom(tracked) : undefined;
    const uploadPageUrl = from
      ? from.pageUrl
      : pageUrlFromFieldKey(entry.fieldKey);
    const uploadOrigin = tracked?.preserveControlLabel
      ? from?.origin
      : (from?.origin ?? originOf(uploadPageUrl));
    const includeLocation = Boolean(
      (uploadPageUrl && uploadPageUrl !== currentPageUrl) ||
      (uploadOrigin && uploadOrigin !== currentOrigin),
    );
    files.push({
      field: entry.controlLabel,
      fileName: entry.fileName,
      ...(entry.documentId === undefined
        ? {}
        : { documentId: entry.documentId }),
      ...(includeLocation && uploadOrigin ? { origin: uploadOrigin } : {}),
      ...(includeLocation && uploadPageUrl ? { pageUrl: uploadPageUrl } : {}),
    });
  }
  return files;
}

/**
 * Concise factual summary of confirmed attachments and empty/unconfirmed file
 * upload controls on the current primary page so the model sees truthful
 * attachment state before deciding to continue or submit.
 */
export function buildAttachmentStateFact(input: {
  observation: ApplyFormObservation | null;
  activeTabId?: string | undefined;
  privateAuxiliaryTab?: boolean | undefined;
  reviewAttachments: ReadonlyMap<
    string,
    ApplyAgentResult["attachments"][number]
  >;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  screenUploadStatuses: ReadonlyMap<string, LiveUploadStatus[]>;
  fieldKeyFor: (
    observation: ApplyFormObservation,
    control: ApplyFormControl,
  ) => string;
}): string {
  const {
    observation,
    activeTabId,
    privateAuxiliaryTab,
    reviewAttachments,
    attemptedAttachments,
    screenUploadStatuses,
    fieldKeyFor,
  } = input;
  if (!observation) return "";
  const screen = screenKey(observation);
  const scopedAttachments = [...reviewAttachments.entries()]
    .filter(
      ([key]) =>
        (attemptedAttachments.get(key)?.auxiliaryTabId ?? undefined) ===
        activeTabId,
    )
    .map(([, entry]) => entry);
  const fileControls = privateAuxiliaryTab
    ? []
    : observation.controls.filter(
        (control) => control.kind === "file" && !control.disabled,
      );
  const unattachedControls = fileControls.filter((control) => {
    const key = fieldKeyFor(observation, control);
    if (reviewAttachments.has(key)) return false;
    if (
      scopedAttachments.some((entry) => {
        const tracked = attemptedAttachments.get(entry.fieldKey ?? "");
        if (!tracked) return false;
        if (
          activeTabId !== undefined &&
          ((control.fileControlKey &&
            tracked.controlKey === control.fileControlKey) ||
            (tracked.ref && tracked.ref === control.ref))
        ) {
          return true;
        }
        return (
          tracked.screen === screen &&
          sameNonEmptyPrompt(
            questionPrompt(control),
            tracked.nativeControlLabel ?? entry.controlLabel,
          )
        );
      })
    ) {
      return false;
    }
    return !holdsAnswer(control);
  });
  const screenStatuses = activeTabId
    ? []
    : (screenUploadStatuses.get(screen) ?? []);
  const unconfirmedAttempts = [...attemptedAttachments.entries()]
    .filter(
      ([key, attempt]) =>
        (attempt.auxiliaryTabId ?? undefined) === activeTabId &&
        (activeTabId !== undefined || attempt.screen === screen) &&
        !reviewAttachments.has(key),
    )
    .map(([, attempt]) => {
      const live = screenStatuses.find(
        (status) =>
          status.fileName.toLowerCase() ===
            attempt.entry.fileName.toLowerCase() &&
          sameNonEmptyPrompt(status.field, attempt.entry.controlLabel),
      );
      return {
        field: attempt.entry.controlLabel,
        fileName: attempt.entry.fileName,
        status: live?.status ?? "unconfirmed",
        ...(live?.error ? { error: live.error } : {}),
      };
    });
  if (
    scopedAttachments.length === 0 &&
    fileControls.length === 0 &&
    unconfirmedAttempts.length === 0
  ) {
    return "";
  }
  const parts: string[] = [
    scopedAttachments.length > 0
      ? `Uploaded files recorded: ${scopedAttachments.map((entry) => `${entry.fileName} (${entry.controlLabel})`).join(", ")}.`
      : "Uploaded files recorded: none.",
  ];
  if (unconfirmedAttempts.length > 0) {
    parts.push(
      `Unconfirmed upload attempts on this screen: ${unconfirmedAttempts.map((entry) => `${entry.fileName} on ${entry.field} (${entry.status}${entry.error ? `: ${entry.error}` : ""})`).join(", ")}.`,
    );
  }
  if (unattachedControls.length > 0) {
    parts.push(
      `File inputs without a confirmed selection: ${unattachedControls.map((control) => `${control.ref} (${questionPrompt(control) || control.label || "file"})`).join(", ")}. Check the page for an existing attachment or a separate upload control.`,
    );
  }
  return parts.join(" ");
}

/** Prefer the live DOM handle. On redraw only a unique slot can replace it. */
export function currentUploadControl(
  observation: ApplyFormObservation,
  original: ApplyFormControl | undefined,
): ApplyFormControl | undefined {
  if (!original) return undefined;
  const files = observation.controls.filter(
    (control) => control.kind === "file",
  );
  const direct = files.find((control) => control.ref === original.ref);
  if (direct) return direct;
  const matches = files.filter((control) =>
    original.fileControlKey
      ? control.fileControlKey === original.fileControlKey
      : JSON.stringify(control.frame) === JSON.stringify(original.frame) &&
        questionPrompt(control) === questionPrompt(original),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * Plain-English post-upload diagnostic when `reconcileTrackedAttachments` did
 * not confirm the file as retained on the page.
 */
export function describeUnconfirmedUploadResult(input: {
  fileName: string;
  controlLabel: string;
  observation: ApplyFormObservation;
  afterControl: ApplyFormControl | undefined;
  beforeControl?: ApplyFormControl | undefined;
  method?: string | undefined;
  existingName?: boolean;
}): string {
  const { fileName, controlLabel, observation, afterControl } = input;
  const upload = afterControl?.upload;
  const sameName = (name: string | undefined) =>
    name?.toLowerCase() === fileName.toLowerCase();
  const network =
    (sameName(upload?.selectedFileName ?? upload?.fileName)
      ? upload?.network
      : undefined) ??
    observation.uploads?.filter((entry) => sameName(entry.fileName)).at(-1)
      ?.network;
  const lifecycle = observedAttachmentLifecycle(
    observation,
    fileName,
    afterControl,
  );
  const state = !afterControl
    ? "The original file input is absent."
    : [
        input.beforeControl && input.beforeControl.ref !== afterControl.ref
          ? `The page replaced ${input.beforeControl.ref} with ${afterControl.ref}.`
          : "",
        upload?.inputFiles?.length || upload?.fileName
          ? `Input ${afterControl.ref} holds ${JSON.stringify(upload.inputFiles?.map((file) => file.name) ?? [upload.fileName])}.`
          : `Input ${afterControl.ref} is empty.`,
      ]
        .filter(Boolean)
        .join(" ");
  const summary = `The browser gave ${fileName} to ${controlLabel}. The page has not confirmed it is attached. ${state}`;
  if (network === "rejected" || upload?.ariaInvalid || upload?.error)
    return `${summary} ${network === "rejected" ? "The upload request was rejected" : "The site marked the file field invalid"}${upload?.error ? ` (${upload.error})` : ""}.`;
  if (network === "pending" || lifecycle.uploadStatus === "pending") {
    return `${summary} The upload is still pending. Observe again for the result.`;
  }
  const existing = input.existingName
    ? " This filename was already present before selection. The replacement is unconfirmed."
    : "";
  const next =
    input.method === "chooser"
      ? 'method "input" on the current file input or "drop" on its drop zone'
      : 'method "chooser" on the current file input or its Choose file button';
  return `${summary}${existing} Check the current form for an attachment or a request still in progress. If missing, try upload with ${next} on this same form.`;
}
