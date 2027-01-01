const TIMELINE_MONTH_BY_NAME: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

interface ParsedTimelineDate {
  year: number;
  month: number | null;
  precision: "month" | "year";
  isCurrentToken?: boolean;
}

function parseTimelineDate(
  value: string | null | undefined,
): ParsedTimelineDate | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;
  if (/^(?:present|current|now)$/iu.test(trimmed)) {
    return { year: 0, month: null, precision: "month", isCurrentToken: true };
  }
  const iso = /^(\d{4})(?:-(\d{2})(?:-\d{2})?)?$/u.exec(trimmed);
  if (iso) {
    const year = Number(iso[1]);
    if (!iso[2]) return { year, month: null, precision: "year" };
    const month = Number(iso[2]);
    return month >= 1 && month <= 12
      ? { year, month, precision: "month" }
      : null;
  }
  const slash = /^(\d{1,2})\/(\d{4})$/u.exec(trimmed);
  if (slash) {
    const month = Number(slash[1]);
    const year = Number(slash[2]);
    return month >= 1 && month <= 12
      ? { year, month, precision: "month" }
      : null;
  }
  const named = /^([A-Za-z]+)\.?\s+(\d{4})$/u.exec(trimmed);
  if (named) {
    const month = TIMELINE_MONTH_BY_NAME[named[1]!.toLowerCase()] ?? null;
    const year = Number(named[2]);
    return month ? { year, month, precision: "month" } : null;
  }
  return null;
}

function formatMonthsDuration(totalMonths: number): string {
  if (totalMonths <= 0) return "< 1 month";
  const years = Math.floor(totalMonths / 12);
  const months = totalMonths % 12;
  const parts: string[] = [];
  if (years > 0) parts.push(`${years} ${years === 1 ? "year" : "years"}`);
  if (months > 0) parts.push(`${months} ${months === 1 ? "month" : "months"}`);
  return parts.join(" ");
}

function formatMonthStamp(monthIndex: number): string {
  const year = Math.floor(monthIndex / 12);
  const month = (monthIndex % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

function toMonthIndex(year: number, month: number): number {
  return year * 12 + (month - 1);
}

interface TimelineRoleInput {
  startDate?: string | null;
  endDate?: string | null;
  isCurrent?: boolean;
}

export function resolveRoleInterval(
  role: TimelineRoleInput,
  asOfDate: string,
): {
  duration: string | null;
  monthInterval: readonly [number, number] | null;
} {
  const start = parseTimelineDate(role.startDate);
  if (!start || start.isCurrentToken) {
    return { duration: null, monthInterval: null };
  }
  const asOf = parseTimelineDate(asOfDate);
  const parsedEnd = parseTimelineDate(role.endDate);
  const endsAtPresent = Boolean(role.isCurrent || parsedEnd?.isCurrentToken);
  const end = endsAtPresent ? asOf : parsedEnd;
  if (!end) {
    return { duration: null, monthInterval: null };
  }

  if (
    start.precision === "month" &&
    start.month !== null &&
    end.precision === "month" &&
    end.month !== null
  ) {
    const startIdx = toMonthIndex(start.year, start.month);
    const endIdxExclusive =
      toMonthIndex(end.year, end.month) + (endsAtPresent ? 0 : 1);
    const months = endIdxExclusive - startIdx;
    if (months < 0) return { duration: null, monthInterval: null };
    const effectiveMonths = months === 0 && endsAtPresent ? 1 : months;
    const base = formatMonthsDuration(effectiveMonths);
    return {
      duration: endsAtPresent ? `${base} as of ${asOfDate}` : base,
      monthInterval: [startIdx, Math.max(startIdx + 1, endIdxExclusive)],
    };
  }

  if (end.year < start.year) return { duration: null, monthInterval: null };
  if (endsAtPresent) {
    const approxYears = end.year - start.year;
    return {
      duration:
        approxYears > 0
          ? `~${approxYears} ${approxYears === 1 ? "year" : "years"} (${start.year} to ${asOfDate}, year-only start)`
          : `started in ${start.year} (as of ${asOfDate}, year-only start)`,
      monthInterval: null,
    };
  }
  return {
    duration: `${start.year} to ${end.year} (year-only dates)`,
    monthInterval: null,
  };
}

export function computeNonOverlappingDatedSpan(
  intervals: readonly (readonly [number, number])[],
  asOfDate: string,
  hasCurrentRole: boolean,
): string | null {
  if (intervals.length === 0) return null;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of sorted) {
    const prev = merged.at(-1);
    if (!prev || start > prev[1]) {
      merged.push([start, end]);
    } else if (end > prev[1]) {
      prev[1] = end;
    }
  }
  const totalMonths = merged.reduce(
    (sum, [start, end]) => sum + (end - start),
    0,
  );
  if (totalMonths <= 0) return null;
  const earliest = formatMonthStamp(merged[0]![0]);
  const latestEndIdx = merged.at(-1)![1];
  const latestLabel = hasCurrentRole
    ? asOfDate
    : formatMonthStamp(Math.max(0, latestEndIdx - 1));
  return `${formatMonthsDuration(totalMonths)} (${earliest} to ${latestLabel})`;
}

export function uniqueSkillsCaseInsensitive(
  values: readonly string[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function skillAppearsInRoleText(
  roleText: string,
  skill: string,
): boolean {
  const trimmed = skill.trim();
  if (!trimmed || !roleText) return false;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const flags = trimmed.length === 1 ? "u" : "iu";
  return new RegExp(
    `(^|[^A-Za-z0-9+#])${escaped}(?![A-Za-z0-9+#])`,
    flags,
  ).test(roleText);
}

export function resolveRoleStatus(
  role: TimelineRoleInput,
): "current" | "ended" {
  const parsedEnd = parseTimelineDate(role.endDate);
  return role.isCurrent || parsedEnd?.isCurrentToken ? "current" : "ended";
}
