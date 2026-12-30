import { useId } from "react";

import { ProfileSetupImportErrorAlert } from "../profile/profile-setup-import-error-alert";

import {
  type CandidateProfile,
  type ResumeImportFieldCandidateSummary,
  type ResumeImportProgressEvent,
  type ResumeImportRun,
} from "@nestor/contracts";
import { getResumeImportStageFallbackNotes } from "../profile/profile-resume-panel";
import { getResumeImportStageFallbackSummary } from "../profile/resume-import-quality-note";

import { Button } from "@renderer/components/ui/button";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@renderer/components/ui/card";

import { formatStatusLabel } from "../shared/job-finder-utils";

import { ResumeImportProgress } from "../profile/resume-import-progress";

import { ImportSuggestions } from "./profile-setup-import-suggestions";
/** The fresh-start seed's resume name (`createFreshStartCandidateProfile`), lowercased. */
const NO_RESUME_PLACEHOLDER_FILE_NAME = "no resume imported yet";

interface ImportStepProps {
  importDisabledReason?: string | null;
  importError?: string | null;
  onDismissImportError?: () => void;
  interruptedImportMessage?: string | null;
  interruptedImportFileName?: string | null;
  /** Imports that file again from the copy the stopped import saved. */
  onRetryInterruptedImport?: () => void;
  isImportResumePending: boolean;
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  latestResumeImportRun: ResumeImportRun | null;
  resumeImportProgress: ResumeImportProgressEvent | null;
  onContinueToProfile: () => void;
  onImportResume: () => void;
  profile: CandidateProfile;
}

function summarizeContact(profile: CandidateProfile) {
  const hasName = Boolean(
    profile.fullName?.trim() || profile.firstName?.trim(),
  );
  const hasContact = Boolean(profile.email?.trim() || profile.phone?.trim());

  if (hasName && hasContact) return ["Name and contact"];
  if (hasName) return ["Name"];
  if (hasContact) return ["Contact"];
  return [];
}

function describeImportedProfile(profile: CandidateProfile): string[] {
  const parts = summarizeContact(profile);
  if (profile.headline?.trim()) {
    parts.push("Headline");
  }
  if (profile.summary?.trim()) {
    parts.push("Summary");
  }
  const roles = profile.experiences.length;
  if (roles > 0) {
    parts.push(`${roles} ${roles === 1 ? "role" : "roles"}`);
  }
  const schools = profile.education.length;
  if (schools > 0) {
    parts.push(`${schools} ${schools === 1 ? "school" : "schools"}`);
  }
  const skills = profile.skills.length;
  if (skills > 0) {
    parts.push(`${skills} ${skills === 1 ? "skill" : "skills"}`);
  }
  const links = profile.links.length;
  if (links > 0) {
    parts.push(`${links} ${links === 1 ? "link" : "links"}`);
  }
  return parts;
}

