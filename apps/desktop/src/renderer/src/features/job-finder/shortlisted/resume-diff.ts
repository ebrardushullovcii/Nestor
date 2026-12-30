import type {
  CandidateProfile,
  ProfileOverview,
  ResumeDraft,
  ResumeDraftBullet,
  ResumeDraftEntry,
  ResumeDraftSection,
  ResumeDraftSourceRef,
} from "@nestor/contracts";

export type ResumeBaseProfile = CandidateProfile | ProfileOverview;

/**
 * Matches `packages/job-finder/src/resumes/resume-change-diff.ts` without
 * crossing the renderer import boundary.
 */
export const TAILOR_REASON_PREFIX = "tailor_reason:";
export const TAILOR_BASE_PREFIX = "tailor_base:";
export const TAILOR_REWRITE_NOTE_SOURCE_ID = "tailor_rewrite_note";
export const TAILOR_APPLIED_NOTE_SOURCE_ID = "tailor_applied_note";

export interface TextFieldDiff {
  before: string;
  after: string;
  reason: string | null;
}

export interface SummaryDiff extends TextFieldDiff {
  sectionId: string;
}

export interface EntryBulletDiff {
  kind: "edited" | "added" | "hidden";
  sectionId: string;
  entryId: string;
  bulletId: string;
  before: string;
  after: string;
  reason: string | null;
}

export interface EntryDiffGroup {
  sectionId: string;
  sectionLabel: string;
  entryId: string;
  title: string;
  subtitle: string | null;
  hidden: boolean;
  hiddenReason: string | null;
  summaryChange: TextFieldDiff | null;
  bulletChanges: EntryBulletDiff[];
}

export interface SkillsDiff {
  sectionId: string;
  visibleSkills: string[];
  addedSkills: string[];
  trimmedSkills: string[];
  reordered: boolean;
  reason: string | null;
}

export interface ResumeBaseDiff {
  appliedNote: string | null;
  headline: TextFieldDiff | null;
  summary: SummaryDiff | null;
  entries: EntryDiffGroup[];
  skills: SkillsDiff | null;
  totalChanges: number;
}

function normalizeCompare(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}

