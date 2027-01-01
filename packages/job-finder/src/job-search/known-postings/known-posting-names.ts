export const UNSTATED = new Set([
  "company not stated",
  "company not stated on card",
  "location not stated",
  "location not stated on card",
  "title not stated",
]);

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

export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .trim();
}

/** Placeholder text from a partial listing cannot name a saved site. */
export function hasListingName(value: string): boolean {
  const name = normalizeText(value);
  return name !== "" && !UNSTATED.has(name);
}

export function employerName(value: string): string {
  const words = normalizeText(value).split(" ").filter(Boolean);
  while (words.length > 1 && LEGAL_FORMS.has(words.at(-1)!)) {
    words.pop();
  }
  return words.join(" ");
}

export function sameEmployer(left: string, right: string): boolean {
  const [a, b] = [normalizeText(left), normalizeText(right)];
  if (!a || !b || UNSTATED.has(a) || UNSTATED.has(b) || a === b) return true;
  return employerName(left) === employerName(right);
}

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
  ) {
    return null;
  }
  return `role:${employer}|${role}|`;
}

export function roleRangeEnd(prefix: string): string {
  return `${prefix.slice(0, -1)}}`;
}

export function browserCardTitleMatches(
  cardTitle: string,
  storedTitle: string,
  storedCompany: string,
): boolean {
  const normCard = normalizeText(cardTitle);
  const normStored = normalizeText(storedTitle);
  if (!normCard || !normStored) return false;
  if (normCard === normStored) return true;
  // Boards sometimes append "at <Company>" on listing cards (e.g. "Game Engineer at Spawn").
  const prefix = `${normStored} at `;
  if (normCard.startsWith(prefix) && hasListingName(storedCompany)) {
    const trailingCompany = normCard.slice(prefix.length).trim();
    if (trailingCompany && sameEmployer(storedCompany, trailingCompany)) {
      return true;
    }
  }
  return false;
}
