import { type ResumeImportFieldCandidate } from "@nestor/contracts";
import { normalizeText } from "../../shared/job-finder-text-and-ids";

export interface ResumeIdentityValues {
  fullName: string | null;
  email: string | null;
  phone: string | null;
  location: string | null;
}

const nonNamePhrasePattern =
  /\b(?:about(?:\s+me)?|summary|profile|skills?|experience|education|language\s+skills|work\s+experience|software|engineer(?:ing)?|developer|designer|manager|director|analyst|consultant|specialist|architect|technical|product|platform|frontend|front[- ]end|backend|back[- ]end|full[- ]stack|staff|senior|principal|lead|head|chief|associate|junior|intern|recruiter|marketing|sales|operations|finance|legal|customer|success|quality|security|cloud|devops|data|mobile|web|project|program)\b/iu;

const identityNameTokenPattern = /^\p{Lu}[\p{L}\p{M}.'’ʼ-]*$/u;

const identityNameLinePattern =
  /^\p{L}[\p{L}\p{M}.'’ʼ-]*(?:\s+\p{L}[\p{L}\p{M}.'’ʼ-]*)+$/u;

export function clean(value: string | null | undefined): string | null {
  const normalized = value?.trim() ?? "";
  return normalized || null;
}

export function comparable(value: string | null | undefined): string {
  return (
    value
      ?.normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLocaleLowerCase()
      .replace(/[.,]/g, "")
      .replace(/\s+/g, " ")
      .trim() ?? ""
  );
}

export function comparableEmail(value: string | null | undefined): string {
  return normalizeText(value ?? "");
}

