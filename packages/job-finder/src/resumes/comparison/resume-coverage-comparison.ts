import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import {
  type CandidateProfile,
  type ResumeDraft,
  type ResumeValidationIssue,
  type ResumeClaimAssessment,
  type ResumeCoverageComparison,
  ResumeCoverageComparisonSchema,
  resumeComparisonNeedsRefresh,
  type ResumeDraftSourceRef,
} from "@nestor/contracts";
import {
  type TailoredResumeDraft,
  buildCandidateSkillBank,
} from "@nestor/ai-providers";
import {
  compareResumeTextSets,
  compareWorkHistoryRoles,
} from "./resume-role-comparison";

function collectComparisonKeywords(input: ResumeCoverageInput) {
  const originalKeywords = [
    ...buildCandidateSkillBank(input.profile),
    ...input.profile.spokenLanguages.map((entry) =>
      [entry.language, entry.proficiency].filter(Boolean).join(" — "),
    ),
    ...input.profile.certifications
      .filter((entry) => !entry.isDraft)
      .flatMap((entry) => (entry.name ? [entry.name] : [])),
  ];
  const originalFieldText = (
    text: string,
    fieldId: string,
    refs: readonly ResumeDraftSourceRef[],
  ) =>
    refs.find(
      (ref) =>
        ref.sourceId?.startsWith("draft:") &&
        ref.sourceId.endsWith(`:field:${fieldId}`),
    )?.snippet ??
    refs.find((ref) => ref.sourceId?.startsWith("language:"))?.snippet ??
    text;
  const tailoredKeywords = uniqueStrings(
    input.draft.sections
      .filter(
        (section) =>
          section.included &&
          (section.kind === "skills" ||
            section.kind === "keywords" ||
            section.kind === "certifications"),
      )
      .flatMap((section) => [
        ...(section.text
          ? [
              originalFieldText(
                section.text,
                `${section.id}:text`,
                section.sourceRefs,
              ),
            ]
          : []),
        ...section.bullets
          .filter((bullet) => bullet.included)
          .map((bullet) =>
            originalFieldText(bullet.text, bullet.id, bullet.sourceRefs),
          ),
        ...section.entries
          .filter((entry) => entry.included)
          .flatMap((entry) => [
            ...(entry.title
              ? [
                  section.kind === "certifications"
                    ? (input.profile.certifications.find(
                        (record) => record.id === entry.profileRecordId,
                      )?.name ??
                      originalFieldText(
                        entry.title,
                        `${entry.id}:title`,
                        entry.sourceRefs,
                      ))
                    : originalFieldText(
                        entry.title,
                        `${entry.id}:title`,
                        entry.sourceRefs,
                      ),
                ]
              : []),
            ...(entry.summary
              ? [
                  originalFieldText(
                    entry.summary,
                    `${entry.id}:summary`,
                    entry.sourceRefs,
                  ),
                ]
              : []),
            ...entry.bullets
              .filter((bullet) => bullet.included)
              .map((bullet) =>
                originalFieldText(bullet.text, bullet.id, bullet.sourceRefs),
              ),
          ]),
      ]),
  );

  return { originalKeywords, tailoredKeywords };
}

interface ResumeCoverageInput {
  profile: CandidateProfile;
  draft: ResumeDraft;
  pageCount?: number | null;
  validationIssues?: readonly ResumeValidationIssue[];
  claimAssessments?: readonly ResumeClaimAssessment[];
  translatedRoleIds?: ReadonlySet<string>;
  coverageMetadata?: TailoredResumeDraft["coverageMetadata"];
}

export function buildResumeCoverageComparison(
  input: ResumeCoverageInput,
): ResumeCoverageComparison {
  const roles = compareWorkHistoryRoles(input);
  const { originalKeywords, tailoredKeywords } =
    collectComparisonKeywords(input);
  const pageCount = input.pageCount ?? null;

  return ResumeCoverageComparisonSchema.parse({
    originalRoleCount: roles.length,
    representedRoleCount: roles.filter((role) => role.entryId).length,
    visibleRoleCount: roles.filter((role) => role.included).length,
    rewrittenRoleCount: roles.filter((role) => role.status === "rewritten")
      .length,
    compactedRoleCount: roles.filter((role) => role.status === "compacted")
      .length,
    hiddenRoleCount: roles.filter((role) => role.status === "hidden").length,
    missingRoleCount: roles.filter((role) => role.status === "missing").length,
    reorderedRoleCount: roles.filter((role) => role.reordered).length,
    addedClaimCount: roles.reduce(
      (count, role) => count + role.addedClaims.length,
      0,
    ),
    removedClaimCount: roles.reduce(
      (count, role) => count + role.removedClaims.length,
      0,
    ),
    duplicateIssueCount: (input.validationIssues ?? []).filter(
      (issue) =>
        issue.category === "duplicate_bullet" ||
        issue.category === "duplicate_section_content",
    ).length,
    addedKeywords: resumeComparisonNeedsRefresh(input.draft)
      ? []
      : compareResumeTextSets(tailoredKeywords, originalKeywords),
    removedKeywords: resumeComparisonNeedsRefresh(input.draft)
      ? []
      : compareResumeTextSets(originalKeywords, tailoredKeywords),
    pageImpact:
      pageCount === null
        ? "unknown"
        : pageCount > input.draft.targetPageCount
          ? "over_target"
          : "within_target",
    pageCount,
    targetPageCount: input.draft.targetPageCount,
    roles,
  });
}
