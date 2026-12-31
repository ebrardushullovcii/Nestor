import { normalizeText } from "./normalize-text";

/** Our own stand-ins for an unknown employer or title; they name nobody. */
export const UNSTATED = new Set([
  "company not stated",
  "company not stated on card",
  "title not stated",
]);

const UNSTATED_LOCATIONS = new Set([
  "location not stated",
  "not stated",
  "unknown",
  "n a",
  "none",
]);

const BROAD_LOCATION_TOKENS = new Set([
  "remote",
  "anywhere",
  "worldwide",
  "global",
  "world",
  "international",
  "distributed",
  "fully",
  "in",
  "the",
  "of",
  "from",
  "work",
  "time",
  "zone",
  "timezone",
  "hours",
  "hour",
  "hrs",
  "cet",
  "cest",
  "gmt",
  "utc",
  "est",
  "edt",
  "pst",
  "pdt",
  "cst",
  "mst",
  "bst",
  "eet",
  "eest",
  "wet",
  "ist",
  "aest",
  "emea",
  "apac",
  "latam",
  "americas",
  "europe",
  "eu",
  "eea",
  "north",
  "south",
  "central",
  "east",
  "west",
  "america",
  "and",
  "or",
  "nearby",
  "plus",
  "minus",
  "within",
  "+",
]);

function normalizeLocationKey(value: string): string {
  return normalizeText(value);
}

function specificLocationTokens(value: string): string[] {
  const normalized = normalizeLocationKey(value);
  if (!normalized || UNSTATED_LOCATIONS.has(normalized)) return [];
  return normalized
    .split(" ")
    .filter(
      (token) =>
        token.length > 0 &&
        !/^\d+$/u.test(token) &&
        !BROAD_LOCATION_TOKENS.has(token),
    );
}

/**
 * True when two listings' locations are compatible for generic-portal or
 * agency-alias collapse. Distinct specific places (e.g. Berlin vs London)
 * never collapse together when they only share a generic `/apply` portal.
 */
export function locationsCompatibleForPortalCollapse(
  left: string,
  right: string,
): boolean {
  const a = normalizeLocationKey(left);
  const b = normalizeLocationKey(right);
  if (!a || !b || UNSTATED_LOCATIONS.has(a) || UNSTATED_LOCATIONS.has(b)) {
    return true;
  }
  if (a === b) return true;
  const tokensA = specificLocationTokens(left);
  const tokensB = specificLocationTokens(right);
  if (tokensA.length === 0 && tokensB.length === 0) return true;
  if (tokensA.length === 0 || tokensB.length === 0) return false;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  const [shorter, longer] =
    setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const token of shorter) {
    if (!longer.has(token)) return false;
  }
  return true;
}

export function distinctSpecificPlaces(left: string, right: string): boolean {
  return (
    specificLocationTokens(left).length > 0 &&
    specificLocationTokens(right).length > 0 &&
    !locationsCompatibleForPortalCollapse(left, right)
  );
}
