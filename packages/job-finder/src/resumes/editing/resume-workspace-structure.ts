import {
  type TailoredResumeCoverageMetadata,
  type WorkHistoryReviewAcknowledgment,
  type SavedJob,
  type ResumeTemplateId,
  type ResumeDraft,
  type CandidateProfile,
  type ResumeResearchArtifact,
  type ResumeDraftSourceRef,
  ResumeDraftSchema,
  buildResumeDraftIdentity,
} from "@nestor/contracts";
import { projectWorkHistoryReviewSuggestionIdentities } from "./resume-work-history-review-identity";
import type { TailoredResumeDraft } from "@nestor/ai-providers";
import {
  createSourceRef,
  safeSnippet,
  buildJobContextText,
} from "./resume-workspace-primitives";
import { buildSourceRefs } from "../review/resume-draft-evidence";
import { normalizeResumeDraftEntryOrdering } from "../content/resume-entry-ordering";
import { buildJobTargetedHeadline } from "../content/resume-target-headline";
import { buildDraftSectionsFromStructuredTailoredDraft } from "../content/resume-tailored-sections";

/**
 * Keeps prior work-history review acknowledgments alive across a full resume
 * regeneration. An acknowledgment survives only when it still exactly matches
 * a freshly projected suggestion identity — the same field set
 * `matchWorkHistoryReviewAcknowledgment` requires (draft, profile record,
 * kind, action, and the FNV-1a hash of the exact canonical message) — so
 * unchanged omissions stay acknowledged while changed or removed suggestions
 * reset to unacknowledged and re-enter the review gate.
 */
function carryForwardWorkHistoryReviewAcknowledgments(input: {
  nextDraftId: string;
  coverageMetadata: readonly TailoredResumeCoverageMetadata[];
  previousAcknowledgments: readonly WorkHistoryReviewAcknowledgment[];
}): WorkHistoryReviewAcknowledgment[] {
  if (input.previousAcknowledgments.length === 0) {
    return [];
  }

  const freshIdentities = projectWorkHistoryReviewSuggestionIdentities(
    input.coverageMetadata,
  );

  return input.previousAcknowledgments.filter((acknowledgment) =>
    freshIdentities.some(
      (identity) =>
        acknowledgment.draftId === input.nextDraftId &&
        acknowledgment.profileRecordId === identity.profileRecordId &&
        acknowledgment.kind === identity.kind &&
        acknowledgment.action === identity.action &&
        acknowledgment.messageContentHash === identity.messageContentHash,
    ),
  );
}

export function buildResumeDraftFromTailoredDraft(input: {
  job: SavedJob;
  templateId: ResumeTemplateId;
  draft: TailoredResumeDraft;
  createdAt: string;
  updatedAt?: string;
  existingDraftId?: string | null;
  generationMethod: ResumeDraft["generationMethod"];
  profile?: CandidateProfile;
  research?: readonly ResumeResearchArtifact[];
  headline?: string | null | undefined;
  previousWorkHistoryReviewAcknowledgments?: readonly WorkHistoryReviewAcknowledgment[];
}): ResumeDraft {
  const {
    createdAt,
    draft,
    existingDraftId,
    generationMethod,
    job,
    templateId,
  } = input;
  const updatedAt = input.updatedAt ?? createdAt;
  const jobRef = createSourceRef(
    "job",
    job.id,
    (
      safeSnippet(job.summary) ??
      safeSnippet(job.description) ??
      buildJobContextText(job)
    )
      .replace(/\s+/gu, " ")
      .slice(0, 200),
  );
  const importedResumeEvidenceRefs = input.profile?.baseResume.textContent
    ? buildSourceRefs("resume", input.profile.baseResume.id, [
        input.profile.baseResume.textContent,
      ])
    : [];
  const resumeRef = importedResumeEvidenceRefs[0] ?? null;
  const firstResearch =
    input.research?.find((artifact) => artifact.fetchStatus === "success") ??
    null;
  const researchRef = firstResearch
    ? createSourceRef(
        "research",
        firstResearch.id,
        safeSnippet(firstResearch.companyNotes),
      )
    : null;
  const sharedRefs = [jobRef, resumeRef, researchRef].filter(
    (value): value is ResumeDraftSourceRef => value !== null,
  );
  const origin =
    generationMethod === "ai" ? "ai_generated" : "deterministic_fallback";
  const nextDraftId = existingDraftId ?? `resume_draft_${job.id}`;
  const workHistoryReviewAcknowledgments =
    carryForwardWorkHistoryReviewAcknowledgments({
      nextDraftId,
      coverageMetadata: draft.coverageMetadata,
      previousAcknowledgments:
        input.previousWorkHistoryReviewAcknowledgments ?? [],
    });

  return ResumeDraftSchema.parse(
    normalizeResumeDraftEntryOrdering({
      id: nextDraftId,
      jobId: job.id,
      status: "needs_review",
      templateId,
      identity: input.profile
        ? {
            ...buildResumeDraftIdentity(input.profile),
            headline:
              input.headline === undefined
                ? ((typeof (draft as { headline?: unknown }).headline ===
                  "string"
                    ? (draft as { headline?: string }).headline?.trim() || null
                    : null) ?? buildJobTargetedHeadline(input.profile, job))
                : input.headline,
          }
        : null,
      sections: buildDraftSectionsFromStructuredTailoredDraft({
        createdAt: updatedAt,
        draft,
        job,
        origin,
        profile: input.profile,
        sharedRefs,
        importedResumeEvidenceRefs: importedResumeEvidenceRefs.slice(1),
      }),
      targetPageCount: tailoredResumeTargetPageCount(input.profile),
      generationMethod,
      approvedAt: null,
      approvedExportId: null,
      staleReason: null,
      workHistoryReviewAcknowledgments,
      issueApprovals: [],
      createdAt,
      updatedAt,
    }),
  );
}

function tailoredResumeTargetPageCount(profile: CandidateProfile | undefined) {
  return profile &&
    profile.experiences.reduce(
      (count, role) => count + role.achievements.length,
      0,
    ) +
      profile.projects.reduce(
        (count, project) =>
          count + (project.summary ? 1 : 0) + (project.outcome ? 1 : 0),
        0,
      ) >=
      12
    ? 2
    : 1;
}
