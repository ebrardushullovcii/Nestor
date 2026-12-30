/**
 * A posting's employment type in words a person reads, not the board's
 * machine value: `fulltime_permanent` → "Full-time · Permanent",
 * `part_time` → "Part-time", `CONTRACT` → "Contract". Text that already
 * reads as words (has spaces or mixed case) is kept as written.
 */
const KNOWN_TERMS: Record<string, string> = {
  fulltime: "Full-time",
  full_time: "Full-time",
  "full-time": "Full-time",
  parttime: "Part-time",
  part_time: "Part-time",
  "part-time": "Part-time",
  permanent: "Permanent",
  temporary: "Temporary",
  temp: "Temporary",
  contract: "Contract",
  contractor: "Contractor",
  freelance: "Freelance",
  internship: "Internship",
  intern: "Internship",
  volunteer: "Volunteer",
  seasonal: "Seasonal",
  per_diem: "Per diem",
  perdiem: "Per diem",
  apprenticeship: "Apprenticeship",
  fixed_term: "Fixed-term",
  fixedterm: "Fixed-term",
  other: "Other",
};

function humanizeWord(word: string): string {
  const known = KNOWN_TERMS[word.toLowerCase()];
  if (known) return known;
  const lower = word.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

export function formatEmploymentType(
  value: string | null | undefined,
): string | null {
  const text = value?.trim();
  if (!text) return null;
  // Already written for people ("Full-time, permanent", "Contract to hire").
  const isMachineValue =
    /^[A-Za-z0-9_-]+$/u.test(text) &&
    (text.includes("_") ||
      text === text.toLowerCase() ||
      text === text.toUpperCase());
  if (!isMachineValue) return text;

  const lower = text.toLowerCase();
  const whole = KNOWN_TERMS[lower];
  if (whole) return whole;

  // Known compound terms first (`full_time`, `per_diem`), then each part.
  const parts: string[] = [];
  const tokens = lower.split(/[_-]+/u).filter(Boolean);
  for (let index = 0; index < tokens.length; index += 1) {
    const pair =
      index + 1 < tokens.length
        ? KNOWN_TERMS[`${tokens[index]}_${tokens[index + 1]}`]
        : undefined;
    if (pair) {
      parts.push(pair);
      index += 1;
      continue;
    }
    parts.push(humanizeWord(tokens[index]!));
  }
  // Every part a known term reads as a list ("Full-time · Permanent");
  // otherwise the words read as one phrase ("Contract to hire").
  const allKnown = tokens.every(
    (token, index) =>
      KNOWN_TERMS[token] !== undefined ||
      KNOWN_TERMS[`${tokens[index - 1]}_${token}`] !== undefined ||
      KNOWN_TERMS[`${token}_${tokens[index + 1]}`] !== undefined,
  );
  if (allKnown) return parts.join(" · ");
  const phrase = tokens.join(" ");
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}
