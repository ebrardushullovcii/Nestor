import { SentReview } from "./sent-review";
import { Disclosure } from "@renderer/components/ui/disclosure";
import type {
  ApplicationDetails,
  ApplicationWorkState,
  NeedsYouTask,
} from "@nestor/contracts";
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
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";
import { useToast, type ToastInput } from "@renderer/components/ui/toast";
import { openUrlInJobFinderBrowser } from "@renderer/features/job-finder/components/open-outside-links";
import { isUnfilledDeclinedApplication } from "@renderer/features/job-finder/lib/application-work-state";

import {
  actionSite,
  doneSoFar,
  sentStatus,
  taskAction,
  type ActionNeeded,
} from "./action-needed";
import { ActionNeededLine } from "./action-needed-line";
import { applicationNeedRoute } from "../needs-you/triage-format";
import { describeError } from "./use-application";

const SEND_TOAST_ID = "application-send-result";
let activeSendToastScope: { applicationId: number; jobId: number } | null =
  null;
let viewedJobId: number | null = null;
let viewedApplicationId: number | null = null;

/** State-aware post-Send toast copy so every outcome reports what happened. */
export function postSendToast(
  state: ApplicationWorkState | null | undefined,
): Omit<ToastInput, "id"> {
  switch (state) {
    case "submitted":
      return { title: "Application sent.", tone: "success" };
    case "needs_you":
    case "blocked":
      return {
        title: "Action needed to finish sending.",
        tone: "warning",
      };
    case "failed":
      return {
        title: "Apply couldn’t finish. Check the application details.",
        tone: "warning",
      };
    case "uncertain":
      return {
        title: "Send unconfirmed. Check the employer’s site or your email.",
        tone: "warning",
      };
    case "stopped":
      return { title: "Apply stopped. Check the application details." };
    default:
      return {
        title: "The application has not been confirmed sent.",
        tone: "warning",
      };
  }
}

/** Apply's own record of one job's application, kept current as Apply works. */
export function useApplicationWork(jobId: number | null) {
  const { dismissToast } = useToast();
  const [details, setDetails] = useState<ApplicationDetails | null>(null);
  const latest = useRef(jobId);
  latest.current = jobId;

  const load = useCallback(async () => {
    const id = latest.current;
    if (id === null) return;
    const [row] = await window.nestor.jobFinder.applicationsForJobs({
      jobIds: [id],
    });
    const next = row
      ? await window.nestor.jobFinder.getApplicationDetails({ id: row.id })
      : null;
    if (latest.current === id) setDetails(next);
  }, []);

  useEffect(() => {
    if (jobId !== null) {
      viewedJobId = jobId;
      if (activeSendToastScope && activeSendToastScope.jobId !== jobId) {
        dismissToast(SEND_TOAST_ID);
        activeSendToastScope = null;
      }
    }
    setDetails(null);
    void load().catch(() => undefined);
  }, [dismissToast, jobId, load]);

  useEffect(
    () =>
      window.nestor.jobFinder.onApplicationsChange((change) => {
        const id = latest.current;
        if (id !== null && (change.ids === null || change.ids.includes(id)))
          void load().catch(() => undefined);
      }),
    [load],
  );

  return details?.application.jobId === jobId ? details : null;
}

/**
 * A blank application left in `ready` without any filled answers, uploaded
 * attachments, cover letter, or intermediate site saves (for example a
 * historical declined run) is not ready to send.
 */
export function isUnfilledDeclinedReady(details: ApplicationDetails): boolean {
  return isUnfilledDeclinedApplication(details);
}

/**
 * Apply's side of one application: Open (and Stop, unless the status line
 * above carries it) while it is in flight, and the read-only record of what
 * went on the form.
 */
