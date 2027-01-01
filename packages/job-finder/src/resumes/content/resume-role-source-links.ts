import type { ResumeClaimAssessment } from "@nestor/contracts";
import type {
  ResumeDraft,
  CandidateProfile,
  ResumeDraftSourceRef,
} from "@nestor/contracts";
import { resumeSentences } from "../comparison/resume-content-comparison";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";

export function createRestatedSourceIds({
  input,
  experienceSection,
  experience,
  entry,
  sourceAchievementIds,
}: {
  input: {
    draft: ResumeDraft;
    claimAssessments?: readonly ResumeClaimAssessment[];
    translatedRoleIds?: ReadonlySet<string>;
  };
  experienceSection: ResumeDraft["sections"][number] | null;
  experience: CandidateProfile["experiences"][number];
  entry: ResumeDraft["sections"][number]["entries"][number] | null;
  sourceAchievementIds: (text: string) => string[];
}) {
  return (text: string) => {
    const refs =
      entry?.summary && resumeSentences(entry.summary).includes(text)
        ? entry.sourceRefs
        : (entry?.bullets
            .filter((bullet) => bullet.included && bullet.text === text)
            .flatMap((bullet) => bullet.sourceRefs) ?? []);
    // The fact check links the actual current wording to original fields.
    // Older comparison rows may carry a stale positional link instead.
    const evidenceRefs = (input.claimAssessments ?? [])
      .filter(
        (assessment) =>
          assessment.sectionId === experienceSection?.id &&
          assessment.entryId === entry?.id &&
          assessment.claimText === text,
      )
      .flatMap((assessment) => assessment.evidenceRefs);
    const originalFieldIds = (refs: readonly ResumeDraftSourceRef[]) =>
      lookupOriginalFieldIds(refs, experience, sourceAchievementIds);
    // The evidence bank numbers achievements from one; comparison and
    // draft field IDs number them from zero. Prefer the quoted original
    // wording, then convert only the evidence bank's field coordinate.
    const evidenceIds = uniqueStrings(
      evidenceRefs.flatMap((ref) => {
        const quotedIds = sourceAchievementIds(ref.snippet);
        if (quotedIds.length) return quotedIds;
        const prefix = `experience:${experience.id}:achievement:`;
        if (ref.sourceId.startsWith(prefix)) {
          const index = Number(ref.sourceId.slice(prefix.length)) - 1;
          return Number.isInteger(index) &&
            index >= 0 &&
            experience.achievements[index]
            ? [`${prefix}${index}`]
            : [];
        }
        return originalFieldIds([ref]);
      }),
    );
    if (evidenceIds.length) return evidenceIds;
    const linkedIds = uniqueStrings(
      refs.flatMap((ref) => {
        if (
          ref.sourceId?.startsWith("draft:") &&
          ref.sourceId.includes(":field:")
        )
          return resumeSentences(ref.snippet ?? "").flatMap(
            sourceAchievementIds,
          );
        if (ref.sourceId === `experience:${experience.id}:summary`)
          return resumeSentences(experience.summary ?? "").flatMap(
            sourceAchievementIds,
          );
        return experience.achievements.some(
          (_, index) =>
            ref.sourceId === `experience:${experience.id}:achievement:${index}`,
        )
          ? [ref.sourceId!]
          : [];
      }),
    );
    return recoverLegacyLanguageFieldIds(text, linkedIds, {
      input,
      entry,
      experience,
      sourceAchievementIds,
    });
  };
}

function lookupOriginalFieldIds(
  sourceRefs: readonly ResumeDraftSourceRef[],
  experience: CandidateProfile["experiences"][number],
  sourceAchievementIds: (text: string) => string[],
) {
  return uniqueStrings(
    sourceRefs.flatMap((ref) => {
      if (ref.sourceId === `experience:${experience.id}:summary`)
        return resumeSentences(experience.summary ?? "").flatMap(
          sourceAchievementIds,
        );
      if (ref.sourceId?.startsWith(`experience:${experience.id}:summary:`))
        return resumeSentences(experience.summary ?? "")
          .flatMap(sourceAchievementIds)
          .filter((id) => id === ref.sourceId);
      return experience.achievements.some(
        (_, index) =>
          ref.sourceId === `experience:${experience.id}:achievement:${index}`,
      )
        ? [ref.sourceId!]
        : [];
    }),
  );
}

function recoverLegacyLanguageFieldIds(
  text: string,
  linkedIds: string[],
  {
    input,
    entry,
    experience,
    sourceAchievementIds,
  }: {
    input: {
      draft: ResumeDraft;
      claimAssessments?: readonly ResumeClaimAssessment[];
      translatedRoleIds?: ReadonlySet<string>;
    };
    entry: ResumeDraft["sections"][number]["entries"][number] | null;
    experience: CandidateProfile["experiences"][number];
    sourceAchievementIds: (text: string) => string[];
  },
) {
  if (
    linkedIds.length ||
    !entry ||
    !(
      input.translatedRoleIds?.has(experience.id) ||
      input.draft.writtenLanguage ||
      input.draft.language ||
      input.draft.listingLanguage
    )
  )
    return linkedIds;
  // Legacy language drafts predate original-field links. The language
  // writer preserves section/entry/line order; recover that identity
  // from the original field, never from translated word overlap.
  if (text === entry.summary)
    return resumeSentences(experience.summary ?? "").flatMap(
      sourceAchievementIds,
    );
  const bulletIndex = entry.bullets.findIndex((bullet) => bullet.text === text);
  return bulletIndex >= 0 && experience.achievements[bulletIndex]
    ? [`experience:${experience.id}:achievement:${bulletIndex}`]
    : [];
}
