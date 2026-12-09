import type { ApplyFormObservation } from "./types";
export type UploadEvidenceOptions = {
  confirmedByPerson?: (
    control: ApplyFormObservation["controls"][number],
  ) => boolean;
};
export const UPLOAD_REPAIR_QUESTION_ID = "upload_repair";
export const STEP_HANDOVER_QUESTION_ID = "step_handover";
type FileControl = ApplyFormObservation["controls"][number];

export interface FileNameMatchOptions {
  allowTruncated?: boolean;
  /**
   * Allow server-deduplicated filename suffixes such as `resume_0.pdf`,
   * `resume-1.pdf`, or `resume (1).pdf` (common in CMS/ATS AJAX upload widgets)
   * when reconciling a file Nestor explicitly uploaded.
   */
  allowServerRenamed?: boolean;
}

export function fileNameBoundaryPattern(fileName: string): RegExp {
  const exactName = fileName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}_.-])${exactName}(?=$|[^\\p{L}\\p{N}_.-]|\\.(?=$|[^\\p{L}\\p{N}_-]))`,
    "iu",
  );
}

/**
 * Matches exact stem + a server-deduplicated numeric suffix (`_0`, `-1`,
 * ` (1)`) + exact extension, e.g. `candidate-resume_0.pdf` for
 * `candidate-resume.pdf`.
 */
function serverRenamedFileNamePattern(
  fileName: string,
  global = false,
): RegExp | null {
  const trimmed = fileName.trim();
  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot < 2 || lastDot === trimmed.length - 1) return null;
  const stem = trimmed
    .slice(0, lastDot)
    .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const ext = trimmed
    .slice(lastDot + 1)
    .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  if (!stem || !ext) return null;
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}_.-])(${stem}(?:[_-]\\d{1,4}|\\s*\\(\\d{1,4}\\))\\.${ext})(?=$|[^\\p{L}\\p{N}_.-]|\\.(?=$|[^\\p{L}\\p{N}_-]))`,
    global ? "giu" : "iu",
  );
}