export function ApplicationWork(props: {
  details: ApplicationDetails | null;
  /** Off where the detail's Apply status line shows {@link StopApply}. */
  showStop: boolean;
  /** The job's application page, for Apply by hand after a failure. */
  applyUrl?: string | null;
}) {
  const { dismissToast } = useToast();
  const { details } = props;
  const applicationId = details?.application.id ?? null;
  const jobId = details?.application.jobId ?? null;
  useEffect(() => {
    if (applicationId === null || jobId === null) return;
    viewedApplicationId = applicationId;
    viewedJobId = jobId;
    if (
      activeSendToastScope &&
      activeSendToastScope.applicationId !== applicationId
    ) {
      dismissToast(SEND_TOAST_ID);
      activeSendToastScope = null;
    }
  }, [applicationId, dismissToast, jobId]);
  if (!details) return null;
  const skipped = details.application.state === "skipped";
  const stopped = details.application.state === "stopped";
  const unfilledDeclined = isUnfilledDeclinedReady(details);
  const detail =
    details.alreadyApplied?.evidence ||
    details.detail ||
    (skipped || stopped || unfilledDeclined
      ? details.application.error
      : null) ||
    details.summary;
  const showDetailParagraph =
    Boolean(detail) &&
    (skipped ||
      unfilledDeclined ||
      (details.application.state === "ready" && !details.application.error) ||
      (stopped && !details.application.error));
  return (
    <>
      <ApplyActions
        applyUrl={props.applyUrl ?? null}
        details={details}
        showStop={props.showStop}
      />
      {showDetailParagraph ? (
        <p className="whitespace-pre-line break-words text-sm text-foreground">
          {detail}
        </p>
      ) : null}
      {details.application.state === "blocked" &&
        details.receipt?.outcome !== "not_submitted" &&
        details.reviewCard?.waitingOnYou
          .filter((item) => item !== details.application.error)
          .map((item) => (
            <p key={item} className="text-sm text-foreground">
              {item}
            </p>
          ))}
      <SentReview key={details.application.id} details={details} />
    </>
  );
}

function canStopApply(details: ApplicationDetails) {
  return (
    !isConfirmedSent(details) &&
    !isUnfilledDeclinedReady(details) &&
    ["queued", "running", "needs_you", "ready"].includes(
      details.application.state,
    )
  );
}

/** The application record, timestamp and receipt each retain a confirmed send. */
function isConfirmedSent({ application, receipt }: ApplicationDetails) {
  return (
    application.state === "submitted" ||
    application.submittedAt !== null ||
    receipt?.outcome === "submitted"
  );
}

/**
 * Stop, as a quiet button on Apply's status line: it stops Apply before it
 * sends, so it sits with the state it ends rather than with the forward
 * actions. The action row then stays on one line beside it, even at the
 * narrowest pane ("Answer in Needs you · Open application").
 */
