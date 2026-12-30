import type {
  CandidateProfile,
  ResumeDraft,
  ResumeDraftBullet,
  ResumeDraftEntry,
  ResumeDraftSection,
} from "@nestor/contracts";

import {
  TAILOR_BASE_PREFIX,
  TAILOR_REASON_PREFIX,
  type ResumeBaseProfile,
  type EntryDiffGroup,
  type EntryBulletDiff,
  type TextFieldDiff,
} from "./resume-diff-types";
import {
  findRefSnippet,
  isCandidateProfile,
  normalizeCompare,
} from "./resume-diff-profile";

function fallbackProfileBullet(
  bullet: ResumeDraftBullet,
  entry: ResumeDraftEntry,
  baseAchievements: readonly string[],
): string {
  if (!entry.profileRecordId || baseAchievements.length === 0) return "";
  const prefix = `experience:${entry.profileRecordId}:achievement:`;
  for (const ref of bullet.sourceRefs) {
    if (ref.sourceId?.startsWith(prefix)) {
      const idx = Number(ref.sourceId.slice(prefix.length));
      if (Number.isInteger(idx) && idx >= 0 && idx < baseAchievements.length) {
        return baseAchievements[idx] ?? "";
      }
    }
  }
  return "";
}

function formatEntryTitle(entry: ResumeDraftEntry): {
  title: string;
  subtitle: string | null;
} {
  const title = entry.title?.trim() || entry.subtitle?.trim() || "Role";
  const subtitle =
    entry.title?.trim() && entry.subtitle?.trim()
      ? entry.subtitle.trim()
      : null;
  return { title, subtitle };
}

export function compareResumeEntries(
  draft: ResumeDraft,
  baseProfile?: ResumeBaseProfile | null,
): EntryDiffGroup[] {
  const candidate =
    baseProfile && isCandidateProfile(baseProfile) ? baseProfile : null;
  const experienceById = new Map(
    (candidate?.experiences ?? []).map((exp) => [exp.id, exp]),
  );
  const projectById = new Map(
    (candidate?.projects ?? []).map((proj) => [proj.id, proj]),
  );

  const entries: EntryDiffGroup[] = [];
  const profiles = { experienceById, projectById };
  for (const section of draft.sections) {
    if (section.kind !== "experience" && section.kind !== "projects") continue;
    for (const entry of section.entries) {
      const change = compareEntry(section, entry, profiles);
      if (change) entries.push(change);
    }
  }
  return entries;
}

function compareEntry(
  section: ResumeDraftSection,
  entry: ResumeDraftEntry,
  {
    experienceById,
    projectById,
  }: {
    experienceById: Map<string, CandidateProfile["experiences"][number]>;
    projectById: Map<string, CandidateProfile["projects"][number]>;
  },
): EntryDiffGroup | null {
  const baseExp =
    section.kind === "experience" && entry.profileRecordId
      ? experienceById.get(entry.profileRecordId)
      : undefined;
  const baseProj =
    section.kind === "projects" && entry.profileRecordId
      ? projectById.get(entry.profileRecordId)
      : undefined;
  const entryReason = findRefSnippet(
    entry.sourceRefs,
    `${TAILOR_REASON_PREFIX}entry`,
  );
  const summaryChange = compareEntrySummary(
    entry,
    section.included && entry.included,
    baseExp?.summary ?? baseProj?.summary,
    entryReason,
  );

  const bulletChanges = compareBullets(
    section,
    entry,
    baseExp?.achievements ?? [],
  );
  const hidden = !section.included || !entry.included;
  if (hidden || summaryChange || bulletChanges.length > 0) {
    const { title, subtitle } = formatEntryTitle(entry);
    return {
      sectionId: section.id,
      sectionLabel: section.label,
      entryId: entry.id,
      title,
      subtitle,
      hidden,
      hiddenReason: hidden ? entryReason : null,
      summaryChange,
      bulletChanges,
    };
  }
  return null;
}

function compareBullets(
  section: ResumeDraftSection,
  entry: ResumeDraftEntry,
  baseAchievements: readonly string[],
) {
  const bulletChanges: EntryBulletDiff[] = [];
  for (const bullet of entry.bullets) {
    const baseBullet =
      findRefSnippet(bullet.sourceRefs, `${TAILOR_BASE_PREFIX}bullet`) ??
      fallbackProfileBullet(bullet, entry, baseAchievements);
    const bulletReason = findRefSnippet(
      bullet.sourceRefs,
      `${TAILOR_REASON_PREFIX}bullet`,
    );
    if (!entry.included || !section.included) continue;
    if (!bullet.included) {
      bulletChanges.push({
        kind: "hidden",
        sectionId: section.id,
        entryId: entry.id,
        bulletId: bullet.id,
        before: bullet.text,
        after: "",
        reason: bulletReason,
      });
      continue;
    }
    if (
      baseBullet &&
      normalizeCompare(bullet.text) !== normalizeCompare(baseBullet)
    ) {
      bulletChanges.push({
        kind: "edited",
        sectionId: section.id,
        entryId: entry.id,
        bulletId: bullet.id,
        before: baseBullet,
        after: bullet.text,
        reason: bulletReason,
      });
    } else if (!baseBullet && bulletReason) {
      bulletChanges.push({
        kind: "added",
        sectionId: section.id,
        entryId: entry.id,
        bulletId: bullet.id,
        before: "",
        after: bullet.text,
        reason: bulletReason,
      });
    }
  }

  return bulletChanges;
}

function compareEntrySummary(
  entry: ResumeDraftEntry,
  included: boolean,
  profileSummary: string | null | undefined,
  entryReason: string | null,
): TextFieldDiff | null {
  const baseEntrySummary =
    findRefSnippet(entry.sourceRefs, `${TAILOR_BASE_PREFIX}entry_summary`) ??
    (profileSummary ?? "").trim() ??
    "";
  const afterSummary = entry.summary?.trim() ?? "";
  return included &&
    (baseEntrySummary
      ? normalizeCompare(afterSummary) !== normalizeCompare(baseEntrySummary)
      : Boolean(afterSummary && entryReason))
    ? {
        before: baseEntrySummary,
        after: afterSummary,
        reason: entryReason,
      }
    : null;
}