function uniqueCaseInsensitive(values: readonly string[]): string[] {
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

function findRefSnippet(
  refs: readonly ResumeDraftSourceRef[] | undefined,
  sourceId: string,
): string | null {
  if (!refs) return null;
  const match = refs.find((ref) => ref.sourceId === sourceId);
  const value = match?.snippet?.trim();
  return value ? value : null;
}

function isLanguageSkillsSection(section: ResumeDraftSection): boolean {
  return (
    section.kind === "skills" &&
    (section.id === "section_languages" ||
      normalizeCompare(section.label).includes("language"))
  );
}

function isCandidateProfile(
  profile: ResumeBaseProfile,
): profile is CandidateProfile {
  return "experiences" in profile && Array.isArray(profile.experiences);
}

function resolveProfileHeadline(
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

function resolveProfileSummary(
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

function resolveProfileSkills(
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

function parseStoredBaseSkills(raw: string | null): string[] | null {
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

const NULL_PROFILE_KEY: object = {};
const diffCache = new WeakMap<ResumeDraft, WeakMap<object, ResumeBaseDiff>>();

export const EMPTY_RESUME_BASE_DIFF: ResumeBaseDiff = {
  appliedNote: null,
  headline: null,
  summary: null,
  entries: [],
  skills: null,
  totalChanges: 0,
};

/** Returns a previously computed diff for `(draft, baseProfile)` in O(1), or null. */
export function peekCachedResumeBaseDiff(
  draft: ResumeDraft | null | undefined,
  baseProfile?: ResumeBaseProfile | null,
): ResumeBaseDiff | null {
  if (!draft) return EMPTY_RESUME_BASE_DIFF;
  const byProfile = diffCache.get(draft);
  if (!byProfile) return null;
  return byProfile.get(baseProfile ?? NULL_PROFILE_KEY) ?? null;
}

/**
 * Deterministically computes what changed between the candidate's base profile
 * and a tailored resume draft, pairing every change with its concise 1-line
 * reason when recorded in `draft.sections[*].sourceRefs`.
 */
export function computeResumeBaseDiff(
  draft: ResumeDraft | null | undefined,
  baseProfile?: ResumeBaseProfile | null,
): ResumeBaseDiff {
  if (!draft) return EMPTY_RESUME_BASE_DIFF;
  const profileKey = baseProfile ?? NULL_PROFILE_KEY;
  const cached = diffCache.get(draft)?.get(profileKey);
  if (cached) return cached;
  const computed = computeResumeBaseDiffUncached(draft, baseProfile);
  let byProfile = diffCache.get(draft);
  if (!byProfile) {
    byProfile = new WeakMap<object, ResumeBaseDiff>();
    diffCache.set(draft, byProfile);
  }
  byProfile.set(profileKey, computed);
  return computed;
}

function computeResumeBaseDiffUncached(
  draft: ResumeDraft,
  baseProfile?: ResumeBaseProfile | null,
): ResumeBaseDiff {

  let appliedNote: string | null = null;
  for (const section of draft.sections) {
    const note = findRefSnippet(
      section.sourceRefs,
      TAILOR_APPLIED_NOTE_SOURCE_ID,
    );
    if (note) {
      appliedNote = note;
      break;
    }
  }

  const firstRefs = draft.sections.flatMap((section) => section.sourceRefs);
  const tailoredHeadline = draft.identity?.headline?.trim() ?? "";
  const baseHeadline =
    findRefSnippet(firstRefs, `${TAILOR_BASE_PREFIX}headline`) ??
    resolveProfileHeadline(baseProfile);
  const headlineReason = findRefSnippet(
    firstRefs,
    `${TAILOR_REASON_PREFIX}headline`,
  );
  const headline: TextFieldDiff | null =
    draft.identity &&
    (baseHeadline
      ? normalizeCompare(tailoredHeadline) !== normalizeCompare(baseHeadline)
      : Boolean(tailoredHeadline && headlineReason))
      ? {
          before: baseHeadline,
          after: tailoredHeadline,
          reason: headlineReason,
        }
      : null;

  let summary: SummaryDiff | null = null;
  const summarySection = draft.sections.find(
    (section) => section.kind === "summary",
  );
  if (summarySection) {
    const after = summarySection.text?.trim() ?? "";
    const before =
      findRefSnippet(
        summarySection.sourceRefs,
        `${TAILOR_BASE_PREFIX}summary`,
      ) ?? resolveProfileSummary(baseProfile);
    const reason = findRefSnippet(
      summarySection.sourceRefs,
      `${TAILOR_REASON_PREFIX}summary`,
    );
    if (
      before
        ? normalizeCompare(after) !== normalizeCompare(before)
        : Boolean(after && reason)
    ) {
      summary = {
        sectionId: summarySection.id,
        before,
        after,
        reason,
      };
    }
  }

  const candidate =
    baseProfile && isCandidateProfile(baseProfile) ? baseProfile : null;
  const experienceById = new Map(
    (candidate?.experiences ?? []).map((exp) => [exp.id, exp]),
  );
  const projectById = new Map(
    (candidate?.projects ?? []).map((proj) => [proj.id, proj]),
  );

  const entries: EntryDiffGroup[] = [];
  for (const section of draft.sections) {
    if (section.kind !== "experience" && section.kind !== "projects") continue;
    for (const entry of section.entries) {
      const baseExp =
        section.kind === "experience" && entry.profileRecordId
          ? experienceById.get(entry.profileRecordId)
          : undefined;
      const baseProj =
        section.kind === "projects" && entry.profileRecordId
          ? projectById.get(entry.profileRecordId)
          : undefined;
      const baseAchievements = baseExp?.achievements ?? [];
      const entryReason = findRefSnippet(
        entry.sourceRefs,
        `${TAILOR_REASON_PREFIX}entry`,
      );
      const baseEntrySummary =
        findRefSnippet(
          entry.sourceRefs,
          `${TAILOR_BASE_PREFIX}entry_summary`,
        ) ??
        (baseExp?.summary ?? baseProj?.summary ?? "")?.trim() ??
        "";
      const afterSummary = entry.summary?.trim() ?? "";
      const summaryChange: TextFieldDiff | null =
        section.included &&
        entry.included &&
        (baseEntrySummary
          ? normalizeCompare(afterSummary) !==
            normalizeCompare(baseEntrySummary)
          : Boolean(afterSummary && entryReason))
          ? {
              before: baseEntrySummary,
              after: afterSummary,
              reason: entryReason,
            }
          : null;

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

      const hidden = !section.included || !entry.included;
      if (hidden || summaryChange || bulletChanges.length > 0) {
        const { title, subtitle } = formatEntryTitle(entry);
        entries.push({
          sectionId: section.id,
          sectionLabel: section.label,
          entryId: entry.id,
          title,
          subtitle,
          hidden,
          hiddenReason: hidden ? entryReason : null,
          summaryChange,
          bulletChanges,
        });
      }
    }
  }

  let skills: SkillsDiff | null = null;
  const skillsSections = draft.sections.filter(
    (section) =>
      (section.kind === "skills" || section.kind === "keywords") &&
      !isLanguageSkillsSection(section),
  );
  const skillsSection = skillsSections[0];
  if (skillsSection) {
    const visibleSkills = uniqueCaseInsensitive(
      skillsSections
        .filter((section) => section.included)
        .flatMap((section) =>
          section.bullets
            .filter((bullet) => bullet.included)
            .map((bullet) => bullet.text),
        ),
    );
    const storedBase = parseStoredBaseSkills(
      skillsSections
        .map((section) =>
          findRefSnippet(section.sourceRefs, `${TAILOR_BASE_PREFIX}skills`),
        )
        .find((snippet): snippet is string => Boolean(snippet)) ?? null,
    );
    const baseSkills = storedBase ?? resolveProfileSkills(baseProfile);
    const skillsReason =
      skillsSections
        .map((section) =>
          findRefSnippet(section.sourceRefs, `${TAILOR_REASON_PREFIX}skills`),
        )
        .find((snippet): snippet is string => Boolean(snippet)) ?? null;
    if (baseSkills.length > 0 || skillsReason) {
      const baseKeys = new Set(baseSkills.map((skill) => skill.toLowerCase()));
      const visibleKeys = new Set(
        visibleSkills.map((skill) => skill.toLowerCase()),
      );
      const addedSkills = visibleSkills.filter(
        (skill) => !baseKeys.has(skill.toLowerCase()),
      );
      const trimmedSkills = baseSkills.filter(
        (skill) => !visibleKeys.has(skill.toLowerCase()),
      );
      const reordered =
        addedSkills.length === 0 &&
        trimmedSkills.length === 0 &&
        baseSkills.length > 0 &&
        visibleSkills.some(
          (skill, idx) =>
            baseSkills[idx]?.toLowerCase() !== skill.toLowerCase(),
        );
      if (addedSkills.length > 0 || trimmedSkills.length > 0 || reordered) {
        skills = {
          sectionId: skillsSection.id,
          visibleSkills,
          addedSkills,
          trimmedSkills,
          reordered,
          reason: skillsReason,
        };
      }
    }
  }

  const skillChanges = skills
    ? skills.addedSkills.length + skills.trimmedSkills.length > 0
      ? skills.addedSkills.length + skills.trimmedSkills.length
      : skills.reordered
        ? 1
        : 0
    : 0;

  const totalChanges =
    (headline ? 1 : 0) +
    (summary ? 1 : 0) +
    entries.reduce(
      (sum, group) =>
        sum +
        (group.hidden ? 1 : 0) +
        (group.summaryChange ? 1 : 0) +
        group.bulletChanges.length,
      0,
    ) +
    skillChanges;

  return {
    appliedNote,
    headline,
    summary,
    entries,
    skills,
    totalChanges,
  };
}

export function updateHeadlineInDraft(
  draft: ResumeDraft,
  nextHeadline: string,
): ResumeDraft {
  return {
    ...draft,
    identity: {
      fullName: draft.identity?.fullName ?? null,
      email: draft.identity?.email ?? null,
      phone: draft.identity?.phone ?? null,
      location: draft.identity?.location ?? null,
      portfolioUrl: draft.identity?.portfolioUrl ?? null,
      linkedinUrl: draft.identity?.linkedinUrl ?? null,
      githubUrl: draft.identity?.githubUrl ?? null,
      personalWebsiteUrl: draft.identity?.personalWebsiteUrl ?? null,
      additionalLinks: draft.identity?.additionalLinks ?? [],
      ...draft.identity,
      headline: nextHeadline.trim() || null,
    },
  };
}

export function updateSummaryInDraft(
  draft: ResumeDraft,
  sectionId: string,
  nextSummary: string,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) =>
      section.id === sectionId
        ? { ...section, text: nextSummary.trim() || null }
        : section,
    ),
  };
}

export function updateEntrySummaryInDraft(
  draft: ResumeDraft,
  sectionId: string,
  entryId: string,
  nextSummary: string,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) =>
      section.id !== sectionId
        ? section
        : {
            ...section,
            entries: section.entries.map((entry) =>
              entry.id === entryId
                ? { ...entry, summary: nextSummary.trim() || null }
                : entry,
            ),
          },
    ),
  };
}

