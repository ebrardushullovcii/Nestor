import type { TailoredResumeDraft } from "../shared";
import { buildDeterministicStructuredResumeDraft } from "../deterministic";
import { parseEvidenceLinkedText } from "../resume-generation-grounding";
import { normalizeNullableString } from "./resume-proposal-fields";
import {
  normalizeComparableText,
  canonicalizeComparableDateRange,
  isPlausibleResumeDateRange,
  selectCanonicalDateRange,
} from "./resume-canonical-dates";
import {
  selectGroundedResumeText,
  selectGroundedResumeBullets,
} from "./resume-grounded-prose";

type FallbackExperienceEntry = TailoredResumeDraft["experienceEntries"][number];

export interface CanonicalExperienceEvidence {
  summary: string | null;
  bullets: readonly string[];
}

export interface ResumeGenerationQualityAccumulator {
  proposedRewriteCount: number;
  acceptedRewriteCount: number;
  /** Accepted on the model's wording alone, without a matched line of evidence. */
  unverifiedRewriteCount: number;
  rejectedRewriteCount: number;
  acceptedRewriteCharacters: number;
  acceptedInferredRewriteCount: number;
}

/** What one draft completion counts while it keeps the model's lines. */
export interface ResumeRewriteContext {
  quality: ResumeGenerationQualityAccumulator;
}

function entryMatchesFallback(
  entry: {
    title?: string | null;
    employer?: string | null;
    dateRange?: string | null;
  },
  fallbackEntry: FallbackExperienceEntry,
): boolean {
  const entryTitle = normalizeComparableText(entry.title);
  const fallbackTitle = normalizeComparableText(fallbackEntry.title);
  const entryEmployer = normalizeComparableText(entry.employer);
  const fallbackEmployer = normalizeComparableText(fallbackEntry.employer);
  const entryDateRange = canonicalizeComparableDateRange(entry.dateRange);
  const fallbackDateRange = canonicalizeComparableDateRange(
    fallbackEntry.dateRange,
  );

  if (
    entryTitle &&
    fallbackTitle &&
    entryEmployer &&
    fallbackEmployer &&
    entryDateRange &&
    fallbackDateRange
  ) {
    return (
      entryTitle === fallbackTitle &&
      entryEmployer === fallbackEmployer &&
      entryDateRange === fallbackDateRange
    );
  }

  if (entryTitle && fallbackTitle && entryEmployer && fallbackEmployer) {
    return entryTitle === fallbackTitle && entryEmployer === fallbackEmployer;
  }

  if (entryTitle && fallbackTitle && entryDateRange && fallbackDateRange) {
    return entryTitle === fallbackTitle && entryDateRange === fallbackDateRange;
  }

  return false;
}

function entryConflictsWithFallback(
  entry: {
    title?: string | null;
    employer?: string | null;
    dateRange?: string | null;
  },
  fallbackEntry: FallbackExperienceEntry,
): boolean {
  const entryTitle = normalizeComparableText(entry.title);
  const fallbackTitle = normalizeComparableText(fallbackEntry.title);
  if (entryTitle && fallbackTitle && entryTitle !== fallbackTitle) {
    return true;
  }

  const entryEmployer = normalizeComparableText(entry.employer);
  const fallbackEmployer = normalizeComparableText(fallbackEntry.employer);
  if (entryEmployer && fallbackEmployer && entryEmployer !== fallbackEmployer) {
    return true;
  }

  const entryDateRange = canonicalizeComparableDateRange(entry.dateRange);
  const fallbackDateRange = canonicalizeComparableDateRange(
    fallbackEntry.dateRange,
  );
  if (
    isPlausibleResumeDateRange(entry.dateRange) &&
    isPlausibleResumeDateRange(fallbackEntry.dateRange) &&
    entryDateRange &&
    fallbackDateRange &&
    entryDateRange !== fallbackDateRange
  ) {
    return true;
  }

  return false;
}

/** Record IDs of the roles or projects the writer left off for this job. */
export function collectWriterHiddenRecordIds(entries: unknown): Set<string> {
  const hidden = new Set<string>();
  if (!Array.isArray(entries)) return hidden;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as { hidden?: unknown; profileRecordId?: unknown };
    if (record.hidden === true && typeof record.profileRecordId === "string") {
      hidden.add(record.profileRecordId.trim());
    }
  }
  return hidden;
}

