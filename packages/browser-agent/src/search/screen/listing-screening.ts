import type {
  CandidateProfile,
  JobSearchPreferences,
  ListingCard,
  RoleScreenWorkPlaces,
  SavedFitAnswer,
  SavedOptionFallback,
} from "@nestor/contracts";
import {
  buildSharedEligibilityGuidance,
  candidateZoneOffsets,
} from "../../shared-eligibility";
import { workEligibilityForModel } from "../shared/person-eligibility";
import { atsProviderForUrl } from "../feeds/public-boards";

/** Lossless per-batch dictionary: repeated lines occur once, including empty lines. */
export function encodeScreeningEvidence(
  rows: readonly (readonly [
    number,
    string,
    string | undefined,
    string | undefined,
  ])[],
) {
  const blocks: string[] = [];
  const ids = new Map<string, number>();
  const encode = (value: string | undefined) =>
    value === undefined
      ? null
      : value.split("\n").map((line) => {
          let id = ids.get(line);
          if (id === undefined) {
            id = blocks.length;
            ids.set(line, id);
            blocks.push(line);
          }
          return id;
        });
  const titles = rows.map(([index, title, card, duties]) => [
    index,
    title,
    encode(card),
    encode(duties),
  ]);
  return { evidenceBlocks: blocks, titles };
}

const RELATIVE_CARD_AGE_LINE =
  /^(?:Posted\s+)?\d+\s+(?:minutes?|hours?|days?|weeks?)\s+ago$/iu;
const SCREENING_POSTED_DATE_LINE = /^Posted:\s+\d{4}-\d{2}-\d{2}$/iu;

/**
 * Strip relative age badges ("2 days ago") from card text so clock ticks do
 * not perturb stored `listingCardText` or fit input fingerprints.
 */
export function stripRelativeCardAgeLines(text: string): string {
  return text
    .split("\n")
    .filter((line) => !RELATIVE_CARD_AGE_LINE.test(line.trim()))
    .join("\n")
    .trim();
}

/**
 * Keep all published card evidence available for the model's screening
 * decision, including an explicit locationHint when card.text omits it.
 * Strips volatile relative age badges and posting-date lines so identical
 * roles deduplicate cleanly across a board and screening cache keys stay stable.
 */
export function professionEvidence(card: ListingCard): string {
  const base = card.text
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      return (
        !RELATIVE_CARD_AGE_LINE.test(trimmed) &&
        !SCREENING_POSTED_DATE_LINE.test(trimmed)
      );
    })
    .join("\n")
    .trim();
  const extras: string[] = [];
  const lowerBase = base.toLowerCase();
  const atsProvider =
    card.providerFacts?.facts?.atsProvider ?? atsProviderForUrl(card.url);
  if (
    atsProvider &&
    !lowerBase.includes(`employer ats: ${atsProvider.toLowerCase()}`)
  ) {
    extras.push(`Employer ATS: ${atsProvider}`);
  }
  const locationHint = card.locationHint?.trim();
  if (locationHint && !lowerBase.includes(locationHint.toLowerCase())) {
    extras.push(`Location: ${locationHint}`);
  }
  const atsLocation = atsProvider ? card.providerFacts?.location?.trim() : "";
  if (
    atsLocation &&
    !lowerBase.includes(atsLocation.toLowerCase()) &&
    (!locationHint || locationHint.toLowerCase() !== atsLocation.toLowerCase())
  ) {
    extras.push(`Employer ATS location: ${atsLocation}`);
  }
  if (!extras.length) return base;
  return base ? `${base}\n${extras.join("\n")}` : extras.join("\n");
}

/**
 * Structured work-eligibility, residence, language, and relocation facts for
 * early card screening (ADR 0079: give the model complete facts rather than
 * code-side keyword filters).
 */
