import type {
  ResumeDraftOrigin,
  ResumeDraftSourceRef,
  ResumeDraftBullet,
} from "@nestor/contracts";
import {
  createBullet,
  createSourceRef,
  createEntry,
  createSection,
} from "../editing/resume-workspace-primitives";
import type { TailoredResumeDraft } from "@nestor/ai-providers";
import type { TailoredSectionInput } from "./resume-tailored-records";
import {
  formatDateRange,
  selectCanonicalDateRange,
  parseResumeDateRange,
} from "./resume-entry-dates";
import { orderEntriesNewestFirst } from "./resume-entry-ordering";

/** Source IDs carry the model's restatements across languages; no wording guess. */
function mergeExperienceBullets(input: {
  entryId: string;
  recordId: string | null;
  tailored: readonly string[];
  sourceIds: readonly string[][] | undefined;
  source: readonly string[];
  updatedAt: string;
  origin: ResumeDraftOrigin;
  sharedRefs: readonly ResumeDraftSourceRef[];
}): ResumeDraftBullet[] {
  const sources = input.source.map((text, index) => ({
    id: `experience:${input.recordId}:achievement:${index}`,
    text,
    index,
  }));
  const covered = new Set<string>();
  const assignedIds = new Set<string>();
  const lines = input.tailored.map((text, index) => {
    const refs = sources.filter(
      (source) =>
        input.sourceIds?.[index]?.includes(source.id) ||
        source.text.trim() === text.trim(),
    );
    // A source can support several distinct lines. Only use coverage to
    // decide which originals still need a hidden row.
    refs.forEach((source) => covered.add(source.id));
    return { text, refs };
  });
  // Every saved achievement stays on the draft. The ones the writer chose are
  // shown; the rest are kept hidden for the person to show again, so a long
  // history does not push every resume past its page target.
  const shownCount = lines.length;
  lines.push(
    ...sources
      .filter((source) => !covered.has(source.id))
      .map((source) => ({
        text: source.text,
        refs: [source],
      })),
  );
  return lines.map(({ text, refs }, index) => {
    const sourceKey = refs[0]
      ? `${input.entryId}_achievement_${refs[0].index}`
      : null;
    const id =
      sourceKey && !assignedIds.has(sourceKey)
        ? sourceKey
        : `${input.entryId}_bullet_${index + 1}`;
    assignedIds.add(id);
    const bullet = createBullet({
      id,
      text,
      updatedAt: input.updatedAt,
      origin: input.origin,
      sourceRefs: [
        ...input.sharedRefs,
        ...refs.map((source) =>
          createSourceRef("profile", source.id, source.text),
        ),
      ],
    });
    return shownCount > 0 && index >= shownCount
      ? { ...bullet, included: false }
      : bullet;
  });
}

export function resolveCoverageMetadataByRecordId(draft: TailoredResumeDraft) {
  return new Map(
    draft.coverageMetadata.map((metadata) => [
      metadata.profileRecordId,
      metadata,
    ]),
  );
}

