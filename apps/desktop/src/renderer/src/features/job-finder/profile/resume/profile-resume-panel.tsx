import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import { formatProfileSetupReviewValue } from "../setup/profile-setup-screen-helpers";
import { useAiAccountRefusals } from "../../shared/notices/use-ai-account-needs";
import type { ProfileResumePanelProps } from "./profile-resume-panel-types";
import {
  buildResumeSourceSummary,
  buildImportedIdentityDetails,
  buildResumePanelActivity,
} from "./profile-resume-source-summary";
import {
  buildResumeRunCopy,
  buildResumeImportWarnings,
} from "./profile-resume-import-warnings";
import { ProfileResumeStrip } from "./profile-resume-strip";
import { ProfileResumeDetails } from "./profile-resume-details";

/**
 * A resume suggestion with something to confirm. Older imports stored
 * suggestions for fields where the resume had no value; the review mapping
 * skips them (no proposed value) and the profile tab hides their cards, so
 * they are neither counted nor listed here. A choice between readings still
 * has something to pick, so it stays.
 */
export function isActionableResumeImportCandidate(
  candidate: Pick<ResumeImportFieldCandidateSummary, "value"> & {
    conflictChoices?: readonly unknown[] | null;
  },
): boolean {
  return (
    (candidate.conflictChoices?.length ?? 0) >= 2 ||
    Boolean(formatProfileSetupReviewValue(candidate.value)?.trim())
  );
}

export function ProfileResumePanel({
  compact = false,
  isProfileReady = false,
  ...props
}: ProfileResumePanelProps) {
  const aiAccount = useAiAccountRefusals()[0] ?? null;
  // Both presentations count only the suggestions actually shown as cards.
  const candidates = props.latestResumeImportReviewCandidates.filter(
    isActionableResumeImportCandidate,
  );
  const source = buildResumeSourceSummary(
    props,
    isProfileReady,
    candidates.length,
  );
  const run = buildResumeRunCopy(props, aiAccount);
  const warnings = buildResumeImportWarnings(props, candidates);
  const identity = buildImportedIdentityDetails(
    props.profile,
    source.hasImportedResume,
    candidates,
  );
  const activity = buildResumePanelActivity(props);
  const presentation = { source, run, warnings, identity, activity };
  return compact ? (
    <ProfileResumeStrip
      props={props}
      presentation={presentation}
      candidateCount={candidates.length}
    />
  ) : (
    <ProfileResumeDetails
      props={props}
      presentation={presentation}
      isProfileReady={isProfileReady}
      candidates={candidates}
    />
  );
}

export { getResumeImportStageFallbackNotes } from "./profile-resume-import-warnings";
