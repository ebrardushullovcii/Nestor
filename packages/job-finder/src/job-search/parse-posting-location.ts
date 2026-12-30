import { UNSTATED, normalizeText } from "./known-posting-names";

const LOCATION_TRUNCATION_BADGE_RE =
  /(?:^|[\s,•·|;/–—-]+)\+\s*\d+\s+more(?:\s+(?:locations?|places?|cities|offices?|regions?|countries))?\b/giu;

export const WORK_MODE_SEGMENT_RE =
  /^(?:(?:fully\s+|100%\s+)?remote(?:\s+only|\s+or\s+(?:in[- ]?office|on[- ]?site|onsite|hybrid))?|in[- ]?office|on[- ]?site|onsite|hybrid(?:\s+or\s+remote)?|work\s+from\s+home|wfh|telecommute|flexible|office)$/iu;

export const LEADING_WORK_MODE_RE =
  /^(?:(?:fully\s+|100%\s+)?remote(?:\s+only|\s+or\s+(?:in[- ]?office|on[- ]?site|onsite|hybrid))?|in[- ]?office|on[- ]?site|onsite|hybrid(?:\s+or\s+remote)?|work\s+from\s+home|wfh|telecommute|flexible)(?:\s+(?:in|at))?\s+/iu;

export const TRAILING_WORK_MODE_RE =
  /\s+(?:(?:fully\s+|100%\s+)?remote(?:\s+only)?|in[- ]?office|on[- ]?site|onsite|hybrid|work\s+from\s+home|wfh|telecommute|flexible|only)$/iu;

export const BROAD_REMOTE_PLACE_RE =
  /^(?:everywhere|anywhere|worldwide|global|all\s+locations|work\s+from\s+anywhere)$/iu;

export function foldLocationText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/&/gu, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const COUNTRY_NAME_ALIASES: Record<string, string> = {
  usa: "united states",
  "u s": "united states",
  "u s a": "united states",
  "united states of america": "united states",
  "u k": "united kingdom",
  "great britain": "united kingdom",
  britain: "united kingdom",
  "czech republic": "czechia",
  uae: "united arab emirates",
  holland: "netherlands",
  "hong kong sar china": "hong kong",
  "macao sar china": "macao",
};

const { ISO2_TO_COUNTRY, COUNTRY_NAMES } = (() => {
  const iso2 = new Map<string, string>();
  const names = new Set<string>(Object.values(COUNTRY_NAME_ALIASES));
  try {
    const display = new Intl.DisplayNames(["en"], { type: "region" });
    for (let first = 65; first <= 90; first += 1) {
      for (let second = 65; second <= 90; second += 1) {
        const code = String.fromCharCode(first, second);
        if (
          code === "ZZ" ||
          code === "UN" ||
          code === "EZ" ||
          code === "XA" ||
          code === "XB" ||
          code === "QO"
        ) {
          continue;
        }
        const resolved = display.of(code);
        if (
          !resolved ||
          resolved === code ||
          /Unknown Region|Pseudo|Outlying|United Nations|Eurozone/iu.test(
            resolved,
          )
        ) {
          continue;
        }
        const folded = foldLocationText(resolved);
        const canonical = COUNTRY_NAME_ALIASES[folded] ?? folded;
        iso2.set(code.toLowerCase(), canonical);
        names.add(canonical);
      }
    }
  } catch {
    // Fallback if ICU region data is unavailable in a minimal runtime.
  }
  return { ISO2_TO_COUNTRY: iso2, COUNTRY_NAMES: names };
})();

export function canonicalCountryName(folded: string): string | null {
  const aliased = COUNTRY_NAME_ALIASES[folded] ?? folded;
  if (COUNTRY_NAMES.has(aliased)) return aliased;
  return null;
}

export function isUnstatedLocation(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /^n\/a$/iu.test(trimmed)) return true;
  const norm = normalizeText(trimmed);
  return !norm || UNSTATED.has(norm);
}

export interface ParsedPlace {
  parts: string[];
  country: string | null;
  rawLast: string;
}

export type StatedWorkMode = "remote" | "hybrid" | "onsite";

export interface ParsedLocation {
  places: ParsedPlace[];
  hasRemote: boolean;
  isBroadRemote: boolean;
  hasOnsiteOrHybrid: boolean;
  /** Work modes the location text itself names. */
  modes: Set<StatedWorkMode>;
}

export function recordWorkModeToken(
  token: string,
  state: Pick<ParsedLocation, "hasRemote" | "hasOnsiteOrHybrid" | "modes">,
): void {
  if (/\b(?:remote|wfh|work\s+from\s+home|telecommute)\b/iu.test(token)) {
    state.hasRemote = true;
    state.modes.add("remote");
  }
  if (/\bhybrid\b/iu.test(token)) {
    state.hasOnsiteOrHybrid = true;
    state.modes.add("hybrid");
  }
  if (/\b(?:in[- ]?office|on[- ]?site|onsite|office)\b/iu.test(token)) {
    state.hasOnsiteOrHybrid = true;
    state.modes.add("onsite");
  }
}

