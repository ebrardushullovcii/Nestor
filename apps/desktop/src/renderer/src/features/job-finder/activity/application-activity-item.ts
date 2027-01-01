import type { ActivityApplication, ActivityFeed } from "@nestor/contracts";
import { describeApplicationStatus } from "@nestor/contracts";
import { dayNameInSentence } from "@renderer/lib/day-names";
import { formatTime } from "@renderer/lib/format-date";
import { MODEL_WAIT_WORDS } from "../application-detail/tracking/tracker-format";

import { JOB_FINDER_ROUTE_PATHS } from "../shared/navigation/job-finder-route-hrefs";

import type { BadgeTone } from "../shared/job-finder-types";
import type { ActivityItem, ActivityStatus } from "./activity-item-type";
import { plainDetail, tone } from "./activity-copy";
type ApplicationWords = Pick<ActivityItem, "status" | "badge" | "detail"> & {
  tone?: BadgeTone;
};

/** Apply's turn has not come yet: the words while nothing else holds it. */
const WAITING_FOR_A_TURN: ApplicationWords = {
  status: "waiting",
  badge: describeApplicationStatus({ reason: "queued" }).label,
  detail: "Waiting for a turn to apply automatically",
};

function queuedWork(
  feed: ActivityFeed,
  offline: boolean,
  receipt: boolean,
  receiptCheckAt?: string,
): ApplicationWords {
  const now = new Date();
  const scheduled =
    receipt &&
    receiptCheckAt &&
    Number.isFinite(Date.parse(receiptCheckAt)) &&
    Date.parse(receiptCheckAt) > now.getTime()
      ? `${dayNameInSentence(new Date(receiptCheckAt), now)}, ${formatTime(receiptCheckAt)}`
      : null;
  if (offline)
    return {
      status: "waiting",
      badge: "Offline",
      detail: receipt
        ? scheduled
          ? `Will check for a receipt when you reconnect after ${scheduled}`
          : "Will check for a receipt when you reconnect"
        : "Waiting for a connection",
    };
  if (feed.applyPaused)
    return {
      status: "waiting",
      badge: "Apply paused",
      detail: receipt
        ? "Will check delivery when Apply resumes, without sending again"
        : "Will start when Apply resumes",
    };
  if (feed.aiAccessPaused)
    return {
      status: "waiting",
      badge: "AI access paused",
      tone: "warning",
      detail: receipt
        ? "Will check delivery when AI access returns, without sending again"
        : "Will start automatically when AI access returns",
    };
  return receipt
    ? scheduled
      ? {
          status: "waiting",
          badge: "Receipt check scheduled",
          detail: `Will check delivery after ${scheduled} without sending again`,
        }
      : {
          status: "waiting",
          badge: "Receipt check queued",
          detail: "Will check delivery automatically without sending again",
        }
    : WAITING_FOR_A_TURN;
}

/**
 * Where an application's row goes and what it says, from its status. The
 * badge is the one every screen shows; the panel only adds what is true of
 * waiting work right now (offline, Apply paused, a check under way).
 */
function applicationWords(
  feed: ActivityFeed,
  application: ActivityApplication,
  offline: boolean,
): ApplicationWords {
  const { lane, reason } = application;
  const named = describeApplicationStatus(application);
  const say = (
    status: ActivityStatus,
    detail = named.hint,
  ): ApplicationWords => ({
    status,
    badge: named.label,
    tone: named.tone,
    detail,
  });
  if (lane === "working") {
    if (reason === "checking_send")
      return application.receiptCheckRunning && !offline
        ? say("running", "Checking delivery without sending again")
        : queuedWork(feed, offline, true, application.receiptCheckAt);
    if (reason === "filling")
      return say(
        "running",
        application.modelWait
          ? MODEL_WAIT_WORDS[application.modelWait].detail
          : "Filling in the form",
      );
    if (reason === "sending") return say("running", "Sending it");
    if (reason === "queued") return queuedWork(feed, offline, false);
    // Waiting on AI access or a restart, or entering an emailed code.
    return say("waiting");
  }
  if (lane === "sent") return say("done", named.label);
  if (lane === "ready")
    return say("done", "Filled in, waiting for you to send");
  if (lane === "unconfirmed")
    return say("failed", "Check the site, then say what you found");
  if (reason === "failed" || reason === "checked_not_sent")
    return say("failed", "Nothing was sent; try again or apply by hand");
  return say("stopped");
}

export function applicationActivityItem(
  feed: ActivityFeed,
  application: ActivityApplication,
  offline: boolean,
): ActivityItem {
  const words = applicationWords(feed, application, offline);
  return {
    id: `application:${application.id}:${application.reason}:${application.at}`,
    kind: "application",
    status: words.status,
    title: application.title,
    detail: `${application.company} · ${words.status === "stopped" ? plainDetail(application.error, words.detail) : words.detail}`,
    badge: words.badge,
    tone:
      words.tone ?? (words.status === "waiting" ? "muted" : tone(words.status)),
    href: `${JOB_FINDER_ROUTE_PATHS.applications}?jobId=${application.jobId}`,
    at: application.at,
  };
}
