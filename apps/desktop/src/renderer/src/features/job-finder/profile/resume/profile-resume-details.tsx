import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import { ChevronUp } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { getAssetTone } from "../../shared/job-finder-utils";
import { ProfileStatusText } from "../profile-status-text";
import type { ProfileResumePanelProps } from "./profile-resume-panel-types";
import type { ResumePanelPresentation } from "./profile-resume-presentation";
import { ProfileResumeFileDetails } from "./profile-resume-file-details";
import { ProfileResumeSuggestionDetails } from "./suggestions/profile-resume-suggestion-details";
import { ProfileResumeIdentityDetails } from "./profile-resume-identity-details";

export function ProfileResumeDetails({
  props,
  presentation,
  isProfileReady,
  candidates: latestResumeImportReviewCandidates,
}: {
  props: ProfileResumePanelProps;
  presentation: ResumePanelPresentation;
  isProfileReady: boolean;
  candidates: readonly ResumeImportFieldCandidateSummary[];
}) {
  const { source, warnings, identity } = presentation;
  const {
    panelHeadline,
    panelDescription,
    resumeStatusTone,
    extractionStatusLabel,
  } = source;
  const { visibleAnalysisWarnings } = warnings;
  const { importedIdentityStatus } = identity;
  const {
    onToggleDetails,
    latestResumeImportRun,
    onApplyTimelineRepairAction,
    onReviewImportSuggestion,
  } = props;
  return (
    <section
      className="grid gap-4 border-b border-(--border-subtle) py-4"
      data-profile-resume-details
    >
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <p className="text-(length:--text-eyebrow) font-medium text-foreground-muted">
            Resume
          </p>
          <ProfileStatusText tone={getAssetTone(resumeStatusTone)}>
            {extractionStatusLabel}
          </ProfileStatusText>
        </div>
        {onToggleDetails ? (
          <Button
            aria-expanded
            data-profile-resume-details-toggle
            onClick={onToggleDetails}
            size="compact"
            type="button"
            variant="ghost"
          >
            Hide details
            <ChevronUp aria-hidden className="size-4" />
          </Button>
        ) : null}
      </div>
      <div className="grid gap-4 xl:items-start xl:grid-cols-[minmax(0,1.2fr)_minmax(16rem,0.8fr)]">
        <div className="grid min-w-0 gap-4">
          <div className="grid gap-2">
            <h2 className="font-semibold tracking-(--tracking-page-title) text-(--text-headline)">
              {panelHeadline}
            </h2>
            <p className="max-w-[62ch] text-(length:--text-description) leading-6 text-foreground-muted">
              {panelDescription}
            </p>
          </div>

          <ProfileResumeFileDetails props={props} presentation={presentation} />

          {visibleAnalysisWarnings.length > 0 ||
          latestResumeImportReviewCandidates.length > 0 ||
          (latestResumeImportRun?.timelineRepairProposals?.length ?? 0) > 0 ? (
            <ProfileResumeSuggestionDetails
              isProfileReady={isProfileReady}
              visibleAnalysisWarnings={visibleAnalysisWarnings}
              importedIdentityStatus={importedIdentityStatus}
              latestResumeImportRun={latestResumeImportRun}
              onApplyTimelineRepairAction={onApplyTimelineRepairAction}
              latestResumeImportReviewCandidates={
                latestResumeImportReviewCandidates
              }
              onReviewImportSuggestion={onReviewImportSuggestion}
            />
          ) : null}
        </div>

        <ProfileResumeIdentityDetails
          hasImportedResume={source.hasImportedResume}
          {...identity}
        />
      </div>
    </section>
  );
}