export function parseLocation(raw: string): ParsedLocation {
  const result: ParsedLocation = {
    places: [],
    hasRemote: false,
    isBroadRemote: false,
    hasOnsiteOrHybrid: false,
    modes: new Set(),
  };
  if (isUnstatedLocation(raw)) return result;

  const withoutTruncation = raw
    .replace(LOCATION_TRUNCATION_BADGE_RE, " ")
    .replace(/[()]+/gu, ", ");

  const topChunks = withoutTruncation
    .split(/(?:[;•·|/\n–—]+|\s+-\s+)/u)
    .map((chunk) => chunk.trim())
    .filter(Boolean);

  const seenPlaces = new Set<string>();
  const pushPlace = (tuple: string[]) => {
    if (tuple.length === 0) return;
    const rawLast = tuple.at(-1)!;
    const lastFullCountry = canonicalCountryName(rawLast);
    const lastIsoCountry = lastFullCountry
      ? null
      : (ISO2_TO_COUNTRY.get(rawLast) ?? null);
    const country = lastFullCountry ?? lastIsoCountry;
    const parts = country ? [...tuple.slice(0, -1), country] : tuple;
    const dedupeKey = `${parts.join("|")}#${rawLast}`;
    if (seenPlaces.has(dedupeKey)) return;
    seenPlaces.add(dedupeKey);
    result.places.push({ parts, country, rawLast });
  };

  for (const chunk of topChunks) {
    if (isUnstatedLocation(chunk)) continue;
    const commaSegments = locationSegments(chunk, result);

    groupLocationSegments(commaSegments, pushPlace);
  }

  return result;
}

function locationSegments(chunk: string, result: ParsedLocation): string[] {
  const commaSegments: string[] = [];
  for (const rawSeg of chunk.split(",")) {
    let seg = foldLocationText(rawSeg);
    if (!seg || UNSTATED.has(seg)) continue;
    if (WORK_MODE_SEGMENT_RE.test(seg)) {
      recordWorkModeToken(seg, result);
      continue;
    }
    if (BROAD_REMOTE_PLACE_RE.test(seg)) {
      result.isBroadRemote = true;
      result.hasRemote = true;
      result.modes.add("remote");
      continue;
    }
    // Strip leading/trailing work-mode wrappers ("Remote Europe", "US Only", "Hybrid London").
    let changed = true;
    while (changed && seg) {
      changed = false;
      const leadMatch = LEADING_WORK_MODE_RE.exec(seg);
      if (leadMatch) {
        recordWorkModeToken(leadMatch[0], result);
        seg = seg.slice(leadMatch[0].length).trim();
        changed = true;
        continue;
      }
      const trailMatch = TRAILING_WORK_MODE_RE.exec(seg);
      if (trailMatch) {
        recordWorkModeToken(trailMatch[0], result);
        seg = seg.slice(0, seg.length - trailMatch[0].length).trim();
        changed = true;
      }
    }
    if (!seg || UNSTATED.has(seg)) continue;
    if (WORK_MODE_SEGMENT_RE.test(seg)) {
      recordWorkModeToken(seg, result);
      continue;
    }
    if (BROAD_REMOTE_PLACE_RE.test(seg)) {
      result.isBroadRemote = true;
      result.hasRemote = true;
      result.modes.add("remote");
      continue;
    }
    commaSegments.push(seg);
  }
  return commaSegments;
}

function groupLocationSegments(
  commaSegments: string[],
  pushPlace: (tuple: string[]) => void,
): void {
  let currentTuple: string[] = [];
  for (let i = 0; i < commaSegments.length; i += 1) {
    const seg = commaSegments[i]!;
    const fullCountry = canonicalCountryName(seg);
    if (fullCountry) {
      currentTuple.push(fullCountry);
      pushPlace(currentTuple);
      currentTuple = [];
      continue;
    }
    if (ISO2_TO_COUNTRY.has(seg)) {
      const next = commaSegments[i + 1];
      const nextIsFullCountry =
        next !== undefined && canonicalCountryName(next) !== null;
      const afterNext = commaSegments[i + 2];
      const nextIsTrailingIsoCountry =
        currentTuple.length >= 1 &&
        next !== undefined &&
        ISO2_TO_COUNTRY.has(next) &&
        (afterNext === undefined ||
          (canonicalCountryName(afterNext) === null &&
            !ISO2_TO_COUNTRY.has(afterNext)));
      if (nextIsFullCountry || nextIsTrailingIsoCountry) {
        // Sub-national region code followed by its country (e.g. "San Francisco, CA, United States",
        // "València, VC, Spain", "Johannesburg, GP, ZA").
        currentTuple.push(seg);
        continue;
      }
      currentTuple.push(seg);
      pushPlace(currentTuple);
      currentTuple = [];
      continue;
    }
    currentTuple.push(seg);
  }
  pushPlace(currentTuple);
}

export { ISO2_TO_COUNTRY };
