import type { JobFinderAiClient } from "@nestor/ai-providers";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  toJobSearchGoals,
  type BrowserAgentPermissions,
  type CandidateProfile,
  type DiscoveryRunResult,
  type EligibilityConflictBehavior,
  type JobListingFactsInput,
  type JobPosting,
  type JobSearchPreferences,
  type SavedFitAnswer,
  type SavedOptionFallback,
} from "@nestor/contracts";
/** What the model reading a vacancy in Nestor's browser is given about the person. */
export interface BrowserListingReadContext {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  savedAnswers?: readonly SavedFitAnswer[];
  countryOptionFallbacks?: readonly SavedOptionFallback[];
  browserPermissions?: BrowserAgentPermissions;
  readIntendedAccountEmail?: () => string | null | Promise<string | null>;
  readBrowserPermissions?: () =>
    | BrowserAgentPermissions
    | Promise<BrowserAgentPermissions>;
}

export interface BrowserListingReadDeps {
  browserRuntime: Pick<BrowserSessionRuntime, "runAgentDiscovery">;
  aiClient: JobFinderAiClient;
}

export function listingFactsFromPosting(
  posting: JobPosting,
  fullListingRead: boolean,
): JobListingFactsInput {
  if (!fullListingRead) return { fullListingRead };
  return {
    fullListingRead,
    keySkills: posting.keySkills,
    responsibilities: posting.responsibilities,
    minimumQualifications: posting.minimumQualifications,
    preferredQualifications: posting.preferredQualifications,
    benefits: posting.benefits,
    department: posting.department,
    team: posting.team,
    employerDomain: posting.employerDomain,
    atsProvider: posting.atsProvider,
  };
}

/**
 * The model reads one vacancy in full in Nestor's browser, with the page
 * tools a person has: it sees the page as it renders, can wait for it, scroll
 * it and follow it to the employer's own posting. Search reads every listing
 * it keeps this way, and so does anything that needs a posting's text later.
 */
