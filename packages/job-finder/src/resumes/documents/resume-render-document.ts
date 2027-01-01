import {
  type ResumeDraftSection,
  type ResumeDraft,
  type CandidateProfile,
  type ResumeRenderDocument,
  buildResumeRenderHeader,
} from "@nestor/contracts";
import {
  normalizeResumeDraftSectionEntryOrdering,
  normalizeResumeDraftEntryOrdering,
} from "../content/resume-entry-ordering";
import { formatEntryDateRange } from "../content/resume-entry-dates";
import { joinCompact } from "../content/resume-entry-format";

function toSectionPreviewLines(
  section: ResumeDraftSection,
  draft: ResumeDraft,
): string[] {
  const lines: string[] = [];
  const orderedSection = normalizeResumeDraftSectionEntryOrdering(section);

  if (orderedSection.text?.trim()) {
    lines.push(orderedSection.text.trim());
  }

  for (const entry of orderedSection.entries
    .filter((item) => item.included)
    .sort((left, right) => left.sortOrder - right.sortOrder)) {
    const entryDateRange = formatEntryDateRange(entry, draft);
    const heading = joinCompact(
      [
        joinCompact([entry.title, entry.subtitle], " — "),
        joinCompact([entry.location, entryDateRange], " · "),
      ],
      " · ",
    );

    if (heading) {
      lines.push(heading);
    }

    if (entry.summary?.trim()) {
      lines.push(entry.summary.trim());
    }

    lines.push(
      ...entry.bullets
        .filter((bullet) => bullet.included)
        .map((bullet) => bullet.text.trim())
        .filter(Boolean),
    );
  }

  lines.push(
    ...orderedSection.bullets
      .filter((bullet) => bullet.included)
      .map((bullet) => bullet.text.trim())
      .filter(Boolean),
  );

  return lines;
}

export type { ResumeRenderDocument } from "@nestor/contracts";

interface ResumeRenderOptions {
  includePreviewAnchors?: boolean;
}

export function buildPreviewSectionsFromResumeDraft(
  draft: ResumeDraft,
): Array<{ heading: string; lines: string[] }> {
  const orderedDraft = normalizeResumeDraftEntryOrdering(draft);

  return [...orderedDraft.sections]
    .filter((section) => section.included)
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .map((section) => ({
      heading: section.label,
      lines: toSectionPreviewLines(section, draft),
    }))
    .filter((section) => section.lines.length > 0);
}

export function buildResumeRenderDocument(
  profile: CandidateProfile,
  draft: ResumeDraft,
  options?: ResumeRenderOptions,
): ResumeRenderDocument {
  const orderedDraft = normalizeResumeDraftEntryOrdering(draft);
  const includePreviewAnchors = options?.includePreviewAnchors ?? false;
  return {
    ...buildResumeRenderHeader(profile, orderedDraft),
    ...(orderedDraft.sectionOrder
      ? { sectionOrder: orderedDraft.sectionOrder }
      : {}),
    ...(includePreviewAnchors ? { includePreviewAnchors } : {}),
    sections: [...orderedDraft.sections]
      .filter((section) => section.included)
      .sort((left, right) => left.sortOrder - right.sortOrder)
      .map((section) => ({
        id: section.id,
        kind: section.kind,
        label: section.label,
        text: section.text?.trim() || null,
        bullets: section.bullets
          .filter((bullet) => bullet.included)
          .map((bullet) => ({
            id: bullet.id,
            text: bullet.text.trim(),
          }))
          .filter((bullet) => Boolean(bullet.text)),
        entries: section.entries
          .filter((entry) => entry.included)
          .sort((left, right) => left.sortOrder - right.sortOrder)
          .map((entry) => {
            const dateRange = formatEntryDateRange(entry, draft);

            return {
              id: entry.id,
              title: entry.title?.trim() || null,
              subtitle: entry.subtitle?.trim() || null,
              location: entry.location?.trim() || null,
              dateRange,
              startDate: entry.startDate?.trim() || null,
              endDate: entry.endDate?.trim() || null,
              isCurrent: entry.isCurrent,
              heading: joinCompact(
                [
                  joinCompact([entry.title, entry.subtitle], " — "),
                  joinCompact([entry.location, dateRange], " · "),
                ],
                " · ",
              ),
              summary: entry.summary?.trim() || null,
              bullets: entry.bullets
                .filter((bullet) => bullet.included)
                .map((bullet) => ({
                  id: bullet.id,
                  text: bullet.text.trim(),
                }))
                .filter((bullet) => Boolean(bullet.text)),
            };
          }),
      }))
      .filter(
        (section) =>
          Boolean(section.text) ||
          section.bullets.length > 0 ||
          section.entries.length > 0,
      ),
  };
}
