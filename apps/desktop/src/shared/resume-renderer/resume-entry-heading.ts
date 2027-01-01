import { getResumeEntryFieldTargetId } from "@nestor/contracts";
import {
  type ResumeRenderHtmlOptions,
  withPreviewSelection,
  escapeHtml,
  renderWebLink,
  formatEntryDateRange,
  getEntryDateTargetField,
  renderPreviewAttributes,
} from "./resume-markup";

export function renderEntryHeading(input: {
  title: string | null;
  subtitle: string | null;
  suppressSubtitle?: boolean;
  location: string | null;
  dateRange: string | null;
  status?: string | null;
  startDate?: string | null | undefined;
  endDate?: string | null | undefined;
  isCurrent?: boolean | undefined;
  heading: string | null;
  mode: ResumeRenderHtmlOptions["mode"];
  sectionId: string;
  entryId: string;
}): string {
  const showSubtitle =
    Boolean(input.subtitle) && !(input.suppressSubtitle && input.title);
  const primaryParts = [
    input.title
      ? `<span${renderPreviewAttributes({
          ...withPreviewSelection({
            mode: input.mode ?? "export",
            sectionId: input.sectionId,
            entryId: input.entryId,
            targetId: getResumeEntryFieldTargetId(
              input.sectionId,
              input.entryId,
              "title",
            ),
          }),
        })}>${escapeHtml(input.title)}</span>`
      : null,
    showSubtitle && input.subtitle
      ? `<span${renderPreviewAttributes({
          ...withPreviewSelection({
            mode: input.mode ?? "export",
            sectionId: input.sectionId,
            entryId: input.entryId,
            targetId: getResumeEntryFieldTargetId(
              input.sectionId,
              input.entryId,
              "subtitle",
            ),
          }),
        })}>${escapeHtml(input.subtitle)}</span>`
      : null,
  ].filter((value): value is string => Boolean(value));
  const displayDateRange = formatEntryDateRange(input);
  const metaParts = [
    input.location
      ? `<span${renderPreviewAttributes({
          ...withPreviewSelection({
            mode: input.mode ?? "export",
            sectionId: input.sectionId,
            entryId: input.entryId,
            targetId: getResumeEntryFieldTargetId(
              input.sectionId,
              input.entryId,
              "location",
            ),
          }),
        })}>${renderWebLink(input.location, input.mode ?? "export")}</span>`
      : null,
    displayDateRange
      ? `<span${renderPreviewAttributes({
          ...withPreviewSelection({
            mode: input.mode ?? "export",
            sectionId: input.sectionId,
            entryId: input.entryId,
            targetId: getResumeEntryFieldTargetId(
              input.sectionId,
              input.entryId,
              getEntryDateTargetField(input),
            ),
          }),
        })}>${escapeHtml(displayDateRange)}</span>`
      : null,
    input.status
      ? `<span class="entry-status"${renderPreviewAttributes({
          ...withPreviewSelection({
            mode: input.mode ?? "export",
            sectionId: input.sectionId,
            entryId: input.entryId,
            targetId: getResumeEntryFieldTargetId(
              input.sectionId,
              input.entryId,
              "summary",
            ),
          }),
        })}>${escapeHtml(input.status)}</span>`
      : null,
  ].filter((value): value is string => Boolean(value));

  if (primaryParts.length === 0) {
    if (!input.heading) {
      return "";
    }

    return `<h4><span class="entry-primary"><span${renderPreviewAttributes({
      ...withPreviewSelection({
        mode: input.mode ?? "export",
        sectionId: input.sectionId,
        entryId: input.entryId,
        targetId: getResumeEntryFieldTargetId(
          input.sectionId,
          input.entryId,
          "title",
        ),
      }),
    })}>${escapeHtml(input.heading)}</span></span></h4>`;
  }

  // A pipe between "Remote, CA" and a date range renders as a lowercase "l"
  // in the serif faces these templates use, so the exported PDF read
  // "Remote, CA l Dec 2021 - Feb 2026". A middot cannot be mistaken for a
  // letter at any resume size.
  return `<h4><span class="entry-primary">${primaryParts.join(' <span aria-hidden="true">—</span> ')}</span>${metaParts.length > 0 ? ` <span class="entry-meta">${metaParts.join(' <span aria-hidden="true">·</span> ')}</span>` : ""}</h4>`;
}