export function buildRoleScreenWorkPlaces(input: {
  profile: CandidateProfile;
  searchPreferences?: Pick<
    JobSearchPreferences,
    "locations" | "excludedLocations" | "workModes"
  >;
  remoteCountsAsAnyLocation?: boolean;
  countryOptionFallbacks?: readonly SavedOptionFallback[];
  savedAnswers?: readonly SavedFitAnswer[];
}): RoleScreenWorkPlaces {
  const { profile, searchPreferences } = input;
  const eligibility = workEligibilityForModel(profile.workEligibility);
  const workEligibility: RoleScreenWorkPlaces["workEligibility"] = {
    authorizedWorkCountries: [...eligibility.authorizedWorkCountries],
    requiresVisaSponsorship: eligibility.requiresVisaSponsorship,
    willingToRelocate: eligibility.willingToRelocate,
    willingToTravel: eligibility.willingToTravel,
    preferredRelocationRegions: [...eligibility.preferredRelocationRegions],
    remoteEligible: eligibility.remoteEligible,
    ...("workAuthorizationInOwnWords" in eligibility &&
    eligibility.workAuthorizationInOwnWords
      ? { workAuthorizationInOwnWords: eligibility.workAuthorizationInOwnWords }
      : {}),
    ...("limitedWorkPermissions" in eligibility &&
    eligibility.limitedWorkPermissions?.length
      ? {
          limitedWorkPermissions: eligibility.limitedWorkPermissions.map(
            (entry) => ({
              country: entry.country,
              conditions: entry.conditions,
              requiresFutureSponsorship: entry.requiresFutureSponsorship,
            }),
          ),
        }
      : {}),
  };
  return {
    ...(profile.currentLocation ? { location: profile.currentLocation } : {}),
    ...(profile.currentCity ? { currentCity: profile.currentCity } : {}),
    ...(profile.currentRegion ? { currentRegion: profile.currentRegion } : {}),
    ...(profile.currentCountry
      ? { currentCountry: profile.currentCountry }
      : {}),
    ...(profile.timeZone ? { timeZone: profile.timeZone } : {}),
    ...candidateZoneOffsets(profile.timeZone),
    ...(profile.citizenshipCountries.length
      ? { citizenshipCountries: [...profile.citizenshipCountries] }
      : {}),
    workEligibility,
    ...(searchPreferences?.locations?.length
      ? { locations: [...searchPreferences.locations] }
      : {}),
    ...(searchPreferences?.excludedLocations?.length
      ? { excludedLocations: [...searchPreferences.excludedLocations] }
      : {}),
    ...(searchPreferences?.workModes?.length
      ? { workModes: [...searchPreferences.workModes] }
      : {}),
    ...(input.remoteCountsAsAnyLocation !== undefined
      ? { remoteCountsAsAnyLocation: input.remoteCountsAsAnyLocation }
      : {}),
    ...(profile.spokenLanguages.length
      ? {
          spokenLanguages: profile.spokenLanguages.map(
            ({ language, proficiency, notes }) => ({
              language,
              proficiency,
              ...(notes ? { notes } : {}),
            }),
          ),
        }
      : {}),
    ...(input.countryOptionFallbacks?.length
      ? { countryOptionFallbacks: [...input.countryOptionFallbacks] }
      : {}),
    ...(input.savedAnswers?.length
      ? { savedAnswers: [...input.savedAnswers] }
      : {}),
  };
}

export function professionInstructions(): string {
  return 'Classify each title by actual day-to-day profession against the requested work. Return {"keep":[{"index":0,"verdict":1},{"index":1,"verdict":0}]} with one row per input title. Copy each title index exactly. Use verdict 1 for requested work, substantially overlapping duties or genuinely ambiguous professions, and 0 for clearly different functions. Read the request as additional goals and constraints. Shared industry, technology or a broad word is not shared professional duties. Never discard for location, work mode, pay, hours, contract, seniority or low expected fit. Judge languages naturally. No explanations.';
}

export function screeningInstructions(hasWorkPlaces: boolean): string {
  if (!hasWorkPlaces) return professionInstructions();
  return [
    'Classify each card against the requested work and goals.workPlaces. Return {"keep":[{"index":0,"verdict":1},{"index":1,"verdict":0}]} with one row per input title. Copy each title index exactly. Use verdict 1 for requested work, substantially overlapping duties or genuinely ambiguous professions that are not explicitly excluded by goals.workPlaces, and 0 for clearly different functions OR cards whose own text explicitly restricts hiring to an unreachable country, region, physical-presence requirement, excluded location, or work-authorization requirement.',
    buildSharedEligibilityGuidance(),
    "Explicit place screening on cards: return 0 for a confirmed unreachable requirement or an explicit excludedLocations match. When cardEvidence identifies an employer ATS (e.g. 'Employer ATS: ...') or an employer-titled regional requisition, its location header is employer-published scope (not a third-party board label). An employer-published in-office, onsite or hybrid location requires presence there: return 0 when every listed place lies outside home and outside every accepted move (only preferredRelocationRegions when that list is non-empty; none when willingToRelocate is false), even when authorizedWorkCountries includes that country, because work authorization never makes a place reachable. Keep ambiguous, board-only, or unknown-provenance scope for the full read, including generic remote, broad regions, or an accepted destination where permission or sponsorship is unclear. Read the request as additional goals and constraints. Shared industry, technology or a broad word is not shared professional duties. Never discard for pay, hours, contract, seniority or low expected fit. Judge languages naturally. No explanations.",
  ].join(" ");
}
