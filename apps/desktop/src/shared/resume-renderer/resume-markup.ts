import {
  type JobFinderSettings,
  type ResumePreviewIdentityField,
  getResumeIdentityTargetId,
} from "@nestor/contracts";
import type { ResumeRenderDocument } from "@nestor/job-finder";

export type RenderSection = ResumeRenderDocument["sections"][number];

export interface ResumeRenderHtmlOptions {
  catalogLayout?: "thumbnail" | "panel";
  mode?: "catalog" | "export" | "preview";
}

export type RenderMode = NonNullable<ResumeRenderHtmlOptions["mode"]>;

export function withPreviewSelection(input: {
  mode: "catalog" | "export" | "preview";
  sectionId?: string | null;
  entryId?: string | null;
  targetId?: string | null;
}) {
  return {
    mode: input.mode,
    ...(input.sectionId !== undefined ? { sectionId: input.sectionId } : {}),
    ...(input.entryId !== undefined ? { entryId: input.entryId } : {}),
    ...(input.targetId !== undefined ? { targetId: input.targetId } : {}),
  };
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function sanitizeSegment(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/ß/gu, "ss")
    .replace(/[łŁ]/gu, "l")
    .replace(/[øØ]/gu, "o")
    .replace(/[đĐ]/gu, "d")
    .replace(/[æÆ]/gu, "ae")
    .replace(/[œŒ]/gu, "oe")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function formatFontFamily(
  fontPreset: JobFinderSettings["fontPreset"],
): string {
  if (fontPreset === "space_grotesk_display") {
    return "'Space Grotesk', 'Trebuchet MS', 'Segoe UI', sans-serif";
  }

  return "'IBM Plex Sans', 'Segoe UI', sans-serif";
}

function formatContactItem(value: string): string {
  return value
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/$/, "");
}

// Keep the compact printed label separate from the complete PDF destination.
// In the editor the same text is a field selection target, never a navigation.
export function renderWebLink(
  value: string,
  mode: RenderMode,
  label = value,
): string {
  const text = escapeHtml(label);
  const url = URL.parse(value);
  return mode === "export" &&
    (url?.protocol === "https:" || url?.protocol === "http:")
    ? `<a href="${escapeHtml(url.href)}">${text}</a>`
    : text;
}

function formatDateSegment(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return null;
  }

  if (/^(present|current|now|ongoing)$/i.test(trimmed)) {
    return "Present";
  }

  const monthNames = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const monthByName: Record<string, number> = {
    jan: 1,
    january: 1,
    feb: 2,
    february: 2,
    mar: 3,
    march: 3,
    apr: 4,
    april: 4,
    may: 5,
    jun: 6,
    june: 6,
    jul: 7,
    july: 7,
    aug: 8,
    august: 8,
    sep: 9,
    sept: 9,
    september: 9,
    oct: 10,
    october: 10,
    nov: 11,
    november: 11,
    dec: 12,
    december: 12,
  };
  const formatMonthYear = (monthNumber: number, year: string) => {
    const month = monthNames[monthNumber - 1];

    return month ? `${month} ${year}` : null;
  };

  const yearMonthMatch = /^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/.exec(trimmed);
  if (yearMonthMatch) {
    return formatMonthYear(Number(yearMonthMatch[2]), yearMonthMatch[1] ?? "");
  }

  const monthYearSlashMatch = /^(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (monthYearSlashMatch) {
    return formatMonthYear(
      Number(monthYearSlashMatch[1]),
      monthYearSlashMatch[2] ?? "",
    );
  }

  const dayMonthYearSlashMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(
    trimmed,
  );
  if (dayMonthYearSlashMatch) {
    return formatMonthYear(
      Number(dayMonthYearSlashMatch[2]),
      dayMonthYearSlashMatch[3] ?? "",
    );
  }

  const namedMonthMatch = /^([a-zA-Z]+)\.?\s+(\d{4})$/.exec(trimmed);
  if (namedMonthMatch) {
    const month = monthByName[namedMonthMatch[1]?.toLowerCase() ?? ""] ?? null;

    return month ? formatMonthYear(month, namedMonthMatch[2] ?? "") : trimmed;
  }

  return trimmed;
}

