import { formatEmployerLabelFromSlug } from "./job-finder-intelligence";

const EMPLOYER_ABSENCE_LABEL_PATTERN = /^employer not stated$/i;

/**
 * Infers an employer label from `/company/{slug}/…` listing URLs so stored
 * absence placeholders can improve when the URL still carries the slug.
 */
export function inferEmployerFromCanonicalUrl(
  canonicalUrl: string,
): string | null {
  const raw = canonicalUrl.trim();
  if (!raw) {
    return null;
  }

  try {
    const parsed = new URL(raw);
    const segments = parsed.pathname
      .split("/")
      .map((segment) => decodeURIComponent(segment).trim())
      .filter(Boolean);
    const companyIndex = segments.findIndex(
      (segment) => segment.toLowerCase() === "company",
    );
    if (companyIndex < 0) {
      return null;
    }

    const slug = segments[companyIndex + 1];
    if (!slug || !/[a-z\p{L}]/iu.test(slug)) {
      return null;
    }

    const rest = segments.slice(companyIndex + 2);
    // Company hubs themselves are not employers-of-record for a posting row.
    if (
      rest.length === 0 ||
      (rest.length === 1 && rest[0]?.toLowerCase() === "jobs")
    ) {
      return null;
    }

    return formatEmployerLabelFromSlug(slug);
  } catch {
    return null;
  }
}

export function isEmployerAbsenceLabel(
  value: string | null | undefined,
): boolean {
  return EMPLOYER_ABSENCE_LABEL_PATTERN.test((value ?? "").trim());
}
