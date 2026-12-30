import type { ReactNode } from "react";
import type { StoredResume } from "@nestor/contracts";

import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import {
  plainBrowserFailureText,
  TECHNICAL_DETAILS_LABEL,
} from "../shared/describe-failure";
import { describeResumeFailure, LEVEL_LABEL } from "../shared/resume-format";
import { ResumeNoticeDismissButton } from "./resume-notice-dismissal";

/**
 * Honest, structured failure and recovery notice for Shortlisted's resume pane.
 * Uses only structured evidence captured at failure time (`recoverableRead`,
 * `postingResult`, `failure`, and `previousLevel`/`levelChangeId`).
 */
interface ResumeFailureNoticeProps {
  resume: StoredResume | null;
  canApply: boolean;
  hasApplication: boolean;
  applyHasTakenOver: boolean;
  paused: boolean;
  busy: boolean;
  onRestorePrevious?: (() => void) | undefined;
  onOpenNeedsYou?: () => void;
  onOpenAiSettings?: () => void;
  /** Closes this notice; the pane shows it again once the failure changes. */
  onDismiss?: (() => void) | undefined;
}

export function ResumeFailureNotice({
  resume,
  canApply,
  hasApplication,
  applyHasTakenOver,
  paused,
  busy,
  onRestorePrevious,
  onOpenNeedsYou,
  onOpenAiSettings,
  onDismiss,
}: ResumeFailureNoticeProps) {
  if (!resume || applyHasTakenOver) return null;

  const dismissAction = onDismiss ? (
    <ResumeNoticeDismissButton
      label="resume problem notice"
      onDismiss={onDismiss}
    />
  ) : null;

  const canRestorePrevious = Boolean(
    resume.previousLevel && resume.levelChangeId && onRestorePrevious,
  );
  const previousLabel = resume.previousLevel
    ? LEVEL_LABEL[resume.previousLevel]
    : null;

  const restoreAction =
    canRestorePrevious && previousLabel ? (
      <Button
        disabled={busy}
        onClick={onRestorePrevious}
        size="toolbar"
        variant="outline"
      >
        {`Restore ${previousLabel} resume`}
      </Button>
    ) : null;

  if (resume.state === "failed" && resume.postingResult) {
    if (!restoreAction || !previousLabel) return null;
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-(--radius-panel) border border-(--surface-panel-border) px-3 py-2 text-xs text-foreground-soft"
        data-resume-restore-banner
        role="status"
      >
        <span className="min-w-0 flex-1">
          {`Your earlier ${previousLabel} resume was kept.`}
        </span>
        {restoreAction}
        {dismissAction}
      </div>
    );
  }

  return (
    renderPostingReadFailure({
      resume,
      canApply,
      hasApplication,
      restoreAction,
      dismissAction,
    }) ??
    renderResumeAccessFailure({
      resume,
      restoreAction,
      dismissAction,
      onOpenAiSettings,
      onOpenNeedsYou,
    }) ??
    renderResumeWriteFailure({ resume, paused, restoreAction, dismissAction })
  );
}

interface RenderPostingReadFailureInput {
  resume: StoredResume;
  restoreAction: ReactNode;
  dismissAction: ReactNode;
  canApply: boolean;
  hasApplication: boolean;
}

function renderPostingReadFailure({
  resume,
  canApply,
  hasApplication,
  restoreAction,
  dismissAction,
}: RenderPostingReadFailureInput) {
  if (resume.state === "failed" && resume.recoverableRead) {
    const info = resume.failure ? describeResumeFailure(resume.failure) : null;
    return (
      <div
        className={FAILURE_NOTICE_CLASS}
        data-posting-read-error
        data-resume-failure-kind={resume.failure?.kind}
        role="status"
      >
        <div className={FAILURE_NOTICE_BODY_CLASS}>
          {info ? (
            <p className="flex items-start gap-1.5 font-medium text-foreground">
              <span
                aria-hidden="true"
                className="flex h-lh shrink-0 items-center"
              >
                <span className="size-1.5 rounded-full bg-(--warning-text)" />
              </span>
              <span>{info.heading}</span>
            </p>
          ) : null}
          <ResumeErrorText error={resume.error} />
          <p>
            Recheck the posting to prepare your resume.
            {canApply && !hasApplication
              ? " Apply can try again on the employer’s site. If a step needs your help, it will appear in Needs you."
              : null}
          </p>
          {restoreAction ? (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {restoreAction}
            </div>
          ) : null}
        </div>
        {dismissAction}
      </div>
    );
  }

  return null;
}
interface RenderResumeAccessFailureInput {
  resume: StoredResume;
  restoreAction: ReactNode;
  dismissAction: ReactNode;
  onOpenAiSettings?: (() => void) | undefined;
  onOpenNeedsYou?: (() => void) | undefined;
}

