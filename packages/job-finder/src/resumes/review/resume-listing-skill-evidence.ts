import type { SavedJob, ResumeDraftSourceRef } from "@nestor/contracts";
import { createSourceRef } from "../editing/resume-workspace-primitives";

const MAX_LISTING_SKILL_SNIPPET_CHARS = 200;

function escapeSkillRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function findSkillMatchIndex(haystack: string, skill: string): number {
  const needle = skill.trim();
  if (!needle) return -1;
  const escaped = escapeSkillRegex(needle).replace(/\s+/gu, "\\s+");
  const startBoundary = /^[A-Za-z0-9]/u.test(needle) ? "(?<![A-Za-z0-9])" : "";
  const endBoundary = /[A-Za-z0-9]$/u.test(needle) ? "(?![A-Za-z0-9])" : "";
  const match = new RegExp(
    `${startBoundary}${escaped}${endBoundary}`,
    "iu",
  ).exec(haystack);
  return match?.index ?? -1;
}

function compactMatchedSnippet(
  text: string,
  matchIndex: number,
  matchLength: number,
): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= MAX_LISTING_SKILL_SNIPPET_CHARS) return collapsed;
  const start = Math.max(
    0,
    Math.min(
      matchIndex -
        Math.floor((MAX_LISTING_SKILL_SNIPPET_CHARS - matchLength) / 2),
      collapsed.length - MAX_LISTING_SKILL_SNIPPET_CHARS,
    ),
  );
  const raw = collapsed.slice(start, start + MAX_LISTING_SKILL_SNIPPET_CHARS);
  const trimmed = start > 0 ? raw.replace(/^\S*\s+/u, "") : raw;
  const hasMore = start + MAX_LISTING_SKILL_SNIPPET_CHARS < collapsed.length;
  const endTrimmed = hasMore ? trimmed.replace(/\s+\S*$/u, "") : trimmed;
  const combined = `${start > 0 ? "…" : ""}${endTrimmed.trim()}${hasMore ? "…" : ""}`;
  return combined.length <= MAX_LISTING_SKILL_SNIPPET_CHARS
    ? combined
    : `${combined.slice(0, MAX_LISTING_SKILL_SNIPPET_CHARS - 1).trimEnd()}…`;
}

export function buildListingSkillJobRef(
  job: SavedJob,
  skill: string,
  fallbackJobRef: ResumeDraftSourceRef,
): ResumeDraftSourceRef {
  const normalizedSkill = skill.trim().toLowerCase();
  const candidates: string[] = [
    ...job.minimumQualifications,
    ...job.preferredQualifications,
    ...job.responsibilities,
    ...job.description
      .split(/\r?\n|(?<=[.!?])\s+/u)
      .map((part) => part.replace(/\s+/gu, " ").trim())
      .filter(Boolean),
    ...(job.summary
      ? job.summary
          .split(/\r?\n|(?<=[.!?])\s+/u)
          .map((part) => part.replace(/\s+/gu, " ").trim())
          .filter(Boolean)
      : []),
  ];
  for (const candidate of candidates) {
    const collapsed = candidate.replace(/\s+/gu, " ").trim();
    const index = findSkillMatchIndex(collapsed, skill);
    if (index >= 0) {
      return createSourceRef(
        "job",
        job.id,
        compactMatchedSnippet(collapsed, index, skill.trim().length),
      );
    }
  }
  const matchedKeySkill = job.keySkills.find(
    (entry) =>
      entry.trim().toLowerCase() === normalizedSkill ||
      findSkillMatchIndex(entry, skill) >= 0,
  );
  if (matchedKeySkill) {
    return createSourceRef(
      "job",
      job.id,
      `Listing key skill: ${matchedKeySkill.trim()}`.slice(
        0,
        MAX_LISTING_SKILL_SNIPPET_CHARS,
      ),
    );
  }
  return fallbackJobRef;
}