const TRUNCATED_TOKEN_RE =
  /([^\s"'()[\]{}<>]{6,})(?:\.{2,}|…)([^\s"'()[\]{}<>]*)/gu;

/**
 * Count occurrences of an ellipsis-truncated form of `fileName` (for example
 * `candidate-resu...pdf` or `candidate-resu…e.pdf` displayed by custom
 * dropzones). Requires at least a 6-character stem prefix, an ellipsis, and a
 * matching extension suffix so unrelated filenames never match.
 */
function countTruncatedFileNameMatches(text: string, fileName: string): number {
  const trimmed = fileName.trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot < 6 || lastDot === trimmed.length - 1) return 0;
  const stem = trimmed.slice(0, lastDot);
  const ext = trimmed.slice(lastDot + 1);
  if (stem.length < 8 || !ext) return 0;
  let count = 0;
  for (const match of text.matchAll(TRUNCATED_TOKEN_RE)) {
    const rawPrefix = (match[1] ?? "").replace(/^[.,;:!?]+/u, "").toLowerCase();
    const rawSuffix = (match[2] ?? "").replace(/[.,;:!?]+$/u, "").toLowerCase();
    if (rawPrefix.length < 6 || !rawSuffix) continue;
    const prefix = rawPrefix.replace(/\.+$/u, "");
    if (prefix.length < 6) continue;
    if (
      stem.startsWith(prefix) &&
      rawSuffix.endsWith(ext) &&
      trimmed.endsWith(rawSuffix) &&
      prefix.length + rawSuffix.length < trimmed.length
    ) {
      count += 1;
    }
  }
  return count;
}

export function fileNameMatchesInText(
  text: string,
  fileName: string,
  options?: FileNameMatchOptions,
): boolean {
  const trimmed = fileName.trim();
  if (!text || !trimmed) return false;
  if (fileNameBoundaryPattern(trimmed).test(text)) return true;
  if (options?.allowServerRenamed) {
    const renamed = serverRenamedFileNamePattern(trimmed);
    if (renamed?.test(text)) return true;
  }
  if (
    options?.allowTruncated &&
    countTruncatedFileNameMatches(text, trimmed) > 0
  ) {
    return true;
  }
  return false;
}

const UPLOAD_FAILURE_OR_REMOVAL_CONTEXT_RE =
  /\b(?:failed\s+to\s+upload|upload\s+failed|could\s+not\s+(?:be\s+)?upload(?:ed)?|unable\s+to\s+upload|failed\s+to\s+attach|could\s+not\s+(?:be\s+)?attach(?:ed)?|upload\s+error|was\s+rejected|rejected|invalid\s+file|unsupported\s+file|too\s+large|exceeds\s+(?:the\s+)?(?:max|maximum|file\s+size)|was\s+removed|has\s+been\s+removed|removed\s+successfully|attachment\s+removed|removed\s+attachment|file\s+removed|file\s+deleted)\b/i;

const UPLOAD_IN_PROGRESS_CONTEXT_RE =
  /\b(?:uploading|cancel(?:ling|ing)?\s+upload)\b/i;
const ANY_FILENAME_TOKEN_RE =
  /\b[\p{L}\p{N}_.-]+\.(?:pdf|docx?|txt|rtf|odt|png|jpe?g)\b/giu;
const FILE_SIZE_ONLY_SEGMENT_RE =
  /^\s*\(?\s*\d+(?:\.\d+)?\s*(?:b|kb?|mb?|gb?)\s*\)?\s*$/iu;

function splitTextSegments(text: string): string[] {
  return text
    .split(/(?:\r?\n|(?<=[.!?])\s+)/u)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function mentionsDifferentFile(
  segment: string,
  matchesTarget: (candidate: string) => boolean,
): boolean {
  for (const match of segment.matchAll(ANY_FILENAME_TOKEN_RE)) {
    const token = match[0];
    if (token && !matchesTarget(token)) return true;
  }
  return false;
}

function segmentHasNegativeContext(
  segments: readonly string[],
  index: number,
  options: {
    excludeInProgress?: boolean;
    matchesTarget: (candidate: string) => boolean;
  },
): boolean {
  const isNegative = (value: string): boolean =>
    UPLOAD_FAILURE_OR_REMOVAL_CONTEXT_RE.test(value) ||
    Boolean(
      options.excludeInProgress && UPLOAD_IN_PROGRESS_CONTEXT_RE.test(value),
    );
  const current = segments[index];
  if (!current) return false;
  if (isNegative(current)) return true;
  const prev = segments[index - 1];
  if (
    prev &&
    isNegative(prev) &&
    !mentionsDifferentFile(prev, options.matchesTarget)
  ) {
    return true;
  }
  let nextIndex = index + 1;
  const maybeSize = segments[nextIndex];
  if (maybeSize && FILE_SIZE_ONLY_SEGMENT_RE.test(maybeSize)) {
    nextIndex += 1;
  }
  const next = segments[nextIndex];
  if (
    next &&
    isNegative(next) &&
    !mentionsDifferentFile(next, options.matchesTarget)
  ) {
    return true;
  }
  return false;
}

export function textShowsFilePositively(
  text: string,
  pattern: RegExp,
  options?: { excludeInProgress?: boolean },
): boolean {
  if (!text || !pattern.test(text)) return false;
  const segments = splitTextSegments(text);
  const matchesTarget = (candidate: string) => pattern.test(candidate);
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!segment || !pattern.test(segment)) continue;
    if (
      !segmentHasNegativeContext(segments, index, {
        ...(options?.excludeInProgress ? { excludeInProgress: true } : {}),
        matchesTarget,
      })
    ) {
      return true;
    }
  }
  return false;
}

