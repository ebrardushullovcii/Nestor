import { dayName } from "@renderer/lib/day-names";

/** A day inside sentences such as “Imported today” or “Deleted on Jan 4”. */
export function profileDayLabel(value: string, absolutePrefix = ""): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const label = dayName(date, new Date());
  if (label === "Today" || label === "Tomorrow" || label === "Yesterday")
    return label.toLowerCase();
  return absolutePrefix + label;
}
