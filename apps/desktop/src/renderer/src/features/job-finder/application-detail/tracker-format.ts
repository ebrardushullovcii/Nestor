import {
  APPLICATION_LANE_WORDS,
  CLOSED_TRACKER_STATUSES,
  TRACKER_QUIET_DAYS,
  TRACKER_STATUS_LABEL,
  describeApplicationStatus,
  type ApplicationModelWait,
  type TrackerEvent,
  type TrackerFilterStatus,
  type TrackerRow,
  type TrackerStatus,
  type TrackerStatusCounts,
} from "@nestor/contracts";
import {
  formatDate,
  formatDateTime,
  formatTime,
} from "@renderer/lib/format-date";
import type { BadgeTone } from "../shared/job-finder-types";
import { eventStatusLabel, isTrackedRoundKind } from "./event-outcome";
import { dayName, dayNameInSentence } from "@renderer/lib/day-names";
import { describeDue } from "./tracker-due-labels";

/** The board's columns and the list's status chips, in pipeline order. */
export const STAGE_GROUPS: readonly {
  id: string;
  label: string;
  statuses: readonly TrackerFilterStatus[];
  /** Shown only while it has applications (a chip, an option, a column). */
  onlyWhenAny?: boolean;
  /** What its count counts, where a nearby number could read as the same. */
  hint: string;
}[] = [
  {
    id: "applying",
    label: APPLICATION_LANE_WORDS.working.label,
    statuses: ["applying"],
    hint: APPLICATION_LANE_WORDS.working.hint,
  },
  {
    id: "ready",
    label: APPLICATION_LANE_WORDS.ready.label,
    statuses: ["ready"],
    onlyWhenAny: true,
    hint: APPLICATION_LANE_WORDS.ready.hint,
  },
  // Everything that waits on the person, one lane each: an answer or step in
  // Needs you, a send to check, a resume to approve, a question set aside.
  {
    id: "needs_you",
    label: "Waiting",
    statuses: ["needs_you", "unconfirmed", "awaiting_approval", "parked"],
    onlyWhenAny: true,
    hint: "Applications waiting on you: an answer or step in Needs you, a send to check, a resume to approve, or a question you parked.",
  },
  // Terminal attempts have their own place, separate from active work.
  {
    id: "not_sent",
    label: APPLICATION_LANE_WORDS.not_sent.label,
    statuses: ["not_sent"],
    hint: APPLICATION_LANE_WORDS.not_sent.hint,
    onlyWhenAny: true,
  },
  {
    id: "applied",
    label: "Awaiting reply",
    statuses: ["applied"],
    hint: "Sent applications still awaiting a reply, interview, or decision. Sidebar counts all recorded applications.",
  },
  {
    id: "replied",
    label: "Heard back",
    statuses: ["replied"],
    hint: "Applications with an employer reply and no later stage recorded.",
  },
  {
    id: "assessment",
    label: "Assessment",
    statuses: ["assessment"],
    hint: "Applications at the test or assessment stage.",
  },
  {
    id: "interview",
    label: "Interview",
    statuses: ["interview"],
    hint: "Applications at the interview stage.",
  },
  {
    id: "offer",
    label: "Offer",
    statuses: ["offer"],
    hint: "Applications with an offer.",
  },
  {
    id: "closed",
    label: "Closed",
    statuses: CLOSED_TRACKER_STATUSES,
    hint: "Applications marked rejected, withdrawn or no reply.",
  },
];

/**
 * Each stage's mark, from the stage colours Home uses, so a stage looks the
 * same on Home and on the board, and each told apart by shape as well as
 * hue: Applying is a dashed ring (not sent yet), Applied a solid grey dot,
 * Closed an empty ring (over), and every live stage its own hue.
 */
export const STAGE_DOT: Record<
  string,
  { fill: string; edge?: string; ring?: "solid" | "dashed" }