function ImportStatus({
  profile,
  latestResumeImportRun,
  isImportResumePending,
  hasSavedResumeFile,
}: Pick<
  ImportStepProps,
  "profile" | "latestResumeImportRun" | "isImportResumePending"
> & { hasSavedResumeFile: boolean }) {
  // The quality note used to live only near the bottom of the full Profile
  // screen in 11px uppercase mono, while this step said nothing but
  // "Ready" — so a degraded import read as a clean one. The note belongs
  // with the status it qualifies, in ordinary sentences.
  const importQualityNotes = getResumeImportStageFallbackNotes(
    profile.baseResume.analysisWarnings,
  );
  const importQualitySummary = getResumeImportStageFallbackSummary(
    latestResumeImportRun,
  );
  // One line that says what the import actually filled, so a person can see
  // at a glance whether their resume was read before they walk the steps.
  const importedProfileSummary =
    profile.baseResume.extractionStatus === "ready"
      ? describeImportedProfile(profile)
      : [];

  return (
    <>
      {hasSavedResumeFile ||
      profile.baseResume.extractionStatus === "ready" ||
      isImportResumePending ||
      importQualitySummary ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-(--radius-field) border border-border/30 bg-background/60 p-4">
            <p className="text-(length:--text-tiny) text-muted-foreground">
              Imported file
            </p>
            <p className="mt-2 text-sm font-medium text-foreground">
              {profile.baseResume.fileName}
            </p>
          </div>
          <div className="rounded-(--radius-field) border border-border/30 bg-background/60 p-4">
            <p className="text-(length:--text-tiny) text-muted-foreground">
              Import status
            </p>
            <p className="mt-2 text-sm font-medium text-foreground">
              {hasSavedResumeFile ||
              profile.baseResume.extractionStatus === "ready"
                ? formatStatusLabel(profile.baseResume.extractionStatus)
                : "Not imported"}
            </p>
            {importQualitySummary ? (
              <p
                className="mt-1 text-sm leading-6 text-foreground-soft"
                data-profile-setup-import-quality-hint
              >
                {importQualitySummary.hint}.
              </p>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="rounded-(--radius-field) border border-border/30 bg-background/60 p-4">
          <p className="text-(length:--text-tiny) text-muted-foreground">
            Resume
          </p>
          <p className="mt-2 text-sm font-medium text-foreground">
            No resume imported yet
          </p>
          <p className="mt-1 text-sm leading-6 text-foreground-soft">
            Import a PDF or Word file below to pre-fill your profile, or
            continue to Basics to enter details yourself.
          </p>
        </div>
      )}

      {importedProfileSummary.length > 0 ? (
        <div
          className="rounded-(--radius-field) border border-border/30 bg-background/60 p-4"
          data-profile-setup-import-summary
        >
          <p className="text-(length:--text-tiny) text-muted-foreground">
            What came from your resume
          </p>
          <p className="mt-2 text-sm leading-6 text-foreground">
            {importedProfileSummary.join(" · ")}
          </p>
        </div>
      ) : null}

      {importQualityNotes.length > 0 ? (
        <div
          className="grid gap-2 rounded-(--radius-field) border border-border/30 bg-background/60 p-4 text-sm leading-6 text-foreground-soft"
          data-profile-setup-import-quality-note
        >
          {importQualityNotes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      ) : null}
    </>
  );
}

function ImportRecovery(
  props: Pick<
    ImportStepProps,
    | "profile"
    | "interruptedImportMessage"
    | "onRetryInterruptedImport"
    | "interruptedImportFileName"
    | "importDisabledReason"
    | "isImportResumePending"
  > & { hasSavedResumeFile: boolean },
) {
  const needsReadableText =
    props.hasSavedResumeFile &&
    props.profile.baseResume.extractionStatus === "needs_text";
  // Truthful detail straight from the persisted extraction warnings: deduped
  // and capped so recovery stays compact instead of turning into a log.
  const importRecoveryWarnings = needsReadableText
    ? Array.from(
        new Set(
          props.profile.baseResume.analysisWarnings
            .map((warning) => warning.trim())
            .filter(Boolean),
        ),
      ).slice(0, 2)
    : [];

  return (
    <>
      {props.interruptedImportMessage ? (
        <div
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-(--radius-field) border border-(--surface-panel-border) border-l-2 border-l-(--warning-border) bg-(--surface-well) p-3 text-sm leading-6 text-foreground"
          data-profile-setup-import-interrupted
          role="status"
        >
          <div className="flex min-w-0 flex-1 basis-80 items-start gap-2">
            <span
              aria-hidden="true"
              className="mt-2 size-1.5 shrink-0 rounded-full bg-(--warning-text)"
            />
            <p className="min-w-0 flex-1">{props.interruptedImportMessage}</p>
          </div>
          {props.onRetryInterruptedImport && props.interruptedImportFileName ? (
            <Button
              disabled={Boolean(props.importDisabledReason)}
              onClick={props.onRetryInterruptedImport}
              pending={props.isImportResumePending}
              size="compact"
              type="button"
              variant="outline"
            >
              Import {props.interruptedImportFileName} again
            </Button>
          ) : null}
        </div>
      ) : null}

      {needsReadableText ? (
        <div
          className="rounded-(--radius-field) border border-(--surface-panel-border) border-l-2 border-l-(--warning-border) bg-(--surface-well) p-3 text-sm leading-6 text-foreground"
          role="status"
        >
          <p className="flex items-start gap-2 font-semibold text-foreground">
            <span
              aria-hidden="true"
              className="mt-2 size-1.5 shrink-0 rounded-full bg-(--warning-text)"
            />
            <span>
              The file was saved, but Job Finder could not read text from it, so
              nothing was extracted into your profile yet.
            </span>
          </p>
          <p className="mt-1 text-foreground-soft">
            Choose Import resume to try again — text-based PDFs, TXT, or
            Markdown files read most reliably — or continue by entering your
            details manually. You can also paste plain text into the resume from
            the full Profile screen.
          </p>
          {importRecoveryWarnings.length > 0 ? (
            <ul className="mt-2 grid list-none gap-1 border-t border-(--surface-panel-border) pt-2 text-(length:--text-body) leading-6 text-foreground-soft">
              {importRecoveryWarnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export function ProfileSetupImportStep(props: ImportStepProps) {
  // The visible import guard reason is associated with the import control so
  // assistive tech reads why the control cannot be used right now.
  const importDisabledReasonId = useId();
  // A fresh profile carries a placeholder resume ("No resume imported yet",
  // no saved file) whose status is `needs_text`. That is "not imported",
  // not a failed read: the failure notice is only for a saved file.
  const resumeFileName = props.profile.baseResume.fileName?.trim() ?? "";
  const hasSavedResumeFile =
    Boolean(props.profile.baseResume.storagePath?.trim()) ||
    (resumeFileName.length > 0 &&
      resumeFileName.toLowerCase() !== NO_RESUME_PLACEHOLDER_FILE_NAME);
  return (
    <Card className="rounded-(--radius-panel) border-border/40">
      <CardHeader className="gap-2 border-b border-border/30 pb-5">
        <CardTitle>Start with your resume</CardTitle>
        <CardDescription>
          Your resume fills in the profile. Anything unclear or missing shows up
          as a short list to confirm, so you never start from a blank form.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 pt-6">
        {props.importError &&
        !props.isImportResumePending &&
        !(
          props.interruptedImportMessage &&
          props.importError.includes(props.interruptedImportMessage)
        ) ? (
          <ProfileSetupImportErrorAlert
            keptResumeFileName={
              props.profile.baseResume.extractionStatus === "ready"
                ? props.profile.baseResume.fileName
                : null
            }
            message={props.importError}
            onDismiss={props.onDismissImportError}
          />
        ) : null}

        <ImportStatus
          profile={props.profile}
          latestResumeImportRun={props.latestResumeImportRun}
          isImportResumePending={props.isImportResumePending}
          hasSavedResumeFile={hasSavedResumeFile}
        />
        <ImportRecovery {...props} hasSavedResumeFile={hasSavedResumeFile} />
        <ImportSuggestions
          candidates={props.latestResumeImportReviewCandidates}
        />
        <div className="flex flex-wrap gap-3">
          <Button
            disabled={Boolean(props.importDisabledReason)}
            pending={props.isImportResumePending}
            onClick={props.onImportResume}
            type="button"
            aria-describedby={
              props.importDisabledReason ? importDisabledReasonId : undefined
            }
            variant={
              props.profile.baseResume.extractionStatus === "ready"
                ? "secondary"
                : "primary"
            }
          >
            {props.profile.baseResume.extractionStatus === "ready"
              ? "Replace resume"
              : "Import resume"}
          </Button>
          <Button
            className="border-(--border-strong)"
            onClick={props.onContinueToProfile}
            type="button"
            variant="ghost"
          >
            Open full Profile instead
          </Button>
        </div>
        {props.importDisabledReason ? (
          <p
            className="text-sm leading-6 text-foreground-soft"
            id={importDisabledReasonId}
          >
            {props.importDisabledReason}
          </p>
        ) : null}
        <ResumeImportProgress
          isPending={props.isImportResumePending}
          progress={props.resumeImportProgress}
        />
      </CardContent>
    </Card>
  );
}