export function normalizeExperienceEntries(
  entries: Array<{
    title?: string | null;
    employer?: string | null;
    location?: string | null;
    dateRange?: string | null;
    summary?: unknown;
    summaryEvidenceRefs?: unknown;
    bullets?: unknown[];
    bulletEvidenceRefs?: unknown;
    profileRecordId?: string | null;
  }>,
  fallbackEntries: ReturnType<
    typeof buildDeterministicStructuredResumeDraft
  >["experienceEntries"],
  canonicalEvidenceByRecordId: ReadonlyMap<string, CanonicalExperienceEvidence>,
  rewriteContext: ResumeRewriteContext,
) {
  const knownFallbackIds = new Set(
    fallbackEntries
      .map((entry) => entry.profileRecordId)
      .filter((value): value is string => Boolean(value)),
  );
  const fallbackEntriesById = new Map(
    fallbackEntries.flatMap((entry) =>
      entry.profileRecordId ? [[entry.profileRecordId, entry] as const] : [],
    ),
  );
  const entriesByFallbackId = new Map<string, (typeof entries)[number]>();
  const usedEntryIndexes = new Set<number>();

  entries.forEach((entry, index) => {
    const entryRecordId = normalizeNullableString(entry.profileRecordId);
    if (!entryRecordId || !knownFallbackIds.has(entryRecordId)) {
      return;
    }

    const fallbackEntry = fallbackEntriesById.get(entryRecordId);
    if (!fallbackEntry || entryConflictsWithFallback(entry, fallbackEntry)) {
      return;
    }

    if (!entriesByFallbackId.has(entryRecordId)) {
      entriesByFallbackId.set(entryRecordId, entry);
      usedEntryIndexes.add(index);
    }
  });

  fallbackEntries.forEach((fallbackEntry) => {
    if (
      !fallbackEntry.profileRecordId ||
      entriesByFallbackId.has(fallbackEntry.profileRecordId)
    ) {
      return;
    }

    const matchedIndex = entries.findIndex((entry, index) => {
      if (usedEntryIndexes.has(index)) {
        return false;
      }

      const entryRecordId = normalizeNullableString(entry.profileRecordId);
      if (entryRecordId && knownFallbackIds.has(entryRecordId)) {
        return false;
      }

      return entryMatchesFallback(entry, fallbackEntry);
    });

    if (matchedIndex >= 0) {
      entriesByFallbackId.set(
        fallbackEntry.profileRecordId,
        entries[matchedIndex]!,
      );
      usedEntryIndexes.add(matchedIndex);
    }
  });

  let nextUnusedEntryIndex = 0;

  return fallbackEntries.map((fallbackEntry, index) => {
    let matchedEntry: (typeof entries)[number] | null;

    if (fallbackEntry.profileRecordId) {
      matchedEntry =
        entriesByFallbackId.get(fallbackEntry.profileRecordId) ?? null;
    } else {
      const directMatch = usedEntryIndexes.has(index)
        ? null
        : (entries[index] ?? null);
      if (directMatch) {
        usedEntryIndexes.add(index);
        matchedEntry = directMatch;
      } else {
        while (
          nextUnusedEntryIndex < entries.length &&
          usedEntryIndexes.has(nextUnusedEntryIndex)
        ) {
          nextUnusedEntryIndex += 1;
        }

        matchedEntry = entries[nextUnusedEntryIndex] ?? null;
        if (matchedEntry) {
          usedEntryIndexes.add(nextUnusedEntryIndex);
          nextUnusedEntryIndex += 1;
        }
      }
    }

    if (!matchedEntry) {
      return fallbackEntry;
    }

    const fallbackDateRange = fallbackEntry.dateRange ?? null;
    const dateRange = selectCanonicalDateRange({
      fallback: fallbackDateRange,
    });
    const canonicalEvidence = fallbackEntry.profileRecordId
      ? canonicalEvidenceByRecordId.get(fallbackEntry.profileRecordId)
      : null;
    const allowedScope = fallbackEntry.profileRecordId
      ? {
          scope: "experience" as const,
          profileRecordId: fallbackEntry.profileRecordId,
        }
      : undefined;
    const { bullets, bulletSources } = selectGroundedResumeBullets(
      matchedEntry.bullets,
      matchedEntry.bulletEvidenceRefs,
      fallbackEntry.bullets,
      canonicalEvidence?.bullets ?? [],
      rewriteContext,
    );

    return {
      // Identity metadata always comes from the canonical candidate profile.
      // Evidence references currently authorize prose only, so accepting model
      // title, employer, location, or date values here would create an escape
      // hatch around the grounding checks below.
      title: fallbackEntry.title ?? null,
      employer: fallbackEntry.employer ?? null,
      location: fallbackEntry.location ?? null,
      dateRange,
      summary: selectGroundedResumeText({
        generated: matchedEntry.summary,
        companionEvidenceRefs: matchedEntry.summaryEvidenceRefs,
        fallback: fallbackEntry.summary,
        canonical: canonicalEvidence?.summary,
        rewriteContext,
        allowedScope,
      }),
      summarySource:
        parseEvidenceLinkedText(
          matchedEntry.summary,
          matchedEntry.summaryEvidenceRefs,
        ) ?? undefined,
      bullets,
      bulletSources,
      bulletSourceAchievementIds: bullets.map((text) => {
        const sources = bulletSources.flatMap((line) =>
          line.text === text ? line.sourceAchievementIds : [],
        );
        return (canonicalEvidence?.bullets ?? []).flatMap((source, index) => {
          const id = `experience:${fallbackEntry.profileRecordId}:achievement:${index}`;
          return sources.includes(id) || source.trim() === text ? [id] : [];
        });
      }),
      profileRecordId: fallbackEntry.profileRecordId ?? null,
    };
  });
}
