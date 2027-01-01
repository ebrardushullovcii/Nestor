import { RESUME_IMPORT_INTERRUPTED_MESSAGE } from "@nestor/contracts";
import { ChevronDown, RefreshCw, Upload } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { getAssetTone } from "../../shared/job-finder-utils";
import { ProfileStatusText } from "../workspace/profile-status-text";
import type { ProfileResumePanelProps } from "./profile-resume-panel-types";
import type { ResumePanelPresentation } from "./profile-resume-presentation";
import { ProfileResumeImportError } from "./profile-resume-import-error";

export function ProfileResumeStrip({
  props,
  presentation,
  candidateCount,
}: {
  props: ProfileResumePanelProps;
  presentation: ResumePanelPresentation;
  candidateCount: number;
}) {
  const { source, run, warnings, activity } = presentation;
  const {
    hasImportedResume,
    resumeStatusTone,
    extractionStatusLabel,
    resumeFileName,
    originalFileNeedsReimport,
    resumeTextReadyToAnalyze,
    panelDescription,
  } = source;
  const { latestRunWarning } = run;
  const { resumeImportStageFallbackSummary, fallbackResumeImportWarnings } =
    warnings;
  const { interruptedImport, visibleImportError } = activity;
  const { onDismissImportError } = props;
  /* The strip that owns the READY badge owns its qualifier. The detailed
     per-stage prose lives in the full panel below the whole Basics editor,
     thousands of pixels down the column, so an import where every AI stage
     fell back painted an unqualified READY in the only band the user reads.
     Falling back is normal and successful — it only changes what is worth
     double-checking — so this stays a short countable fact, not an error. */
  const compactFallbackHint = resumeImportStageFallbackSummary
    ? `${resumeImportStageFallbackSummary.hint}.`
    : fallbackResumeImportWarnings.length > 0
      ? "Part of this import used the built-in reader."
      : null;

  // Keep the persistent header bar to one clean line when a resume is already
  // ready; optional suggestions show as a concise inline count instead of
  // repeating a 2-line paragraph across all 7 tabs. Only show a description
  // line when there is no usable resume text yet (not imported / failed).
  const compactDescription = resumeTextReadyToAnalyze ? null : panelDescription;
  const compactSuggestionsHint =
    resumeTextReadyToAnalyze && candidateCount > 0
      ? `${candidateCount} ${candidateCount === 1 ? "suggestion" : "suggestions"} to review`
      : null;

  return (
    <section
      // The file and its actions share a row while the file has room
      // (18rem); otherwise the actions wrap under it. A grid column sized
      // to the buttons squeezed the file name to a letter a line at
      // larger text.
      className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-(--border-subtle) px-3 py-2 sm:px-4"
      data-profile-resume-summary
    >
      <div className="grid min-w-0 flex-[1_1_18rem] gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <p className="text-(length:--text-eyebrow) font-medium tracking-(--tracking-mono) text-foreground-muted">
            Resume
          </p>
          {hasImportedResume || resumeStatusTone !== "not_started" ? (
            <ProfileStatusText tone={getAssetTone(resumeStatusTone)}>
              {extractionStatusLabel}
            </ProfileStatusText>
          ) : null}
          <strong
            className="min-w-0 truncate text-sm text-(--text-headline)"
            title={resumeFileName}
          >
            {resumeFileName}
          </strong>
          {compactSuggestionsHint ? (
            <span className="text-xs text-foreground-muted">
              · {compactSuggestionsHint}
            </span>
          ) : null}
          {compactFallbackHint ? (
            <span
              className="text-xs leading-5 text-foreground-muted"
              data-profile-resume-fallback-hint
            >
              · {compactFallbackHint}
            </span>
          ) : null}
        </div>
        {compactDescription ? (
          <p className="max-w-[70ch] text-sm leading-5 text-foreground-muted">
            {compactDescription}
          </p>
        ) : null}
        {latestRunWarning ? (
          <p
            className="text-sm leading-5 text-foreground-muted"
            data-profile-resume-run-warning
          >
            {latestRunWarning}
          </p>
        ) : null}
        {originalFileNeedsReimport ? (
          <p className="text-sm leading-5 text-(--warning-text)" role="alert">
            The saved original resume cannot be verified for applications.
            Replace it before using the original file for an application.
          </p>
        ) : null}
        {interruptedImport ? (
          <p
            className="text-sm leading-5 text-(--warning-text)"
            data-profile-resume-import-interrupted
            role="status"
          >
            {RESUME_IMPORT_INTERRUPTED_MESSAGE}
          </p>
        ) : null}
      </div>

      <ProfileResumeCompactActions
        props={props}
        source={source}
        interruptedImport={interruptedImport}
      />
      {visibleImportError ? (
        <ProfileResumeImportError
          visibleImportError={visibleImportError}
          onDismissImportError={onDismissImportError}
          compact
        />
      ) : null}
    </section>
  );
}

function ProfileResumeCompactActions({
  props,
  source,
  interruptedImport,
}: {
  props: ProfileResumePanelProps;
  source: ResumePanelPresentation["source"];
  interruptedImport: boolean;
}) {
  const {
    onRetryInterruptedImport,
    importDisabledReason,
    isImportResumePending,
    latestResumeImportRun,
    onImportResume,
    isAnalyzeProfilePending,
    onAnalyzeProfileFromResume,
    onToggleDetails,
  } = props;
  const { hasImportedResume, resumeTextReadyToAnalyze } = source;
  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      {interruptedImport && onRetryInterruptedImport ? (
        <Button
          disabled={Boolean(importDisabledReason)}
          pending={isImportResumePending}
          onClick={onRetryInterruptedImport}
          size="compact"
          type="button"
          variant="soft"
        >
          Import {latestResumeImportRun?.sourceResumeFileName} again
        </Button>
      ) : null}
      <Button
        disabled={Boolean(importDisabledReason)}
        pending={isImportResumePending}
        onClick={onImportResume}
        size="compact"
        type="button"
        variant="soft"
      >
        <Upload className="size-4" />
        {hasImportedResume ? "Replace resume" : "Import resume"}
      </Button>
      <Button
        disabled={
          isAnalyzeProfilePending ||
          !resumeTextReadyToAnalyze ||
          Boolean(importDisabledReason)
        }
        pending={isAnalyzeProfilePending}
        onClick={onAnalyzeProfileFromResume}
        size="compact"
        type="button"
        variant="ghost"
      >
        <RefreshCw className="size-4" />
        {/* F80: "Refresh" alone is a verb with no object, and the full
                panel below already calls the same action "Refresh from
                resume". One name for one action. */}
        Refresh from resume
      </Button>
      {onToggleDetails ? (
        <Button
          aria-expanded={false}
          data-profile-resume-details-toggle
          onClick={onToggleDetails}
          size="compact"
          type="button"
          variant="ghost"
        >
          Details
          <ChevronDown aria-hidden className="size-4" />
        </Button>
      ) : null}
    </div>
  );
}
