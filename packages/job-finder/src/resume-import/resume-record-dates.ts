export function normalizeRecordDate(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }

  const raw = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (!raw) {
    return "";
  }

  if (
    raw === "present" ||
    raw === "current" ||
    raw === "ongoing" ||
    raw === "now"
  ) {
    return "present";
  }

  const numericDate = normalizeNumericRecordDate(raw);
  if (numericDate !== undefined) return numericDate;

  const trimmed = raw.replace(/\./g, "");

  const monthByName: Record<string, string> = {
    jan: "01",
    january: "01",
    feb: "02",
    february: "02",
    mar: "03",
    march: "03",
    apr: "04",
    april: "04",
    may: "05",
    jun: "06",
    june: "06",
    jul: "07",
    july: "07",
    aug: "08",
    august: "08",
    sep: "09",
    sept: "09",
    september: "09",
    oct: "10",
    october: "10",
    nov: "11",
    november: "11",
    dec: "12",
    december: "12",
  };
  const monthYearMatch = trimmed.match(/^([a-z]+)\s+(\d{4})$/);
  if (monthYearMatch) {
    const month = monthByName[monthYearMatch[1] ?? ""];
    const year = monthYearMatch[2] ?? "";
    return month && year ? `${year}-${month}` : trimmed;
  }

  const yearMatch = trimmed.match(/^(\d{4})$/);
  if (yearMatch) {
    return yearMatch[1] ?? trimmed;
  }

  return trimmed;
}

export function normalizeRecordEndDate(
  value: unknown,
  isCurrent: unknown,
): string {
  if (isCurrent === true) {
    return "present";
  }

  const normalizedDate = normalizeRecordDate(value);
  return normalizedDate;
}

/**
 * "March 2021", "3/2021", "2021-03-01" → "2021-03". Text that is not a date
 * comes back unchanged so a person's own wording is never thrown away.
 */
export function canonicalizeRecordDateText(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = normalizeRecordDate(trimmed);
  return /^\d{4}(?:-\d{2})?$/.test(normalized) ? normalized : trimmed;
}

function normalizeNumericRecordDate(raw: string): string | undefined {
  const isoMonthMatch = raw.match(/^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?$/);
  if (isoMonthMatch) {
    const month = Number.parseInt(isoMonthMatch[2] ?? "", 10);
    if (Number.isInteger(month) && month >= 1 && month <= 12) {
      return `${isoMonthMatch[1]}-${String(month).padStart(2, "0")}`;
    }
  }

  const slashOrDotFullDateMatch = raw.match(
    /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/,
  );
  if (slashOrDotFullDateMatch) {
    const firstToken = slashOrDotFullDateMatch[1] ?? "";
    const secondToken = slashOrDotFullDateMatch[2] ?? "";
    const first = Number.parseInt(firstToken, 10);
    const second = Number.parseInt(secondToken, 10);
    const year = slashOrDotFullDateMatch[3] ?? "";
    const month = chooseFullDateMonth(firstToken, secondToken, first, second);

    if (Number.isInteger(month) && month >= 1 && month <= 12 && year) {
      return `${year}-${String(month).padStart(2, "0")}`;
    }
  }

  const slashOrDotMonthMatch = raw.match(/^(\d{1,2})[/.](\d{4})$/);
  if (slashOrDotMonthMatch) {
    const month = Number.parseInt(slashOrDotMonthMatch[1] ?? "", 10);

    if (Number.isInteger(month) && month >= 1 && month <= 12) {
      return `${slashOrDotMonthMatch[2]}-${String(month).padStart(2, "0")}`;
    }
  }

  return undefined;
}

function chooseFullDateMonth(
  firstToken: string,
  secondToken: string,
  first: number,
  second: number,
): number {
  return first > 12
    ? second
    : second > 12
      ? first
      : firstToken.length === 2 && secondToken.length === 2
        ? second
        : first;
}
