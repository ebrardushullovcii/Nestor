import { Check, LoaderCircle, RotateCw, X } from "lucide-react";
import { type DesktopBrowserState } from "@nestor/contracts";
import { CONFIRM_STEP_DONE_ACTION } from "../shared/navigation/job-finder-browser-handoff-copy";

import { type useWorkThrough, workThrough } from "../shared/notices/work-through";

import type { BrowserPeekProps } from "./browser-peek-types";
import type { BrowserCommand, BrowserStatus } from "./browser-peek-state";

import type { useBrowserHandoffStatus } from "./use-browser-handoff-check";
import type { useBrowserJobCapture } from "./use-browser-job-capture";
import type { WorkItem } from "../shared/notices/work-through";

import type { useRestoredSiteNotice } from "./use-browser-notices";
export function BrowserRestoredNotice({
  restored,
  setRestored,
}: ReturnType<typeof useRestoredSiteNotice>) {
  if (!restored) return null;
  return (
    <div className="browser-notice" role="status" data-browser-access-result>
      <Check size={16} className="shrink-0 text-(--success-text)" />
      <div className="browser-notice-text flex-1">
        <strong>Nestor can read {restored.site} again</strong>.{" "}
        <span>Sign-in cleared from Needs you.</span>
      </div>
      <button
        type="button"
        aria-label="Dismiss sign-in result"
        onClick={() => setRestored(null)}
      >
        <X size={14} />
      </button>
    </div>
  );
}

export function BrowserSignInWalk({
  signingIn,
  walk,
}: {
  signingIn: WorkItem | null;
  walk: ReturnType<typeof useWorkThrough>["walk"];
}) {
  if (!signingIn || !walk) return null;
  return (
    <div className="browser-notice is-walk" role="status" data-browser-walk>
      <span className="browser-notice-text">
        <strong>
          {signingIn.siteKind === "captcha" ? "Verifying" : "Signing in"}
        </strong>{" "}
        · {signingIn.label} · {walk.index + 1} of {walk.items.length}
      </span>
      <button
        type="button"
        className="browser-notice-action"
        onClick={() => workThrough.doneWithSite()}
      >
        {walk.index + 1 < walk.items.length ? "Done, next site" : "Done"}
      </button>
      <button
        type="button"
        className="browser-notice-action"
        onClick={() => workThrough.skip()}
      >
        Skip
      </button>
    </div>
  );
}

type HandoffStatus = ReturnType<typeof useBrowserHandoffStatus>;
type ApplicationProgress = HandoffStatus["application"];
type ApplicationLinks = Pick<
  BrowserPeekProps,
  "onOpenApplication" | "onOpenNeed"
>;

export function BrowserNotice({
  state,
  activity,
  blank,
  handoffStatus,
  capture,
  message,
  setMessage,
  options: props,
  command,
  doneCheckNow,
}: {
  state: DesktopBrowserState;
  activity: BrowserStatus;
  blank: boolean;
  handoffStatus: HandoffStatus;
  capture: ReturnType<typeof useBrowserJobCapture>;
  message: string | null;
  setMessage: (message: string | null) => void;
  options: Pick<
    BrowserPeekProps,
    "hasUnresolvedAttention" | "onOpenNeed" | "onOpenApplication"
  >;
  command: BrowserCommand;
  doneCheckNow: () => Promise<void>;
}) {
  const { needsYou, paused } = activity;
  const { addingJob, savedJob, setSavedJob, shortlisting, shortlistSavedJob } =
    capture;
  const {
    handoff,
    applicationCheck,
    application,
    checkingNow,
    checkMessage,
    setCheck,
    signingIn,
  } = handoffStatus;
  const { hasPageError, canCheckNeedsYou, progress, notice, showCheckButton } =
    describeBrowserNotice({
      state,
      needsYou,
      blank,
      signingIn,
      hasUnresolvedAttention: props.hasUnresolvedAttention,
      application,
      checkMessage,
      message,
      addingJob,
    });
  function dismiss() {
    if (progress) applicationCheck.dismiss();
    setCheck(null);
    setMessage(null);
    setSavedJob(null);
  }
  const showNotice = addingJob || !!notice || canCheckNeedsYou || hasPageError;
  if (!showNotice) return null;
  return (
    <div
      className={`browser-notice ${(showCheckButton || hasPageError) && !message ? "is-needs-you" : ""}`}
      data-browser-application-check={progress?.applicationId}
      role="status"
    >
      <BrowserNoticeText
        progress={progress}
        addingJob={addingJob}
        attention={state.attention}
        notice={notice}
        message={message}
        canCheckNeedsYou={canCheckNeedsYou}
      />
      {savedJob && !addingJob ? (
        <button
          type="button"
          className="browser-notice-action"
          disabled={shortlisting}
          onClick={() => void shortlistSavedJob()}
        >
          {shortlisting ? "Shortlisting…" : "Shortlist"}
        </button>
      ) : null}
      <BrowserApplicationLink
        progress={progress}
        options={props}
        command={command}
      />
      {hasPageError && !addingJob && !message ? (
        <button
          type="button"
          className="browser-notice-action"
          data-browser-error-reload
          onClick={() => void command({ type: "reload" })}
        >
          <RotateCw size={14} aria-hidden="true" />
          Reload
        </button>
      ) : null}
      <BrowserHandbackActions
        status={{
          showCheckButton,
          addingJob,
          savedJob,
          handoff,
          progress,
          notice,
          canCheckNeedsYou,
          paused,
          checkingNow,
        }}
        actions={{ command, doneCheckNow, dismiss }}
      />
    </div>
  );
}