export function formatEntryDateRange(input: {
  dateRange: string | null;
  endDate?: string | null | undefined;
  isCurrent?: boolean | undefined;
  startDate?: string | null | undefined;
}): string | null {
  const displayDateRange = input.dateRange?.trim();
  if (displayDateRange) {
    return displayDateRange;
  }

  const start = formatDateSegment(input.startDate);
  const end = input.isCurrent ? "Present" : formatDateSegment(input.endDate);

  if (start && end) {
    return start === end ? start : `${start} – ${end}`;
  }

  return start ?? end ?? null;
}

export function getEntryDateTargetField(input: {
  dateRange: string | null;
  endDate?: string | null | undefined;
  isCurrent?: boolean | undefined;
  startDate?: string | null | undefined;
}) {
  if (input.startDate?.trim() || input.dateRange?.trim()) {
    return "startDate";
  }

  if (input.endDate?.trim()) {
    return "endDate";
  }

  return input.isCurrent ? "isCurrent" : "startDate";
}

export function renderIdentityFieldTag(input: {
  mode: ResumeRenderHtmlOptions["mode"];
  field: ResumePreviewIdentityField;
  tagName: "h1" | "p" | "span" | "li";
  className?: string;
  text: string;
}): string {
  const text =
    input.field.endsWith("Url") || input.field === "additionalLinks"
      ? renderWebLink(
          input.text,
          input.mode ?? "export",
          formatContactItem(input.text),
        )
      : escapeHtml(input.text);
  return `<${input.tagName}${input.className ? ` class="${input.className}"` : ""}${renderPreviewAttributes(
    {
      ...withPreviewSelection({
        mode: input.mode ?? "export",
        targetId: getResumeIdentityTargetId(input.field),
      }),
    },
  )}>${text}</${input.tagName}>`;
}

export function renderPreviewAttributes(input: {
  mode: ResumeRenderHtmlOptions["mode"];
  sectionId?: string | null;
  entryId?: string | null;
  targetId?: string | null;
}): string {
  if (input.mode !== "preview") {
    return "";
  }

  const attributes: string[] = [];

  if (input.sectionId) {
    attributes.push(`data-resume-section-id="${escapeHtml(input.sectionId)}"`);
  }

  if (input.entryId) {
    attributes.push(`data-resume-entry-id="${escapeHtml(input.entryId)}"`);
  }

  if (input.targetId) {
    attributes.push(`data-resume-target-id="${escapeHtml(input.targetId)}"`);
  }

  if (attributes.length > 0) {
    attributes.push('role="button"');
    attributes.push('tabindex="0"');
  }

  return attributes.length > 0 ? ` ${attributes.join(" ")}` : "";
}

/**
 * A letter on a page: the text, in paragraphs, with ordinary margins.
 *
 * Deliberately plain. A letter that looks like a letter is what an employer
 * expects; anything more decorative reads as generated.
 *
 * Two print faults are handled here. A web address or email longer than the
 * line used to run past the right margin, and Chromium then shrank the whole
 * page to fit it, so the letter printed small with that line cut off; long
 * words now wrap inside the margins. And a letter a few lines over one page
 * printed its sign-off alone on page two; the closing paragraph now keeps
 * the last lines of the paragraph before it on its page.
 */
export function renderCoverLetterHtml(
  text: string,
  authorName: string,
): string {
  const paragraphs = text
    .split(/\n{2,}/u)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map(
      (paragraph) =>
        `<p>${escapeHtml(paragraph).replace(/\n/gu, "<br />")}</p>`,
    )
    .join("\n");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(authorName)} — cover letter</title>
    <style>
      @page { size: Letter; margin: 22mm 20mm; }
      body {
        font-family: Georgia, "Times New Roman", serif;
        font-size: 11.5pt;
        line-height: 1.55;
        color: #111;
        margin: 0;
        overflow-wrap: anywhere;
      }
      p { margin: 0 0 12pt; orphans: 2; widows: 2; }
      p:last-child { margin-bottom: 0; break-before: avoid; page-break-before: avoid; break-inside: avoid; page-break-inside: avoid; }
    </style>
  </head>
  <body>
${paragraphs}
  </body>
</html>`;
}
