import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import { ChevronUp } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { getAssetTone } from "../shared/job-finder-utils";
import { StatusBadge } from "../shared/status-badge";
import type { ProfileResumePanelProps } from "./profile-resume-panel-types";
import type { ResumePanelPresentation } from "./profile-resume-presentation";
import { ProfileResumeFileDetails } from "./profile-resume-file-details";
import { ProfileResumeSuggestionDetails } from "./profile-resume-suggestion-details";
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
      className="relative overflow-hidden border-b border-(--surface-panel-border) bg-transparent py-4 sm:py-5"
      data-profile-resume-details
    >
      {onToggleDetails ? (
        <Button
          aria-expanded
          className="absolute right-0 top-3"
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
      <div className="grid gap-5 xl:items-start xl:grid-cols-[minmax(0,1.1fr)_minmax(20rem,0.9fr)]">
        <div className="grid gap-5">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
            <div className="grid gap-2">
              <p className="text-(length:--text-eyebrow) font-medium tracking-(--tracking-mono) text-foreground-muted">
                Resume
              </p>
              <div className="grid gap-2">
                <h2 className="font-semibold tracking-(--tracking-page-title) text-(--text-headline)">
                  {panelHeadline}
                </h2>
                <p className="max-w-[62ch] text-(length:--text-description) leading-6 text-foreground-muted">
                  {panelDescription}
                </p>
              </div>
            </div>

            <StatusBadge tone={getAssetTone(resumeStatusTone)}>
              {extractionStatusLabel}
            </StatusBadge>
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
