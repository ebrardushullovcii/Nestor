export function normalizeString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim().replace(/\s+/g, " ");
  return normalized.length > 0 ? normalized : null;
}

export function normalizeLooseString(value: unknown): string | null {
  const normalized = normalizeString(value);
  return normalized ? normalized.toLowerCase() : null;
}

export function normalizeBenchmarkRecordString(value: unknown): string | null {
  const normalized = normalizeLooseString(value);
  if (!normalized) {
    return null;
  }

  return normalized
    .replace(/[–—]/g, "-")
    .replace(/\s+-\s*(?:\d{1,2}\/|\d{1,2}\/\d{4}|\d{4})\s*$/g, "")
    .replace(/\s+llc\b/g, " l.l.c")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeBenchmarkRecordIdentityParts(
  value: Record<string, unknown> | null,
  keys: readonly string[],
): string[] {
  if (!value) {
    return [];
  }

  return keys
    .map((key) => normalizeBenchmarkRecordString(value[key]))
    .filter((entry): entry is string => Boolean(entry));
}

function normalizeComparableDateValue(value: unknown): string | null {
  const normalized = normalizeString(value);
  if (!normalized) {
    return null;
  }

  const isoMonthMatch = normalized.match(/^((?:19|20)\d{2})-(0[1-9]|1[0-2])$/);
  if (isoMonthMatch) {
    return `${isoMonthMatch[1]}-${isoMonthMatch[2]}`;
  }

  const numericMonthMatch = normalized.match(
    /^(0?[1-9]|1[0-2])\/((?:19|20)\d{2})$/,
  );
  if (numericMonthMatch) {
    return `${numericMonthMatch[2]}-${numericMonthMatch[1]?.padStart(2, "0")}`;
  }

  const namedMonthMatch = normalized.match(
    /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+((?:19|20)\d{2})$/i,
  );
  if (namedMonthMatch) {
    const monthIndex = [
      "jan",
      "feb",
      "mar",
      "apr",
      "may",
      "jun",
      "jul",
      "aug",
      "sep",
      "oct",
      "nov",
      "dec",
    ].indexOf((namedMonthMatch[1] ?? "").slice(0, 3).toLowerCase());
    return monthIndex === -1
      ? null
      : `${namedMonthMatch[2]}-${String(monthIndex + 1).padStart(2, "0")}`;
  }

  return /^((?:19|20)\d{2})$/.test(normalized) ? normalized : null;
}

export function normalizeComparableRecordValue(
  value: unknown,
  fieldKey?: string,
): string[] {
  if (Array.isArray(value)) {
    return value
      .flatMap((entry) => normalizeComparableRecordValue(entry, fieldKey))
      .filter(Boolean)
      .sort();
  }

  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .flatMap(([key, entry]) =>
        normalizeComparableRecordValue(entry, key).map(
          (normalized) =>
            `${normalizeBenchmarkRecordString(key)}:${normalized}`,
        ),
      );
  }

  if (typeof value === "boolean" || typeof value === "number") {
    return [String(value)];
  }

  if (fieldKey && /(?:^|_)(?:start|end|issue|expiry)?date$/i.test(fieldKey)) {
    const normalizedDate = normalizeComparableDateValue(value);
    if (normalizedDate) {
      return [normalizedDate];
    }
  }

  const normalized = normalizeBenchmarkRecordString(value);
  return normalized ? [normalized] : [];
}

export function recordFieldMatches(
  expected: unknown,
  actual: unknown,
  fieldKey: string,
): boolean {
  const expectedValues = normalizeComparableRecordValue(expected, fieldKey);
  if (expectedValues.length === 0) {
    return true;
  }
  const actualValues = normalizeComparableRecordValue(actual, fieldKey);
  return expectedValues.every((expectedValue) =>
    actualValues.some(
      (actualValue) =>
        actualValue === expectedValue ||
        actualValue.includes(expectedValue) ||
        expectedValue.includes(actualValue),
    ),
  );
}
