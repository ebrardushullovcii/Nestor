import type {
  CandidateProfile,
  ResumeDraftSection,
  ResumeDraftSourceRef,
} from "@nestor/contracts";

import type { ResumeBaseProfile } from "./resume-diff-types";
export function normalizeCompare(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}

export function uniqueCaseInsensitive(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function findRefSnippet(
  refs: readonly ResumeDraftSourceRef[] | undefined,
  sourceId: string,
): string | null {
  if (!refs) return null;
  const match = refs.find((ref) => ref.sourceId === sourceId);
  const value = match?.snippet?.trim();
  return value ? value : null;
}

export function isLanguageSkillsSection(section: ResumeDraftSection): boolean {
  return (
    section.kind === "skills" &&
    (section.id === "section_languages" ||
      normalizeCompare(section.label).includes("language"))
  );
}

export function isCandidateProfile(
  profile: ResumeBaseProfile,
): profile is CandidateProfile {
  return "experiences" in profile && Array.isArray(profile.experiences);
}

export function resolveProfileHeadline(
  profile: ResumeBaseProfile | null | undefined,
): string {
  if (!profile) return "";
  if (!isCandidateProfile(profile)) {
    return profile.fields.headline?.trim() ?? "";
  }
  const own = profile.headline?.trim();
  if (own) return own;
  const current =
    profile.experiences.find((entry) => !entry.isDraft && entry.isCurrent) ??
    profile.experiences.find((entry) => !entry.isDraft);
  return current?.title?.trim() ?? "";
}

export function resolveProfileSummary(
  profile: ResumeBaseProfile | null | undefined,
): string {
  if (!profile) return "";
  if (!isCandidateProfile(profile)) {
    return (
      profile.fields.summary?.trim() ||
      profile.fields["professionalSummary.fullSummary"]?.trim() ||
      profile.fields["professionalSummary.shortValueProposition"]?.trim() ||
      ""
    );
  }
  return (
    profile.summary?.trim() ||
    profile.professionalSummary?.fullSummary?.trim() ||
    profile.professionalSummary?.shortValueProposition?.trim() ||
    ""
  );
}

export function resolveProfileSkills(
  profile: ResumeBaseProfile | null | undefined,
): string[] {
  if (!profile) return [];
  if (!isCandidateProfile(profile)) {
    return uniqueCaseInsensitive([
      ...(profile.lists.skills ?? []),
      ...(profile.lists["skillGroups.coreSkills"] ?? []),
      ...(profile.lists["skillGroups.tools"] ?? []),
      ...(profile.lists["skillGroups.languagesAndFrameworks"] ?? []),
    ]);
  }
  return uniqueCaseInsensitive([
    ...(profile.skills ?? []),
    ...(profile.skillGroups?.coreSkills ?? []),
    ...(profile.skillGroups?.tools ?? []),
    ...(profile.skillGroups?.languagesAndFrameworks ?? []),
  ]);
}

export function parseStoredBaseSkills(raw: string | null): string[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return uniqueCaseInsensitive(
      parsed.filter((entry): entry is string => typeof entry === "string"),
    );
  } catch {
    return null;
  }
}
