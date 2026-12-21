import type {
  ActivityFeed,
  ActivityMove,
  ApplicationWorkState,
} from "@nestor/contracts";
import {
  APPLICATION_NOT_SENT_BY_PERSON,
  NESTOR_REQUEST_REJECTED_MESSAGE,
} from "@nestor/contracts";
import { aiAccessWait } from "@renderer/features/applications/ai-access-wait";
import {
  formatWhen,
  MODEL_WAIT_WORDS,
} from "@renderer/features/applications/tracker-format";

import {
  EXCLUSION_KIND_LABEL,
  LEVEL_HINT,
  LEVEL_LABEL,
  POSTING_LABEL,
} from "@renderer/features/shortlisted/resume-format";
import {
  JOB_FINDER_ROUTE_PATHS,
  savedJobHref,
} from "../../lib/job-finder-route-hrefs";
import { APPLICATION_WORK_TONE } from "../../lib/application-status-tone";
import { effectiveApplicationWorkState } from "../../lib/application-work-state";
import {
  describeFailure,
  plainBrowserFailureText,
  plainRecordedJobFinderText,
} from "../../lib/describe-failure";
import type { BadgeTone } from "../../lib/job-finder-types";

/**
 * Waiting work is saved for its turn or held by a pause. Only an active
 * worker belongs under Running now.
 */
export type ActivityStatus =
  | "running"
  | "waiting"
  | "done"
  | "stopped"
  | "failed";

/** One row of the Activity panel, in the words it shows. */
export interface ActivityItem {
  id: string;
  kind: "search" | "resume" | "application";
  status: ActivityStatus;
  title: string;
  detail: string;
  badge: string;
  tone: BadgeTone;
  /** The screen that shows this work. */
  href: string;
  at: string;
  /** Individual jobs remain reachable from the collapsed posting summary. */
  postings?: ActivityItem[];
}

type ApplicationWords = Pick<ActivityItem, "status" | "badge" | "detail"> & {
  tone?: BadgeTone;
};

const APPLICATION_WORDS: Record<
  Exclude<ApplicationWorkState, "needs_you">,
  ApplicationWords
> = {
  queued: {
    status: "waiting",
    badge: "Queued",
    detail: "Waiting for a turn to apply automatically",
  },
  running: {
    status: "running",
    badge: "In progress",
    detail: "Filling in the form",
  },
  submitting: { status: "running", badge: "Sending", detail: "Sending it" },
  ready: {
    status: "done",
    badge: "Ready to send",
    detail: "Filled in, waiting for you to send",
  },
  // One word for a sent application everywhere: "Applied".
  submitted: { status: "done", badge: "Applied", detail: "Applied" },
  stopped: {
    status: "stopped",
    badge: "Stopped",
    detail: "Stopped before sending",
  },
  skipped: {
    status: "stopped",
    badge: "Skipped",
    detail: "Skipped this job",
  },
  blocked: {
    status: "stopped",
    badge: "Blocked",
    detail: "The site refused this browser; open the job in your browser",
  },
  // The words every other screen uses for it: "Could not apply".
  failed: {
    status: "failed",
    badge: "Could not apply",
    detail: "Nothing was sent; try again or apply by hand",
  },
  closed: {
    status: "stopped",
    badge: "Posting closed",
    detail: "The employer is no longer accepting applications",
  },
  uncertain: {
    status: "failed",
    badge: "Unclear",
    detail: "Sent? Check the site",
  },
};

function queuedWork(
  feed: ActivityFeed,
  offline: boolean,
  receipt: boolean,
  receiptCheckAt?: string,
): ApplicationWords {
  const scheduled =
    receipt &&
    receiptCheckAt &&
    Number.isFinite(Date.parse(receiptCheckAt)) &&
    Date.parse(receiptCheckAt) > Date.now()
      ? formatWhen(receiptCheckAt)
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
    : APPLICATION_WORDS.queued;
}

function tone(status: ActivityStatus): BadgeTone {
  if (status === "running") return "active";
  if (status === "done") return "positive";
  // A run that failed can be tried again: amber, not red.
  if (status === "failed") return "warning";
  return "muted";
}

/**
 * Recorded failure text in the words Activity shows: browser-automation and
 * Chromium wording (`page.goto: net::ERR_*`), stack traces and IPC wrappers
 * become one plain sentence, and any remaining address reads as its site.
 */
