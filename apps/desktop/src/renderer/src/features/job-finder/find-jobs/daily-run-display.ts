import {
  DEFAULT_DAILY_RUN_POSTED_WITHIN,
  JOB_FIT_BANDS,
  NO_DAILY_RUN_HELD_SLOTS,
  type DailyRunCycle,
  type DailyRunPostedWithin,
  type DailyRunState,
} from "@nestor/contracts";
import { formatDate } from "@renderer/lib/format-date";
import type { useDailyRunState } from "./use-daily-run-state";

function formatLocalTimeOnly(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function formatDailyRunNextTime(
  iso: string | null,
  nowMs = Date.now(),
): string {
  if (!iso) return "";
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return "";
  const now = new Date(nowMs);
  const startToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const startTarget = new Date(
    target.getFullYear(),
    target.getMonth(),
    target.getDate(),
  ).getTime();
  const dayDiff = Math.round((startTarget - startToday) / 86_400_000);
  const timeText = formatLocalTimeOnly(iso);
  if (dayDiff === 0) return `Today ${timeText}`;
  if (dayDiff === 1) return `Tomorrow ${timeText}`;
  const dayText = formatDate(target, target);
  return `${dayText}, ${timeText}`;
}

export function formatDailyRunInlinePhase(
  cycle: DailyRunCycle,
  paused: boolean,
  scoringRemaining?: number,
): string {
  if (paused || cycle.phase === "paused" || cycle.status === "paused") {
    return "Paused";
  }
  switch (cycle.phase) {
    case "searching":
      return cycle.foundCount > 0
        ? `Searching (${cycle.foundCount} found)`
        : "Searching…";
    case "scoring":
      return scoringRemaining !== undefined && scoringRemaining > 0
        ? `Rating jobs (${scoringRemaining.toLocaleString()} left)…`
        : "Rating jobs…";
    case "shortlisting":
      return cycle.shortlistedCount > 0
        ? `Shortlisting (${cycle.shortlistedCount})`
        : "Shortlisting…";
    case "writing_resumes":
      return "Writing resumes…";
    case "applying": {
      const parts: string[] = [];
      if (cycle.sentCount > 0) parts.push(`${cycle.sentCount} sent`);
      if (cycle.needsYouCount > 0)
        parts.push(`${cycle.needsYouCount} needing attention`);
      return parts.length > 0 ? `Applying · ${parts.join(", ")}` : "Applying…";
    }
    case "stopping":
      return "Stopping…";
    default:
      return "Running…";
  }
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * Today's cap usage. Sent means confirmed. Held work is listed separately,
 * and a send confirmed later counts toward the day it was made.
 */
function formatDailySendUsage(
  state: Pick<DailyRunState, "sentToday" | "heldToday">,
  cap: number | null,
): { summary: string; detail: string | null } {
  const sent = state.sentToday;
  const { uncertain, sending, review, filling } = state.heldToday;
  const held = uncertain + sending + review + filling;
  const parts = [
    uncertain > 0 &&
      `${plural(uncertain, "send", "sends")} attempted today, not confirmed yet`,
    sending > 0 && plural(sending, "send in progress", "sends in progress"),
    review > 0 &&
      `${plural(review, "Daily form", "Daily forms")} waiting for your review`,
    filling > 0 &&
      plural(
        filling,
        "form queued or being filled",
        "forms queued or being filled",
      ),
  ].filter((part): part is string => Boolean(part));
  const later =
    uncertain > 0
      ? " A send confirmed later counts toward the day it was made."
      : "";
  if (cap === null) {
    return {
      summary: `${sent} sent today · No daily send limit`,
      detail:
        held > 0
          ? `Not counted as sent yet: ${parts.join(", ")}.${later}`
          : null,
    };
  }
  if (held === 0) {
    return { summary: `${sent} of ${cap} sent today`, detail: null };
  }
  return {
    summary: `${sent + held} of ${cap} daily slots used · ${sent} sent, ${held} held`,
    detail: `Held by ${parts.join(", ")}.${later}`,
  };
}

export function formatLastCycleSummary(cycle: DailyRunCycle): string {
  const parts: string[] = [];
  if (cycle.sentCount > 0) parts.push(`${cycle.sentCount} sent`);
  if (cycle.needsYouCount > 0)
    parts.push(`${cycle.needsYouCount} needed attention at the time`);
  if (parts.length === 0 && cycle.appliedCount > 0) {
    parts.push(`${cycle.appliedCount} queued`);
  }
  if (parts.length === 0 && cycle.shortlistedCount > 0) {
    parts.push(`${cycle.shortlistedCount} shortlisted`);
  }
  if (parts.length === 0 && cycle.foundCount > 0) {
    parts.push(`${cycle.foundCount} found`);
  }
  const when = cycle.finishedAt
    ? formatDailyRunNextTime(cycle.finishedAt)
    : formatDailyRunNextTime(cycle.startedAt);
  const statusPrefix =
    cycle.status === "failed"
      ? "Last run failed"
      : cycle.status === "stopped"
        ? "Last run stopped"
        : "Last run";
  const detail =
    parts.length > 0
      ? parts.join(", ")
      : cycle.status === "completed"
        ? "no new matches"
        : "";
  return [statusPrefix, detail, when].filter(Boolean).join(" · ");
}
export function dailyRunDisplay(input: {
  connection: ReturnType<typeof useDailyRunState>;
}) {
  const { state } = input.connection;
  const schedule = state?.schedule;
  const activeCycle = state?.activeCycle ?? null;
  const lastCycle = state?.lastCycle ?? null;
  const isActive =
    activeCycle !== null &&
    (activeCycle.status === "running" || activeCycle.status === "paused");
  const isPaused = Boolean(state?.paused || activeCycle?.status === "paused");
  const isStopping = activeCycle?.phase === "stopping";
  const applyModeLabel =
    state?.applyMode === "autonomous_submit" ? "Send for me" : "Fill in for me";
  const effectiveMinFit = state?.effectiveMinFit ?? JOB_FIT_BANDS.good;
  const effectivePostedWithin: DailyRunPostedWithin =
    schedule?.postedWithin ?? DEFAULT_DAILY_RUN_POSTED_WITHIN;

  const sendUsage = describeDailySendUsage(state);
  const { inlineSummary, nextRun, hint } = dailyRunTiming({
    state,
    activeCycle,
    isActive,
    isPaused,
  });
  return {
    schedule,
    activeCycle,
    lastCycle,
    isActive,
    isPaused,
    isStopping,
    applyModeLabel,
    effectiveMinFit,
    effectivePostedWithin,
    sendUsage,
    inlineSummary,
    nextRun,
    hint,
  };
}

function dailyRunTiming(input: {
  state: DailyRunState | null;
  activeCycle: DailyRunCycle | null;
  isActive: boolean;
  isPaused: boolean;
}) {
  const { state, activeCycle, isActive, isPaused } = input;
  const schedule = state?.schedule;
  const inlineSummary =
    isActive && activeCycle
      ? formatDailyRunInlinePhase(
          activeCycle,
          isPaused,
          state?.scoringRemaining,
        )
      : schedule?.enabled
        ? schedule.timeLocal
        : null;
  const nextRun =
    schedule?.enabled && schedule.nextRunAt
      ? `Next run: ${formatDailyRunNextTime(schedule.nextRunAt)}`
      : null;
  const hint = isActive ? inlineSummary : (nextRun ?? inlineSummary);

  return { inlineSummary, nextRun, hint };
}

function describeDailySendUsage(state: DailyRunState | null) {
  return formatDailySendUsage(
    {
      sentToday: state?.sentToday ?? 0,
      heldToday: state?.heldToday ?? NO_DAILY_RUN_HELD_SLOTS,
    },
    state?.schedule.dailySendCap ?? null,
  );
}