export function textShowsFileNamePositively(
  text: string,
  fileName: string,
  options?: FileNameMatchOptions & { excludeInProgress?: boolean },
): boolean {
  const trimmed = fileName.trim();
  if (!text || !trimmed) return false;
  const pattern = fileNameBoundaryPattern(trimmed);
  const renamedPattern = options?.allowServerRenamed
    ? serverRenamedFileNamePattern(trimmed)
    : null;
  const segments = splitTextSegments(text);
  const matchesTarget = (candidate: string) =>
    pattern.test(candidate) ||
    Boolean(renamedPattern?.test(candidate)) ||
    Boolean(
      options?.allowTruncated &&
      countTruncatedFileNameMatches(candidate, trimmed) > 0,
    );
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!segment) continue;
    const exactMatch = pattern.test(segment);
    const renamedMatch = !exactMatch && Boolean(renamedPattern?.test(segment));
    const truncatedMatch =
      !exactMatch &&
      !renamedMatch &&
      Boolean(options?.allowTruncated) &&
      countTruncatedFileNameMatches(segment, trimmed) > 0;
    if (!exactMatch && !renamedMatch && !truncatedMatch) continue;
    if (
      !segmentHasNegativeContext(segments, index, {
        ...(options?.excludeInProgress ? { excludeInProgress: true } : {}),
        matchesTarget,
      })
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

function countPositiveMatchesInText(
  text: string,
  fileName: string,
  options?: FileNameMatchOptions,
): number {
  const exactName = fileName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const singlePattern = fileNameBoundaryPattern(fileName);
  const globalPattern = new RegExp(
    `(?:^|[^\\p{L}\\p{N}_.-])(${exactName})(?=$|[^\\p{L}\\p{N}_.-]|\\.(?=$|[^\\p{L}\\p{N}_-]))`,
    "giu",
  );
  const renamedSinglePattern = options?.allowServerRenamed
    ? serverRenamedFileNamePattern(fileName, false)
    : null;
  const renamedGlobalPattern = options?.allowServerRenamed
    ? serverRenamedFileNamePattern(fileName, true)
    : null;
  if (!text) return 0;
  const segments = splitTextSegments(text);
  const matchesTarget = (candidate: string) =>
    singlePattern.test(candidate) ||
    Boolean(renamedSinglePattern?.test(candidate)) ||
    Boolean(
      options?.allowTruncated &&
      countTruncatedFileNameMatches(candidate, fileName) > 0,
    );
  let total = 0;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!segment) continue;
    const exactMatches = singlePattern.test(segment)
      ? [...segment.matchAll(globalPattern)].length
      : 0;
    const renamedMatches =
      renamedSinglePattern &&
      renamedGlobalPattern &&
      renamedSinglePattern.test(segment)
        ? [...segment.matchAll(renamedGlobalPattern)].length
        : 0;
    const truncatedMatches =
      exactMatches === 0 && renamedMatches === 0 && options?.allowTruncated
        ? countTruncatedFileNameMatches(segment, fileName)
        : 0;
    if (exactMatches === 0 && renamedMatches === 0 && truncatedMatches === 0)
      continue;
    if (
      segmentHasNegativeContext(segments, index, {
        excludeInProgress: true,
        matchesTarget,
      })
    ) {
      continue;
    }
    total += exactMatches + renamedMatches + truncatedMatches;
  }
  return total;
}

export interface PositiveFileMentionCounts {
  body: number;
  actions: number;
  links: number;
  clickables: number;
  summaryRows: number;
  max: number;
}

export function countPositiveNonEditableFileMentionsBySurface(
  observation: ApplyFormObservation,
  fileName: string,
  options?: FileNameMatchOptions,
): PositiveFileMentionCounts {
  const zero: PositiveFileMentionCounts = {
    body: 0,
    actions: 0,
    links: 0,
    clickables: 0,
    summaryRows: 0,
    max: 0,
  };
  const trimmed = fileName.trim();
  if (!trimmed) return zero;
  if (
    observation.validationErrors.some((error) =>
      fileNameMatchesInText(error, trimmed, options),
    )
  ) {
    return zero;
  }
  const strippedBody = stripEditableControlValues(
    observation.bodyTextForQuestions ?? observation.bodyTextExcerpt,
    observation.controls,
  );
  const body = countPositiveMatchesInText(strippedBody, trimmed, options);
  let actions = 0;
  for (const action of observation.actions) {
    if (action.visible) {
      actions += countPositiveMatchesInText(action.label, trimmed, options);
    }
  }
  let links = 0;
  for (const link of observation.links) {
    if (link.visible) {
      links += countPositiveMatchesInText(link.label, trimmed, options);
    }
  }
  let clickables = 0;
  for (const clickable of observation.clickables) {
    if (clickable.visible) {
      clickables += countPositiveMatchesInText(
        clickable.label,
        trimmed,
        options,
      );
    }
  }
  let summaryRows = 0;
  for (const row of observation.summaryRows ?? []) {
    summaryRows += countPositiveMatchesInText(row.label, trimmed, options);
    summaryRows += countPositiveMatchesInText(row.value, trimmed, options);
  }
  return {
    body,
    actions,
    links,
    clickables,
    summaryRows,
    max: Math.max(body, actions, links, clickables, summaryRows),
  };
}

/**
 * Count positive non-editable visible mentions of an uploaded filename (such
 * as attachment chips or custom dropzone file cards), excluding editable field
 * values (e.g. message body text), validation errors, failure/removal notices,
 * and in-progress text.
 */
