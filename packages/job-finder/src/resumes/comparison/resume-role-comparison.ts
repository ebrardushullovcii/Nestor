import type { ResumeClaimAssessment } from "@nestor/contracts";
import type { CandidateProfile, ResumeDraft } from "@nestor/contracts";
import type { TailoredResumeDraft } from "@nestor/ai-providers";
import {
  uniqueStrings,
  normalizeText,
} from "../../shared/job-finder-text-and-ids";
import {
  resumeSentences,
  resumeFactIsCovered,
} from "./resume-content-comparison";
import { createRestatedSourceIds } from "../content/resume-role-source-links";

export function compareWorkHistoryRoles(input: RoleComparisonInput) {
  const experienceSection =
    input.draft.sections.find((section) => section.kind === "experience") ??
    null;
  const experienceEntries = [...(experienceSection?.entries ?? [])].sort(
    (left, right) => left.sortOrder - right.sortOrder,
  );
  const entriesByRecordId = new Map(
    experienceEntries.flatMap((entry, index) =>
      entry.profileRecordId
        ? ([[entry.profileRecordId, { entry, index }]] as const)
        : [],
    ),
  );
  const coverageByRecordId = new Map(
    (input.coverageMetadata ?? []).map((metadata) => [
      metadata.profileRecordId,
      metadata,
    ]),
  );
  const roles = input.profile.experiences
    .filter(
      (experience) =>
        !experience.isDraft &&
        Boolean(experience.id) &&
        Boolean(experience.title?.trim()),
    )
    .map((experience, originalIndex) =>
      compareWorkHistoryRole(experience, originalIndex, {
        input,
        entriesByRecordId,
        coverageByRecordId,
        experienceSection,
      }),
    );
  return roles;
}

function compareWorkHistoryRole(
  experience: CandidateProfile["experiences"][number],
  originalIndex: number,
  {
    input,
    entriesByRecordId,
    coverageByRecordId,
    experienceSection,
  }: {
    input: RoleComparisonInput;
    entriesByRecordId: ReadonlyMap<
      string,
      {
        entry: ResumeDraft["sections"][number]["entries"][number];
        index: number;
      }
    >;
    coverageByRecordId: ReadonlyMap<
      string,
      NonNullable<TailoredResumeDraft["coverageMetadata"]>[number]
    >;
    experienceSection: ResumeDraft["sections"][number] | null;
  },
) {
  const match = entriesByRecordId.get(experience.id) ?? null;
  const entry = match?.entry ?? null;
  const metadata = coverageByRecordId.get(experience.id) ?? null;
  const isVisible = Boolean(experienceSection?.included && entry?.included);
  const originalClaims = uniqueStrings(
    [experience.summary, ...experience.achievements]
      .filter((value): value is string => Boolean(value?.trim()))
      .flatMap(resumeSentences),
  );
  const tailoredClaims =
    entry && isVisible
      ? uniqueStrings(
          [
            entry.summary,
            ...entry.bullets
              .filter((bullet) => bullet.included)
              .map((bullet) => bullet.text),
          ].filter((value): value is string => Boolean(value?.trim())),
        )
      : [];
  const removedClaimText = compareResumeTextSets(
    originalClaims,
    tailoredClaims.flatMap(resumeSentences),
  );
  const addedClaimText = compareResumeTextSets(tailoredClaims, originalClaims);
  const sourceAchievementIds = (text: string) => [
    ...resumeSentences(experience.summary ?? "").flatMap((line, index) =>
      normalizeText(line) === normalizeText(text)
        ? [`experience:${experience.id}:summary:${index}`]
        : [],
    ),
    ...experience.achievements.flatMap((achievement, index) =>
      resumeSentences(achievement).some(
        (line) => normalizeText(line) === normalizeText(text),
      )
        ? [`experience:${experience.id}:achievement:${index}`]
        : [],
    ),
  ];
  const restatedSourceIds = createRestatedSourceIds({
    input,
    experienceSection,
    experience,
    entry,
    sourceAchievementIds,
  });
  const { removedClaims, addedClaims } = describeChangedRoleClaims({
    experience,
    entry,
    experienceSection,
    isVisible,
    removedClaimText,
    addedClaimText,
    sourceAchievementIds,
    restatedSourceIds,
  });
  const reordered = match ? match.index !== originalIndex : false;
  const retainedClaimCount = originalClaims.filter(
    (claim) =>
      sourceAchievementIds(claim).some((id) =>
        tailoredClaims.some((text) => restatedSourceIds(text).includes(id)),
      ) || resumeFactIsCovered(claim, tailoredClaims),
  ).length;
  const status = compareRoleStatus({
    entry,
    isVisible,
    addedClaims,
    removedClaims,
    metadata,
    originalClaims,
    tailoredClaims,
  });
  const reasons = describeRoleChanges(metadata, status, reordered);

  return {
    profileRecordId: experience.id,
    title: experience.title as string,
    employer: experience.companyName ?? "",
    sectionId: experienceSection?.id ?? null,
    entryId: entry?.id ?? null,
    status,
    included: isVisible,
    reordered,
    originalIndex,
    tailoredIndex: match?.index ?? null,
    originalClaimCount: originalClaims.length,
    retainedClaimCount,
    addedClaims,
    removedClaims,
    reasons,
  };
}

