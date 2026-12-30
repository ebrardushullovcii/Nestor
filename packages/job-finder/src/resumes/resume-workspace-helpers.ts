import {
  type ResumeDraft,
  type SavedJob,
  type CandidateProfile,
  type ResumeValidationResult,
  type ResumeValidationIssue,
  ResumeValidationResultSchema,
  applyResumeIssueApprovals,
  type ResumeClaimAssessment,
} from "@nestor/contracts";
import { createResumeLineDuplicateIndex } from "./resume-line-duplicates";
import { buildPreviewSectionsFromResumeDraft } from "./resume-render-document";
import { appendIdentityIssues } from "./resume-identity-validation";
import { appendSectionIssues } from "./resume-section-validation";
import { appendWorkHistoryIssues } from "./resume-work-history-review";
import {
  appendKeywordIssues,
  appendCompositionIssues,
} from "./resume-composition-validation";
import { buildResumeEntryDateQualityIssues } from "./resume-entry-ordering";
import {
  assessResumeClaims,
  isGeneratedResumeClaimOrigin,
} from "./resume-claim-assessment";
import { buildResumeDraftContentHash } from "./resume-draft-revision";
import { buildResumeCoverageComparison } from "./resume-coverage-comparison";

export function sanitizeResumeDraft(input: {
  draft: ResumeDraft;
  job: SavedJob;
  profile?: CandidateProfile;
  sourceSkills?: readonly string[];
}): ResumeDraft {
  return input.draft;
}

interface ResumeValidationInput {
  draft: ResumeDraft;
  job: SavedJob;
  profile?: CandidateProfile;
  pageCount?: number | null;
  validatedAt?: string;
}

export function validateResumeDraft(
  input: ResumeValidationInput,
): ResumeValidationResult {
  const validatedAt = input.validatedAt ?? new Date().toISOString();
  const issues: ResumeValidationIssue[] = [];
  const isDuplicateBullet = createResumeLineDuplicateIndex();
  const includedSections = input.draft.sections.filter(
    (section) => section.included,
  );
  const includedLineCount = buildPreviewSectionsFromResumeDraft(
    input.draft,
  ).flatMap((section) => section.lines).length;
  const hasExperienceContent = includedSections.some(
    (section) =>
      section.kind === "experience" &&
      (section.bullets.some((bullet) => bullet.included) ||
        section.entries.some(
          (entry) =>
            entry.included &&
            (Boolean(entry.summary) ||
              entry.bullets.some((bullet) => bullet.included)),
        )),
  );

  appendIdentityIssues(input, issues);

  appendSectionIssues(includedSections, issues, isDuplicateBullet);

  appendWorkHistoryIssues(input, issues);

  appendKeywordIssues(input, issues);

  appendCompositionIssues(input, issues, {
    includedLineCount,
    hasExperienceContent,
    includedSections,
  });

  issues.push(
    ...buildResumeEntryDateQualityIssues(input.draft, new Date(validatedAt)),
  );

  const claimAssessments = assessResumeClaims({
    draft: input.draft,
    profile: input.profile,
    assessedAt: validatedAt,
  });
  appendClaimIssues(input.draft, issues, claimAssessments);

  return ResumeValidationResultSchema.parse({
    id: `resume_validation_${input.draft.id}`,
    draftId: input.draft.id,
    issues: applyResumeIssueApprovals({ issues, draft: input.draft }),
    draftContentHash: buildResumeDraftContentHash(input.draft),
    claimAssessments,
    coverageComparison: input.profile
      ? buildResumeCoverageComparison({
          profile: input.profile,
          draft: input.draft,
          pageCount: input.pageCount ?? null,
          validationIssues: issues,
          claimAssessments,
        })
      : null,
    pageCount: input.pageCount ?? null,
    validatedAt,
  });
}

function appendClaimIssues(
  draft: ResumeDraft,
  issues: ResumeValidationIssue[],
  claimAssessments: ResumeClaimAssessment[],
) {
  // The checker's note on a generated line that is not finished resume
  // writing (a keyword list, a fragment, filler); no word rule decides it
  // (ADR 0041). The person's own lines are theirs and get no note.
  const styleNotes = new Map(
    (draft.claimChecks ?? []).flatMap((check) =>
      check.style ? [[check.contentHash, check.style] as const] : [],
    ),
  );
  for (const assessment of claimAssessments) {
    const generatedClaim = isGeneratedResumeClaimOrigin(assessment.claimOrigin);
    const styleNote =
      assessment.status !== "exact" && assessment.contentHash
        ? styleNotes.get(assessment.contentHash)
        : undefined;
    if (generatedClaim && styleNote) {
      issues.push({
        id: `issue_style_${assessment.id}`,
        severity: "info",
        category: "vague_filler",
        sectionId: assessment.sectionId,
        entryId: assessment.entryId,
        bulletId: assessment.bulletId,
        message: styleNote,
      });
    }
    // Older drafts can carry a verdict. Keep it visible as history without
    // asking the person to certify the writer's wording.
    if (!generatedClaim || assessment.status !== "unsupported") continue;
    issues.push({
      id: `issue_claim_grounding_${assessment.id}`,
      severity: "info",
      category: "unsupported_claim",
      sectionId: assessment.sectionId,
      entryId: assessment.entryId,
      bulletId: assessment.bulletId,
      message: "An earlier check found no saved evidence for this wording.",
      flaggedText: assessment.claimText,
    });
  }
}

export { applyPatchToResumeDraft } from "./resume-workspace-patches";
export { buildTailoredResumeTextFromResumeDraft } from "./resume-render-document";
export { buildResumeRenderDocument } from "./resume-render-document";
