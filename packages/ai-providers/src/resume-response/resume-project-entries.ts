import type { TailoredResumeDraft } from "../shared";
import { uniqueStrings } from "../deterministic";
import { parseEvidenceLinkedText } from "../resume-generation-grounding";
import { normalizeNullableString } from "./resume-proposal-fields";
import { normalizeComparableText } from "./resume-canonical-dates";
import {
  selectGroundedResumeText,
  selectGroundedResumeBullets,
} from "./resume-grounded-prose";
import type { ResumeRewriteContext } from "./resume-experience-entries";

type FallbackProjectEntry = TailoredResumeDraft["projectEntries"][number];

export function normalizeProjectEntries(
  entries: Array<{
    name?: string | null;
    role?: string | null;
    summary?: unknown;
    summaryEvidenceRefs?: unknown;
    outcome?: unknown;
    outcomeEvidenceRefs?: unknown;
    bullets?: unknown[];
    bulletEvidenceRefs?: unknown;
    profileRecordId?: string | null;
  }>,
  fallbackEntries: readonly FallbackProjectEntry[],
  rewriteContext: ResumeRewriteContext,
): FallbackProjectEntry[] {
  const entriesByProfileRecordId = new Map(
    entries.flatMap((entry) => {
      const profileRecordId = normalizeNullableString(entry.profileRecordId);
      return profileRecordId ? ([[profileRecordId, entry]] as const) : [];
    }),
  );

  return fallbackEntries.map((fallbackEntry) => {
    if (!fallbackEntry.profileRecordId) {
      return fallbackEntry;
    }

    const matchedEntry =
      entriesByProfileRecordId.get(fallbackEntry.profileRecordId) ??
      entries.find(
        (entry) =>
          normalizeComparableText(entry.name) ===
            normalizeComparableText(fallbackEntry.name) &&
          (!entry.role ||
            normalizeComparableText(entry.role) ===
              normalizeComparableText(fallbackEntry.role)),
      );
    if (!matchedEntry) {
      return fallbackEntry;
    }

    const allowedScope = {
      scope: "project" as const,
      profileRecordId: fallbackEntry.profileRecordId,
    };
    return {
      ...fallbackEntry,
      summary: selectGroundedResumeText({
        generated: matchedEntry.summary,
        companionEvidenceRefs: matchedEntry.summaryEvidenceRefs,
        fallback: fallbackEntry.summary,
        canonical: fallbackEntry.summary,
        rewriteContext,
        allowedScope,
      }),
      outcome: selectGroundedResumeText({
        generated: matchedEntry.outcome,
        companionEvidenceRefs: matchedEntry.outcomeEvidenceRefs,
        fallback: fallbackEntry.outcome,
        canonical: fallbackEntry.outcome,
        rewriteContext,
        allowedScope,
      }),
      summarySource:
        parseEvidenceLinkedText(
          matchedEntry.summary,
          matchedEntry.summaryEvidenceRefs,
        ) ?? undefined,
      outcomeSource:
        parseEvidenceLinkedText(
          matchedEntry.outcome,
          matchedEntry.outcomeEvidenceRefs,
        ) ?? undefined,
      ...selectGroundedResumeBullets(
        matchedEntry.bullets,
        matchedEntry.bulletEvidenceRefs,
        fallbackEntry.bullets,
        uniqueStrings(
          [fallbackEntry.summary, fallbackEntry.outcome].filter(
            (value): value is string => Boolean(value),
          ),
        ),
        rewriteContext,
      ),
    };
  });
}