export async function readListingInBrowser(
  deps: BrowserListingReadDeps,
  input: {
    listing: { url: string; title: string; text: string };
    startingUrl?: string;
    afterRenderedRead?: boolean;
    sourceId: string;
    sourceLabel: string;
    context: BrowserListingReadContext;
    signal: AbortSignal;
    verifyEligibility?: boolean;
    eligibilityConflictPolicy?: EligibilityConflictBehavior;
    extraInstructions?: readonly string[];
    extraHostnames?: readonly string[];
  },
): Promise<DiscoveryRunResult> {
  if (!deps.browserRuntime.runAgentDiscovery)
    throw new Error("Browser navigation is unavailable.");
  const { context } = input;
  const verifyEligibility = input.verifyEligibility === true;
  const browserPermissions = context.readBrowserPermissions
    ? await context.readBrowserPermissions()
    : context.browserPermissions;
  const baseInstructions = verifyEligibility
    ? [
        "For this vacancy, include employerPageLocation: { quote, location? } at the top level of extract_jobs or on the job in save_jobs_from_data, including when reporting a restriction. Quote the live employer's exact hiring location or residence or work authorization rule, even if only in the header or metadata. Omit if absent. Keep third-party board text, saved evidence and your explanation separate. The reader attaches the observed URL.",
        "Pre-writer posting verification: confirm directly on the employer's own live posting whether this vacancy is currently open and accepting active applications for this candidate before a tailored resume is written. Do not stop on a third-party job board or aggregator page just because a description is visible there: follow the Apply or employer posting link to the employer's live posting whenever the current page is a job board or leaves hiring-country, physical-residence, or work-authorization scope unconfirmed. Inspect the posting's header, location metadata (including multi-location lists), URL/country labels, full description, explicit required spoken/written languages, and any visible application-entry eligibility or cooldown notices — not only prose description text. Preserve the vacancy's complete text in description and leave applicationUrl null when no direct employer apply URL exists. Do not apply.",
        "If a missing or expired vacancy redirects to the board's main jobs index or search home, keep the vacancy's requested URL and record it with rejection category 'closed'. Leave finish.listingIndexUrl unset. Use that field for a distinct sub-index represented by the card, such as an employer's multi-role page or a category directory, so the search can collect its vacancies separately.",
        "Only sign in or set needsPerson: true when the vacancy's own description cannot be read without the person. Use this browser's imported session and the saved vault sign-in or Google sign-in when needed. Attempt permitted sign-in and site checks before asking the person. Never ask for or expose a password the vault can type. If a real attempt still leaves the vacancy unreadable, hand off on the open page with exactly what happened.",
      ]
    : [
        "Read the supplied vacancy in full, including every requirement and any direct application link shown. This is a search listing read only, not an application and not a fit decision: retain this vacancy regardless of its expected fit. Preserve its complete text in description. Missing metadata is unknown, not a reason to drop a vacancy. Do not apply.",
        "When this page shows only part of the vacancy and points to the employer's own posting, such as an Apply on company website link, open that posting and read the vacancy there. When the page already carries the vacancy's full description, finish normally with needsPerson: false even if the Apply button requires signing in or completing a profile — leave applicationUrl null when no direct employer apply URL exists.",
        "If a missing or expired vacancy redirects to the board's main jobs index or search home, keep the vacancy's requested URL and record it as unavailable with rejection category 'closed'. Leave finish.listingIndexUrl unset. Use that field for a distinct sub-index represented by the card, such as an employer's multi-role page or a category directory, so the search can collect its vacancies separately.",
        "Only sign in or set needsPerson: true when the vacancy's own description cannot be read without the person. Use this browser's imported session and the saved vault sign-in or Google sign-in when needed. Attempt permitted sign-in and site checks before asking the person. Never ask for or expose a password the vault can type. If a real attempt still leaves the vacancy unreadable, hand off on the open page with exactly what happened.",
      ];
  const openingUrl = input.startingUrl?.trim() || input.listing.url;
  const openingHost = URL.parse(openingUrl)?.hostname;
  return deps.browserRuntime.runAgentDiscovery("target_site", {
    ...(input.afterRenderedRead ? { afterRenderedRead: true } : {}),
    ...listingReadFacts(context, browserPermissions),
    dedicatedPage: true,
    requestedListing: {
      ...input.listing,
      ...(verifyEligibility ? { verifyEligibility: true } : {}),
      ...(input.eligibilityConflictPolicy
        ? { eligibilityConflictPolicy: input.eligibilityConflictPolicy }
        : {}),
    },
    retainAllFound: true,
    userProfile: context.profile,
    searchPreferences: toJobSearchGoals(context.searchPreferences),
    startingUrls: [openingUrl],
    searchRequest: {
      intent: verifyEligibility
        ? "Verify whether this supplied vacancy is currently open and eligible for this candidate on the employer's live posting, and keep its complete text if open and eligible."
        : "Read this supplied vacancy in full and keep its complete text. This is a listing read, not a fit decision; do not reject it for preferences or expected fit.",
      breadth: "wide",
      freshness: "any",
      sourceIds: [input.sourceId],
    },
    navigationHostnames: [
      ...new Set([
        new URL(input.listing.url).hostname,
        ...(openingHost ? [openingHost] : []),
        ...(input.extraHostnames ?? []),
      ]),
    ],
    siteLabel: input.sourceLabel,
    siteInstructions: [
      ...baseInstructions,
      "Some employers publish their vacancy as a poster, sometimes with only a title, office, application instructions and deadline. Use screenshot to read the image. Scroll and take another screenshot for any part outside the viewport. Earlier screenshots remain evidence of what you saw at that position. read_text and extract_jobs cannot read the pixels. Use save_jobs_from_data with the original listing URL and transcribe the full notice in its original language, including location, documents requested and deadline when shown. Keep the deadline separate from the publication date. Set fullPostingText according to what you could read. Do not invent missing duties.",
      ...(input.extraInstructions ?? []),
    ],
    targetJobCount: 1,
    signal: input.signal,
    aiClient: deps.aiClient,
  });
}

function listingReadFacts(
  context: BrowserListingReadContext,
  browserPermissions: BrowserAgentPermissions | undefined,
) {
  return {
    ...(browserPermissions ? { browserPermissions } : {}),
    ...(context.readBrowserPermissions
      ? { readBrowserPermissions: context.readBrowserPermissions }
      : {}),
    ...(context.readIntendedAccountEmail
      ? { readIntendedAccountEmail: context.readIntendedAccountEmail }
      : {}),
    ...(context.savedAnswers?.length
      ? { savedAnswers: context.savedAnswers }
      : {}),
    ...(context.countryOptionFallbacks?.length
      ? { countryOptionFallbacks: context.countryOptionFallbacks }
      : {}),
  };
}