export function setEntryIncludedInDraft(
  draft: ResumeDraft,
  sectionId: string,
  entryId: string,
  included: boolean,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) =>
      section.id !== sectionId
        ? section
        : {
            ...section,
            included: included || section.included,
            entries: section.entries.map((entry) =>
              entry.id === entryId ? { ...entry, included } : entry,
            ),
          },
    ),
  };
}

export function updateBulletTextInDraft(
  draft: ResumeDraft,
  sectionId: string,
  entryId: string,
  bulletId: string,
  nextText: string,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) =>
      section.id !== sectionId
        ? section
        : {
            ...section,
            entries: section.entries.map((entry) =>
              entry.id !== entryId
                ? entry
                : {
                    ...entry,
                    bullets: entry.bullets.map((bullet) =>
                      bullet.id === bulletId
                        ? { ...bullet, text: nextText.trim() }
                        : bullet,
                    ),
                  },
            ),
          },
    ),
  };
}

export function setBulletIncludedInDraft(
  draft: ResumeDraft,
  sectionId: string,
  entryId: string,
  bulletId: string,
  included: boolean,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) =>
      section.id !== sectionId
        ? section
        : {
            ...section,
            entries: section.entries.map((entry) =>
              entry.id !== entryId
                ? entry
                : {
                    ...entry,
                    bullets: entry.bullets.map((bullet) =>
                      bullet.id === bulletId ? { ...bullet, included } : bullet,
                    ),
                  },
            ),
          },
    ),
  };
}

