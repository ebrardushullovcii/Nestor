import type {
  ResumeDraft,
  CandidateProfile,
  ResumeValidationIssue,
} from "@nestor/contracts";
import {
  resolveResumeIdentity,
  findResumeDraftIdentityConflicts,
  resumeIdentityMismatchMessage,
} from "../../resume-import/resume-identity";

export function appendIdentityIssues(
  input: { draft: ResumeDraft; profile?: CandidateProfile },
  issues: ResumeValidationIssue[],
) {
  const identityResolution = input.profile
    ? resolveResumeIdentity(input.profile)
    : null;
  const identityMismatchReasons = identityResolution
    ? [
        ...identityResolution.mismatchReasons,
        ...(input.profile
          ? findResumeDraftIdentityConflicts(
              input.profile,
              input.draft.identity,
            )
          : []),
      ]
    : [];
  // A warning, not a gate (N-020): the resume always prints the identity the
  // person chose, and a sample heading read as a name ("Online Resume
  // Sample") used to block generation even after the person confirmed it.
  if (identityMismatchReasons.length > 0) {
    issues.push({
      id: `issue_identity_mismatch_${input.draft.id}`,
      severity: "warning",
      category: "identity_mismatch",
      sectionId: null,
      entryId: null,
      bulletId: null,
      message: resumeIdentityMismatchMessage(identityMismatchReasons),
    });
  }
}
