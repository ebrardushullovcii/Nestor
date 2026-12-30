/**
 * Renderer-safe employer/location formatting for discovery and shortlist cards.
 * Absence placeholders stay out of the visible meta line; `/company/{slug}/…`
 * URLs can still recover an employer when the stored company is a placeholder.
 */

import { formatEmployerLabelFromSlug } from "@nestor/contracts";

const EMPLOYER_ABSENCE_LABEL_PATTERN = /^employer not stated$/i;
const LOCATION_ABSENCE_LABEL_PATTERN = /^location not stated$/i;

export function isEmployerAbsenceLabel(
  value: string | null | undefined,
): boolean {
  return EMPLOYER_ABSENCE_LABEL_PATTERN.test((value ?? "").trim());
}

export function isLocationAbsenceLabel(
  value: string | null | undefined,
): boolean {
  return LOCATION_ABSENCE_LABEL_PATTERN.test((value ?? "").trim());
}

export function inferEmployerFromCanonicalUrl(
  canonicalUrl: string | null | undefined,
): string | null {
  const raw = (canonicalUrl ?? "").trim();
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