> = {
  applying: {
    fill: "transparent",
    edge: "var(--chart-waiting)",
    ring: "dashed",
  },
  ready: {
    fill: "transparent",
    edge: "var(--primary-fill)",
    ring: "solid",
  },
  needs_you: {
    fill: "var(--warning-text)",
  },
  not_sent: {
    fill: "transparent",
    edge: "var(--warning-text)",
    ring: "solid",
  },
  applied: { fill: "var(--chart-waiting)" },
  replied: { fill: "var(--chart-heard-back)" },
  assessment: { fill: "var(--chart-assessment)" },
  interview: { fill: "var(--chart-interview)" },
  offer: { fill: "var(--chart-offer)" },
  closed: {
    fill: "transparent",
    edge: "var(--chart-closed-edge)",
    ring: "solid",
  },
};

/** The statuses a person sets by hand, in order; closing has its own menu. */
export const OPEN_STATUSES: readonly TrackerStatus[] = [
  "applied",
  "replied",
  "assessment",
  "interview",
  "offer",
];

export function countGroup(
  counts: TrackerStatusCounts,
  statuses: readonly TrackerFilterStatus[],
): number {
  return statuses.reduce((sum, status) => sum + (counts[status] ?? 0), 0);
}

/** The groups to offer now: one shown only while it has applications waits. */
export function shownGroups(counts: TrackerStatusCounts) {
  return STAGE_GROUPS.filter(
    (group) => !group.onlyWhenAny || countGroup(counts, group.statuses) > 0,
  );
}

/** True when an unarchived Applied row has gone quiet for at least `quietDays`. */
export function isQuietAppliedRow(
  row: Pick<TrackerRow, "status" | "statusAt" | "archivedAt">,
  quietDays = TRACKER_QUIET_DAYS,
  nowMs = Date.now(),
): boolean {
  if (row.archivedAt || row.status !== "applied") return false;
  const statusMs = Date.parse(row.statusAt);
  if (!Number.isFinite(statusMs)) return false;
  return statusMs <= nowMs - quietDays * 86_400_000;
}

/**
 * The date line under a row's status: the status's own lead-in from the one
 * words table ("Queued today", "Filled in Nov 2", "Waiting since Nov 2",
 * "Stopped Nov 2"), else "Since Nov 2". A send being checked or corrected
 * keeps the date it was tried.
 */
export function describeSince(
  row: Pick<
    TrackerRow,
    "status" | "lane" | "reason" | "statusAt" | "statusAtPrecision"
  > &
    Partial<Pick<TrackerRow, "attemptedAt">>,
): string {
  // Keep month + day together ("Dec 20") so the Status · Since column never
  // orphans a bare day number on a second line.
  const nbDate = (iso: string | null | undefined) =>
    (iso
      ? dayNameInSentence(new Date(iso), new Date())
      : formatDate(iso)
    ).replace(/ /gu, "\u00A0");
  const day = nbDate(row.statusAt);
  if (row.lane === "sent")
    return row.statusAtPrecision === "unknown"
      ? `Recorded ${day}`
      : `Since ${day}`;
  if (row.attemptedAt) return `Tried ${nbDate(row.attemptedAt)}`;
  return `${describeApplicationStatus(row).since} ${day}`;
}

/**
 * While Apply fills in a form and its AI request has no model output yet:
 * the short chip, the Activity line and the sentence under the badge.
 */
export const MODEL_WAIT_WORDS: Record<
  ApplicationModelWait,
  { label: string; detail: string; hint: string }
> = {
  waiting: {
    label: "Waiting for AI",
    detail: "Waiting for the AI provider",
    hint: "Apply is waiting for the AI provider to answer.",
  },
  reconnecting: {
    label: "Reconnecting to AI",
    detail: "Reconnecting to the AI provider",
    hint: "An AI request failed. Apply is reconnecting to the AI provider.",
  },
};

/**
 * The badge for a row: its lane's words until it is sent, its hiring stage
 * after. No screen works a status out; this only names the one it was given.
 */
