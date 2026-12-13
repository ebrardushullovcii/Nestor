import { z } from "zod";

// Date.parse alone supplies missing dates (e.g. the year in "May 2").
// Only complete dates and timestamps belong in the durable publication field.
const absoluteDate = z.union([
  z.string().date(),
  z.string().datetime({ offset: true }),
]);

export function publicationDate(
  value: string | null | undefined,
): string | null {
  const raw = value?.trim();
  if (!raw || !absoluteDate.safeParse(raw).success) return null;
  const time = Date.parse(raw);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
