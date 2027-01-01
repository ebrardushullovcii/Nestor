import {
  canonicalCountryName,
  isUnstatedLocation,
  type ParsedPlace,
  parseLocation,
  ISO2_TO_COUNTRY,
} from "./parse-posting-location";
import { browserCardWorkModesMatch } from "../posting-reads/browser-card-work-modes";

function isOrderedWordAnchoredSubsequence(abbr: string, full: string): boolean {
  const words = full.split(" ").filter(Boolean);
  for (let w = 0; w < words.length; w += 1) {
    if (!words[w]!.startsWith(abbr[0]!)) continue;
    const tail = words.slice(w).join(" ");
    let cursor = 0;
    let matched = true;
    for (const ch of abbr) {
      const found = tail.indexOf(ch, cursor);
      if (found < 0) {
        matched = false;
        break;
      }
      cursor = found + 1;
    }
    if (matched) return true;
  }
  return false;
}

function regionSegmentsMatch(left: string, right: string): boolean {
  if (left === right) return true;
  const leftIsCode = /^[a-z]{2,3}$/u.test(left);
  const rightIsCode = /^[a-z]{2,3}$/u.test(right);
  if (leftIsCode === rightIsCode) return false;
  const abbr = leftIsCode ? left : right;
  const full = leftIsCode ? right : left;
  if (full.length < 4) return false;
  if (isOrderedWordAnchoredSubsequence(abbr, full)) return true;
  // ISO 3166-2 `<initial>P` province codes (e.g. "GP" for "Gauteng [Province]").
  if (
    abbr.length === 2 &&
    abbr[1] === "p" &&
    full.split(" ").some((word) => word.startsWith(abbr[0]!))
  ) {
    return true;
  }
  return false;
}

function countrySegmentsMatch(
  left: string,
  leftRaw: string,
  right: string,
  rightRaw: string,
): boolean {
  if (left === right) return true;
  const leftCountry =
    canonicalCountryName(left) ?? ISO2_TO_COUNTRY.get(leftRaw) ?? null;
  const rightCountry =
    canonicalCountryName(right) ?? ISO2_TO_COUNTRY.get(rightRaw) ?? null;
  return leftCountry !== null && leftCountry === rightCountry;
}

function placeMatches(card: ParsedPlace, stored: ParsedPlace): boolean {
  const c = card.parts;
  const s = stored.parts;
  if (c.length === s.length && c.every((part, idx) => part === s[idx])) {
    return true;
  }
  // 1-part card place ("London" from "In office • London", or "GB" / "United Kingdom").
  if (c.length === 1) {
    return singlePlaceMatches(card, stored);
  }
  // 2-part card vs 2-part stored ("London, GB" vs "London, United Kingdom", "San Francisco, CA" vs "San Francisco, California").
  if (c.length === 2 && s.length === 2) {
    return (
      c[0] === s[0] &&
      (countrySegmentsMatch(c[1]!, card.rawLast, s[1]!, stored.rawLast) ||
        regionSegmentsMatch(card.rawLast, stored.rawLast))
    );
  }
  // 2-part card [city, country|region] vs 3-part stored [city, region, country].
  if (c.length === 2 && s.length === 3) {
    return (
      c[0] === s[0] &&
      (countrySegmentsMatch(c[1]!, card.rawLast, s[2]!, stored.rawLast) ||
        regionSegmentsMatch(card.rawLast, s[1]!))
    );
  }
  // 3-part card [city, region, country] vs 2-part stored [city, country|region] OR [region, country].
  if (c.length === 3 && s.length === 2) {
    return fullPlaceMatchesShorter(card, stored);
  }
  // 3-part card vs 3-part stored: same city + country + matching region/abbreviation.
  if (c.length === 3 && s.length === 3) {
    return (
      c[0] === s[0] &&
      countrySegmentsMatch(c[2]!, card.rawLast, s[2]!, stored.rawLast) &&
      regionSegmentsMatch(c[1]!, s[1]!)
    );
  }
  // Longer geographic tuples: match if city+country match or stored suffix (>=2 parts) matches card tail.
  if (c.length > 3 || s.length > 3) {
    return longerPlaceMatches(card, stored);
  }
  return false;
}

export function browserCardLocationMatches(
  cardLocation: string,
  storedLocation: string,
  storedWorkModes: number,
): boolean {
  if (isUnstatedLocation(storedLocation)) return false;
  const card = parseLocation(cardLocation);
  const stored = parseLocation(storedLocation);
  if (!browserCardWorkModesMatch(card, stored, storedWorkModes)) return false;

  if (card.places.length === 0) {
    if (card.isBroadRemote) {
      return (
        (stored.hasRemote || stored.isBroadRemote) && stored.places.length === 0
      );
    }
    if (card.hasRemote) {
      return stored.hasRemote || stored.isBroadRemote;
    }
    if (card.hasOnsiteOrHybrid) {
      return stored.places.length > 0 || stored.hasOnsiteOrHybrid;
    }
    return false;
  }

  if (stored.places.length === 0) {
    return false;
  }

  return card.places.every((cardPlace) =>
    stored.places.some((storedPlace) => placeMatches(cardPlace, storedPlace)),
  );
}

function singlePlaceMatches(card: ParsedPlace, stored: ParsedPlace): boolean {
  const c = card.parts;
  const s = stored.parts;
  const only = c[0]!;
  if (s.length === 1) {
    return (
      only === s[0] ||
      countrySegmentsMatch(only, card.rawLast, s[0]!, stored.rawLast)
    );
  }
  if (only === s[0]) return true;
  if (
    card.country !== null &&
    stored.country !== null &&
    card.country === stored.country
  ) {
    return true;
  }
  return false;
}

function fullPlaceMatchesShorter(
  card: ParsedPlace,
  stored: ParsedPlace,
): boolean {
  const c = card.parts;
  const s = stored.parts;
  if (
    c[0] === s[0] &&
    (countrySegmentsMatch(c[2]!, card.rawLast, s[1]!, stored.rawLast) ||
      regionSegmentsMatch(c[1]!, stored.rawLast))
  ) {
    return true;
  }
  // Card adds city to stored [region, country] (e.g. "London, England, United Kingdom" vs "England, United Kingdom").
  if (
    regionSegmentsMatch(c[1]!, s[0]!) &&
    countrySegmentsMatch(c[2]!, card.rawLast, s[1]!, stored.rawLast)
  ) {
    return true;
  }
  return false;
}

function longerPlaceMatches(card: ParsedPlace, stored: ParsedPlace): boolean {
  const c = card.parts;
  const s = stored.parts;
  if (
    c[0] === s[0] &&
    card.country !== null &&
    card.country === stored.country
  ) {
    return true;
  }
  if (
    s.length >= 2 &&
    c.length > s.length &&
    s.every((part, idx) => c[c.length - s.length + idx] === part)
  ) {
    return true;
  }
  return false;
}