function BrowserNoticeText({
  progress,
  addingJob,
  attention,
  notice,
  message,
  canCheckNeedsYou,
}: {
  progress: ApplicationProgress;
  addingJob: boolean;
  attention: DesktopBrowserState["attention"];
  notice: string | null;
  message: string | null;
  canCheckNeedsYou: boolean;
}) {
  return (
    <span className="browser-notice-text">
      {progress ? (
        <>
          <strong>{progress.text}</strong> · {progress.title}
        </>
      ) : addingJob ? (
        "Adding this job…"
      ) : (
        <>
          {!message && attention && <strong>{attention.title}. </strong>}
          {notice ??
            attention?.detail ??
            (canCheckNeedsYou
              ? "Finished on this page? Let Nestor check and continue."
              : null)}
        </>
      )}
    </span>
  );
}

function BrowserApplicationLink({
  progress,
  options: props,
  command,
}: {
  progress: ApplicationProgress;
  options: ApplicationLinks;
  command: BrowserCommand;
}) {
  const openCheckedApplication = async () => {
    if (progress?.next && props.onOpenNeed) {
      if (await command({ type: "minimize" }))
        props.onOpenNeed(progress.next.id, progress.applicationId);
      return;
    }
    const jobId = progress?.jobId;
    if (jobId && (await command({ type: "minimize" }))) {
      props.onOpenApplication?.(jobId);
    }
  };
  return progress?.jobId &&
    !progress.pending &&
    !progress.retry &&
    (props.onOpenApplication || (progress.next && props.onOpenNeed)) ? (
    <button
      type="button"
      className="browser-notice-action"
      data-browser-open-application={
        progress.next && props.onOpenNeed ? undefined : progress.jobId
      }
      data-browser-open-need={props.onOpenNeed ? progress.next?.id : undefined}
      onClick={() => void openCheckedApplication()}
    >
      {progress.next && props.onOpenNeed
        ? progress.next.action
        : progress.review
          ? "Review application"
          : "View application"}
    </button>
  ) : null;
}

function BrowserHandbackActions({
  status,
  actions,
}: {
  status: {
    showCheckButton: boolean | undefined;
    addingJob: boolean;
    savedJob: ReturnType<typeof useBrowserJobCapture>["savedJob"];
    handoff: HandoffStatus["handoff"];
    progress: ApplicationProgress;
    notice: string | null;
    canCheckNeedsYou: boolean;
    paused: boolean;
    checkingNow: boolean;
  };
  actions: {
    command: BrowserCommand;
    doneCheckNow: () => Promise<void>;
    dismiss: () => void;
  };
}) {
  const {
    showCheckButton,
    addingJob,
    savedJob,
    handoff,
    progress,
    notice,
    canCheckNeedsYou,
    paused,
    checkingNow,
  } = status;
  const { command, doneCheckNow, dismiss } = actions;
  return (
    <>
      {showCheckButton && !addingJob && (!savedJob || handoff) ? (
        <button
          type="button"
          className="browser-notice-action is-primary-handback"
          data-browser-done-check-now
          disabled={checkingNow}
          onClick={() => void doneCheckNow()}
        >
          {checkingNow ? (
            <LoaderCircle
              size={14}
              className="browser-spin"
              aria-hidden="true"
            />
          ) : (
            <RotateCw size={14} aria-hidden="true" />
          )}
          {checkingNow ? "Checking…" : CONFIRM_STEP_DONE_ACTION}
        </button>
      ) : null}
      {notice && !addingJob && !progress?.pending ? (
        <button
          type="button"
          aria-label="Dismiss browser message"
          onClick={dismiss}
        >
          <X size={14} />
        </button>
      ) : !progress && !canCheckNeedsYou && paused ? (
        <button
          type="button"
          className="browser-notice-action"
          onClick={() => void command({ type: "resume" })}
        >
          Done, resume agent
        </button>
      ) : null}
    </>
  );
}

function describeBrowserNotice({
  state,
  needsYou,
  blank,
  signingIn,
  hasUnresolvedAttention,
  application,
  checkMessage,
  message,
  addingJob,
}: {
  state: DesktopBrowserState;
  needsYou: boolean;
  blank: boolean;
  signingIn: WorkItem | null;
  hasUnresolvedAttention: boolean | undefined;
  application: ApplicationProgress;
  checkMessage: string | null;
  message: string | null;
  addingJob: boolean;
}) {
  // Page load / crash errors always stay visible even when Needs you has 0 items.
  const hasPageError = !blank && state.attention?.kind === "error";
  // During a walk through sign-ins its own bar says what to do next.
  const canCheckNeedsYou =
    !blank &&
    !signingIn &&
    !hasPageError &&
    (needsYou || (!!state.attention && hasUnresolvedAttention !== false));
  const progress = !addingJob && !message ? application : null;
  const notice = message ?? progress?.text ?? checkMessage;
  const showCheckButton =
    canCheckNeedsYou && (!application || application.retry);
  return { hasPageError, canCheckNeedsYou, progress, notice, showCheckButton };
}
