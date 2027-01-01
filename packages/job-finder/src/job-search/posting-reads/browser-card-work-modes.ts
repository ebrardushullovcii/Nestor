import { type ListingCard } from "@nestor/contracts";
import { normalizeText } from "../known-postings/known-posting-names";
import {
  foldLocationText,
  canonicalCountryName,
  type ParsedPlace,
  type StatedWorkMode,
  type ParsedLocation,
  recordWorkModeToken,
  WORK_MODE_SEGMENT_RE,
  BROAD_REMOTE_PLACE_RE,
  LEADING_WORK_MODE_RE,
  TRAILING_WORK_MODE_RE,
  ISO2_TO_COUNTRY,
} from "../known-postings/parse-posting-location";

const CARD_WORK_MODE_LABEL_RE =
  /^(?:work\s*mode|workplace(?:\s+type)?|location|work\s+arrangement|work\s+type|schedule|setting)\s*:\s*/iu;

const CARD_TEXT_REMOTE_PHRASE_RE =
  /(?<!\b(?:no|not|non)\s+)\b(?:(?:fully|100%)\s+remote|remote[- ](?:only|first)|work\s+from\s+home|wfh|telecommute|remote\s+(?:role|position|job|work|friendly|possible|option|eligible))\b/iu;

const CARD_TEXT_HYBRID_PHRASE_RE =
  /(?<!\b(?:no|not|non)\s+)\bhybrid\s+(?:role|position|job|work|model|schedule|working|environment|policy|office)\b/iu;

const CARD_TEXT_ONSITE_PHRASE_RE =
  /(?<!\b(?:no|not|non)\s+)\b(?:on[- ]?site|onsite|in[- ]?office)\b/iu;

const BROAD_REGION_NAMES = new Set([
  "europe",
  "emea",
  "americas",
  "north america",
  "south america",
  "latin america",
  "latam",
  "apac",
  "asia",
  "eu",
  "eea",
  "uk",
  "usa",
  "us",
]);

function isKnownPlaceRemainder(
  remainder: string,
  storedPlaces: readonly ParsedPlace[],
): boolean {
  if (!remainder) return false;
  if (
    canonicalCountryName(remainder) !== null ||
    ISO2_TO_COUNTRY.has(remainder) ||
    BROAD_REGION_NAMES.has(remainder)
  ) {
    return true;
  }
  return storedPlaces.some((place) =>
    place.parts.some((part) => part === remainder),
  );
}

/**
 * Work modes stated in `card.text` outside the title and employer lines
 * (standalone badges/segments, labeled mode lines, `<mode> <place>` segments,
 * and explicit work-mode phrases), so work-mode changes appearing only in
 * `card.text` while `locationHint` stays a bare city/country trigger a refresh.
 */
export function extractCardTextWorkModes(
  card: ListingCard,
  storedLocation: ParsedLocation,
): Set<StatedWorkMode> {
  const modes = new Set<StatedWorkMode>();
  const titleNorm = normalizeText(card.title);
  const companyNorm = card.companyHint?.trim()
    ? normalizeText(card.companyHint)
    : "";
  for (const rawLine of card.text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const lineNorm = normalizeText(trimmed);
    if (
      !lineNorm ||
      lineNorm === titleNorm ||
      (companyNorm && lineNorm === companyNorm)
    ) {
      continue;
    }
    const line = trimmed.replace(CARD_WORK_MODE_LABEL_RE, "").trim();
    if (!line) continue;
    const lineState: Pick<
      ParsedLocation,
      "hasRemote" | "hasOnsiteOrHybrid" | "modes"
    > = {
      hasRemote: false,
      hasOnsiteOrHybrid: false,
      modes: new Set(),
    };
    const chunks = line
      .replace(/[()]+/gu, " • ")
      .split(/(?:[;•·|/–—]+|\s+-\s+|,)/u);
    for (const rawChunk of chunks) {
      recordCardChunkWorkMode(rawChunk, storedLocation, lineState);
    }
    if (CARD_TEXT_REMOTE_PHRASE_RE.test(line)) {
      lineState.modes.add("remote");
    }
    if (CARD_TEXT_HYBRID_PHRASE_RE.test(line)) {
      lineState.modes.add("hybrid");
    }
    // A hybrid schedule note ("Hybrid (2 days in office)") describes hybrid,
    // not a shift to pure on-site work.
    if (
      !lineState.modes.has("hybrid") &&
      CARD_TEXT_ONSITE_PHRASE_RE.test(line)
    ) {
      lineState.modes.add("onsite");
    }
    for (const mode of lineState.modes) modes.add(mode);
  }
  return modes;
}

/**
 * True when every work mode the card names is one the saved posting already
 * had (from its saved location text or saved work modes). A place-only saved
 * location with no saved mode reads as office-based, so a card that now says
 * remote or hybrid is a change, and so is a remote posting whose card now says
 * on-site or hybrid.
 */
export function browserCardWorkModesMatch(
  card: Pick<ParsedLocation, "modes">,
  stored: ParsedLocation,
  storedWorkModes: number,
): boolean {
  if (card.modes.size === 0) return true;
  if (storedWorkModes & 8) return true;
  const storedModes = new Set(stored.modes);
  if (storedWorkModes & 1) storedModes.add("remote");
  if (storedWorkModes & 2) storedModes.add("hybrid");
  if (storedWorkModes & 4) storedModes.add("onsite");
  if (storedModes.size === 0) {
    if (stored.places.length === 0) return false;
    return !card.modes.has("remote") && !card.modes.has("hybrid");
  }
  return [...card.modes].every((mode) => storedModes.has(mode));
}

function recordCardChunkWorkMode(
  rawChunk: string,
  storedLocation: ParsedLocation,
  lineState: Pick<ParsedLocation, "hasRemote" | "hasOnsiteOrHybrid" | "modes">,
): void {
  const seg = foldLocationText(rawChunk);
  if (!seg) return;
  if (WORK_MODE_SEGMENT_RE.test(seg)) {
    recordWorkModeToken(seg, lineState);
    return;
  }
  if (BROAD_REMOTE_PLACE_RE.test(seg)) {
    lineState.modes.add("remote");
    return;
  }
  const leadMatch = LEADING_WORK_MODE_RE.exec(seg);
  if (leadMatch) {
    const remainder = seg.slice(leadMatch[0].length).trim();
    if (isKnownPlaceRemainder(remainder, storedLocation.places)) {
      recordWorkModeToken(leadMatch[0], lineState);
      return;
    }
  }
  const trailMatch = TRAILING_WORK_MODE_RE.exec(seg);
  if (trailMatch) {
    const remainder = seg.slice(0, seg.length - trailMatch[0].length).trim();
    if (isKnownPlaceRemainder(remainder, storedLocation.places)) {
      recordWorkModeToken(trailMatch[0], lineState);
    }
  }
}
