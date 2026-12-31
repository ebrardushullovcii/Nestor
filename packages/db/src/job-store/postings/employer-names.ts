import { UNSTATED } from "./locations";

import { normalizeText } from "./normalize-text";
import { hasUniquePostingTarget } from "./urls";

/**
 * The prefix every role key of one employer and title shares. A role key is
 * this prefix plus the job id, so one role can name several saved jobs and a
 * key range finds them all. Normalizes legal-form suffixes so "Proxify" and
 * "Proxify AB" share one employer role prefix.
 */
export function rolePrefix(company: string, title: string): string | null {
  const rawEmployer = normalizeText(company);
  const employer = employerName(company);
  const role = normalizeText(title);
  if (
    !rawEmployer ||
    !employer ||
    !role ||
    UNSTATED.has(rawEmployer) ||
    UNSTATED.has(role)
  )
    return null;
  return `role:${employer}|${role}|`;
}

/** One employer, or one side does not name it. */
// A legal form names how an employer is registered, not which employer it is:
// "CircuitHub" and "Circuithub Ltd" are one company.
const LEGAL_FORMS = new Set([
  "ag",
  "ab",
  "aps",
  "as",
  "asa",
  "bv",
  "co",
  "company",
  "corp",
  "corporation",
  "gmbh",
  "inc",
  "incorporated",
  "kg",
  "limited",
  "llc",
  "llp",
  "ltd",
  "nv",
  "oy",
  "oyj",
  "plc",
  "pty",
  "sa",
  "sarl",
  "sas",
  "se",
  "sl",
  "spa",
  "srl",
  "ug",
]);

const EMPLOYER_DESCRIPTORS = new Set([
  "operations",
  "research",
  "systems",
  "technologies",
]);

export function employerName(value: string, stripDescriptors = false): string {
  const words = normalizeText(value).split(" ").filter(Boolean);
  while (
    words.length > 1 &&
    (LEGAL_FORMS.has(words.at(-1)!) ||
      (stripDescriptors && EMPLOYER_DESCRIPTORS.has(words.at(-1)!)))
  ) {
    words.pop();
  }
  return words.join(" ");
}

export function sameEmployer(left: string, right: string): boolean {
  const [a, b] = [normalizeText(left), normalizeText(right)];
  if (!a || !b || UNSTATED.has(a) || UNSTATED.has(b) || a === b) return true;
  return employerName(left) === employerName(right);
}

/** Employer spellings on listings already linked to the same specific form. */
export function compatibleApplyTargetEmployer(
  left: string,
  right: string,
): boolean {
  if (sameEmployer(left, right)) return true;
  const a = employerName(left, true).replace(/[^\p{L}\p{N}]/gu, "");
  const b = employerName(right, true).replace(/[^\p{L}\p{N}]/gu, "");
  return a !== "" && a === b;
}

/** The end of a role prefix's key range: "|" is followed by "}". */
export const roleRangeEnd = (prefix: string) => `${prefix.slice(0, -1)}}`;

/**
 * Whether two applications that reached the same form `target` belong to
 * one employer, by the rule `sameApplyPosting` uses: a unique posting target
 * names one opening whatever each board calls its employer ("Helios" and
 * "Helios Operations Limited", or an agency and its client). A form without
 * a posting ID (a regional `/apply/europe` or an agency `/intake/shared-42`)
 * serves many employers, so it counts only for compatible employer names.
 * An unknown employer (null) never matches on such a form: the URL alone
 * cannot say whose answers or decisions these are.
 */
export function sameFormEmployer(
  target: string,
  left: string | null,
  right: string | null,
): boolean {
  if (hasUniquePostingTarget(target)) return true;
  return (
    left !== null &&
    right !== null &&
    compatibleApplyTargetEmployer(left, right)
  );
}
