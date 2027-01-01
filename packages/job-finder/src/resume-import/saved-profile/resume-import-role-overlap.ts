import { canonicalizeRecordDateText } from "../record-identity/resume-record-identity";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import type {
  CandidateProfile,
  ResumeImportFieldCandidate,
} from "@nestor/contracts";
import { isObject } from "../workflow/resume-import-common";

/** A record date as a month count; a bare year spans its whole year. */
function recordMonth(value: unknown, edge: "start" | "end"): number | null {
  const text = canonicalizeRecordDateText(value);
  const match = text ? /^(\d{4})(?:-(\d{2}))?$/.exec(text) : null;
  if (!match) {
    return null;
  }
  const month = match[2] ? Number(match[2]) : edge === "start" ? 1 : 12;
  return Number(match[1]) * 12 + month - 1;
}

/** The months a role covers; null when its dates cannot be read. */
function roleSpan(value: {
  startDate?: unknown;
  endDate?: unknown;
  isCurrent?: unknown;
}): { start: number; end: number } | null {
  const start = recordMonth(value.startDate, "start");
  if (start === null) {
    return null;
  }
  const endText =
    typeof value.endDate === "string" ? value.endDate.trim().toLowerCase() : "";
  if (
    value.isCurrent === true ||
    endText === "present" ||
    endText === "current"
  ) {
    return { start, end: Number.POSITIVE_INFINITY };
  }
  const end = recordMonth(value.endDate, "end");
  return end === null ? null : { start, end };
}

const COMPANY_SUFFIX_WORDS = new Set([
  "inc",
  "ltd",
  "llc",
  "plc",
  "gmbh",
  "ag",
  "sa",
  "bv",
  "co",
  "corp",
  "corporation",
  "company",
  "limited",
]);

function companyWords(value: unknown): string {
  return typeof value === "string"
    ? normalizeText(value)
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .split(" ")
        .filter((word) => word && !COMPANY_SUFFIX_WORDS.has(word))
        .join(" ")
    : "";
}

function sameCompany(left: string, right: string): boolean {
  if (!left || !right) {
    return true;
  }
  return (
    left === right ||
    ` ${left} `.includes(` ${right} `) ||
    ` ${right} `.includes(` ${left} `)
  );
}

/**
 * True when a role the import read cannot be a saved role the person merged,
 * split or retitled: it has a company and readable dates, and no saved card
 * at that company covers any of those months. Anything unclear is treated as
 * an overlap, so it waits for review.
 */
export function overlapsNoSavedRole(
  profile: CandidateProfile,
  value: ResumeImportFieldCandidate["value"],
): boolean {
  if (!isObject(value)) {
    return false;
  }
  const company = companyWords(value.companyName);
  const span = roleSpan(value);
  if (!company || !span) {
    return false;
  }
  return profile.experiences.every((saved) => {
    if (!sameCompany(companyWords(saved.companyName), company)) {
      return true;
    }
    const savedSpan = roleSpan(saved);
    return (
      savedSpan !== null &&
      (savedSpan.end < span.start || span.end < savedSpan.start)
    );
  });
}