export function countPositiveNonEditableFileMentions(
  observation: ApplyFormObservation,
  fileName: string,
  options?: FileNameMatchOptions,
): number {
  return countPositiveNonEditableFileMentionsBySurface(
    observation,
    fileName,
    options,
  ).max;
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
  options?: FileNameMatchOptions,
): boolean {
  const trimmed = fileName.trim();
  if (!trimmed) return false;
  const positiveOptions = { ...options, excludeInProgress: true };
  if (
    observation.validationErrors.some((error) =>
      fileNameMatchesInText(error, trimmed, options),
    )
  ) {
    return false;
  }
  if (
    textShowsFileNamePositively(
      observation.bodyTextForQuestions ?? "",
      trimmed,
      positiveOptions,
    ) ||
    textShowsFileNamePositively(
      observation.bodyTextExcerpt,
      trimmed,
      positiveOptions,
    )
  ) {
    return true;
  }
  if (
    observation.headings.some((heading) =>
      textShowsFileNamePositively(heading.text, trimmed, positiveOptions),
    )
  ) {
    return true;
  }
  if (
    observation.summaryRows?.some(
      (row) =>
        textShowsFileNamePositively(row.label, trimmed, positiveOptions) ||
        textShowsFileNamePositively(row.value, trimmed, positiveOptions),
    )
  ) {
    return true;
  }
  if (
    observation.actions.some(
      (action) =>
        action.visible &&
        textShowsFileNamePositively(action.label, trimmed, positiveOptions),
    )
  ) {
    return true;
  }
  if (
    observation.links.some(
      (link) =>
        link.visible &&
        textShowsFileNamePositively(link.label, trimmed, positiveOptions),
    )
  ) {
    return true;
  }
  if (
    observation.clickables.some(
      (item) =>
        item.visible &&
        textShowsFileNamePositively(item.label, trimmed, positiveOptions),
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
          textShowsFileNamePositively(
            `${upload.described}\n${upload.nearby}`,
            trimmed,
            positiveOptions,
          )),
      );
    }
    return Boolean(
      control.visible &&
      (textShowsFileNamePositively(control.label, trimmed, positiveOptions) ||
        textShowsFileNamePositively(control.value, trimmed, positiveOptions)),
    );
  });
}

/**
 * Snapshot taken right before replacing an already-retained attachment with a
 * different document that shares the exact same filename, so an unchanged
 * nearby chip or stale input state cannot falsely confirm the replacement.
 */
export interface SameNameReplacementBaseline {
  uiText: string;
  inputFileSizes: readonly number[];
  acceptedUploadCount: number;
  controlRequestCount: number;
}

