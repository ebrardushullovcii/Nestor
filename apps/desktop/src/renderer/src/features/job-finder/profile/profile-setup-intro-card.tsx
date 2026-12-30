import type { Dispatch, SetStateAction } from "react";
import { ArrowRight, FolderOpen, Upload } from "lucide-react";
import { useId, useState } from "react";
import type { DragEvent } from "react";
import type {
  ProfileSetupState,
  ResumeImportProgressEvent,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@renderer/components/ui/card";
import { cn } from "@renderer/lib/cn";
import { ProfileSetupImportErrorAlert } from "./profile-setup-import-error-alert";
import { ResumeImportProgress } from "./resume-import-progress";

/** Whether a drag carries files (not text or a link from the page). */
function hasFiles(event: DragEvent<HTMLElement>): boolean {
  return [...event.dataTransfer.types].includes("Files");
}

/**
 * The guided-setup entry card. It renders only before setup has started: once
 * a step is open, setup is the step editor plus the stepper and sticky footer,
 * with no summary strip above it.
 */
type SetupSummaryProps = {
  actionMessage: string | null;
  importError?: string | null;
  onDismissImportError?: () => void;
  importDisabledReason?: string | null;
  /** Set when the last import was cut off by the app closing. */
  interruptedImportMessage?: string | null;
  interruptedImportFileName?: string | null;
  /** Imports that file again from the copy the stopped import saved. */
  onRetryInterruptedImport?: () => void;
  isImportResumePending: boolean;
  isProfileSetupPending: boolean;
  resumeImportProgress: ResumeImportProgressEvent | null;
  hasImportedResume: boolean;
  onImportResume: () => void;
  /** Imports a file dropped on the import card, without the picker. */
  onDropResume?: (file: File) => void;
  onStartManually: () => void;
  profileSetupState: ProfileSetupState;
};

export function ProfileSetupSummaryCards(props: SetupSummaryProps) {
  const importDisabledReasonId = useId();
  const [isDraggingResume, setDraggingResume] = useState(false);
  // The import control mirrors the shared Button pending contract: in-flight
  // work keeps it focusable via aria-disabled/aria-busy with guarded
  // activation, while a hard import guard (no workspace write access,
  // unsupported file, …) keeps native disabled semantics. Manual setup only
  // waits for an actual processing event, not the unresolved native picker;
  // this leaves a recovery path if a local pending lifecycle goes stale after
  // the picker closes or the renderer remounts. The visible reason text is
  // associated with the import control through aria-describedby.
  const isImportControlLocked =
    props.isImportResumePending || props.isProfileSetupPending;
  const isManualControlLocked = props.isProfileSetupPending;
  const isImportDisabledByReason = Boolean(props.importDisabledReason);
  const canDropResume =
    Boolean(props.onDropResume) &&
    !isImportControlLocked &&
    !isImportDisabledByReason;
  const isPristine =
    props.profileSetupState.status === "not_started" &&
    !props.hasImportedResume;

  if (isPristine) {
    return (
      <Card className="min-w-0 overflow-hidden border-(--surface-panel-border) bg-(--surface-panel)">
        <CardHeader className="gap-3 border-b border-border/30 pb-5">
          <CardTitle>Start with the resume you already have.</CardTitle>
          <CardDescription className="max-w-[90ch]">
            Job Finder reads your resume and asks only about the gaps. Resume
            text or scanned pages are sent to Job Finder&apos;s AI to fill in
            your profile.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 pt-4">
          {props.importError &&
          !props.isImportResumePending &&
          !(
            props.interruptedImportMessage &&
            props.importError.includes(props.interruptedImportMessage)
          ) ? (
            <ProfileSetupImportErrorAlert
              message={props.importError}
              onDismiss={props.onDismissImportError}
            />
          ) : null}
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
                <p className="min-w-0 flex-1">
                  {props.interruptedImportMessage}
                </p>
              </div>
              {props.onRetryInterruptedImport &&
              props.interruptedImportFileName ? (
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
          <div className="grid items-stretch gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <SetupResumeDropZone
              isDraggingResume={isDraggingResume}
              canDropResume={canDropResume}
              setDraggingResume={setDraggingResume}
              props={props}
              isImportDisabledByReason={isImportDisabledByReason}
              importDisabledReasonId={importDisabledReasonId}
              isImportControlLocked={isImportControlLocked}
            />
            <SetupManualPathButton
              props={props}
              isManualControlLocked={isManualControlLocked}
            />
          </div>
          {/* Right under the button that started it: below the setup list it
              fell under the fold at a normal window height (N-006). */}
          <ResumeImportProgress
            isPending={props.isImportResumePending}
            progress={props.resumeImportProgress}
          />
          {props.importDisabledReason ? (
            <p
              className="text-sm leading-6 text-foreground-soft"
              id={importDisabledReasonId}
            >
              {props.importDisabledReason}
            </p>
          ) : null}
          {/* The first thing a new person reads. It was set at the small
              scale in the softest text colour, which made the one list that
              explains the whole flow the least legible block on the screen.
              It reads at the body scale in the body colour now. */}
          <div className="border-t border-(--surface-panel-border) pt-4">
            <p className="text-(length:--text-body) font-semibold text-(--text-headline)">
              What guided setup will ask for
            </p>
            <ul className="mt-2 grid max-w-prose list-disc gap-1 pl-5 text-(length:--text-body) leading-6 text-foreground">
              <li>Your resume, or the same details entered by hand.</li>
              <li>At least one contact method, such as an email address.</li>
              <li>Where you can work and whether you need visa sponsorship.</li>
              <li>One public job page for Job Finder to search.</li>
            </ul>
            <p className="mt-3 max-w-[70ch] text-sm leading-6 text-foreground-soft">
              Five short steps, saved as you go. Stop after any step and pick up
              later.
            </p>
          </div>
          {props.actionMessage && props.actionMessage !== props.importError ? (
            <div
              className="rounded-(--radius-field) border border-border/25 bg-background/70 p-4 text-sm text-foreground-soft"
              role="status"
            >
              {props.actionMessage}
            </div>
          ) : null}
        </CardContent>
      </Card>
    );
  }

  // Non-pristine setup has no separate readiness strip. Guided setup keeps one
  // readiness system: the stepper chips carry per-step review counts, and the
  // sticky footer states whether setup can finish and what is still needed.
  // The strip used to restate both with different numbers, and it also pinned
  // the last "Saved. Next: …" confirmation onto the step it had already
  // reached.
  return null;
}

function SetupResumeDropZone({
  isDraggingResume,
  canDropResume,
  setDraggingResume,
  props,
  isImportDisabledByReason,
  importDisabledReasonId,
  isImportControlLocked,
}: {
  isDraggingResume: boolean;
  canDropResume: boolean;
  setDraggingResume: Dispatch<SetStateAction<boolean>>;
  props: SetupSummaryProps;
  isImportDisabledByReason: boolean;
  importDisabledReasonId: string;
  isImportControlLocked: boolean;
}) {
  return (
    <div
      // The recommended path: a real drop target around a real
      // button. Dropping a file imports it without the picker; the
      // button still opens the picker for people who never drag.
      className={cn(
        "flex h-full flex-col items-start rounded-(--radius-panel) border-2 border-dashed p-5 transition-colors duration-(--duration-fast)",
        isDraggingResume
          ? "border-primary bg-accent-tint"
          : "border-(--control-border) bg-(--surface-well)",
      )}
      data-profile-setup-drop-zone={isDraggingResume ? "active" : "idle"}
      onDragEnter={(event) => {
        if (!canDropResume || !hasFiles(event)) return;
        event.preventDefault();
        setDraggingResume(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node)) return;
        setDraggingResume(false);
      }}
      onDragOver={(event) => {
        if (!canDropResume || !hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDraggingResume(false);
        const file = event.dataTransfer.files[0];
        if (canDropResume && file && props.onDropResume)
          props.onDropResume(file);
      }}
    >
      <span className="flex items-center gap-2 text-(length:--text-body) font-semibold text-(--text-headline)">
        <Upload aria-hidden className="size-4 text-primary" />
        {isDraggingResume ? "Drop it to import" : "Drop your resume here"}
      </span>
      <span className="mt-1 text-sm text-foreground-soft">
        or choose it from your files.
      </span>
      <button
        className="mt-4 inline-flex min-h-9 w-fit items-center gap-2 rounded-(--radius-button) bg-primary-fill px-4 py-2 text-sm font-medium text-primary-fill-foreground transition-colors duration-(--duration-fast) hover:bg-(--primary-fill-hover) focus-ring disabled:cursor-not-allowed disabled:opacity-60"
        data-profile-setup-import-path
        aria-busy={props.isImportResumePending || undefined}
        aria-describedby={
          isImportDisabledByReason ? importDisabledReasonId : undefined
        }
        aria-disabled={isImportControlLocked || undefined}
        disabled={isImportDisabledByReason && !isImportControlLocked}
        onClick={(event) => {
          if (isImportControlLocked) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          props.onImportResume();
        }}
        type="button"
      >
        <span className="sr-only">Recommended. </span>
        <FolderOpen aria-hidden className="size-4 shrink-0" />
        {props.isImportResumePending
          ? props.resumeImportProgress === null
            ? "File browser open…"
            : "Importing resume…"
          : "Choose my resume file"}
      </button>
      <span className="mt-4 block max-w-[70ch] text-sm leading-6 text-foreground-soft">
        PDF (including scanned PDFs via visual page reading), DOCX, TXT, or
        Markdown. You review everything before it is used.
      </span>
    </div>
  );
}

function SetupManualPathButton({
  props,
  isManualControlLocked,
}: {
  props: SetupSummaryProps;
  isManualControlLocked: boolean;
}) {
  return (
    <button
      className="group flex h-full flex-col rounded-(--radius-panel) border border-(--control-border) bg-(--surface-panel) p-5 text-left transition-colors duration-(--duration-fast) hover:border-(--control-border-hover) hover:bg-secondary/35 focus-ring"
      data-profile-setup-manual-path
      aria-busy={props.isProfileSetupPending || undefined}
      aria-disabled={isManualControlLocked || undefined}
      onClick={(event) => {
        if (isManualControlLocked) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        props.onStartManually();
      }}
      type="button"
    >
      <span className="block font-semibold text-foreground">
        Enter details manually
      </span>
      <span className="mt-2 block text-sm leading-6 text-foreground-soft">
        {props.isImportResumePending && props.resumeImportProgress === null
          ? "If the file browser does not return, continue here with contact details and target roles."
          : "Start with contact details and target roles. Fill in the rest later."}
      </span>
      {/* Both paths carry a real button face; a text link beside a
                  filled card made the second path read as an afterthought. */}
      <span className="mt-auto inline-flex min-h-9 w-fit items-center gap-1.5 rounded-(--radius-button) border border-(--control-border) bg-(--surface-panel) px-4 py-2 text-sm font-medium text-foreground group-hover:bg-secondary/50">
        {props.isImportResumePending && props.resumeImportProgress !== null
          ? "Stop import and start manually"
          : "Start manually"}
        <ArrowRight aria-hidden className="size-4" />
      </span>
    </button>
  );
}