export function describeStatus(
  row: Pick<TrackerRow, "status" | "lane" | "reason"> &
    Partial<Pick<TrackerRow, "stageEventStatus" | "modelWait">>,
): {
  label: string;
  tone: BadgeTone;
} {
  if (row.lane !== "sent") {
    const { label, tone } = describeApplicationStatus(row);
    return row.reason === "filling" && row.modelWait
      ? { label: MODEL_WAIT_WORDS[row.modelWait].label, tone }
      : { label, tone };
  }
  const tone: BadgeTone =
    row.status === "offer"
      ? "positive"
      : row.status === "interview" || row.status === "assessment"
        ? "active"
        : CLOSED_TRACKER_STATUSES.includes(row.status)
          ? "muted"
          : "neutral";
  const stageSubStatus =
    isTrackedRoundKind(row.status) &&
    row.stageEventStatus &&
    row.stageEventStatus !== "open"
      ? eventStatusLabel(row.status, row.stageEventStatus)
      : null;
  return {
    label: stageSubStatus
      ? `${TRACKER_STATUS_LABEL[row.status]} · ${stageSubStatus}`
      : TRACKER_STATUS_LABEL[row.status],
    tone,
  };
}

/** "Nov 2": the shared date wording (`formatDate`). */
export function formatDay(iso: string | null): string {
  return formatDate(iso);
}

/** "Nov 2, 1:08 PM": the shared date and time wording. */
export function formatWhen(iso: string | null): string {
  return formatDateTime(iso);
}

export function formatEventDue(
  event: Pick<TrackerEvent, "dueAt" | "dueAtPrecision">,
): string {
  if (!event.dueAt) return "";
  const due = new Date(event.dueAt);
  const now = new Date();
  return event.dueAtPrecision === "day"
    ? `Due ${dayNameInSentence(due, now)}`
    : `${dayName(due, now)}, ${formatTime(event.dueAt)}`;
}

/**
 * A row's next step: the next interview, assessment or reminder when set, else
 * what its status waits on. `act` marks a step that is the person's to take.
 * Closed applications have none.
 */
export function describeNext(
  row: Pick<TrackerRow, "status" | "lane" | "reason" | "nextAt" | "nextTitle"> &
    Partial<
      Pick<
        TrackerRow,
        "statusAt" | "archivedAt" | "receiptCheckAt" | "modelWait"
      >
    >,
  now = Date.now(),
): { text: string; act: boolean } | null {
  if (row.nextAt)
    return {
      text: `${describeDue(row.nextAt, now)}: ${row.nextTitle ?? ""}`.replace(
        /: $/u,
        "",
      ),
      act: true,
    };
  if (row.lane !== "sent") {
    if (row.reason === "checking_send") {
      const checkAtMs = row.receiptCheckAt
        ? Date.parse(row.receiptCheckAt)
        : Number.NaN;
      if (Number.isFinite(checkAtMs) && checkAtMs > now)
        return {
          text: `Checks delivery after ${formatTime(checkAtMs)} ${dayNameInSentence(new Date(checkAtMs), new Date(now))}`,
          act: false,
        };
    }
    if (row.reason === "filling" && row.modelWait)
      return { text: "Apply continues when AI responds", act: false };
    return describeApplicationStatus(row).next;
  }
  if (row.status === "applied") {
    // The "Quiet" filter's rows: weeks without news are the person's call,
    // to follow up or close as No reply.
    if (
      row.statusAt &&
      isQuietAppliedRow(
        {
          status: row.status,
          statusAt: row.statusAt,
          archivedAt: row.archivedAt ?? null,
        },
        TRACKER_QUIET_DAYS,
        now,
      )
    ) {
      const days = Math.floor((now - Date.parse(row.statusAt)) / 86_400_000);
      return { text: `No news for ${days} days`, act: true };
    }
    return { text: "Waiting for a reply", act: false };
  }
  if (CLOSED_TRACKER_STATUSES.includes(row.status)) return null;
  return { text: "No next step set", act: false };
}

export { eventDateFields, eventScheduleInput } from "./schedule-date-input";
export {
  describeDueDateOnly,
  isDuePassed,
  describeDue,
  describeDueTime,
} from "./tracker-due-labels";
export { affectsTracker } from "./tracker-change-events";
