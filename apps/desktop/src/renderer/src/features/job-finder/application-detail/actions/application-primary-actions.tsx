import type { aiAccessStep } from "../../shared/notices/ai-access-wait";
import { type ApplicationDetails, type NeedsYouTask } from "@nestor/contracts";
import {
  ArrowRight,
  Check,
  CircleStop,
  ExternalLink,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import type { useNavigate } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";
import {
  JOB_FINDER_SETTINGS_AI_HREF,
  savedJobHref,
} from "../../shared/navigation/job-finder-route-hrefs";
import type { ApplyActionBusy } from "./application-action-types";
import type { useWaitingTask } from "./application-action-status";

export function ApplicationStartButtons({
  paused,
  navigate,
  canSend,
  busy,
  send,
  needsAggressiveResumeReview,
  application,
  retryLeads,
  retry,
  byHand,
  hasWaitingTask,
}: {
  paused: ReturnType<typeof aiAccessStep>;
  navigate: ReturnType<typeof useNavigate>;
  canSend: boolean;
  busy: ApplyActionBusy;
  send: () => Promise<void>;
  needsAggressiveResumeReview: boolean;
  application: ApplicationDetails["application"];
  retryLeads: boolean;
  retry: () => Promise<void>;
  byHand: string | null;
  hasWaitingTask: boolean;
}) {
  return (
    <>
      {paused && paused.account ? (
        <Button
          onClick={() => void navigate("/job-finder/actions")}
          size="toolbar"
        >
          Check AI account
        </Button>
      ) : null}
      {paused ? (
        <Button
          onClick={() => void navigate(JOB_FINDER_SETTINGS_AI_HREF)}
          size="toolbar"
          variant={paused.account ? "soft" : "primary"}
        >
          Open AI settings
        </Button>
      ) : null}
      {canSend ? (
        <Button
          disabled={busy !== null}
          onClick={() => void send()}
          pending={busy === "send"}
          variant={paused ? "soft" : "primary"}
          size="toolbar"
        >
          <Send aria-hidden />
          Send
        </Button>
      ) : null}
      {needsAggressiveResumeReview ? (
        <Button
          onClick={() =>
            void navigate(savedJobHref(application.jobId, "shortlisted"))
          }
          size="toolbar"
          variant={paused || canSend ? "soft" : "primary"}
        >
          <ArrowRight aria-hidden />
          Review in Shortlisted
        </Button>
      ) : null}
      {retryLeads ? (
        <Button
          onClick={() => void retry()}
          pending={busy === "retry"}
          size="toolbar"
          variant={
            needsAggressiveResumeReview || hasWaitingTask || canSend
              ? "soft"
              : "primary"
          }
        >
          <RotateCcw aria-hidden />
          Apply again
        </Button>
      ) : null}
      {byHand ? (
        <Button
          disabled={busy !== null}
          onClick={() => openUrlInJobFinderBrowser(byHand)}
          size="toolbar"
          title="Open the application page and apply yourself"
          variant="soft"
        >
          <ExternalLink aria-hidden />
          Apply by hand
        </Button>
      ) : null}
    </>
  );
}

export function UnconfirmedSendButtons({
  unconfirmed,
  application,
  canCheck,
  busy,
  checkWithAi,
  act,
  settle,
}: {
  unconfirmed: boolean;
  application: ApplicationDetails["application"];
  canCheck: boolean;
  busy: ApplyActionBusy;
  checkWithAi: () => Promise<void>;
  act: (kind: "open" | "stop") => Promise<void>;
  settle: (sent: boolean) => Promise<void>;
}) {
  return (
    <>
      {unconfirmed
        ? (() => {
            const aiAlreadyChecked = Boolean(
              application.receiptCheck && !application.receiptCheckInterruption,
            );
            const checkAiButton = canCheck ? (
              <Button
                data-ai-check-demoted={aiAlreadyChecked ? "true" : undefined}
                disabled={busy !== null}
                onClick={() => void checkWithAi()}
                pending={busy === "check_ai"}
                size="toolbar"
                variant={aiAlreadyChecked ? "ghost" : "primary"}
              >
                <Sparkles aria-hidden />
                Check with AI
              </Button>
            ) : null;
            const checkSiteButton = (
              <Button
                disabled={busy !== null}
                onClick={() => void act("open")}
                pending={busy === "open"}
                size="toolbar"
                variant={!canCheck || aiAlreadyChecked ? "primary" : "soft"}
              >
                <ExternalLink aria-hidden />
                Check site
              </Button>
            );
            return (
              <>
                {aiAlreadyChecked ? null : checkAiButton}
                {checkSiteButton}
                {aiAlreadyChecked ? checkAiButton : null}
                <Button
                  disabled={busy !== null}
                  onClick={() => void settle(true)}
                  pending={busy === "sent"}
                  size="toolbar"
                  title="Record that you verified the application went through."
                  variant="soft"
                >
                  <Check aria-hidden />
                  It went through
                </Button>
                <Button
                  disabled={busy !== null}
                  onClick={() => void settle(false)}
                  pending={busy === "not_sent"}
                  size="toolbar"
                  title="Record that you verified the application did not go through."
                  variant="soft"
                >
                  <X aria-hidden />
                  It didn’t go through
                </Button>
              </>
            );
          })()
        : null}
    </>
  );
}

export function ApplicationHandoffButtons({
  waiting,
  waitingOn,
  navigate,
  canOpen,
  unconfirmed,
  act,
  busy,
  canSend,
  retryLeads,
  canReportOwnSend,
  settle,
  canWatchBrowser,
  hasEarlierPrimary,
  canStop,
  application,
}: {
  waiting: NeedsYouTask | null;
  waitingOn: ReturnType<typeof useWaitingTask>;
  navigate: ReturnType<typeof useNavigate>;
  canOpen: boolean;
  unconfirmed: boolean;
  act: (kind: "open" | "stop") => Promise<void>;
  busy: ApplyActionBusy;
  canSend: boolean;
  retryLeads: boolean;
  canReportOwnSend: boolean;
  settle: (sent: boolean, ownSend?: boolean) => Promise<void>;
  canWatchBrowser: boolean;
  hasEarlierPrimary: boolean;
  canStop: boolean;
  application: ApplicationDetails["application"];
}) {
  return (
    <>
      {waiting && waitingOn ? (
        <Button
          onClick={() => void navigate(waitingOn.route)}
          size="toolbar"
          variant={hasEarlierPrimary || canSend ? "soft" : "primary"}
        >
          <ArrowRight aria-hidden />
          {waiting.kind === "question"
            ? "Answer in Needs you"
            : "Finish in Needs you"}
        </Button>
      ) : null}
      {canOpen && !unconfirmed ? (
        <Button
          onClick={() => void act("open")}
          pending={busy === "open"}
          size="toolbar"
          variant={
            waiting || canSend || retryLeads || hasEarlierPrimary
              ? "soft"
              : "primary"
          }
        >
          <ExternalLink aria-hidden />
          Open application
        </Button>
      ) : null}
      {canReportOwnSend ? (
        <Button
          disabled={busy !== null}
          onClick={() => void settle(true, true)}
          pending={busy === "own_send"}
          size="toolbar"
          title="Record that you sent this application yourself on the employer’s site. Nestor won’t send anything."
          variant="soft"
        >
          <Check aria-hidden />I sent it myself
        </Button>
      ) : null}
      {canWatchBrowser ? (
        <Button
          data-open-browser
          onClick={() => void window.nestor.browser.command({ type: "open" })}
          size="toolbar"
          type="button"
          variant="soft"
        >
          <ExternalLink aria-hidden />
          Open browser
        </Button>
      ) : null}
      {canStop ? (
        <Button
          data-stop-apply
          onClick={() => void act("stop")}
          pending={busy === "stop"}
          size="toolbar"
          variant="soft"
        >
          <CircleStop aria-hidden />
          {application.receiptCheckPending ? "Stop check" : "Stop"}
        </Button>
      ) : null}
    </>
  );
}