export function removeSkillFromDraft(
  draft: ResumeDraft,
  sectionId: string,
  skillText: string,
): ResumeDraft {
  const key = skillText.trim().toLowerCase();
  return {
    ...draft,
    sections: draft.sections.map((section) => {
      const isSkillGroup =
        section.id === sectionId ||
        ((section.kind === "skills" || section.kind === "keywords") &&
          !isLanguageSkillsSection(section));
      if (!isSkillGroup || section.locked) return section;
      return {
        ...section,
        bullets: section.bullets.map((bullet) =>
          !bullet.locked && bullet.text.trim().toLowerCase() === key
            ? { ...bullet, included: false }
            : bullet,
        ),
      };
    }),
  };
}

export function restoreSkillInDraft(
  draft: ResumeDraft,
  sectionId: string,
  skillText: string,
): ResumeDraft {
  const clean = skillText.trim();
  if (!clean) return draft;
  const key = clean.toLowerCase();
  const existingSection = draft.sections.find(
    (section) =>
      (section.id === sectionId ||
        ((section.kind === "skills" || section.kind === "keywords") &&
          !isLanguageSkillsSection(section))) &&
      section.bullets.some(
        (bullet) => bullet.text.trim().toLowerCase() === key,
      ),
  );
  if (existingSection) {
    return {
      ...draft,
      sections: draft.sections.map((section) => {
        if (section.id !== existingSection.id) return section;
        return {
          ...section,
          included: true,
          bullets: section.bullets.map((bullet) =>
            bullet.text.trim().toLowerCase() === key
              ? { ...bullet, included: true }
              : bullet,
          ),
        };
      }),
    };
  }
  return {
    ...draft,
    sections: draft.sections.map((section) => {
      if (section.id !== sectionId) return section;
      const nextBullet: ResumeDraftBullet = {
        id: `skill_restored_${Date.now().toString(36)}_${section.bullets.length}`,
        text: clean,
        origin: "user_edited",
        included: true,
        locked: false,
        sourceRefs: [],
        lastGeneratedContentHash: null,
        updatedAt: new Date().toISOString(),
      };
      return {
        ...section,
        included: true,
        bullets: [...section.bullets, nextBullet],
      };
    }),
  };
}

/**
 * Persists a candidate's direct `Regenerate with note` instruction inside the
 * draft before calling `save_resume` + `rewrite_resume`.
 */
export function attachUserRewriteNoteToDraft(
  draft: ResumeDraft,
  note: string,
): ResumeDraft {
  const trimmed = note.trim();
  if (!trimmed || draft.sections.length === 0) return draft;
  return {
    ...draft,
    sections: draft.sections.map((section, index) => {
      const cleaned = section.sourceRefs.filter(
        (ref) => ref.sourceId !== TAILOR_REWRITE_NOTE_SOURCE_ID,
      );
      if (index !== 0) return { ...section, sourceRefs: cleaned };
      return {
        ...section,
        sourceRefs: [
          ...cleaned,
          {
            id: `meta:${TAILOR_REWRITE_NOTE_SOURCE_ID}`,
            sourceKind: "job",
            sourceId: TAILOR_REWRITE_NOTE_SOURCE_ID,
            snippet: trimmed,
          },
        ],
      };
    }),
  };
}