function compareRoleStatus({
  entry,
  isVisible,
  addedClaims,
  removedClaims,
  metadata,
  originalClaims,
  tailoredClaims,
}: {
  entry: ResumeDraft["sections"][number]["entries"][number] | null;
  isVisible: boolean;
  addedClaims: readonly unknown[];
  removedClaims: readonly unknown[];
  metadata: NonNullable<TailoredResumeDraft["coverageMetadata"]>[number] | null;
  originalClaims: readonly string[];
  tailoredClaims: readonly string[];
}) {
  return !entry
    ? ("missing" as const)
    : !isVisible
      ? ("hidden" as const)
      : addedClaims.length === 0 && removedClaims.length === 0
        ? ("unchanged" as const)
        : metadata?.classification === "compact" ||
            (originalClaims.length > 0 &&
              tailoredClaims.length < originalClaims.length)
          ? ("compacted" as const)
          : addedClaims.length > 0 || removedClaims.length > 0
            ? ("rewritten" as const)
            : ("unchanged" as const);
}

function describeRoleChanges(
  metadata: NonNullable<TailoredResumeDraft["coverageMetadata"]>[number] | null,
  status: ReturnType<typeof compareRoleStatus>,
  reordered: boolean,
) {
  return uniqueStrings([
    ...(metadata?.reasons ?? []),
    ...(metadata?.reviewGuidance ?? []),
    ...(status === "hidden"
      ? ["This role is saved in the draft but hidden from the exported resume."]
      : []),
    ...(status === "missing"
      ? ["This canonical role is not represented in the current draft."]
      : []),
    ...(reordered
      ? ["This role moved from its original chronological position."]
      : []),
  ]);
}

function describeChangedRoleClaims({
  experience,
  entry,
  experienceSection,
  isVisible,
  removedClaimText,
  addedClaimText,
  sourceAchievementIds,
  restatedSourceIds,
}: {
  experience: CandidateProfile["experiences"][number];
  entry: ResumeDraft["sections"][number]["entries"][number] | null;
  experienceSection: ResumeDraft["sections"][number] | null;
  isVisible: boolean;
  removedClaimText: string[];
  addedClaimText: string[];
  sourceAchievementIds: (text: string) => string[];
  restatedSourceIds: (text: string) => string[];
}) {
  const originalSummaryKey = normalizeText(experience.summary ?? "");
  const removedClaims = removedClaimText.map((text) => ({
    ...(sourceAchievementIds(text).length
      ? { sourceAchievementIds: sourceAchievementIds(text) }
      : {}),
    field:
      originalSummaryKey && normalizeText(text) === originalSummaryKey
        ? ("summary" as const)
        : ("bullet" as const),
    text,
    restorable: Boolean(entry && experienceSection && isVisible),
  }));
  const addedClaims = addedClaimText.map((text) => ({
    ...(restatedSourceIds(text).length
      ? { sourceAchievementIds: restatedSourceIds(text) }
      : {}),
    field:
      entry?.summary && normalizeText(text) === normalizeText(entry.summary)
        ? ("summary" as const)
        : ("bullet" as const),
    text,
    restorable: false,
  }));
  return { removedClaims, addedClaims };
}

export function compareResumeTextSets(
  baseline: readonly string[],
  current: readonly string[],
): string[] {
  const key = (value: string) =>
    normalizeText(value)
      .replace(/\s*[—–:-]\s*/gu, " ")
      .replace(/\s+/gu, " ")
      .trim();
  const currentKeys = new Set(current.map(key));
  return uniqueStrings(baseline).filter(
    (value) => !currentKeys.has(key(value)),
  );
}

interface RoleComparisonInput {
  profile: CandidateProfile;
  draft: ResumeDraft;
  claimAssessments?: readonly ResumeClaimAssessment[];
  translatedRoleIds?: ReadonlySet<string>;
  coverageMetadata?: TailoredResumeDraft["coverageMetadata"];
}