export function StopApply(props: { details: ApplicationDetails | null }) {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const { details } = props;
  if (!details || !canStopApply(details)) return null;
  const stop = async () => {
    setBusy(true);
    try {
      const done = await window.nestor.jobFinder.stopApplication({
        id: details.application.id,
      });
      showToast(
        done
          ? { title: "Stop requested." }
          : { title: "It had already moved on.", tone: "warning" },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      className="-my-1"
      data-stop-apply
      onClick={() => void stop()}
      pending={busy}
      size="toolbar"
      variant="ghost"
    >
      <CircleStop aria-hidden />
      Stop
    </Button>
  );
}

/**
 * The first open item an application waiting on the person waits for, and
 * how many it waits on: the step its status names, so its filled action
 * leads there and its lead line names it.
 */
function useWaitingTask(application: ApplicationDetails["application"]) {
  const [waiting, setWaiting] = useState<{
    applicationId: number;
    route: string;
    task: NeedsYouTask;
    count: number;
  } | null>(null);
  const isWaiting =
    application.state === "needs_you" || application.state === "blocked";
  useEffect(() => {
    setWaiting(null);
    if (!isWaiting) return;
    let live = true;
    void Promise.resolve()
      .then(() =>
        window.nestor.needsYou.run("application_needs", { id: application.id }),
      )
      .then((tasks) => {
        const open = tasks.filter((task) => !task.parkedAt);
        const first = open[0] ?? tasks[0];
        const route = applicationNeedRoute(tasks, application.id);
        if (live && first && route)
          setWaiting({ applicationId: application.id, route, task: first, count: open.length || tasks.length });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [application.id, application.attempt, isWaiting]);
  return isWaiting && waiting?.applicationId === application.id ? waiting : null;
}

/**
 * The lead line of an application handed to the person: what to do on which
 * site, what the run recorded doing, and whether anything was sent. A send
 * the app could not confirm leads with checking the site.
 */
function applicationActionLine(
  details: ApplicationDetails,
  waiting: { task: NeedsYouTask; count: number } | null,
  unconfirmed: boolean,
  canCheck: boolean,
): ActionNeeded | null {
  const { application } = details;
  const done = doneSoFar(details);
  const sent = sentStatus(details);
  if (unconfirmed && !waiting)
    return {
      site: application.company,
      action: canCheck
        ? "Use “Check with AI” to look for confirmation without resending. You can also check the employer’s site or your email."
        : "Check the employer’s site and your email. Only mark an outcome you can verify.",
      done,
      sent,
    };
  if (!waiting) return null;
  const more = waiting.count - 1;
  return {
    site: actionSite(waiting.task, [application]),
    action: `${taskAction(waiting.task, {
      onApplication: true,
      accessDetail: details.accessDetail ?? null,
      unconfirmedSend: details.receipt?.outcome === "outcome_uncertain",
    })}${more > 0 ? ` ${more === 1 ? "1 more item waits" : `${more} more items wait`} in Needs you.` : ""}`,
    done,
    sent,
  };
}

/**
 * Open the page Apply prepared, stop Apply before it sends, start a run
 * that failed or was stopped before sending again, or settle a send the app
 * could not confirm with what the person saw on the site.
 */
function ApplyActions(props: {
  details: ApplicationDetails;
  showStop: boolean;
  applyUrl: string | null;
}) {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<
    "open" | "stop" | "retry" | "send" | "sent" | "not_sent" | "check_ai" | null
  >(null);
  const { application, receipt } = props.details;
  const confirmedSent = isConfirmedSent(props.details);
  // A later failure or handoff can still carry an unsettled earlier attempt.
  const unconfirmed =
    !confirmedSent &&
    ((application.state === "uncertain" && !receipt) ||
      (receipt?.outcome === "outcome_uncertain" &&
        [
          "uncertain",
          "failed",
          "stopped",
          "closed",
          "blocked",
          "needs_you",
          "skipped",
        ].includes(application.state)));
  const canCheck =
    unconfirmed &&
    typeof window.nestor.jobFinder?.checkUncertainSend === "function";
  const waitingOn = useWaitingTask(application);
  const waiting = waitingOn?.task ?? null;
  const line = confirmedSent
    ? null
    : applicationActionLine(props.details, waitingOn, unconfirmed, canCheck);
  const unfilledDeclined = isUnfilledDeclinedReady(props.details);
  const canOpen =
    !unfilledDeclined &&
    (unconfirmed || ["ready", "needs_you"].includes(application.state));
  const canStop = props.showStop && canStopApply(props.details);
  // Any attempt whose send the site did not take can start a new run; its
  // old send stays in the ledger. An unsettled send is settled first.
  const canRetry =
    ["ready", "needs_you", "failed", "stopped"].includes(application.state) &&
    !confirmedSent &&
    (receipt === null || receipt.outcome === "not_submitted");
  const canSettle =
    !confirmedSent &&
    (application.state !== "skipped" || !!props.details.alreadyApplied);
  const canSend =
    !confirmedSent && application.state === "ready" && !unfilledDeclined;
  // An unresolved attempt needs a check before suggesting a fresh application.
  const byHand =
    application.state === "failed" && canRetry ? props.applyUrl : null;
  // A line only leads a handoff (needs you, or an unconfirmed send), and
  // both always offer an action below it.
  if (!canOpen && !canStop && !canRetry && !canSettle && !byHand) return null;

  const settle = async (sent: boolean) => {
    setBusy(sent ? "sent" : "not_sent");
    try {
      const report =
        (unconfirmed && window.nestor.jobFinder.resolveUncertainSend) ||
        window.nestor.jobFinder.reportApplicationSend;
      const done = await report({
        id: application.id,
        sent,
      });
      showToast(
        done
          ? sent
            ? { title: "Moved to Applied", tone: "success" }
            : {
                title: "Marked as not sent",
                tone: "success",
              }
          : { title: "It had already moved on.", tone: "warning" },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  const retry = async () => {
    setBusy("retry");
    try {
      const queued = await window.nestor.jobFinder.retryApplication({
        id: application.id,
      });
      showToast(
        queued
          ? {
              title:
                application.state !== "failed"
                  ? "Applying again"
                  : "Trying again",
              description:
                "Apply will use your saved answers on a new attempt.",
            }
          : {
              title: "It couldn't start again",
              description:
                "Check the latest application status and resume in Shortlisted.",
              tone: "warning",
            },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  const act = async (kind: "open" | "stop") => {
    setBusy(kind);
    try {
      const target = { id: application.id };
      const opened =
        kind === "open"
          ? await window.nestor.jobFinder.openApplication(target)
          : null;
      const done = opened
        ? opened.opened
        : await window.nestor.jobFinder.stopApplication(target);
      showToast(
        done
          ? {
              title:
                kind === "open"
                  ? !opened?.retained
                    ? "The earlier page is gone. Opened the application URL."
                    : "Opened the application page"
                  : "Stop requested.",
            }
          : {
              title:
                kind === "open"
                  ? "The application page isn't open any more."
                  : "It had already moved on.",
              ...(kind === "open" && unconfirmed
                ? {
                    description:
                      "Check your email or the employer’s site before marking the outcome.",
                  }
                : {}),
              tone: "warning",
            },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  const checkWithAi = async () => {
    const check = window.nestor.jobFinder?.checkUncertainSend;
    if (typeof check !== "function") return;
    setBusy("check_ai");
    try {
      const result = await check({ id: application.id });
      if (!result.checked) {
        showToast({ title: "It had already moved on.", tone: "warning" });
      } else if (result.outcome === "submitted") {
        showToast({
          title: "Confirmed sent — moved to Applied.",
          ...(result.summary ? { description: result.summary } : {}),
          tone: "success",
        });
      } else if (result.outcome === "not_submitted") {
        showToast({
          title: "Confirmed not sent.",
          ...(result.summary ? { description: result.summary } : {}),
          tone: "success",
        });
      } else {
        showToast({
          title: "Still uncertain after checking.",
          description:
            result.summary ??
            "Check your email or the employer site, then mark the outcome.",
          tone: "warning",
        });
      }
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    const targetId = application.id;
    const targetJobId = application.jobId;
    setBusy("send");
    try {
      await window.nestor.jobFinder.sendApplication({ id: targetId });
      const next = await window.nestor.jobFinder.getApplicationDetails({
        id: targetId,
      });
      // Scope the post-Send notice to this application: if the person already
      // moved to another job, never overlay this notice onto that job's view.
      const stillSameSelection =
        (viewedApplicationId === null || viewedApplicationId === targetId) &&
        (viewedJobId === null || viewedJobId === targetJobId);
      if (stillSameSelection) {
        activeSendToastScope = {
          applicationId: targetId,
          jobId: targetJobId,
        };
        showToast({
          id: SEND_TOAST_ID,
          ...postSendToast(
            next?.receipt?.outcome === "outcome_uncertain"
              ? "uncertain"
              : next?.application.state,
          ),
        });
      }
    } catch (error) {
      const stillSameSelection =
        (viewedApplicationId === null || viewedApplicationId === targetId) &&
        (viewedJobId === null || viewedJobId === targetJobId);
      if (stillSameSelection) {
        activeSendToastScope = {
          applicationId: targetId,
          jobId: targetJobId,
        };
        showToast({
          id: SEND_TOAST_ID,
          title: describeError(error),
          tone: "warning",
        });
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {unconfirmed &&
      (application.state === "closed" || application.state === "stopped") ? (
        <p className="text-sm text-foreground-soft">
          {application.state === "closed"
            ? "Posting closed."
            : "Apply stopped."}{" "}
          Checking an earlier send won’t restart Apply.
        </p>
      ) : null}
      {line ? <ActionNeededLine line={line} /> : null}
      <div className="flex flex-wrap gap-2">
        {canSend ? (
          <Button
            disabled={busy !== null}
            onClick={() => void send()}
            pending={busy === "send"}
            size="toolbar"
          >
            <Send aria-hidden />
            Send
          </Button>
        ) : null}
        {canRetry &&
        (["failed", "stopped"].includes(application.state) ||
          unfilledDeclined) ? (
          <Button
            onClick={() => void retry()}
            pending={busy === "retry"}
            size="toolbar"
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
            variant="outline"
          >
            <ExternalLink aria-hidden />
            Apply by hand
          </Button>
        ) : null}
        {unconfirmed ? (
          <>
            {canCheck ? (
              <Button
                disabled={busy !== null}
                onClick={() => void checkWithAi()}
                pending={busy === "check_ai"}
                size="toolbar"
                variant={waiting ? "outline" : "primary"}
              >
                <Sparkles aria-hidden />
                Check with AI
              </Button>
            ) : null}
            <Button
              disabled={busy !== null}
              onClick={() => void act("open")}
              pending={busy === "open"}
              size="toolbar"
              variant={canCheck || waiting ? "outline" : "primary"}
            >
              <ExternalLink aria-hidden />
              Check site
            </Button>
            <Button
              disabled={busy !== null}
              onClick={() => void settle(true)}
              pending={busy === "sent"}
              size="toolbar"
              variant="outline"
            >
              <Check aria-hidden />
              It went through
            </Button>
            <Button
              disabled={busy !== null}
              onClick={() => void settle(false)}
              pending={busy === "not_sent"}
              size="toolbar"
              variant="outline"
            >
              <X aria-hidden />
              It didn’t go through
            </Button>
          </>
        ) : null}
        {waiting && waitingOn ? (
          <Button
            onClick={() => void navigate(waitingOn.route)}
            size="toolbar"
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
            variant={waiting || canSend ? "outline" : "primary"}
          >
            <ExternalLink aria-hidden />
            Open application
          </Button>
        ) : null}
        {canStop ? (
          <Button
            onClick={() => void act("stop")}
            pending={busy === "stop"}
            size="toolbar"
            variant="outline"
          >
            <CircleStop aria-hidden />
            Stop
          </Button>
        ) : null}
      </div>
      {canSettle && !unconfirmed ? (
        <Disclosure
          className="text-sm"
          contentClassName="flex flex-wrap gap-2 pl-7.5"
          summary="More actions…"
        >
          <Button
            disabled={busy !== null}
            onClick={() => void settle(true)}
            pending={busy === "sent"}
            size="toolbar"
            variant="outline"
          >
            <Check aria-hidden />
            It went through
          </Button>
          <Button
            disabled={busy !== null}
            onClick={() => void settle(false)}
            pending={busy === "not_sent"}
            size="toolbar"
            variant="outline"
          >
            <X aria-hidden />
            It didn’t go through
          </Button>
          {canRetry &&
          !unfilledDeclined &&
          ["ready", "needs_you"].includes(application.state) ? (
            <Button
              disabled={busy !== null}
              onClick={() => void retry()}
              pending={busy === "retry"}
              size="toolbar"
              variant="ghost"
            >
              <RotateCcw aria-hidden />
              Apply again
            </Button>
          ) : null}
        </Disclosure>
      ) : null}
    </>
  );
}