export function appendTailoredExperience({
  draft,
  profile,
  createdAt,
  origin,
  sharedRefs,
  sections,
  coverageMetadataByRecordId,
}: TailoredSectionInput & {
  coverageMetadataByRecordId: ReturnType<
    typeof resolveCoverageMetadataByRecordId
  >;
}) {
  const visibleExperienceEntries = draft.experienceEntries.map(
    (entry, index) => {
      const profileExperience = entry.profileRecordId
        ? profile?.experiences.find(
            (experience) => experience.id === entry.profileRecordId,
          )
        : null;
      const createdEntry = createTailoredExperienceEntry(
        entry,
        index,
        profileExperience,
        { createdAt, origin, sharedRefs },
      );
      createdEntry.bullets = mergeExperienceBullets({
        entryId: createdEntry.id,
        recordId: entry.profileRecordId,
        tailored: entry.bullets,
        sourceIds: entry.bulletSourceAchievementIds,
        source: profileExperience?.achievements ?? [],
        updatedAt: createdAt,
        origin,
        sharedRefs,
      });
      const coverage = entry.profileRecordId
        ? coverageMetadataByRecordId.get(entry.profileRecordId)
        : null;

      return coverage?.classification === "suggested_hidden" ||
        coverage?.classification === "omitted"
        ? { ...createdEntry, included: false }
        : createdEntry;
    },
  );
  const visibleExperienceRecordIds = new Set(
    visibleExperienceEntries
      .map((entry) => entry.profileRecordId)
      .filter((value): value is string => Boolean(value)),
  );
  const hiddenProfileEntries = (profile?.experiences ?? [])
    .filter((experience) => !visibleExperienceRecordIds.has(experience.id))
    .map((profileExperience, index) => {
      const entryId = `experience_${profileExperience.id}`;
      return {
        ...createEntry({
          id: `experience_${profileExperience.id}`,
          entryType: "experience",
          title: profileExperience.title,
          subtitle: profileExperience.companyName,
          location: profileExperience.location,
          dateRange: formatDateRange(
            profileExperience.startDate,
            profileExperience.endDate,
            profileExperience.isCurrent,
          ),
          startDate: profileExperience.startDate,
          endDate: profileExperience.endDate,
          isCurrent: profileExperience.isCurrent,
          summary: profileExperience.summary,
          bullets: profileExperience.achievements,
          updatedAt: createdAt,
          origin,
          sortOrder: visibleExperienceEntries.length + index,
          profileRecordId: profileExperience.id,
          sourceRefs: sharedRefs,
        }),
        bullets: mergeExperienceBullets({
          entryId,
          recordId: profileExperience.id,
          tailored: [],
          sourceIds: undefined,
          source: profileExperience.achievements,
          updatedAt: createdAt,
          origin,
          sharedRefs,
        }),
        included: !["suggested_hidden", "omitted"].includes(
          coverageMetadataByRecordId.get(profileExperience.id)
            ?.classification ?? "",
        ),
      };
    });
  const experienceEntries = orderEntriesNewestFirst([
    ...visibleExperienceEntries,
    ...hiddenProfileEntries,
  ]);

  if (experienceEntries.length > 0 || draft.experienceHighlights.length > 0) {
    sections.push(
      createSection({
        id: "section_experience",
        kind: "experience",
        label: "Experience",
        bullets: draft.experienceHighlights,
        entries: experienceEntries,
        updatedAt: createdAt,
        origin,
        sortOrder: sections.length,
        sourceRefs: sharedRefs,
      }),
    );
  }
}

function createTailoredExperienceEntry(
  entry: TailoredResumeDraft["experienceEntries"][number],
  index: number,
  profileExperience:
    | NonNullable<TailoredSectionInput["profile"]>["experiences"][number]
    | null
    | undefined,
  {
    createdAt,
    origin,
    sharedRefs,
  }: Pick<TailoredSectionInput, "createdAt" | "origin" | "sharedRefs">,
) {
  const profileDateRange = profileExperience
    ? formatDateRange(
        profileExperience.startDate,
        profileExperience.endDate,
        profileExperience.isCurrent,
      )
    : null;
  const canonicalDateRange = selectCanonicalDateRange({
    profileDateRange,
    generatedDateRange: entry.dateRange,
  });
  const generatedDates = parseResumeDateRange(entry.dateRange);
  const canonicalTitle = profileExperience
    ? profileExperience.title
    : entry.title;
  const canonicalEmployer = profileExperience
    ? profileExperience.companyName
    : entry.employer;
  const canonicalLocation = profileExperience
    ? profileExperience.location
    : (entry.location ?? null);
  return createEntry({
    id: entry.profileRecordId
      ? `experience_${entry.profileRecordId}`
      : `experience_entry_${index + 1}`,
    entryType: "experience",
    title: canonicalTitle,
    subtitle: canonicalEmployer,
    location: canonicalLocation,
    dateRange: canonicalDateRange,
    startDate: profileExperience?.startDate ?? generatedDates.startDate,
    endDate: profileExperience?.endDate ?? generatedDates.endDate,
    isCurrent: profileExperience?.isCurrent ?? generatedDates.isCurrent,
    summary: entry.summary ?? profileExperience?.summary ?? null,
    bullets: [],
    updatedAt: createdAt,
    origin,
    sortOrder: index,
    profileRecordId: entry.profileRecordId,
    sourceRefs: sharedRefs,
  });
}