function plainDetail(value: string | null | undefined, fallback: string): string {
  // Recorded messages name the settings tab by its old short name; say the
  // tab the person will actually find. Also soften internal phrasing like
  // "The browser agent did not finish reading this vacancy."
  const text = plainRecordedJobFinderText(value?.trim() ?? "")
    .replace(/\bSettings\s*(?:>|›|→)\s*AI\b(?!\s*behavior)/gu, "Settings › AI behavior")
    .replace(
      /^The browser agent did not finish reading this vacancy\.?$/iu,
      "Couldn’t finish reading this listing",
    );
  if (!text) return fallback;
  const browser = plainBrowserFailureText(text);
  if (browser.technicalDetails) return browser.message;
  if (/\n\s+at\s|\bError invoking remote method\b/u.test(text))
    return describeFailure(text, { unknownSentence: fallback }).userMessage;
  return text.replace(/https?:\/\/([^/\s"')]+)[^\s"')]*/gu, (_url, host: string) =>
    host.replace(/^www\./u, ""),
  );
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

/** The feed as rows: what is running, what is waiting, what just finished. */
export function toActivityItems(
  feed: ActivityFeed,
  offline = false,
  clearedIds?: ReadonlySet<string>,
): {
  running: ActivityItem[];
  waiting: ActivityItem[];
  finished: ActivityItem[];
} {
  const items: ActivityItem[] = [];
  const unverifiedCompanies = new Map<string, string>();
  for (const search of feed.searches) {
    const parked =
      search.state === "running" &&
      search.error === NESTOR_REQUEST_REJECTED_MESSAGE;
    const newJobs = plural(search.added, "new job");
    const status: ActivityStatus =
      parked || search.aiAccessPaused ? "waiting" : search.state;
    const failedCount = search.sourcesFailed ?? 0;
    const failedNote =
      failedCount > 0 ? ` · ${failedCount.toLocaleString()} failed` : "";
    items.push({
      id: `search:${search.id}:${search.state}`,
      kind: "search",
      status,
      title: "Job search",
      // Surface failed-site counts honestly alongside sites checked so
      // Activity never masks unreachable sites behind a plain "Finished" row.
      detail:
        search.state === "running" || search.state === "stopped"
          ? `${search.sourcesDone} of ${plural(search.sourcesTotal, "site")} checked${failedNote} · ${newJobs}`
          : search.state === "failed"
            ? plainDetail(search.error, "The search could not finish")
            : `${plural(search.sourcesTotal, "site")} checked${failedNote} · ${newJobs}`,
      badge: search.aiAccessPaused
        ? "AI access paused"
        : parked
          ? "Paused"
          : status === "running"
            ? "In progress"
            : status === "done"
              ? failedCount > 0 && failedCount >= search.sourcesTotal - 2
                ? "Incomplete"
                : "Finished"
              : status === "stopped"
                ? "Stopped"
                : "Failed",
      // Done reads one way in Activity: a neutral pill ("Finished",
      // "Written"); green stays for what is sent, approved or an offer.
      tone: status === "done" ? "neutral" : tone(status),
      href: JOB_FINDER_ROUTE_PATHS.discovery,
      at: search.finishedAt ?? search.startedAt,
    });
  }
  for (const resume of feed.resumes) {
    const parked =
      resume.state === "queued" &&
      resume.error === NESTOR_REQUEST_REJECTED_MESSAGE;
    const queuedForAccess =
      resume.state === "queued" && !parked && feed.aiAccessPaused;
    const isPostingVerdict =
      resume.state === "failed" &&
      !resume.recoverableRead &&
      Boolean(resume.postingResult);
    // Writing refused by the AI account starts again by itself once access
    // returns (resume-service retries refused writes): waiting, not failed.
    const accessWaiting =
      resume.state === "failed" &&
      !resume.recoverableRead &&
      !resume.postingResult &&
      resume.failure?.kind === "ai_access";
    // Original sends the imported file itself: nothing was written.
    const original = resume.original === true && resume.state !== "failed";
    const status: ActivityStatus =
      resume.state === "ready"
        ? "done"
        : resume.state === "queued" || accessWaiting
          ? "waiting"
          : isPostingVerdict
            ? "stopped"
            : resume.state === "failed"
              ? "failed"
              : "running";
    const failedBadge = resume.recoverableRead
      ? "Posting unverified"
      : resume.postingResult
        ? resume.postingResult.category === "person_exclusion" &&
          resume.postingResult.exclusionKind
          ? EXCLUSION_KIND_LABEL[resume.postingResult.exclusionKind]
          : POSTING_LABEL[resume.postingResult.category]
        : resume.failure?.kind === "ai_access"
          ? "AI access paused"
          : "Writing failed";
    const failedDetail = resume.recoverableRead
      ? plainDetail(resume.error, "The posting could not be verified")
      : resume.postingResult
        ? plainDetail(resume.postingResult.reason || resume.error, failedBadge)
        : resume.failure?.kind === "ai_access"
          ? plainDetail(resume.error, "AI access paused")
          : plainDetail(resume.error, "Resume writing failed");
    const id = `resume:${resume.jobId}:${resume.state}:${resume.at}`;
    if (resume.state === "failed" && resume.recoverableRead) {
      // A new failure must not bring back jobs cleared with a previous group.
      if (clearedIds?.has(id)) continue;
      unverifiedCompanies.set(id, resume.company);
    }
    items.push({
      id,
      kind: "resume",
      status,
      title: resume.title,
      detail: `${resume.company} · ${
        queuedForAccess
          ? "Will write the resume when AI access returns"
          : original
            ? LEVEL_HINT.original.replace(/\.$/u, "")
            : resume.state === "queued"
              ? "Resume waiting to be written"
              : resume.state === "writing"
                ? "Writing the resume"
                : resume.state === "ready"
                  ? resume.needsApproval
                    ? "Aggressive draft ready — review and approve before applying"
                    : "Resume written"
                  : failedDetail
      }`,
      badge: queuedForAccess
        ? "AI access paused"
        : parked
          ? "Paused"
          : original
            ? LEVEL_LABEL.original
            : resume.state === "queued"
              ? "Waiting"
              : resume.state === "writing"
                ? "Writing"
                : resume.state === "ready"
                  ? resume.needsApproval
                    ? "Needs approval"
                    : "Written"
                  : failedBadge,
      // A written resume still waits for review, where Shortlisted shows
      // it as a neutral "To review": green here read as already approved.
      // Aggressive drafts need individual review/approval, so highlight them as warning.
      tone:
        resume.state === "ready"
          ? resume.needsApproval
            ? "warning"
            : "neutral"
          : accessWaiting || queuedForAccess
            ? "warning"
            : tone(status),
      href: savedJobHref(resume.jobId, resume.stage),
      at: resume.at,
    });
  }
  for (const application of feed.applications) {
    // Waiting on the person belongs to Needs you; the store leaves it out.
    if (application.state === "needs_you") continue;
    const effectiveState =
      effectiveApplicationWorkState({
        state: application.state,
        error: application.error,
      }) === "stopped"
        ? "stopped"
        : application.state;
    const accessWait =
      effectiveState === "failed" && aiAccessWait(application.error);
    const markedNotSent =
      (effectiveState === "failed" || effectiveState === "stopped") &&
      application.error === APPLICATION_NOT_SENT_BY_PERSON;
    const parked =
      effectiveState === "queued" &&
      application.error === NESTOR_REQUEST_REJECTED_MESSAGE;
    let words = APPLICATION_WORDS[effectiveState];
    if (application.receiptCheckPending) {
      words =
        application.receiptCheckRunning && !offline
          ? {
              status: "running",
              badge: "Receipt check",
              tone: "active",
              detail: "Checking delivery without sending again",
            }
          : queuedWork(feed, offline, true, application.receiptCheckAt);
    } else if (markedNotSent) {
      words = {
        ...APPLICATION_WORDS.stopped,
        badge: "Not sent",
        tone: "neutral",
      };
    } else if (accessWait) {
      words = {
        status: "waiting",
        badge: "AI access paused",
        tone: "warning",
        detail: "Will retry automatically when AI access returns",
      };
    } else if (parked) {
      words = {
        status: "waiting",
        badge: "Paused",
        detail: "Will retry when Nestor restarts",
      };
    } else if (effectiveState === "queued") {
      words = queuedWork(feed, offline, false);
    } else if (effectiveState === "running" && application.modelWait) {
      words = {
        ...APPLICATION_WORDS.running,
        detail: MODEL_WAIT_WORDS[application.modelWait].detail,
      };
    }
    items.push({
      id: `application:${application.id}:${application.state}:${application.at}`,
      kind: "application",
      status: words.status,
      title: application.title,
      detail: `${application.company} · ${words.status === "stopped" ? plainDetail(application.error, words.detail) : words.detail}`,
      badge: words.badge,
      tone:
        words.tone ??
        (words.status === "waiting"
          ? "muted"
          : APPLICATION_WORK_TONE[effectiveState]),
      href: `${JOB_FINDER_ROUTE_PATHS.applications}?jobId=${application.jobId}`,
      at: application.at,
    });
  }
  for (const item of items) {
    // A detail that only repeats its pill ("Applied" beside "Applied",
    // "Stopped before sending" beside "Stopped") says nothing new.
    const badge = item.badge.toLowerCase();
    const parts = item.detail
      .split(" · ")
      .map((part) => part.trim().replace(/\.+$/u, ""))
      .filter((part, _index, all) => {
        if (!part) return false;
        const words = part.toLowerCase();
        return all.length === 1 || (words !== badge && !words.startsWith(`${badge} `));
      });
    // Finished work says when it finished; live rows are happening now.
    if (item.status !== "running" && item.status !== "waiting") {
      if (item.status === "stopped" && parts.length === 0) {
        parts.push("Stopped before sending");
      }
      const when = formatWhen(item.at);
      if (when) parts.push(when);
    }
    item.detail = parts.join(" · ");
  }
  const newest = (a: ActivityItem, b: ActivityItem) => b.at.localeCompare(a.at);
  const rawFinished = items
    .filter((item) => item.status !== "running" && item.status !== "waiting")
    .sort(newest);
  // Collapse consecutive identical finished Job search runs ("Job search (×3)")
  // so repeated scheduled checks don't crowd out other activity in the drawer.
  const finished: ActivityItem[] = [];
  for (const item of rawFinished) {
    const prev = finished.at(-1);
    if (prev && unverifiedCompanies.has(prev.id) && unverifiedCompanies.has(item.id)) {
      const first = unverifiedCompanies.get(prev.id) || "Unknown company";
      const postings = (prev.postings ??= [{ ...prev }]);
      postings.push(item);
      prev.title = `${plural(postings.length, "posting")} unverified`;
      prev.detail = [
        `${first} and ${plural(postings.length - 1, "other")}`,
        formatWhen(prev.at),
      ].filter(Boolean).join(" · ");
      continue;
    }
    const baseDetail = (detail: string) =>
      detail.replace(/\s·\s[^·]+$/u, "");
    if (
      prev &&
      item.kind === "search" &&
      prev.kind === "search" &&
      item.status === prev.status &&
      item.badge === prev.badge &&
      baseDetail(item.detail) === baseDetail(prev.detail)
    ) {
      const existingMatch = /\s\(×(\d+)\)$/u.exec(prev.title);
      const count = existingMatch ? Number(existingMatch[1]) + 1 : 2;
      prev.title = `Job search (×${count})`;
      continue;
    }
    finished.push({ ...item });
  }
  return {
    running: items.filter((item) => item.status === "running").sort(newest),
    waiting: items.filter((item) => item.status === "waiting").sort(newest),
    finished,
  };
}

/** What a move did, in the words its button used. */
export function describeMove(move: ActivityMove): {
  title: string;
  detail: string;
} {
  const what = move.count === 1 ? move.title : plural(move.count, "job");
  const title =
    move.to === "shortlisted"
      ? `Shortlisted ${what}`
      : move.to === "hidden"
        ? `Hid ${what}`
        : `Moved ${what} back to Find jobs`;
  const detail =
    move.count === 1
      ? move.company
      : `${move.title} and ${plural(move.count - 1, "other")}`;
  return { title, detail };
}

/** How many of a move's jobs have moved on since, when some have. */
export function describeMovedOn(move: ActivityMove): string | null {
  const movedOn = move.count - move.stillThere;
  return movedOn > 0 && move.stillThere > 0
    ? `${plural(movedOn, "job")} moved on since`
    : null;
}

/**
 * What Undo did when some jobs had moved on since: those stay where they are.
 * Null when every job came back.
 */
export function describeUndo(
  move: ActivityMove,
  putBack: number,
): { title: string; description: string } | null {
  const movedOn = move.count - putBack;
  if (movedOn <= 0) return null;
  const stayed = `${movedOn === 1 ? "It" : "They"} stayed where ${movedOn === 1 ? "it is" : "they are"}.`;
  return putBack === 0
    ? {
        title: "Nothing to put back",
        description: `${move.count === 1 ? "This job" : `All ${move.count} jobs`} had moved on since. ${stayed}`,
      }
    : {
        title: `Put back ${plural(putBack, "job")}`,
        description: `${plural(movedOn, "job")} had moved on since. ${stayed}`,
      };
}
