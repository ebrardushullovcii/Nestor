import { normalizeText } from "../../shared/job-finder-text-and-ids";
import type { ResumeImportFieldCandidate } from "@nestor/contracts";

type EducationCandidateFieldKind = "degree" | "fieldOfStudy" | "location";

function educationEvidenceTokens(value: string): string[] {
  const stopWords = new Set([
    "a",
    "an",
    "and",
    "at",
    "degree",
    "in",
    "of",
    "s",
    "the",
  ]);
  return normalizeText(value)
    .split(/\s+/)
    .map((token) =>
      token === "bachelors"
        ? "bachelor"
        : token === "masters"
          ? "master"
          : token,
    )
    .filter((token) => token.length > 1 && !stopWords.has(token));
}

export function normalizeSupportedEducationValue(
  candidate: ResumeImportFieldCandidate,
  value: unknown,
  kind: EducationCandidateFieldKind,
): string | null {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  const trimmed = value.trim();
  const evidenceText = candidate.evidenceText?.trim();
  if (evidenceText && kind === "location") {
    const evidenceTokens = new Set(educationEvidenceTokens(evidenceText));
    const valueTokens = educationEvidenceTokens(trimmed);
    if (
      valueTokens.length === 0 ||
      !valueTokens.every((token) => evidenceTokens.has(token))
    ) {
      return null;
    }
  }

  const normalized = normalizeText(trimmed);
  const degreeMarker =
    /\b(?:associate|associates|bachelor|bachelors|master|masters|doctor|doctorate|phd|degree|diploma|certificate|bsc|bba|msc|mba|ba|bs|ma|ms)\b/;

  if (kind === "degree") {
    return trimmed;
  }

  if (kind === "fieldOfStudy") {
    const firstToken = normalized.split(/\s+/)[0] ?? "";
    return degreeMarker.test(firstToken) ? null : trimmed;
  }

  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (
    trimmed.length > 80 ||
    tokens.length > 8 ||
    /[@\d]|https?:\/\//i.test(trimmed) ||
    /\b(?:bachelor|master|degree|computer|science|engineering|business|administration|technology|studies)\b/.test(
      normalized,
    )
  ) {
    return null;
  }

  return trimmed;
}
