import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import { PreferenceList } from "../../preferences/preference-list";
import { ProfileImportSuggestionList } from "./profile-import-suggestion-list";
import { ProfileTimelineRepairList } from "../../background/records/profile-timeline-repair-list";
import type { ProfileResumePanelProps } from "../profile-resume-panel-types";
import type { ResumePanelPresentation } from "../profile-resume-presentation";

export function ProfileResumeSuggestionDetails({
  isProfileReady,
  visibleAnalysisWarnings,
  importedIdentityStatus,
  latestResumeImportRun,
  onApplyTimelineRepairAction,
  latestResumeImportReviewCandidates,
  onReviewImportSuggestion,
}: {
  isProfileReady: boolean;
  visibleAnalysisWarnings: string[];
  importedIdentityStatus: ResumePanelPresentation["identity"]["importedIdentityStatus"];
  latestResumeImportRun: ProfileResumePanelProps["latestResumeImportRun"];
  onApplyTimelineRepairAction: ProfileResumePanelProps["onApplyTimelineRepairAction"];
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  onReviewImportSuggestion: ProfileResumePanelProps["onReviewImportSuggestion"];
}) {
  return (
    <article className="grid gap-3 border-t border-(--border-subtle) pt-4">
      <p className="text-(length:--text-eyebrow) font-medium tracking-(--tracking-mono) text-foreground-muted">
        {isProfileReady ? "Optional review" : "Review before saving"}
      </p>
      {visibleAnalysisWarnings.length > 0 ? (
        <PreferenceList
          label="Import notes"
          presentation="sentences"
          values={visibleAnalysisWarnings}
        />
      ) : null}
      {importedIdentityStatus ? (
        <PreferenceList
          label="What to confirm next"
          presentation="sentences"
          values={[importedIdentityStatus.description]}
        />
      ) : null}
      {(latestResumeImportRun?.timelineRepairProposals?.length ?? 0) > 0 ? (
        <ProfileTimelineRepairList
          onAction={onApplyTimelineRepairAction}
          proposals={latestResumeImportRun?.timelineRepairProposals ?? []}
        />
      ) : null}
      {latestResumeImportReviewCandidates.length > 0 ? (
        <div className="grid gap-3">
          <p className="text-sm font-medium text-foreground">
            {isProfileReady
              ? "Imported suggestions"
              : "Imported suggestions waiting for confirmation"}
          </p>
          <ProfileImportSuggestionList
            candidates={latestResumeImportReviewCandidates}
            {...(onReviewImportSuggestion
              ? { onReviewCandidate: onReviewImportSuggestion }
              : {})}
          />
        </div>
      ) : null}
    </article>
  );
}