export function comparablePhone(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

/** Derive only missing parts. A supplied given or family name can span words. */
export function deriveResumeNameParts(
  fullName: string | null,
  known: { firstName?: string | null; lastName?: string | null } = {},
) {
  const parts = fullName?.trim().split(/\s+/u).filter(Boolean) ?? [];
  const givenCount = known.firstName?.trim().split(/\s+/u).length ?? 1;
  const familyCount = known.lastName?.trim().split(/\s+/u).length ?? 1;
  const middle = parts.slice(
    givenCount,
    Math.max(0, parts.length - familyCount),
  );
  return {
    firstName:
      known.firstName ??
      (parts.length > familyCount || !known.lastName
        ? (parts[0] ?? null)
        : null),
    middleName: middle.length ? middle.join(" ") : null,
    lastName:
      known.lastName ??
      (parts.length > givenCount ? (parts.at(-1) ?? null) : null),
  };
}

export function isLikelyPersonNamePart(value: string): boolean {
  const trimmed = value.trim();

  return (
    Boolean(trimmed) &&
    !nonNamePhrasePattern.test(trimmed) &&
    (identityNameTokenPattern.test(trimmed) || /^\p{Lu}{2,}$/u.test(trimmed))
  );
}

export function isLikelyPersonName(value: string): boolean {
  const trimmed = value.trim().replace(/\s+/g, " ");

  if (
    !trimmed ||
    trimmed.length > 48 ||
    /[@\d]|https?:\/\//i.test(trimmed) ||
    nonNamePhrasePattern.test(trimmed)
  ) {
    return false;
  }

  const parts = trimmed.split(/\s+/).filter(Boolean);
  return (
    parts.length >= 2 &&
    parts.length <= 4 &&
    identityNameLinePattern.test(trimmed) &&
    parts.every(isLikelyPersonNamePart)
  );
}

/**
 * The person's name as it appears at the start of a header line, or null.
 *
 * Two rules that the plain line test lacked: every word must look like a name
 * part (capitalised, so a sentence tail such as "at scale." is never a name),
 * and a two-column header that the text extractor flattened into one line
 * ("Owen Mercer Tampa, FL") still yields the leading name rather than being
 * rejected for the trailing location.
 */
function extractIdentityNameFromLine(line: string): string | null {
  const value = line.trim().replace(/\s+/g, " ");
  if (!value || value.length > 100 || /[@]|https?:\/\//i.test(value)) {
    return null;
  }

  if (
    /^(about|summary|profile|skills|experience|education|projects?|certifications?|contact|work history|professional summary)\b/i.test(
      value,
    )
  ) {
    return null;
  }
  // A document title ("Online Resume Sample", "Curriculum Vitae") is not the
  // person's name; reading it as one raised a false identity warning.
  if (/\b(r[eé]sum[eé]|cv|curriculum vitae)\b/iu.test(value)) {
    return null;
  }

  // Cut at the first token that cannot be part of a name: a digit, a pipe,
  // a bullet, a lowercase word. A token carrying a trailing comma belongs to
  // what follows it ("Tampa, FL"), so it ends the name and is not part of it.
  const words = value.split(" ");
  const nameWords: string[] = [];
  for (const word of words) {
    if (/[|•·]$/u.test(word)) {
      const bare = word.replace(/[|•·]+$/u, "");
      if (bare && isLikelyPersonNamePart(bare)) {
        nameWords.push(bare);
      }
      break;
    }
    if (/,$/u.test(word)) {
      break;
    }
    if (!isLikelyPersonNamePart(word)) {
      break;
    }
    nameWords.push(word);
    if (nameWords.length === 4) {
      break;
    }
  }
  if (nameWords.length < 2) {
    return null;
  }
  // A name never ends in a bare period unless it is an initial ("J.").
  const last = nameWords[nameWords.length - 1] ?? "";
  if (/\.$/u.test(last) && last.length > 2) {
    return null;
  }
  const candidate = nameWords.join(" ");
  return isLikelyPersonName(candidate) ? candidate : null;
}

function candidateEvidencePriority(
  candidate: ResumeImportFieldCandidate,
): number {
  switch (candidate.sourceKind) {
    case "parser_literal":
      return 4;
    case "model_identity_summary":
      return 3;
    case "model_experience":
    case "model_background":
      return 2;
    case "vision_omni":
      return 1;
    default:
      return 0;
  }
}

function candidateSourceName(
  candidates: readonly ResumeImportFieldCandidate[],
): string | null {
  const nameCandidates = candidates
    .filter(
      (candidate) =>
        candidate.target.section === "identity" &&
        candidate.target.key === "fullName" &&
        typeof candidate.value === "string" &&
        isLikelyPersonName(candidate.value),
    )
    .sort((left, right) => {
      const priorityDelta =
        candidateEvidencePriority(right) - candidateEvidencePriority(left);
      if (priorityDelta !== 0) {
        return priorityDelta;
      }

      const evidenceDelta =
        right.sourceBlockIds.length - left.sourceBlockIds.length;
      if (evidenceDelta !== 0) {
        return evidenceDelta;
      }

      return (
        (right.confidenceBreakdown?.overall ?? right.confidence) -
        (left.confidenceBreakdown?.overall ?? left.confidence)
      );
    });
  const nameCandidate = nameCandidates[0];

  return typeof nameCandidate?.value === "string"
    ? nameCandidate.value.trim()
    : null;
}

function candidateSourceEmail(
  candidates: readonly ResumeImportFieldCandidate[],
): string | null {
  const emailCandidates = candidates
    .filter(
      (candidate) =>
        ["contact", "application_identity"].includes(
          candidate.target.section,
        ) &&
        ["email", "preferredEmail"].includes(candidate.target.key) &&
        typeof candidate.value === "string" &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate.value.trim()),
    )
    .sort((left, right) => {
      const priorityDelta =
        candidateEvidencePriority(right) - candidateEvidencePriority(left);
      if (priorityDelta !== 0) {
        return priorityDelta;
      }

      return (
        (right.confidenceBreakdown?.overall ?? right.confidence) -
        (left.confidenceBreakdown?.overall ?? left.confidence)
      );
    });
  const emailCandidate = emailCandidates[0];

  return typeof emailCandidate?.value === "string"
    ? emailCandidate.value.trim()
    : null;
}

export function extractCanonicalResumeIdentity(
  text: string | null | undefined,
  candidates: readonly ResumeImportFieldCandidate[] = [],
  sourceIdentity?: { fullName: string | null; email: string | null },
): Partial<ResumeIdentityValues> {
  if (sourceIdentity) {
    return {
      ...(sourceIdentity.fullName ? { fullName: sourceIdentity.fullName } : {}),
      ...(sourceIdentity.email ? { email: sourceIdentity.email } : {}),
    };
  }
  const candidateName = candidateSourceName(candidates);
  const candidateEmail = candidateSourceEmail(candidates);

  if (!text?.trim()) {
    return {
      ...(candidateName ? { fullName: candidateName } : {}),
      ...(candidateEmail ? { email: candidateEmail } : {}),
    };
  }

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const email = text.match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i)?.[0];
  const name =
    candidateName ??
    lines
      .map((line) => extractIdentityNameFromLine(line))
      .find((extracted): extracted is string => extracted !== null) ??
    null;
  const sourceEmail = candidateEmail ?? email ?? null;

  return {
    ...(name ? { fullName: name } : {}),
    ...(sourceEmail ? { email: sourceEmail } : {}),
  };
}
