import type { ApplyFormObservation } from "./types";
export type UploadEvidenceOptions = {
  confirmedByPerson?: (
    control: ApplyFormObservation["controls"][number],
  ) => boolean;
};
export const UPLOAD_REPAIR_QUESTION_ID = "upload_repair";
export const STEP_HANDOVER_QUESTION_ID = "step_handover";
type FileControl = ApplyFormObservation["controls"][number];

export function fileNameBoundaryPattern(fileName: string): RegExp {
  const exactName = fileName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}_.-])${exactName}(?:$|[^\\p{L}\\p{N}_.-])`,
    "iu",
  );
}

const UPLOAD_FAILURE_OR_REMOVAL_CONTEXT_RE =
  /\b(?:failed\s+to\s+upload|upload\s+failed|could\s+not\s+(?:be\s+)?upload(?:ed)?|unable\s+to\s+upload|failed\s+to\s+attach|could\s+not\s+(?:be\s+)?attach(?:ed)?|upload\s+error|was\s+rejected|rejected|invalid\s+file|unsupported\s+file|too\s+large|exceeds\s+(?:the\s+)?(?:max|maximum|file\s+size)|was\s+removed|has\s+been\s+removed|removed\s+successfully|attachment\s+removed|removed\s+attachment|file\s+removed|file\s+deleted)\b/i;

const UPLOAD_IN_PROGRESS_CONTEXT_RE = /\buploading\b/i;

export function textShowsFilePositively(
  text: string,
  pattern: RegExp,
  options?: { excludeInProgress?: boolean },
): boolean {
  if (!text || !pattern.test(text)) return false;
  for (const segment of text.split(/(?:\r?\n|(?<=[.!?])\s+)/u)) {
    if (!segment || !pattern.test(segment)) continue;
    if (
      !UPLOAD_FAILURE_OR_REMOVAL_CONTEXT_RE.test(segment) &&
      (!options?.excludeInProgress ||
        !UPLOAD_IN_PROGRESS_CONTEXT_RE.test(segment))
    ) {
      return true;
    }
  }
  return false;
}

function stripEditableControlValues(
  bodyText: string,
  controls: readonly ApplyFormObservation["controls"][number][],
): string {
  let result = bodyText.replace(/\r\n/gu, "\n");
  for (const control of controls) {
    if (control.kind === "file") continue;
    const rawValue = control.value?.trim();
    if (!rawValue) continue;
    const normalizedValue = rawValue.replace(/\r\n/gu, "\n");
    const exactIndex = result.indexOf(normalizedValue);
    if (exactIndex !== -1) {
      result =
        result.slice(0, exactIndex) +
        result.slice(exactIndex + normalizedValue.length);
      continue;
    }
    const collapsedValue = normalizedValue.replace(/\s+/gu, " ");
    const collapsedIndex = result.indexOf(collapsedValue);
    if (collapsedIndex !== -1) {
      result =
        result.slice(0, collapsedIndex) +
        result.slice(collapsedIndex + collapsedValue.length);
      continue;
    }
    for (const line of normalizedValue.split("\n")) {
      const trimmedLine = line.trim();
      if (!trimmedLine) continue;
      const lineIndex = result.indexOf(trimmedLine);
      if (lineIndex !== -1) {
        result =
          result.slice(0, lineIndex) +
          result.slice(lineIndex + trimmedLine.length);
      }
    }
  }
  return result;
}

function countPositiveMatchesInText(text: string, fileName: string): number {
  const exactName = fileName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const singlePattern = fileNameBoundaryPattern(fileName);
  const globalPattern = new RegExp(
    `(?:^|[^\\p{L}\\p{N}_.-])(${exactName})(?=$|[^\\p{L}\\p{N}_.-])`,
    "giu",
  );
  if (!text || !singlePattern.test(text)) return 0;
  let total = 0;
  for (const segment of text.split(/(?:\r?\n|(?<=[.!?])\s+)/u)) {
    if (!segment || !singlePattern.test(segment)) continue;
    if (
      UPLOAD_FAILURE_OR_REMOVAL_CONTEXT_RE.test(segment) ||
      UPLOAD_IN_PROGRESS_CONTEXT_RE.test(segment)
    ) {
      continue;
    }
    total += [...segment.matchAll(globalPattern)].length;
  }
  return total;
}

/**
 * Count positive non-editable visible mentions of an uploaded filename (such
 * as webmail attachment chips), excluding editable field values (e.g. message
 * body text), validation errors, failure/removal notices, and in-progress text.
 */
export function countPositiveNonEditableFileMentions(
  observation: ApplyFormObservation,
  fileName: string,
): number {
  const trimmed = fileName.trim();
  if (!trimmed) return 0;
  const pattern = fileNameBoundaryPattern(trimmed);
  if (observation.validationErrors.some((error) => pattern.test(error))) {
    return 0;
  }
  const strippedBody = stripEditableControlValues(
    observation.bodyTextForQuestions ?? observation.bodyTextExcerpt,
    observation.controls,
  );
  const bodyCount = countPositiveMatchesInText(strippedBody, trimmed);
  let uiCount = 0;
  for (const link of observation.links) {
    if (link.visible) {
      uiCount += countPositiveMatchesInText(link.label, trimmed);
    }
  }
  for (const clickable of observation.clickables) {
    if (clickable.visible) {
      uiCount += countPositiveMatchesInText(clickable.label, trimmed);
    }
  }
  for (const row of observation.summaryRows ?? []) {
    uiCount += countPositiveMatchesInText(row.label, trimmed);
    uiCount += countPositiveMatchesInText(row.value, trimmed);
  }
  return Math.max(bodyCount, uiCount);
}

/**
 * True when an exact previously uploaded filename is visibly shown on the
 * current form observation, including forms that hide or unmount the file input
 * once a file is already attached on the server. Rejects error/removal messages
 * such as `"resume.pdf failed to upload"`.
 */
export function isFileNameVisiblyPresentOnForm(
  observation: ApplyFormObservation,
  fileName: string,
): boolean {
  const trimmed = fileName.trim();
  if (!trimmed) return false;
  const pattern = fileNameBoundaryPattern(trimmed);
  if (observation.validationErrors.some((error) => pattern.test(error))) {
    return false;
  }
  if (
    textShowsFilePositively(observation.bodyTextForQuestions ?? "", pattern) ||
    textShowsFilePositively(observation.bodyTextExcerpt, pattern)
  ) {
    return true;
  }
  if (
    observation.headings.some((heading) =>
      textShowsFilePositively(heading.text, pattern),
    )
  ) {
    return true;
  }
  if (
    observation.summaryRows?.some(
      (row) =>
        textShowsFilePositively(row.label, pattern) ||
        textShowsFilePositively(row.value, pattern),
    )
  ) {
    return true;
  }
  if (
    observation.links.some(
      (link) => link.visible && textShowsFilePositively(link.label, pattern),
    )
  ) {
    return true;
  }
  if (
    observation.clickables.some(
      (item) => item.visible && textShowsFilePositively(item.label, pattern),
    )
  ) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  return observation.controls.some((control) => {
    if (control.kind === "file") {
      const upload = control.upload;
      if (
        upload?.error ||
        upload?.ariaInvalid ||
        upload?.network === "rejected"
      )
        return false;
      return Boolean(
        upload?.fileName?.toLowerCase() === lower ||
        upload?.inputFiles?.some((file) => file.name.toLowerCase() === lower) ||
        (upload &&
          textShowsFilePositively(
            `${upload.described}\n${upload.nearby}`,
            pattern,
          )),
      );
    }
    return Boolean(
      control.visible &&
      (textShowsFilePositively(control.label, pattern) ||
        textShowsFilePositively(control.value, pattern)),
    );
  });
}

/** Current evidence about the file for review, independent of finishing or sending. */
export function observedAttachmentState(
  observation: ApplyFormObservation,
  fileName: string,
  control: FileControl | undefined,
): "retained" | "rejected" | "unconfirmed" {
  const upload = control?.upload;
  const sameName = (name: string | undefined) =>
    name?.toLowerCase() === fileName.toLowerCase();
  const network =
    (sameName(upload?.selectedFileName ?? upload?.fileName)
      ? upload?.network
      : undefined) ??
    observation.uploads?.filter((file) => sameName(file.fileName)).at(-1)
      ?.network;
  if (network === "rejected" || upload?.ariaInvalid || upload?.error)
    return "rejected";
  if (
    (upload?.fileName && !sameName(upload.fileName)) ||
    (upload?.inputFiles?.length &&
      !upload.inputFiles.some((file) => sameName(file.name)))
  )
    return "unconfirmed";

  const shownName = fileNameBoundaryPattern(fileName);
  if (
    network === "accepted" ||
    (network !== "pending" &&
      network !== "unconfirmed" &&
      (sameName(upload?.fileName) ||
        upload?.inputFiles?.some((file) => sameName(file.name)))) ||
    (network !== "pending" &&
      upload &&
      textShowsFilePositively(
        `${upload.described}\n${upload.nearby}`,
        shownName,
      ))
  )
    return "retained";
  return "unconfirmed";
}

export type ObservedAttachmentLifecycle = {
  state: "retained" | "rejected" | "unconfirmed";
  /** True when the control still holds the file or an active upload is in progress. */
  presentInControl: boolean;
  /** Live non-retained upload status, tracked separately from file-cleared resets. */
  uploadStatus: "pending" | "rejected" | "unconfirmed" | null;
  error?: string;
};

/**
 * Inspect whether an attempted file is retained, still present/in-flight, rejected,
 * or genuinely cleared from the control.
 */
export function observedAttachmentLifecycle(
  observation: ApplyFormObservation,
  fileName: string,
  control: FileControl | undefined,
): ObservedAttachmentLifecycle {
  const state = observedAttachmentState(observation, fileName, control);
  const upload = control?.upload;
  const sameName = (name: string | undefined) =>
    name?.toLowerCase() === fileName.toLowerCase();
  const network =
    (sameName(upload?.selectedFileName ?? upload?.fileName)
      ? upload?.network
      : undefined) ??
    observation.uploads?.filter((file) => sameName(file.fileName)).at(-1)
      ?.network;
  const shownName = fileNameBoundaryPattern(fileName);
  const replacedByOtherFile =
    Boolean(upload?.fileName && !sameName(upload.fileName)) ||
    Boolean(
      upload?.inputFiles?.length &&
      !upload.inputFiles.some((file) => sameName(file.name)),
    );
  const inInputOrUi =
    !replacedByOtherFile &&
    Boolean(
      sameName(upload?.fileName) ||
      upload?.inputFiles?.some((file) => sameName(file.name)) ||
      (upload &&
        textShowsFilePositively(
          `${upload.described}\n${upload.nearby}`,
          shownName,
        )),
    );
  const presentInControl =
    state === "retained" ||
    inInputOrUi ||
    (!replacedByOtherFile && network === "pending");
  const uploadStatus =
    state === "rejected"
      ? "rejected"
      : !replacedByOtherFile && network === "pending"
        ? "pending"
        : state === "unconfirmed" && presentInControl
          ? "unconfirmed"
          : null;
  return {
    state,
    presentInControl,
    uploadStatus,
    ...(upload?.error ? { error: upload.error } : {}),
  };
}

export type FileUploadProblem = {
  control: FileControl;
  state: "rejected" | "unconfirmed" | "uploading";
  rule: string;
};
export function retainedForFormSubmission(control: FileControl): boolean {
  const upload = control.upload;
  return (
    control.kind === "file" &&
    upload?.formSubmits === true &&
    !!upload.fileName &&
    upload.fileName === upload.selectedFileName &&
    upload.fileSize !== undefined &&
    upload.fileSize === upload.selectedFileSize
  );
}

/** A selected local file is not evidence that the site accepted its upload. */
export function fileUploadProblems(
  observation: ApplyFormObservation,
  options: UploadEvidenceOptions = {},
): FileUploadProblem[] {
  void options;
  return observation.controls.flatMap<FileUploadProblem>((control) => {
    const state = control.upload?.network;
    if (state === "rejected" || state === "unconfirmed")
      return [{ control, state, rule: "upload request observation" }];
    if (state === "pending")
      return [
        {
          control,
          state: "uploading" as const,
          rule: "upload request in progress",
        },
      ];
    return [];
  });
}

/**
 * Whether a field holds its answer. Some widgets (Greenhouse) empty their
 * file input once they have the file; the storage's receipt for the file
 * Nestor gave it still makes the field attached.
 */
export function holdsAnswer(control: FileControl): boolean {
  return (
    (control.answered && !control.answerUnverified) ||
    (control.kind === "file" &&
      (control.upload?.network === "accepted" ||
        (!!control.upload?.selectedFileName &&
          `${control.upload.described}\n${control.upload.nearby}`
            .toLowerCase()
            .includes(control.upload.selectedFileName.toLowerCase()))))
  );
}

export function unresolvedRequiredControls(observation: ApplyFormObservation) {
  return observation.controls.filter((control, _index, controls) => {
    if (control.disabled || (!control.visible && control.kind !== "file"))
      return false;
    if (
      control.kind === "radio" ||
      (control.kind === "checkbox" && control.choiceGroupKey)
    ) {
      const group = controls.filter(
        (candidate) =>
          candidate.kind === control.kind &&
          !candidate.disabled &&
          candidate.visible &&
          (control.choiceGroupKey
            ? candidate.choiceGroupKey === control.choiceGroupKey
            : candidate.ref === control.ref),
      );
      return (
        group.some((candidate) => candidate.required) &&
        (!group.some((candidate) => candidate.checked) ||
          group.some((candidate) => candidate.answerUnverified)) &&
        group[0] === control
      );
    }
    return control.required && (!holdsAnswer(control) || control.invalid);
  });
}

export function hasRemainingApplicationStep(
  observation: ApplyFormObservation,
): boolean {
  const { index, total } = observation.step;
  return index !== null && total !== null
    ? index < total
    : observation.actions.some(
        (action) => action.kind === "advance" && action.visible,
      );
}

/** What a field holds now, so the model can see its own answers took. */
export function describeControlAnswered(
  control: ApplyFormObservation["controls"][number],
): string {
  if (control.selectedItems && control.selectedItems.length > 0) {
    const held = `${control.selectedItems.length} selected: ${control.selectedItems.map((item) => JSON.stringify(item)).join(", ")}`;
    const typed = control.kind === "select" ? "" : control.value.trim();
    return typed
      ? `${held} · search text in the box: ${JSON.stringify(typed)}`
      : held;
  }
  if (control.valueReadability === "opaque") {
    const raw = control.value.trim();
    return raw
      ? `opaque internal value (${JSON.stringify(raw)}; visible label unreadable — not confirmed empty)`
      : "opaque internal value (visible label unreadable — not confirmed empty)";
  }
  if (control.valueReadability === "unreadable") {
    return "selection unreadable (custom control state could not be read from DOM; not confirmed empty)";
  }
  if (control.selectedItems) {
    const typed = control.value.trim();
    return typed
      ? `nothing selected · search text in the box: ${JSON.stringify(typed)}`
      : "nothing selected";
  }
  if (!holdsAnswer(control)) return "empty";
  if (
    control.credentialRole === "password" ||
    control.credentialRole === "one_time_code" ||
    control.kind === "file"
  ) {
    return "already answered";
  }
  const shown =
    control.kind === "checkbox"
      ? control.checked
        ? "ticked"
        : ""
      : control.kind === "radio"
        ? control.checked
          ? "chosen"
          : ""
        : (control.selectedOptionLabel || control.value).trim();
  return shown ? `answered: ${JSON.stringify(shown)}` : "already answered";
}

/** Canonical fingerprint of the control's current committed observed value, or "" when empty. */
export function controlValueFingerprint(
  control: ApplyFormObservation["controls"][number],
): string {
  if (
    control.credentialRole === "password" ||
    control.credentialRole === "one_time_code" ||
    control.valueReadability === "opaque" ||
    control.valueReadability === "unreadable"
  ) {
    return "";
  }
  if (control.selectedItems !== undefined) {
    const items = control.selectedItems
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    return items.length > 0 ? JSON.stringify(["items", items]) : "";
  }
  if (control.kind === "radio") {
    return control.checked
      ? JSON.stringify(["radio", (control.label || control.value).trim()])
      : "";
  }
  if (control.kind === "checkbox") {
    return control.checked ? "checked" : "";
  }
  if (control.kind === "file") {
    const fileName = (control.upload?.fileName || control.value).trim();
    return fileName ? JSON.stringify(["file", fileName]) : "";
  }
  if (control.kind === "select") {
    if (!control.value.trim() && !control.answered) return "";
    const selected = (control.selectedOptionLabel || control.value).trim();
    return selected ? JSON.stringify(["value", selected]) : "";
  }
  const shown = (control.selectedOptionLabel || control.value).trim();
  return shown ? JSON.stringify(["value", shown]) : "";
}
