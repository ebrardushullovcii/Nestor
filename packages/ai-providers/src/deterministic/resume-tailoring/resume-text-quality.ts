/**
 * Purely typographic repair of dotted technology tokens carried out of an
 * extracted resume, where "ASP.NET Core" often arrives as "ASP .NET Core" and
 * a comma list arrives as "C#,.NET". A keyword-matching ATS reads those as
 * different tokens from the SKILLS block, which spells the same technology
 * canonically.
 *
 * This never adds, removes, or reinterprets a claim: it only closes a stray
 * space before a dotted suffix and opens a missing space after a comma. The
 * grounding comparison normalizes every non-alphanumeric run to a single
 * space, so the repaired text stays exactly as supported by saved evidence as
 * the text it replaces.
 */
export function normalizeTechnologyTokenSpacing(value: string): string {
  return (
    value
      // Only exact product names are closed up. A general "word + dotted
      // suffix" rule would also eat the ordinary space in "Migrated .NET
      // services", which is a different, correct token.
      .replace(/\b(ASP|VB)[ \t]+(\.NET)\b/gi, "$1$2")
      .replace(
        /\b(Node|Vue|Next|Nuxt|Nest|Ember|Backbone|Three)[ \t]+(\.js)\b/gi,
        "$1$2",
      )
      // A missing space after a comma between two words. The lookahead
      // excludes digits so thousands separators ("1,000") stay intact.
      .replace(/([A-Za-z#+)\]]|\d)[ \t]*,[ \t]*(?=[A-Za-z.#+])/g, "$1, ")
      .replace(/[ \t]{2,}/g, " ")
      .trim()
  );
}

export function tokenizeForQuality(value: string | null | undefined): string[] {
  return (value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export function isProfessionalResumeNarrative(
  value: string | null | undefined,
): boolean {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return false;
  }

  const hasFirstPersonVoice = /\b(?:i|i'm|i've|me|my|mine)\b/i.test(trimmed);
  const hasCareerChangeMeta =
    /\b(?:decid(?:e|ed|ing)|passion|return(?:ed|ing)?|transition(?:ed|ing)?\s+back)\b/i.test(
      trimmed,
    );
  const isLocationOnly =
    /^(?:remote|hybrid|onsite|on-site)(?:(?:\s+in)|\s*,)?\s*[a-z\s,-]+$/i.test(
      trimmed,
    );

  return !isLocationOnly && !(hasFirstPersonVoice && hasCareerChangeMeta);
}

export function shouldKeepExperienceSummary(input: {
  summary: string | null | undefined;
  bullets: readonly string[];
}): boolean {
  if (!isProfessionalResumeNarrative(input.summary)) {
    return false;
  }

  const tokens = tokenizeForQuality(input.summary);
  if (tokens.length === 0) {
    return false;
  }

  if (tokens.length >= 5) {
    return true;
  }

  return input.bullets.length === 0;
}

export function calculateQualityOverlap(
  left: string | null | undefined,
  right: string | null | undefined,
): number {
  const leftTokens = [...new Set(tokenizeForQuality(left))];
  const rightTokens = new Set(tokenizeForQuality(right));

  if (leftTokens.length === 0 || rightTokens.size === 0) {
    return 0;
  }

  const matched = leftTokens.filter((token) => rightTokens.has(token)).length;
  return matched / Math.max(Math.min(leftTokens.length, rightTokens.size), 1);
}

export function shouldKeepSupportingContext(
  value: string | null | undefined,
): boolean {
  return tokenizeForQuality(value).length >= 8;
}