function renderResumeAccessFailure({
  resume,
  restoreAction,
  dismissAction,
  onOpenAiSettings,
  onOpenNeedsYou,
}: RenderResumeAccessFailureInput) {
  if (resume.state === "failed" && resume.failure?.kind === "ai_access") {
    const info = describeResumeFailure(resume.failure);
    const routeFailure = resume.failure.accessReason === "route";
    const needsYouFailure =
      resume.failure.accessReason === "funding" ||
      resume.failure.accessReason === "authentication" ||
      resume.failure.accessReason === "permission";
    return (
      <div
        className={FAILURE_NOTICE_CLASS}
        data-resume-ai-access-error
        data-resume-failure-kind="ai_access"
        role="status"
      >
        <div className={FAILURE_NOTICE_BODY_CLASS}>
          <p className="flex items-start gap-1.5 font-medium text-foreground">
            <span
              aria-hidden="true"
              className="flex h-lh shrink-0 items-center"
            >
              <span className="size-1.5 rounded-full bg-(--warning-text)" />
            </span>
            <span>{info.heading}</span>
          </p>
          {resume.error ? <ResumeErrorText error={resume.error} /> : null}
          {resume.failure.stage === "write" &&
          resume.failure.verifiedListing ? (
            <p>
              The posting is already verified, so retrying resumes writing
              directly without rechecking the posting.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {routeFailure && onOpenAiSettings ? (
              <Button
                onClick={onOpenAiSettings}
                size="toolbar"
                variant="outline"
              >
                Open Settings &gt; AI
              </Button>
            ) : needsYouFailure && onOpenNeedsYou ? (
              <Button onClick={onOpenNeedsYou} size="toolbar" variant="outline">
                Open Needs you
              </Button>
            ) : null}
            {restoreAction}
          </div>
        </div>
        {dismissAction}
      </div>
    );
  }

  return null;
}
function renderResumeWriteFailure({
  resume,
  paused,
  restoreAction,
  dismissAction,
}: {
  resume: StoredResume;
  restoreAction: ReactNode;
  dismissAction: ReactNode;
  paused: boolean;
}) {
  if ((paused || resume.state === "failed") && resume.error) {
    const info =
      resume.state === "failed" && resume.failure
        ? describeResumeFailure(resume.failure)
        : null;
    return (
      <div
        className={FAILURE_NOTICE_CLASS}
        data-resume-write-error
        data-resume-failure-kind={resume.failure?.kind}
        role="status"
      >
        <div className={FAILURE_NOTICE_BODY_CLASS}>
          {info ? (
            <p className="flex items-start gap-1.5 font-medium text-foreground">
              <span
                aria-hidden="true"
                className="flex h-lh shrink-0 items-center"
              >
                <span className="size-1.5 rounded-full bg-(--warning-text)" />
              </span>
              <span>{info.heading}</span>
            </p>
          ) : null}
          <ResumeErrorText error={resume.error} />
          {resume.failure?.stage === "write" &&
          resume.failure.verifiedListing ? (
            <p>
              The posting is already verified. Write again retries writing
              directly without rechecking the posting.
            </p>
          ) : null}
          {restoreAction ? (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {restoreAction}
            </div>
          ) : null}
        </div>
        {dismissAction}
      </div>
    );
  }

  return null;
}

/** The recorded error as plain copy; browser-automation text sits behind a disclosure. */
function ResumeErrorText({ error }: { error: string | null }) {
  const { message, technicalDetails } = plainBrowserFailureText(error);
  if (!message) return null;
  return (
    <>
      <p className="text-foreground-soft">{message}</p>
      {technicalDetails ? (
        <Disclosure
          className="text-xs text-foreground-muted"
          summary={TECHNICAL_DETAILS_LABEL}
        >
          <p className="whitespace-pre-wrap break-words">{technicalDetails}</p>
        </Disclosure>
      ) : null}
    </>
  );
}

/**
 * Identifies the notice this resume would show now: its job, state, failure
 * and error text, and when it failed. A new failure (or new wording) is a
 * new notice, so closing one never hides the next.
 */
export function resumeFailureNoticeKey(
  resume: StoredResume | null,
): string | null {
  if (!resume) return null;
  return JSON.stringify([
    "resume-failure",
    resume.jobId,
    resume.state,
    resume.failure?.kind ?? null,
    resume.failedAt ?? resume.updatedAt,
    resume.error,
    resume.levelChangeId,
  ]);
}

// Text and actions on the left, the × on the right; long text scrolls in
// its own 12rem box instead of pushing the editor down.
const FAILURE_NOTICE_CLASS =
  "flex min-w-0 items-start gap-2 text-sm text-foreground-soft";
const FAILURE_NOTICE_BODY_CLASS =
  "grid max-h-48 min-w-0 flex-1 gap-1.5 overflow-auto wrap-anywhere";
