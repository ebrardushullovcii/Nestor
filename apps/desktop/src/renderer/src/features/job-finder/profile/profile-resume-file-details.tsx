import { RefreshCw, Upload } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { ProfileTextarea } from "../shared/profile-form-primitives";
import { ResumeImportProgress } from "./resume-import-progress";
import type { ProfileResumePanelProps } from "./profile-resume-panel-types";
import type { ResumePanelPresentation } from "./profile-resume-presentation";
import { ProfileResumeImportError } from "./profile-resume-import-error";

export function ProfileResumeFileDetails({
  props,
  presentation,
}: {
  props: ProfileResumePanelProps;
  presentation: ResumePanelPresentation;
}) {
  const { source, run, warnings, activity } = presentation;
  const {
    resumeFileName,
    uploadedLabel,
    resumeAnalysisSummary,
    hasImportedResume,
    resumeTextReadyToAnalyze,
    showResumeTextRecovery,
    originalFileNeedsReimport,
  } = source;
  const { latestRunSummary, latestRunWarning } = run;
  const { visibleImportError } = activity;
  const {
    importDisabledReason,
    isImportResumePending,
    onImportResume,
    isAnalyzeProfilePending,
    onAnalyzeProfileFromResume,
    resumeImportProgress,
    profileForm,
    onDismissImportError,
  } = props;
  return (
    <article className="grid gap-4 rounded-(--radius-panel) border border-(--surface-panel-border-warm) bg-(--surface-overlay-heavy) p-4">
      <div className="grid gap-1.5">
        <strong className="text-lg font-semibold text-(--text-headline)">
          {resumeFileName}
        </strong>
        <span className="text-(length:--text-body) text-foreground-soft">
          {uploadedLabel}
        </span>
        {resumeAnalysisSummary ? (
          <span className="text-(length:--text-description) leading-6 text-foreground-muted">
            {resumeAnalysisSummary}
          </span>
        ) : latestRunSummary ? (
          <span className="text-(length:--text-description) leading-6 text-foreground-muted">
            {latestRunSummary}
          </span>
        ) : (
          <span className="text-(length:--text-description) leading-6 text-foreground-muted">
            {hasImportedResume
              ? "Refresh your profile suggestions any time you want to pull in changes from the saved resume text."
              : "Import a resume for faster suggestions, or continue entering profile details manually."}
          </span>
        )}
        {latestRunWarning ? (
          <span
            className="text-(length:--text-description) leading-6 text-foreground-muted"
            data-profile-resume-run-warning
          >
            {latestRunWarning}
          </span>
        ) : null}
      </div>

      <ProfileResumeQualityNote warnings={warnings} />

      <div className="flex flex-wrap gap-2.5">
        <Button
          disabled={Boolean(importDisabledReason)}
          pending={isImportResumePending}
          onClick={onImportResume}
          size="field"
          type="button"
          variant="secondary"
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
          size="field"
          type="button"
          variant="primary"
        >
          <RefreshCw className="size-4" />
          Refresh from resume
        </Button>
      </div>
      <ResumeImportProgress
        isPending={isImportResumePending}
        progress={resumeImportProgress}
      />
      {showResumeTextRecovery ? (
        <Field>
          <FieldLabel htmlFor="profile-resume-recovery-text">
            Resume text recovery
          </FieldLabel>
          <ProfileTextarea
            aria-describedby="profile-resume-recovery-text-description"
            id="profile-resume-recovery-text"
            placeholder="Paste the plain text of your resume here"
            rows={10}
            {...profileForm.register("identity.resumeText")}
          />
          <p
            className="text-sm leading-6 text-foreground-muted"
            id="profile-resume-recovery-text-description"
          >
            If this file has no readable text, paste a plain-text copy here.
            Save your profile first, then choose Refresh from resume to rebuild
            profile suggestions from the saved text.
          </p>
        </Field>
      ) : null}
      {importDisabledReason ? (
        <p className="text-sm leading-6 text-foreground-soft">
          {importDisabledReason}
        </p>
      ) : null}
      {visibleImportError ? (
        <ProfileResumeImportError
          visibleImportError={visibleImportError}
          onDismissImportError={onDismissImportError}
        />
      ) : null}
      {originalFileNeedsReimport ? (
        <div
          className="flex items-start gap-2 rounded-(--radius-field) border border-(--surface-panel-border) border-l-2 border-l-(--warning-border) bg-(--surface-well) px-4 py-3 text-sm leading-6 text-foreground"
          role="alert"
        >
          <span
            aria-hidden="true"
            className="mt-2 size-1.5 shrink-0 rounded-full bg-(--warning-text)"
          />
          <span>
            The saved original resume cannot be verified for applications.
            Replace it to create a new private copy; your extracted profile
            details will stay available until the new import finishes.
          </span>
        </div>
      ) : null}
    </article>
  );
}

function ProfileResumeQualityNote({
  warnings,
}: {
  warnings: ResumePanelPresentation["warnings"];
}) {
  const { resumeImportStageFallbackSummary, fallbackResumeImportWarnings } =
    warnings;
  /* The quality note qualifies the import status, so it sits with
                it in ordinary sentences. It used to be an uppercase mono
                `PreferenceList` far below the fold, which read as machine log
                output rather than as something to act on.

                The structured `fallbackKind` recorded on each stage timing is
                the authority: a run whose stages all fell back must show the
                note even when the workflow emitted no matching prose (a
                reworded warning string in main used to silently hide it). The
                prose warnings remain a fallback for legacy runs recorded
                before stage timings carried the structured field. */
  return resumeImportStageFallbackSummary !== null ||
    fallbackResumeImportWarnings.length > 0 ? (
    <div
      className="grid gap-1.5 border-t border-(--surface-panel-border) pt-3"
      data-profile-resume-quality-note
    >
      {resumeImportStageFallbackSummary ? (
        <p className="text-(length:--text-description) font-medium leading-6 text-(--text-headline)">
          {resumeImportStageFallbackSummary.hint}.
        </p>
      ) : null}
      {fallbackResumeImportWarnings.map((warning) => (
        <p
          className="text-(length:--text-description) leading-6 text-foreground-muted"
          key={warning}
        >
          {warning}
        </p>
      ))}
    </div>
  ) : null;
}
