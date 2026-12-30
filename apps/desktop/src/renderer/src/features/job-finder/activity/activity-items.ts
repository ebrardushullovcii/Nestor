import type { ActivityFeed, ActivityMove } from "@nestor/contracts";

import { dayName } from "@renderer/lib/day-names";
import { formatTime } from "@renderer/lib/format-date";

import { searchActivityItem } from "./search-activity-item";
import { resumeActivityItem } from "./resume-activity-item";
import { applicationActivityItem } from "./application-activity-item";
import { plural } from "./activity-copy";
import type { ActivityItem } from "./activity-item-type";
export type { ActivityItem } from "./activity-item-type";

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

  for (const search of feed.searches) items.push(searchActivityItem(search));

  for (const resume of feed.resumes) {
    const id = `resume:${resume.jobId}:${resume.state}:${resume.at}`;
    if (resume.state === "failed" && resume.recoverableRead) {
      // A new failure must not bring back jobs cleared with a previous group.
      if (clearedIds?.has(id)) continue;
      unverifiedCompanies.set(id, resume.company);
    }
    items.push(resumeActivityItem(resume, feed.aiAccessPaused, id));
  }
  for (const application of feed.applications) {
    items.push(applicationActivityItem(feed, application, offline));
  }
  const now = new Date();
  for (const item of items) item.detail = activityDetail(item, now);
  return {
    running: items.filter((item) => item.status === "running").sort(newest),
    waiting: items.filter((item) => item.status === "waiting").sort(newest),
    finished: collapseFinishedActivity(items, unverifiedCompanies, now),
  };
}

function formatActivityTime(iso: string, now: Date): string {
  const time = formatTime(iso);
  return time ? `${dayName(new Date(iso), now)}, ${time}` : "";
}

function activityDetail(item: ActivityItem, now: Date) {
  // A detail that only repeats its status ("Applied" beside "Applied",
  // "Stopped before sending" beside "Stopped") says nothing new.
  const badge = item.badge.toLowerCase();
  const parts = item.detail
    .split(" · ")
    .map((part) => part.trim().replace(/\.+$/u, ""))
    .filter((part, _index, all) => {
      if (!part) return false;
      const words = part.toLowerCase();
      return (
        all.length === 1 || (words !== badge && !words.startsWith(`${badge} `))
      );
    });
  // Finished work says when it finished; live rows are happening now.
  if (item.status !== "running" && item.status !== "waiting") {
    if (item.status === "stopped" && parts.length === 0) {
      parts.push("Stopped before sending");
    }
    const when = formatActivityTime(item.at, now);
    if (when) parts.push(when);
  }
  return parts.join(" · ");
}
const newest = (a: ActivityItem, b: ActivityItem) => b.at.localeCompare(a.at);

function collapseFinishedActivity(
  items: ActivityItem[],
  unverifiedCompanies: ReadonlyMap<string, string>,
  now: Date,
) {
  const rawFinished = items
    .filter((item) => item.status !== "running" && item.status !== "waiting")
    .sort(newest);
  // Collapse consecutive identical finished Job search runs ("Job search (×3)")
  // so repeated scheduled checks don't crowd out other activity in the drawer.
  const finished: ActivityItem[] = [];
  for (const item of rawFinished) {
    const prev = finished.at(-1);
    if (
      prev &&
      unverifiedCompanies.has(prev.id) &&
      unverifiedCompanies.has(item.id)
    ) {
      const first = unverifiedCompanies.get(prev.id) || "Unknown company";
      const postings = (prev.postings ??= [{ ...prev }]);
      postings.push(item);
      prev.title = `${plural(postings.length, "posting")} unverified`;
      prev.detail = [
        `${first} and ${plural(postings.length - 1, "other")}`,
        formatActivityTime(prev.at, now),
      ]
        .filter(Boolean)
        .join(" · ");
      continue;
    }
    const baseDetail = (detail: string) => detail.replace(/\s·\s[^·]+$/u, "");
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
  return finished;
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
