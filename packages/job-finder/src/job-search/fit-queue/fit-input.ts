import { buildListingFitPerson } from "@nestor/browser-agent";
import { createHash } from "node:crypto";
import { toJobSearchGoals } from "@nestor/contracts";
import type { JobSearchContext } from "../discovery/job-search-runner-contracts";
export {
  expiredPostingDeadlineDate,
  fitInputFingerprint,
  hasExpiredPostingDeadline,
  parsePostingDeadlineDate,
} from "./fit-fingerprint";

// A rubric-only bump keeps saved scores until an explicit rescore.
export const LISTING_FIT_SCORER_VERSION = 29;
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function fitWireContext(context: JobSearchContext) {
  return {
    profile: context.profile,
    eligibilityConflictBehavior:
      context.eligibilityConflictBehavior ?? "ask_once",
    goals: toJobSearchGoals({
      ...context.searchPreferences,
      remoteCountsAsAnyLocation: context.remoteCountsAsAnyLocation ?? true,
    }),
    countryOptionFallbacks: context.countryOptionFallbacks ?? [],
    savedAnswers: context.savedAnswers ?? [],
  };
}

export function fitContextInput(context: JobSearchContext, request = "") {
  // Conflict handling travels to the model, but changing what happens at
  // Apply does not change eligibility or invalidate a saved Fit judgment.
  const { profile, eligibilityConflictBehavior, savedAnswers, ...evidence } =
    fitWireContext(context);
  void eligibilityConflictBehavior;
  return {
    scorerVersion: LISTING_FIT_SCORER_VERSION,
    person: buildListingFitPerson(profile),
    ...evidence,
    // The model still reads when each answer was saved, but saving the same
    // answer again is no reason to score every job again.
    savedAnswers: savedAnswers.map(({ savedAt: _savedAt, ...answer }) => {
      void _savedAt;
      return answer;
    }),
    request,
  };
}

export const fitContextFingerprint = (
  context: JobSearchContext,
  request = "",
) => hash(fitContextInput(context, request));

export function fitContextFingerprints(context: JobSearchContext) {
  const input = fitContextInput(context);
  // Country-list fallbacks also come from the saved answer bank.
  const { scorerVersion, person, goals } = input;
  const scoringFingerprint = `${hash({ person, goals })}:${scorerVersion}`;
  // Fingerprints saved before also covered when each answer was saved.
  const dated = { ...input, savedAnswers: context.savedAnswers ?? [] };
  const legacyV14 = {
    fingerprint: hash({ ...dated, scorerVersion: 14 }),
    scoringFingerprint: hash({ scorerVersion: 14, person, goals }),
  };
  // Version 21 omitted profile.timeZone from buildListingFitPerson. Recognize
  // stored v21 (and v14) contexts without timeZone so upgrading a profile with
  // a saved timeZone takes the scorer-bump path instead of marking cached
  // Found/Hidden rows view-deferred.
  const legacyContexts = [
    { fingerprint: hash(dated), scoringFingerprint },
    legacyV14,
  ];
  if ("timeZone" in person) {
    const { timeZone: _timeZone, ...personWithoutTimeZone } = person;
    void _timeZone;
    legacyContexts.push(
      {
        fingerprint: hash({
          ...dated,
          scorerVersion: 21,
          person: personWithoutTimeZone,
        }),
        scoringFingerprint: `${hash({ person: personWithoutTimeZone, goals })}:21`,
      },
      {
        fingerprint: hash({
          ...dated,
          scorerVersion: 14,
          person: personWithoutTimeZone,
        }),
        scoringFingerprint: hash({
          scorerVersion: 14,
          person: personWithoutTimeZone,
          goals,
        }),
      },
    );
  }
  return {
    // Keep the combined hash layout stable for stored fits.
    fingerprint: hash(input),
    scoringFingerprint,
    // Recognize legacy scorer formats when the person's scoring inputs still match.
    legacyContext: legacyContexts,
  };
}
