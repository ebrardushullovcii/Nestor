import type { StoredResume } from "@nestor/contracts";

import { Button } from "@renderer/components/ui/button";
import { describeResumeFailure, LEVEL_LABEL } from "./resume-format";

/**
 * Honest, structured failure and recovery notice for Shortlisted's resume pane.
 * Uses only structured evidence captured at failure time (`recoverableRead`,
 * `postingResult`, `failure`, and `previousLevel`/`levelChangeId`).
 */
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
}: {
  resume: StoredResume | null;
  canApply: boolean;
  hasApplication: boolean;
  applyHasTakenOver: boolean;
  paused: boolean;
  busy: boolean;
  onRestorePrevious?: (() => void) | undefined;
  onOpenNeedsYou?: () => void;
  onOpenAiSettings?: () => void;
}) {
  if (!resume || applyHasTakenOver) return null;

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
      </div>
    );
  }

  if (resume.state === "failed" && resume.recoverableRead) {
    const info = resume.failure ? describeResumeFailure(resume.failure) : null;
    return (
      <div
        className="grid max-h-48 gap-1.5 overflow-auto wrap-anywhere text-sm text-foreground-soft"
        data-posting-read-error
        data-resume-failure-kind={resume.failure?.kind}
        role="status"
      >
        {info ? (
          <p className="font-medium text-foreground">{info.heading}</p>
        ) : null}
        <p className="text-(--warning-text)">{resume.error}</p>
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
    );
  }

  if (resume.state === "failed" && resume.failure?.kind === "ai_access") {
    const info = describeResumeFailure(resume.failure);
    const routeFailure = resume.failure.accessReason === "route";
    const needsYouFailure =
      resume.failure.accessReason === "funding" ||
      resume.failure.accessReason === "authentication" ||
      resume.failure.accessReason === "permission";
    return (
      <div
        className="grid max-h-48 gap-1.5 overflow-auto wrap-anywhere text-sm text-foreground-soft"
        data-resume-ai-access-error
        data-resume-failure-kind="ai_access"
        role="status"
      >
        <p className="font-medium text-foreground">{info.heading}</p>
        {resume.error ? (
          <p className="text-(--warning-text)">{resume.error}</p>
        ) : null}
        {resume.failure.stage === "write" && resume.failure.verifiedListing ? (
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
    );
  }

  if ((paused || resume.state === "failed") && resume.error) {
    const info =
      resume.state === "failed" && resume.failure
        ? describeResumeFailure(resume.failure)
        : null;
    return (
      <div
        className="grid max-h-48 gap-1.5 overflow-auto wrap-anywhere text-sm text-foreground-soft"
        data-resume-write-error
        data-resume-failure-kind={resume.failure?.kind}
        role="status"
      >
        {info ? (
          <p className="font-medium text-foreground">{info.heading}</p>
        ) : null}
        <p className="text-(--warning-text)">{resume.error}</p>
        {resume.failure?.stage === "write" && resume.failure.verifiedListing ? (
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
    );
  }

  return null;
}
