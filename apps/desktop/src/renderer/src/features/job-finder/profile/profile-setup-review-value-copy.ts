import { isObjectRecord } from "./profile-setup-review-target-value";

function humanizeRecordFieldKey(key: string): string {
  switch (key) {
    case "schoolName":
      return "School name";
    case "companyName":
      return "Company";
    case "isCurrent":
      return "Current role";
    case "startDate":
      return "Start";
    case "endDate":
      return "End";
    case "fieldOfStudy":
      return "Field of study";
    case "interviewPreference":
      return "Interview preference";
    case "workMode":
      return "Where you worked at this job";
    case "dateEarned":
      return "Date earned";
    default:
      return (
        key.charAt(0).toUpperCase() +
        key
          .slice(1)
          .replace(/([A-Z])/g, " $1")
          .trim()
      );
  }
}

function humanizePrimitive(value: boolean | number): string {
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }

  return String(value);
}

export function summarizeValue(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return humanizePrimitive(value);
  }

  if (Array.isArray(value)) {
    const parts = value.flatMap((entry) => summarizeValue(entry) ?? []);
    return parts.length > 0 ? parts.join(", ") : null;
  }

  if (isObjectRecord(value)) {
    const parts = Object.entries(value).flatMap(([key, entry]) => {
      if (
        key === "id" ||
        key === "isDraft" ||
        key.endsWith("Id") ||
        key.endsWith("Ids")
      ) {
        return [];
      }

      const summary = summarizeValue(entry);
      return summary ? [`${humanizeRecordFieldKey(key)}: ${summary}`] : [];
    });

    return parts.length > 0 ? parts.join(" · ") : null;
  }

  return null;
}

/** Formats imported structured values for people instead of exposing serialized storage objects. */
export function formatProfileSetupReviewValue(value: unknown): string | null {
  if (typeof value !== "string") {
    return summarizeValue(value);
  }

  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) {
    return summarizeValue(value);
  }

  try {
    return summarizeValue(JSON.parse(trimmed)) ?? summarizeValue(value);
  } catch {
    return summarizeValue(value);
  }
}
