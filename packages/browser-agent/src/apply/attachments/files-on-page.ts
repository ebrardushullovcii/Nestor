import {
  type FileNameMatchOptions,
  fileNameBoundaryPattern,
  serverRenamedFileNamePattern,
  countTruncatedFileNameMatches,
  fileNameMatchesInText,
  splitTextSegments,
  segmentHasNegativeContext,
  textShowsFileNamePositively,
} from "../../page/file-names-in-text";
import type { ApplyFormObservation } from "../../page/page-types";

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
