import {
  type DailyRunTimeLocal,
  DailyRunTimeLocalSchema,
  DEFAULT_DAILY_RUN_TIME_LOCAL,
} from "@nestor/contracts";

function parseDailyRunTimeLocal(timeLocal: DailyRunTimeLocal): {
  hours: number;
  minutes: number;
} {
  const checked = DailyRunTimeLocalSchema.parse(timeLocal);
  const [hoursStr, minutesStr] = checked.split(":");
  return {
    hours: Number.parseInt(hoursStr!, 10),
    minutes: Number.parseInt(minutesStr!, 10),
  };
}

/** Local midnight (`00:00:00.000`) for the calendar day containing `nowMs`. */
export function startOfLocalDayMs(nowMs: number): number {
  const date = new Date(nowMs);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    0,
    0,
    0,
    0,
  ).getTime();
}

/**
 * Next local wall-clock occurrence strictly after `nowMs` (DST-safe via
 * local `Date(y, m, d, hh, mm, 0, 0)` construction).
 */
export function computeNextDailySlotMs(
  nowMs: number,
  timeLocal: DailyRunTimeLocal = DEFAULT_DAILY_RUN_TIME_LOCAL,
): number {
  const { hours, minutes } = parseDailyRunTimeLocal(timeLocal);
  const date = new Date(nowMs);
  const todaySlot = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    hours,
    minutes,
    0,
    0,
  ).getTime();
  if (todaySlot > nowMs) return todaySlot;
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + 1,
    hours,
    minutes,
    0,
    0,
  ).getTime();
}
