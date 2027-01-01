import { type ResumeImportFieldCandidate } from "@nestor/contracts";

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function recordFieldText(value: unknown, key: string): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return "";
  }
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string"
    ? field.trim().toLowerCase().replace(/\s+/g, " ").replace(/\/+$/, "")
    : "";
}

/** Two reads of the same language, link, project or certificate. */
export function sameRecordField(
  left: unknown,
  right: unknown,
  key: string,
): boolean {
  const leftText = recordFieldText(left, key);
  const rightText = recordFieldText(right, key);
  return leftText.length > 0 && leftText === rightText;
}

export function toStringArray(value: unknown): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? splitListString(trimmed) : [];
  }

  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .flatMap((entry) =>
      typeof entry === "string" ? splitListString(entry.trim()) : [],
    )
    .filter(Boolean);
}

export function toCandidateListValues(
  candidate: Pick<ResumeImportFieldCandidate, "target" | "value">,
): string[] {
  if (
    candidate.target.key === "locations" ||
    candidate.target.key === "targetRoles"
  ) {
    const entries =
      typeof candidate.value === "string"
        ? [candidate.value]
        : Array.isArray(candidate.value)
          ? candidate.value.filter(
              (entry): entry is string => typeof entry === "string",
            )
          : [];

    return entries.map((entry) => entry.trim()).filter(Boolean);
  }

  return toStringArray(candidate.value);
}

export function toNarrativeStringArray(value: unknown): string[] {
  const entries =
    typeof value === "string"
      ? [value]
      : Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === "string")
        : [];

  return (
    entries
      .flatMap((entry) => entry.split(/\r?\n\s*(?=(?:[-*•·▪◦‣]|\d+[.)])\s+)/u))
      // Split only explicit bullet boundaries. Sentences within one source
      // accomplishment carry its context and result together.
      .flatMap((entry) => entry.split(/\s+[•·▪◦‣]\s+/u))
      .map((entry) => entry.trim().replace(/^(?:[-*•·▪◦‣]\s+|\d+[.)]\s+)/u, ""))
      .map((entry) => entry.replace(/\s*\r?\n\s*/gu, " "))
      .filter(Boolean)
  );
}

export function stripImportFormatting(value: string): string {
  return value
    .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
    .replace(/(?<!\w)([*_])([^\n]+?)\1(?!\w)/g, "$2")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

export function cleanImportedValue(value: unknown): unknown {
  if (typeof value === "string") return stripImportFormatting(value);
  if (Array.isArray(value)) return value.map(cleanImportedValue);
  if (isObject(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        cleanImportedValue(entry),
      ]),
    );
  return value;
}

export function splitImportedSkills(value: string): string[] {
  return splitListString(value)
    .flatMap((entry) => {
      const match = entry.match(/^([^()]+)\(([^()]*)\)$/);
      return match
        ? [match[1]?.trim() ?? "", ...splitListString(match[2] ?? "")]
        : [entry];
    })
    .filter(Boolean);
}

function splitListString(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === "(") depth += 1;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && /[,;|•]/.test(char ?? "")) {
      parts.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(value.slice(start).trim());
  return parts.filter(Boolean);
}