/** Current evidence about the file for review, independent of finishing or sending. */
export function observedAttachmentState(
  observation: ApplyFormObservation,
  fileName: string,
  control: FileControl | undefined,
  options?: { sameNameReplacementBaseline?: SameNameReplacementBaseline },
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
  if (
    network === "rejected" ||
    upload?.ariaInvalid ||
    upload?.error ||
    observation.validationErrors.some((error) =>
      fileNameMatchesInText(error, fileName, {
        allowTruncated: true,
        allowServerRenamed: true,
      }),
    )
  )
    return "rejected";
  if (
    (upload?.fileName && !sameName(upload.fileName)) ||
    (upload?.inputFiles?.length &&
      !upload.inputFiles.some((file) => sameName(file.name)))
  )
    return "unconfirmed";

  const uiText = upload ? `${upload.described}\n${upload.nearby}` : "";
  const uiShowsPositive = Boolean(
    upload &&
    textShowsFileNamePositively(uiText, fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
      excludeInProgress: true,
    }),
  );
  const uiShowsInProgress = Boolean(
    upload &&
    !uiShowsPositive &&
    textShowsFileNamePositively(uiText, fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
      excludeInProgress: false,
    }),
  );
  const uiShowsNegative = Boolean(
    upload &&
    !uiShowsPositive &&
    !uiShowsInProgress &&
    fileNameMatchesInText(uiText, fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
    }),
  );
  if ((uiShowsInProgress || uiShowsNegative) && network !== "accepted") {
    return "unconfirmed";
  }

  const baseline = options?.sameNameReplacementBaseline;
  if (baseline) {
    const acceptedCountNow =
      observation.uploads?.filter(
        (file) => sameName(file.fileName) && file.network === "accepted",
      ).length ?? 0;
    const controlAcceptedFresh =
      upload?.network === "accepted" &&
      (acceptedCountNow > baseline.acceptedUploadCount ||
        (upload.requests?.length ?? 0) > baseline.controlRequestCount ||
        (baseline.acceptedUploadCount === 0 &&
          baseline.controlRequestCount === 0));
    const freshAccepted =
      network === "accepted" &&
      (acceptedCountNow > baseline.acceptedUploadCount || controlAcceptedFresh);
    const matchingSizesNow = (upload?.inputFiles ?? [])
      .filter((file) => sameName(file.name))
      .map((file) => file.size);
    const freshInputFiles =
      network !== "pending" &&
      network !== "unconfirmed" &&
      matchingSizesNow.length > 0 &&
      (baseline.inputFileSizes.length === 0 ||
        matchingSizesNow.length !== baseline.inputFileSizes.length ||
        matchingSizesNow.some(
          (size, idx) => size !== baseline.inputFileSizes[idx],
        ));
    const freshNearby =
      network !== "pending" && uiShowsPositive && uiText !== baseline.uiText;
    return freshAccepted || freshInputFiles || freshNearby
      ? "retained"
      : "unconfirmed";
  }

  if (
    network === "accepted" ||
    (network !== "pending" &&
      network !== "unconfirmed" &&
      (sameName(upload?.fileName) ||
        upload?.inputFiles?.some((file) => sameName(file.name)))) ||
    (network !== "pending" && uiShowsPositive)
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
  options?: { sameNameReplacementBaseline?: SameNameReplacementBaseline },
): ObservedAttachmentLifecycle {
  const state = observedAttachmentState(
    observation,
    fileName,
    control,
    options,
  );
  const upload = control?.upload;
  const sameName = (name: string | undefined) =>
    name?.toLowerCase() === fileName.toLowerCase();
  const network =
    (sameName(upload?.selectedFileName ?? upload?.fileName)
      ? upload?.network
      : undefined) ??
    observation.uploads?.filter((file) => sameName(file.fileName)).at(-1)
      ?.network;
  const replacedByOtherFile =
    Boolean(upload?.fileName && !sameName(upload.fileName)) ||
    Boolean(
      upload?.inputFiles?.length &&
      !upload.inputFiles.some((file) => sameName(file.name)),
    );
  const uiText = upload ? `${upload.described}\n${upload.nearby}` : "";
  const uiShowsPositive = Boolean(
    upload &&
    textShowsFileNamePositively(uiText, fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
      excludeInProgress: true,
    }),
  );
  const uiShowsInProgress = Boolean(
    upload &&
    !uiShowsPositive &&
    textShowsFileNamePositively(uiText, fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
      excludeInProgress: false,
    }),
  );
  const inInputOrUi =
    !replacedByOtherFile &&
    Boolean(
      sameName(upload?.fileName) ||
      upload?.inputFiles?.some((file) => sameName(file.name)) ||
      uiShowsPositive ||
      uiShowsInProgress,
    );
  const presentInControl =
    state === "retained" ||
    inInputOrUi ||
    (!replacedByOtherFile && network === "pending");
  const uploadStatus =
    state === "rejected"
      ? "rejected"
      : !replacedByOtherFile && (network === "pending" || uiShowsInProgress)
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
      control.upload?.network !== "rejected" &&
      !control.upload?.error &&
      !control.upload?.ariaInvalid &&
      (control.upload?.network === "accepted" ||
        (!!control.upload?.selectedFileName &&
          textShowsFileNamePositively(
            `${control.upload.described}\n${control.upload.nearby}`,
            control.upload.selectedFileName,
            {
              allowTruncated: true,
              allowServerRenamed: true,
              excludeInProgress: true,
            },
          ))))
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
  if (
    control.kind === "file" &&
    !control.upload?.error &&
    !control.upload?.ariaInvalid &&
    control.upload?.network !== "rejected" &&
    (control.upload?.network === "pending" ||
      (Boolean(control.upload?.selectedFileName) &&
        !holdsAnswer(control) &&
        textShowsFileNamePositively(
          `${control.upload?.described ?? ""}\n${control.upload?.nearby ?? ""}`,
          control.upload!.selectedFileName!,
          {
            allowTruncated: true,
            allowServerRenamed: true,
            excludeInProgress: false,
          },
        )))
  ) {
    return "upload in progress";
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
