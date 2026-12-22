import { openedApplicationMessage } from "./open-application";
import { SentReview } from "./sent-review";
import { unclearReceiptCheck } from "./receipt-basis";
import { aiAccessWait } from "./ai-access-wait";
import { Disclosure } from "@renderer/components/ui/disclosure";
import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  type ApplicationDetails,
  type ApplicationWorkState,
  type NeedsYouTask,
  type TrackerStatus,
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
  JOB_FINDER_SETTINGS_AI_HREF,
  savedJobHref,
} from "@renderer/features/job-finder/lib/job-finder-route-hrefs";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";

import {
  actionSite,
  doneSoFar,
  sentStatus,
  taskAction,
  type ActionNeeded,
} from "./action-needed";
import { ActionNeededLine } from "./action-needed-line";
import { applicationNeedRoute } from "../needs-you/triage-format";
import {
  OwnSendUndo,
  ownSendUndoable,
  undoOwnSend,
  useOwnSendUndo,
} from "./own-send-report";
import { describeError } from "./use-application";

const SEND_TOAST_ID = "application-send-result";
let activeSendToastScope: { applicationId: number; jobId: number } | null =
  null;
let viewedJobId: number | null = null;
let viewedApplicationId: number | null = null;

/** State-aware post-Send toast copy so every outcome reports what happened. */
export function postSendToast(
  state: ApplicationWorkState | null | undefined,
  receiptCheckPending = false,
): Omit<ToastInput, "id"> {
  if (receiptCheckPending) {
    return { title: "Nestor will check for a receipt without sending again." };
  }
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
  const dirtyWhileHidden = useRef(false);
  const onShownChange = useRef<(() => void) | null>(null);

  const load = useCallback(async () => {
    const id = latest.current;
    dirtyWhileHidden.current = false;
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
    setDetails(null);
    void load().catch(() => undefined);
  }, [jobId, load]);

  useEffect(
    () =>
      window.nestor.jobFinder.onApplicationsChange((change) => {
        const id = latest.current;
        if (id !== null && (change.ids === null || change.ids.includes(id))) {
          if (onShownChange.current) onShownChange.current();
          else dirtyWhileHidden.current = true;
        }
      }),
    [],
  );

  useEffectWhileKeptRouteShown(() => {
    if (jobId !== null) {
      viewedJobId = jobId;
      if (activeSendToastScope && activeSendToastScope.jobId !== jobId) {
        dismissToast(SEND_TOAST_ID);
        activeSendToastScope = null;
      }
    }
    onShownChange.current = () => void load().catch(() => undefined);
    if (dirtyWhileHidden.current) void load().catch(() => undefined);
    return () => {
      onShownChange.current = null;
    };
  }, [dismissToast, jobId, load]);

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
  /** The job's application page, for Apply by hand after a failure or Stop. */
  applyUrl?: string | null;
  /** Off when the detail header already displays the formatted blocked handoff. */
  hideActionNeededLine?: boolean;
  /** Current tracker status: an employer reply/rejection already confirms delivery. */
  trackerStatus?: TrackerStatus | undefined;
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
    (skipped ? details.application.error : null) ||
    details.detail ||
    (stopped || unfilledDeclined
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
        hideActionNeededLine={props.hideActionNeededLine ?? false}
        showStop={props.showStop}
        trackerStatus={props.trackerStatus}
      />
      {showDetailParagraph ? (
        <p className="whitespace-pre-line wrap-anywhere text-sm text-foreground">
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
    (details.application.receiptCheckPending ||
      ["queued", "running", "needs_you", "ready"].includes(
      details.application.state,
    ) ||
      (details.application.state === "failed" &&
        (!details.receipt || details.receipt.outcome === "not_submitted") &&
        Boolean(aiAccessWait(details.application.error))))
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
          ? { title: details.application.receiptCheckPending ? "Receipt check stopped." : "Application stopped." }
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
      {details.application.receiptCheckPending ? "Stop check" : "Stop"}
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
  if (unconfirmed && !waiting) {
    const hasFormProgress = Boolean(
      details.reviewCard || details.earlierSendForm,
    );
    const action =
      application.state === "stopped"
        ? canCheck
          ? "Apply stopped, with an earlier unconfirmed send. Use “Check with AI” to check without resending, or check the site and email, then mark what you find. Checking won’t restart Apply."
          : "Apply stopped, with an earlier unconfirmed send. Check the employer’s site and your email, then mark what you find. Checking won’t restart Apply."
        : application.state === "closed"
          ? canCheck
            ? "Posting closed, with an earlier unconfirmed send. Use “Check with AI” to check without resending, or check the site and email, then mark what you find. Checking won’t restart Apply."
            : "Posting closed, with an earlier unconfirmed send. Check the employer’s site and your email, then mark what you find. Checking won’t restart Apply."
          : canCheck
            ? "Use “Check with AI” to check without resending, or check the employer’s site and email, then mark what you find."
            : "Check the employer’s site and your email. Only mark an outcome you can verify.";
    return {
      site: application.company,
      action,
      done: hasFormProgress ? done : null,
      sent,
    };
  }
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
  hideActionNeededLine: boolean;
  trackerStatus?: TrackerStatus | undefined;
}) {
  const { showToast, dismissToast } = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<
    | "open"
    | "stop"
    | "retry"
    | "refill"
    | "send"
    | "sent"
    | "own_send"
    | "undo_own_send"
    | "not_sent"
    | "check_ai"
    | "reopen"
    | null
  >(null);
  const { application, receipt } = props.details;
  const [retryFor, setRetryFor] = useState<{ id: number; attempt: number } | null>(null);
  const { id, attempt, state } = application;
  useEffect(() => {
    if (retryFor?.id !== id || retryFor.attempt !== attempt || state !== "queued") return;
    const toastId = `application-retry-${id}`;
    showToast({
      id: toastId,
      title: "New attempt queued",
      description: "Follow its progress in Applications.",
    });
    return () => dismissToast(toastId);
  }, [attempt, dismissToast, id, retryFor, showToast, state]);
  const checkDescription = unclearReceiptCheck(
    receipt?.evidence.find((entry) => entry.receiptCheck)?.receiptCheck,
    application.receiptCheckInterruption,
  );
  const confirmedSent = isConfirmedSent(props.details);
  // A later failure or handoff can still carry an unsettled earlier attempt.
  const unconfirmed =
    !confirmedSent &&
    !application.receiptCheckPending &&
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
  const canWatchBrowser =
    !confirmedSent &&
    !unconfirmed &&
    !canOpen &&
    ["queued", "running", "submitting"].includes(application.state) &&
    typeof window.nestor.browser?.command === "function";
  const canRefill =
    ((state === "needs_you" && waiting?.kind === "question" && waiting.input !== "file") ||
      (state === "failed" && props.details.failedQuestionReview)) && !receipt &&
    !application.receiptCheckPending && !!props.details.reviewCard &&
    (props.details.reviewCard.answers.length > 0 ||
      props.details.reviewCard.attachments.length > 0);
  const canStop = props.showStop && canStopApply(props.details);
  const paused =
    application.state === "failed" &&
    !confirmedSent &&
    !unconfirmed &&
    aiAccessWait(application.error);
  const needsAggressiveResumeReview =
    !confirmedSent &&
    !unconfirmed &&
    (application.resumeApprovalRequired ||
      (application.state === "stopped" &&
        application.error?.trim() === AGGRESSIVE_APPROVAL_REQUIRED_ERROR));
  // Any attempt whose send the site did not take can start a new run; its
  // old send stays in the ledger. An unsettled send is settled first.
  const canRetry =
    !paused &&
    ["ready", "needs_you", "failed", "stopped"].includes(application.state) &&
    !confirmedSent &&
    (receipt === null || receipt.outcome === "not_submitted");
  const canSettle =
    !confirmedSent &&
    !application.receiptCheckPending &&
    (application.state !== "skipped" || !!props.details.alreadyApplied);
  const canSend =
    !confirmedSent && application.state === "ready" && !unfilledDeclined;
  // An unresolved attempt needs a check before suggesting a fresh application.
  // A stop is the person's way out of an automatic wait ("Stop Apply first if
  // you want to apply by hand"), so a stopped attempt offers it too.
  const byHand =
    (application.state === "failed" || application.state === "stopped") &&
    canRetry
      ? props.applyUrl
      : null;
  // After Apply stopped, failed, skipped the job or handed it over without
  // a send, the person may finish on the employer's site themselves. Their
  // report is recorded as theirs (an operator confirmation), never as
  // Apply's send, and nothing is sent. An unconfirmed earlier send keeps its
  // own checking controls instead, and work waiting on AI access keeps its.
  const canReportOwnSend =
    ["failed", "stopped", "blocked", "skipped"].includes(application.state) &&
    !paused &&
    !confirmedSent &&
    !application.receiptCheckPending &&
    (receipt === null || receipt.outcome === "not_submitted");
  const canUndoOwnSend = useOwnSendUndo(
    props.details,
    confirmedSent,
    props.trackerStatus,
  );
  // A line only leads a handoff (needs you, or an unconfirmed send), and
  // both always offer an action below it.
  // A send recorded as confirmed can be reopened for checking when the
  // person doubts it (for example it only said delivery was scheduled). The
  // ledger keeps the confirmation; nothing is sent again. Once an employer
  // has already replied, interviewed, offered, or rejected, receipt is proven.
  const employerConfirmedReceipt =
    props.trackerStatus !== undefined &&
    ["replied", "assessment", "interview", "offer", "rejected"].includes(
      props.trackerStatus,
    );
  const canReopen =
    confirmedSent &&
    !employerConfirmedReceipt &&
    receipt?.outcome === "submitted" &&
    typeof window.nestor.jobFinder?.reopenConfirmedSend === "function";
  if (
    !canOpen &&
    !canWatchBrowser &&
    !canStop &&
    !canRetry &&
    !canSettle &&
    !byHand &&
    !canReportOwnSend &&
    !canUndoOwnSend &&
    !canReopen
  )
    return null;

  const reopen = async () => {
    const reopenSend = window.nestor.jobFinder?.reopenConfirmedSend;
    if (typeof reopenSend !== "function") return;
    setBusy("reopen");
    try {
      const result = await reopenSend({ id: application.id });
      showToast(
        result.reopened
          ? {
              title: "Reopened for checking",
              description:
                "No new application was sent. Check with AI or on the employer’s site, then mark what you find.",
            }
          : result.reason === "no_ledger_record"
            ? {
                title: "Couldn’t reopen this record",
                description:
                  "No saved submission record was found for this application.",
                tone: "warning",
              }
            : { title: "It had already moved on.", tone: "warning" },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  const settle = async (sent: boolean, ownSend = false) => {
    setBusy(ownSend ? "own_send" : sent ? "sent" : "not_sent");
    try {
      const report =
        (unconfirmed && window.nestor.jobFinder.resolveUncertainSend) ||
        window.nestor.jobFinder.reportApplicationSend;
      const done = await report({
        id: application.id,
        sent,
      });
      const undoable =
        done && ownSend && (await ownSendUndoable(application.id));
      showToast(
        done
          ? ownSend
            ? {
                title: "Recorded that you sent it yourself",
                description: "Moved to Applied. Nestor didn’t send anything.",
                tone: "success",
                ...(undoable
                  ? {
                      action: {
                        label: "Undo",
                        onClick: () =>
                          void undoOwnSend(application.id, showToast),
                      },
                    }
                  : {}),
              }
            : sent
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

  const takeBackOwnSend = async () => {
    setBusy("undo_own_send");
    try {
      await undoOwnSend(application.id, showToast);
    } finally {
      setBusy(null);
    }
  };

  const refill = async () => {
    setBusy("refill");
    try {
      const queued = await window.nestor.jobFinder.refillApplication({ id, attempt });
      showToast(queued ? {
        title: "Refilling for review",
        description: "Nestor will use the previous answers and files and leave Send to you.",
      } : {
        title: "This attempt can’t be refilled",
        description: "Check the latest status and open the application.",
        tone: "warning",
      });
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
      if (queued) setRetryFor({ id, attempt });
      else
        showToast({
          title: "It couldn't start again",
          description: "Check the latest application status and resume in Shortlisted.",
          tone: "warning",
        });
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
                opened
                  ? openedApplicationMessage(opened)
                  : application.receiptCheckPending
                    ? "Receipt check stopped."
                    : "Application stopped.",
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
        showToast({
          title: result.summary ? "Couldn’t finish the receipt check." : "It had already moved on.",
          ...(result.summary ? { description: result.summary } : {}),
          tone: "warning",
        });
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
            next?.application.receiptCheckPending,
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
      waiting &&
      (application.state === "closed" || application.state === "stopped") ? (
        <p className="text-sm text-foreground-soft">
          {application.state === "closed"
            ? "Posting closed."
            : "Apply stopped."}{" "}
          Checking an earlier send won’t restart Apply.
        </p>
      ) : null}
      {unconfirmed && !waiting && checkDescription ? (
        <p className="max-w-prose text-sm text-foreground">
          {checkDescription}{" "}
          {application.receiptCheckInterruption
            ? "Use Check with AI to try again without resending."
            : "Check the employer’s site or your email, then mark what you find. Checking again won’t resend the application."}
        </p>
      ) : line && !props.hideActionNeededLine ? <ActionNeededLine line={line} /> : null}
      {application.resumeApprovalRequired && needsAggressiveResumeReview ? (
        <p className="text-sm text-foreground-soft">
          {application.state === "needs_you"
            ? "You can answer now. Apply also needs your approval of this Aggressive resume."
            : "Your answers are saved. Review the proposed changes to your Aggressive resume."}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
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
            variant={paused.account ? "outline" : "primary"}
          >
            Open AI settings
          </Button>
        ) : null}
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
        {needsAggressiveResumeReview ? (
          <Button
            onClick={() =>
              void navigate(savedJobHref(application.jobId, "shortlisted"))
            }
            size="toolbar"
          >
            <ArrowRight aria-hidden />
            Review in Shortlisted
          </Button>
        ) : null}
        {canRetry &&
        (["failed", "stopped"].includes(application.state) ||
          unfilledDeclined) ? (
          <Button
            onClick={() => void retry()}
            pending={busy === "retry"}
            size="toolbar"
            variant={needsAggressiveResumeReview ? "outline" : "primary"}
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
        {unconfirmed ? (() => {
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
              variant={
                aiAlreadyChecked ? "ghost" : waiting ? "outline" : "primary"
              }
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
              variant={
                waiting
                  ? "outline"
                  : !canCheck || aiAlreadyChecked
                    ? "primary"
                    : "outline"
              }
            >
              <ExternalLink aria-hidden />
              Check site
            </Button>
          );
          return (
            <>
              {aiAlreadyChecked ? null : checkAiButton}
              {checkSiteButton}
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
              {aiAlreadyChecked ? checkAiButton : null}
            </>
          );
        })() : null}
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
        {canReportOwnSend ? (
          <Button
            disabled={busy !== null}
            onClick={() => void settle(true, true)}
            pending={busy === "own_send"}
            size="toolbar"
            title="Record that you sent this application yourself on the employer’s site. Nestor won’t send anything."
            variant="outline"
          >
            <Check aria-hidden />
            I sent it myself
          </Button>
        ) : null}
        {canWatchBrowser ? (
          <Button
            data-open-browser
            onClick={() => void window.nestor.browser.command({ type: "open" })}
            size="toolbar"
            type="button"
            variant="outline"
          >
            <ExternalLink aria-hidden />
            Open browser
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
            {application.receiptCheckPending ? "Stop check" : "Stop"}
          </Button>
        ) : null}
      </div>
      {canRefill ? (
        <Disclosure
          className="text-sm"
          contentClassName="grid gap-2 pl-7.5"
          summary={state === "failed" ? "Restore the previous draft" : "Did the form open blank?"}
        >
          <p className="text-xs text-foreground-soft">
            Ask Nestor to use AI to fill this form again with the answers and
            files from your last attempt. You can review it before sending.
          </p>
          <div>
            <Button
              disabled={busy !== null}
              onClick={() => void refill()}
              pending={busy === "refill"}
              size="toolbar"
              variant="outline"
            >
              <Sparkles aria-hidden />
              Refill for review
            </Button>
          </div>
        </Disclosure>
      ) : null}
      {canReopen ? (
        <Disclosure
          className="text-sm"
          contentClassName="grid gap-2 pl-7.5"
          summary="Not sure it went through?"
        >
          <p className="text-xs text-foreground-soft">
            Reopens this for checking without sending again. The earlier
            record stays in Send history.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy !== null}
              onClick={() => void reopen()}
              pending={busy === "reopen"}
              size="toolbar"
              variant="outline"
            >
              <RotateCcw aria-hidden />
              Reopen for checking
            </Button>
          </div>
        </Disclosure>
      ) : null}
      {canUndoOwnSend ? (
        <OwnSendUndo
          disabled={busy !== null}
          onUndo={() => void takeBackOwnSend()}
          pending={busy === "undo_own_send"}
        />
      ) : null}
      {canSettle && !unconfirmed ? (
        <Disclosure
          className="text-sm"
          contentClassName="flex flex-wrap gap-2 pl-7.5"
          summary="More actions…"
        >
          {/* "I sent it myself" above already records the person's send. */}
          {canReportOwnSend ? null : (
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
          )}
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
