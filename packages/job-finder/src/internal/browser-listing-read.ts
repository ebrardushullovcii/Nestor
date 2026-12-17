import type { JobFinderAiClient } from "@nestor/ai-providers";
import type * as AiProviders from "@nestor/ai-providers";
import type * as BrowserAgent from "@nestor/browser-agent";
import type * as BrowserRuntime from "@nestor/browser-runtime";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { PriorPostingSendMatch } from "@nestor/db/applications";
import { isSpecificApplyUrl } from "@nestor/db/job-store";
import {
  browserAgentPermissionsOf,
  intendedAccountEmail,
  toJobSearchGoals,
  type AtsAvailabilityEvidence,
  type BrowserAgentPermissions,
  type CandidateProfile,
  type DiscoveryAccessBlockerReason,
  type DiscoveryRunResult,
  type EligibilityConflictBehavior,
  type FitCompanyApplicationHistory,
  type JobDetail,
  type JobListingFactsInput,
  type JobPosting,
  type JobFinderSettings,
  type JobSearchPreferences,
  type ReadDiscoveryPostingPage,
  type ResumeFailureAccessReason,
  type SavedFitAnswer,
  type SavedOptionFallback,
} from "@nestor/contracts";

/**
 * Live posting verification was blocked by a structured site access check
 * (`site_protection`, `auth_required`, or `manual_step_required`) reported on
 * `discovery.agentMetadata.accessBlockerReason`.
 */
export class PostingAccessBlockedError extends Error {
  override name = "PostingAccessBlockedError";
  readonly accessBlockerReason: DiscoveryAccessBlockerReason;

  constructor(
    accessBlockerReason: DiscoveryAccessBlockerReason,
    message: string,
  ) {
    super(message);
    this.accessBlockerReason = accessBlockerReason;
  }
}

/**
 * Live posting verification stopped because the AI account or model route
 * refused the call (propagated via `discovery.warning` from browser discovery).
 */
export class PostingAiAccessError extends Error {
  override name = "PostingAiAccessError";
  readonly accessReason?: ResumeFailureAccessReason | undefined;

  constructor(message: string, accessReason?: ResumeFailureAccessReason) {
    super(message);
    this.accessReason = accessReason;
  }
}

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
    maxSteps: Number.MAX_SAFE_INTEGER,
    signal: input.signal,
    aiClient: deps.aiClient,
  });
}

/** Reads a saved job's posting: the vacancy the model read in full. */
export type PostingReader = (
  job: JobDetail,
  signal: AbortSignal,
) => Promise<
  JobPosting & {
    /** Includes a specific employer link followed from a matching board read. */
    matchedByListingUrl?: boolean;
  }
>;

/** Recorded prior application snapshot for one posting, supplied as facts to the reader model. */
export interface PriorPostingApplicationFact {
  state: string;
  postingClosed: boolean;
  disposition: string | null;
  error: string | null;
}

function normalizeListingUrlKey(
  value: string | null | undefined,
): string | null {
  if (!value?.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    const pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
    const hash = parsed.hash.length > 1 ? parsed.hash : "";
    return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}${hash}`;
  } catch {
    return value.trim().replace(/\/+$/u, "");
  }
}

export function listingIdentity(job: JobDetail) {
  const knownListingUrlKeys = new Set(
    [job.url, ...job.sightings.map((entry) => entry.url)]
      .map(normalizeListingUrlKey)
      .filter((key): key is string => Boolean(key)),
  );
  const knownSpecificApplyUrlKeys = new Set(
    [job.applyUrl, ...job.sightings.map((entry) => entry.applyUrl)]
      .filter((url): url is string => Boolean(url && isSpecificApplyUrl(url)))
      .map(normalizeListingUrlKey)
      .filter((key): key is string => Boolean(key)),
  );
  const matchesKnownUrl = (candidate: JobPosting) => {
    const canonicalKey = normalizeListingUrlKey(candidate.canonicalUrl);
    const specificApplyKey =
      candidate.applicationUrl && isSpecificApplyUrl(candidate.applicationUrl)
        ? normalizeListingUrlKey(candidate.applicationUrl)
        : null;
    return Boolean(
      (canonicalKey &&
        (knownListingUrlKeys.has(canonicalKey) ||
          knownSpecificApplyUrlKeys.has(canonicalKey))) ||
      (specificApplyKey &&
        (knownSpecificApplyUrlKeys.has(specificApplyKey) ||
          knownListingUrlKeys.has(specificApplyKey))),
    );
  };
  return { knownListingUrlKeys, knownSpecificApplyUrlKeys, matchesKnownUrl };
}

function findLast<T>(
  items: readonly T[],
  predicate: (item: T) => boolean,
): T | undefined {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (predicate(item)) return item;
  }
  return undefined;
}

/** A saved job's posting, verified via direct structured ATS JSON when available and otherwise read in Nestor's browser. */
export function createBrowserPostingReader(
  deps: BrowserListingReadDeps & {
    /** The person's profile and settings, read fresh for each read. */
    readInputs(): Promise<{
      profile: CandidateProfile;
      searchPreferences: JobSearchPreferences;
      settings: JobFinderSettings;
    }>;
    /** Optional HTTP reader for direct structured ATS JSON vetting (defaults to createHttpPageReader). */
    readHttpPage?: ReadDiscoveryPostingPage;
    /** Optional readiness barrier awaited only when verification falls back to the browser. */
    waitForBrowserReady?: () => Promise<void>;
    /** Recorded sends, stops, and outcomes for the employer, to verify active cooldowns or caps. */
    readCompanyHistory?: (
      company: string,
    ) => FitCompanyApplicationHistory | undefined;
    /** Recorded latest application snapshot for this posting, supplied as facts (not a code veto). */
    readPriorApplication?: (
      jobId: number,
    ) => PriorPostingApplicationFact | undefined;
    /** Prior confirmed or unresolved-uncertain sends matching any specific URL of this posting. */
    readSameUrlSendLedgerMatches?: (
      urls: readonly (string | null | undefined)[],
    ) => readonly PriorPostingSendMatch[];
    /** Confirmed global/country-scoped saved answers (work auth, citizenship, sponsorship) for eligibility checks. */
    readSavedAnswers?: () => readonly SavedFitAnswer[];
    /** Confirmed country-list option fallbacks for eligibility checks. */
    readCountryOptionFallbacks?: (
      currentCountry: string | null,
    ) => readonly SavedOptionFallback[];
    /**
     * Effective eligibility-conflict policy for this job read; omitted
     * defaults to "skip". "skip" reports a hard conflict as a rejection;
     * "ask_once" and "always_apply" retain the posting for Apply.
     */
    resolveEligibilityConflictPolicy?: (
      job: JobDetail,
      settings: JobFinderSettings,
    ) => EligibilityConflictBehavior;
    /** Optional hook invoked when a live structured ATS probe observes unavailability. */
    onUnavailableEvidence?: (
      jobId: number,
      evidence: AtsAvailabilityEvidence,
    ) => void;
  },
): PostingReader {
  let sharedHttpPageReader: ReadDiscoveryPostingPage | null =
    deps.readHttpPage ?? null;
  let browserAgentPromise: Promise<typeof BrowserAgent> | null = null;
  let browserRuntimePromise: Promise<typeof BrowserRuntime> | null = null;
  let aiProvidersPromise: Promise<typeof AiProviders> | null = null;
  const loadBrowserAgent = () =>
    (browserAgentPromise ??= import("@nestor/browser-agent"));
  const loadBrowserRuntime = () =>
    (browserRuntimePromise ??= import("@nestor/browser-runtime"));
  const loadAiProviders = () =>
    (aiProvidersPromise ??= import("@nestor/ai-providers"));
  const getHttpPageReader = async (): Promise<ReadDiscoveryPostingPage> => {
    if (!sharedHttpPageReader) {
      const { createHttpPageReader } = await loadBrowserRuntime();
      sharedHttpPageReader ??= createHttpPageReader();
    }
    return sharedHttpPageReader;
  };
  const normalizedHostOf = (url: string | null | undefined): string | null => {
    if (!url?.trim()) return null;
    const parsed = URL.parse(url.trim());
    if (
      !parsed ||
      (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    ) {
      return null;
    }
    return parsed.hostname.toLowerCase().replace(/^www\./u, "");
  };
  const candidateAtsUrlsFor = async (
    job: JobDetail,
    directExternalApplyUrl: string | undefined,
  ): Promise<string[]> => {
    const raw = [
      directExternalApplyUrl,
      job.url,
      job.applyUrl && isSpecificApplyUrl(job.applyUrl) ? job.applyUrl : null,
      ...job.sightings.flatMap((entry) => [
        entry.applyUrl && isSpecificApplyUrl(entry.applyUrl)
          ? entry.applyUrl
          : null,
        entry.url,
      ]),
    ];
    const seen = new Set<string>();
    const urls: string[] = [];
    const { hasStructuredAtsPostingAdapter } = await loadBrowserAgent();
    for (const candidate of raw) {
      const trimmed = candidate?.trim();
      if (!trimmed) continue;
      const key = normalizeListingUrlKey(trimmed);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (hasStructuredAtsPostingAdapter(trimmed)) {
        urls.push(trimmed);
      }
    }
    return urls;
  };
  return async (job, signal) => {
    const { profile, searchPreferences, settings } = await deps.readInputs();
    const eligibilityConflictPolicy =
      deps.resolveEligibilityConflictPolicy?.(job, settings) ?? "skip";
    const sighting =
      job.sightings.find((entry) => entry.url === job.url) ?? job.sightings[0];
    const history = deps.readCompanyHistory?.(job.company);
    const companyHistory =
      history &&
      (history.priorSends.length ||
        history.priorStops.length ||
        history.recordedOutcomes?.length ||
        history.priorPostingReads?.length)
        ? history
        : undefined;
    const sameUrlLedgerMatches =
      deps.readSameUrlSendLedgerMatches?.([
        job.url,
        job.applyUrl,
        ...job.sightings.flatMap((entry) => [entry.url, entry.applyUrl]),
      ]) ?? [];
    const savedAnswers = deps.readSavedAnswers?.();
    const countryOptionFallbacks = deps.readCountryOptionFallbacks?.(
      profile.currentCountry ?? null,
    );
    // Under "ask_once" and "always_apply" Apply settles a conflict on the
    // form for a job the person selected, so the read retains the posting.
    const conflictSettledAtApply = eligibilityConflictPolicy !== "skip";
    const extraInstructions: string[] = [
      conflictSettledAtApply
        ? `${
            eligibilityConflictPolicy === "always_apply"
              ? "The person explicitly selected this job and authorized applying with their real, accurate details even when the posting states a location, residence, work-permit/authorization, or spoken/written language requirement that conflicts with their profile."
              : "The person explicitly selected this job and chose to be asked once, during Apply, about any location, residence, work-permit/authorization, or spoken/written language requirement that conflicts with their profile."
          } Do NOT reject with category 'place' or for required spoken/written language under 'person_exclusion' — retain the posting (still record employerPageLocation if observed) so Apply can open the form and answer honestly. Report a rejection (via extract_jobs rejected or save_jobs_from_data rejection) ONLY for: category 'closed' ONLY if the posting itself is proven closed, expired, filled, or removed; category 'not_a_listing' if it is a waitlist, closed intake, or talent pool; category 'person_exclusion' ONLY for (1) recorded prior sends or send-ledger history confirming this exact posting or requisition was already submitted (exclusionKind: 'duplicate') or (2) an active employer cooldown, re-application waiting period, or exhausted application cap (exclusionKind: 'cooldown'); category 'unreadable' if the live posting cannot be loaded or verified. Never reject for a low fit score, location ambiguity, ordinary role fit, skill gaps, salary, or preferences.`
        : "Report a rejection (via extract_jobs rejected or save_jobs_from_data rejection) ONLY for hard unavailability or ineligibility: category 'closed' ONLY if the posting itself is proven closed, expired, filled, or removed (never for a live/open posting that only excludes the candidate by location, residence, or work authorization); category 'not_a_listing' if it is a waitlist, closed intake, or talent pool not accepting active applications for an open role; category 'place' if the live/open posting or employer page states an explicit country, region, physical-residence, or work-authorization restriction that excludes this candidate given their location, citizenship, work eligibility, relocation regions, country fallbacks, and saved answers; category 'person_exclusion' if (1) recorded prior sends or send-ledger history confirm this exact posting or requisition was already submitted (set exclusionKind: 'duplicate'; matching posting/apply/authoritative submission URL or requisition ID; if only employer and a generic title match on different URLs, confirm on the live posting whether it is actually the same requisition rather than a distinct open vacancy), (2) an active employer cooldown, re-application waiting period, or exhausted application cap applies given recorded company history and today's UTC date (set exclusionKind: 'cooldown'), or (3) the posting states an explicit required spoken/written language (such as fluent/C1 German or native French) that the candidate lacks according to their recorded spokenLanguages or savedAnswers (set exclusionKind: 'language'; never merely because the posting is written in another language when no language requirement excludes them or spokenLanguages is unstated); category 'unreadable' if the live posting cannot be loaded or verified. A low fit score, location ambiguity (such as 'Remote' without an explicit exclusion), ordinary role fit, skill gaps, salary, or preferences is NEVER an eligibility conflict — do not reject for those. Write every rejection reason directly to the person using 'you' and 'your' — never refer to them in the third person as 'the candidate', 'he', 'she', 'him', 'her', or 'their'.",
    ];
    const extraHostnames: string[] = [];
    let directExternalApplyUrl: string | undefined;
    let directUrlInstruction: string | undefined;
    const applyUrl = job.applyUrl?.trim();
    if (applyUrl && applyUrl !== job.url) {
      const parsedApplyUrl = URL.parse(applyUrl);
      if (
        parsedApplyUrl &&
        (parsedApplyUrl.protocol === "http:" ||
          parsedApplyUrl.protocol === "https:")
      ) {
        extraHostnames.push(parsedApplyUrl.hostname);
        const listingHost = normalizedHostOf(job.url);
        const applyHost = normalizedHostOf(applyUrl);
        if (
          isSpecificApplyUrl(applyUrl) &&
          listingHost !== null &&
          applyHost !== null &&
          applyHost !== listingHost
        ) {
          directExternalApplyUrl = applyUrl;
          directUrlInstruction = `Opened the direct employer application URL on record (${applyUrl}) directly to confirm live open status, exact employer hiring locations, required languages, and application-entry rules without an extra board hop; preserve the complete vacancy description in description. The original board listing URL on record is ${job.url} if this direct employer URL fails to load, redirects away, or omits the vacancy description.`;
          extraInstructions.push(directUrlInstruction);
        } else {
          extraInstructions.push(
            `Direct employer application URL on record for this posting: ${applyUrl}. If the board page does not itself confirm live application availability and exact employer hiring locations (for example, an aggregator listing whose description text stays cached or uses a broad region label), open this employer URL (or follow the page's Apply link) to confirm live open status and eligibility while keeping the complete vacancy description in description.`,
          );
        }
      }
    }
    if (profile.spokenLanguages.length > 0 && !conflictSettledAtApply) {
      extraInstructions.push(
        `Candidate recorded spoken languages from Profile (compare against any explicit required spoken/written language on the posting; reject with category 'person_exclusion' and exclusionKind 'language' when an explicit required language is missing from this list and not established in savedAnswers): ${JSON.stringify(
          profile.spokenLanguages.map(({ language, proficiency, notes }) => ({
            language,
            proficiency,
            ...(notes ? { notes } : {}),
          })),
        )}`,
      );
    }
    const locationFacts: Record<string, unknown> = {
      location: job.location,
      ...(job.workModes.length > 0 ? { workModes: job.workModes } : {}),
      ...(job.postedAt ? { postedAt: job.postedAt } : {}),
      ...(job.facts.sourcePostingDates?.length
        ? { sourcePostingDates: job.facts.sourcePostingDates }
        : {}),
      ...(job.facts.listingLocation
        ? { listingLocation: job.facts.listingLocation }
        : {}),
      ...(job.facts.listingCardText
        ? { listingCardText: job.facts.listingCardText }
        : {}),
      ...(job.facts.employerPageLocation
        ? { employerPageLocation: job.facts.employerPageLocation }
        : {}),
      ...(job.facts.employerPosting
        ? { employerPosting: job.facts.employerPosting }
        : {}),
      ...(job.facts.atsAvailabilityEvidence
        ? { atsAvailabilityEvidence: job.facts.atsAvailabilityEvidence }
        : {}),
      ...(job.facts.applyLinkRedirectEvidence
        ? { applyLinkRedirectEvidence: job.facts.applyLinkRedirectEvidence }
        : {}),
      ...(job.facts.activeFeedEvidence?.absentFromLatestCompleteRead
        ? { activeFeedEvidence: job.facts.activeFeedEvidence }
        : {}),
    };
    extraInstructions.push(
      `Stored location facts for this posting (verify directly against the live employer posting's header, location metadata, full body, and apply destination): ${JSON.stringify(locationFacts)}`,
    );
    if (job.stageNote?.trim()) {
      extraInstructions.push(
        `Stored stage note for this posting (prior note only — verify current status directly on the live page): ${JSON.stringify(job.stageNote.trim())}.`,
      );
    }
    if (sameUrlLedgerMatches.length > 0) {
      extraInstructions.push(
        `Send-ledger matches for this posting's URLs. Check the employer's requisition and applied list. Different roles may share a form and the same role can appear under different board titles. A prior uncertain send needs receipt evidence. If confirmed already submitted for this exact posting, reject immediately with category 'person_exclusion' without writing a resume. Records: ${JSON.stringify(sameUrlLedgerMatches)}`,
      );
    }
    if (companyHistory) {
      if (companyHistory.priorPostingReads?.length) {
        extraInstructions.push(
          "priorPostingReads are dated notes. Verify any restrictions against the current posting and the person's current facts. A different role can have different requirements. A posting read is never evidence of a send.",
        );
      }
      extraInstructions.push(
        `Recorded company application history for ${job.company} (includes send ledger — check priorSends for an already-submitted duplicate of this exact posting or requisition by URL or requisition ID; if only employer and a generic title match on different URLs, confirm on the live posting whether it is actually the same requisition before rejecting; also compare dates against today's UTC date and inspect both the posting and any visible application-entry/form notice without submitting for active employer cooldowns or multi-role application caps): ${JSON.stringify(companyHistory)}`,
      );
    }
    const priorApplication = deps.readPriorApplication?.(job.id);
    if (priorApplication) {
      extraInstructions.push(
        `Stored prior application record for this posting (prior history only — verify current status directly on the live employer page before deciding whether to reject): ${JSON.stringify(priorApplication)}.`,
      );
    }
    const fitParts: string[] = [];
    if (job.fitScore !== null) fitParts.push(`fitScore=${job.fitScore}`);
    if (job.fitStale) fitParts.push("fitStale=true");
    if (job.fit?.closed) fitParts.push("fitClosed=true");
    if (job.fit?.eligibility)
      fitParts.push(`fitEligibility=${JSON.stringify(job.fit.eligibility)}`);
    if (job.fit?.limit)
      fitParts.push(`fitLimit=${JSON.stringify(job.fit.limit)}`);
    if (job.fitShort?.trim())
      fitParts.push(`fitShort=${JSON.stringify(job.fitShort.trim())}`);
    const fitSummary = job.fit?.summary?.trim() || job.fitSummary?.trim();
    if (fitSummary) fitParts.push(`fitSummary=${JSON.stringify(fitSummary)}`);
    if (fitParts.length > 0) {
      const flaggedEligibility =
        job.fit?.limit?.kind === "eligibility" ||
        job.fit?.limit?.kind === "eligibility_unconfirmed" ||
        job.fit?.eligibility?.assessment === "blocked" ||
        job.fit?.eligibility?.assessment === "review";
      extraInstructions.push(
        flaggedEligibility
          ? conflictSettledAtApply
            ? `Stored prior fit assessment flagged an eligibility restriction for this posting (prior assessment only — the person explicitly selected this job under ${eligibilityConflictPolicy === "always_apply" ? "always-apply" : "ask-once, so Apply asks them about any conflict"}; verify live open status and record employerPageLocation if observed, without rejecting for location/permit/language): ${fitParts.join("; ")}.`
            : `Stored prior fit assessment flagged an eligibility restriction for this posting (prior assessment only — a low fit score alone is never an eligibility conflict; verify directly on the live employer posting's header, location metadata, full body, and apply page; if the live employer posting confirms an explicit restriction excluding this candidate, report rejection category 'place' — never 'closed'; if live evidence shows the candidate is eligible or location is ambiguous, retain the posting): ${fitParts.join("; ")}.`
          : `Stored prior fit assessment for this posting (prior assessment only — a low fit score is never itself an eligibility conflict; verify eligibility directly on the live employer page before deciding whether to reject): ${fitParts.join("; ")}.`,
      );
    }

    if (job.facts.atsAvailabilityEvidence) {
      extraInstructions.push(
        `Prior structured ATS availability check: ${job.facts.atsAvailabilityEvidence.detail} Verify live open status directly on the employer page.`,
      );
    }
    if (job.facts.applyLinkRedirectEvidence) {
      extraInstructions.push(
        `Prior apply-link redirect observation: following ${job.facts.applyLinkRedirectEvidence.requestedUrl} landed on ${job.facts.applyLinkRedirectEvidence.landedUrl} at ${job.facts.applyLinkRedirectEvidence.observedAt}. Verify whether this vacancy is still open or closed.`,
      );
    }
    if (job.facts.activeFeedEvidence?.absentFromLatestCompleteRead) {
      extraInstructions.push(
        `Active employer feed observation: this posting was last seen on ${job.facts.activeFeedEvidence.sourceLabel} at ${job.facts.activeFeedEvidence.lastSeenAt} and was absent from the latest complete active-openings feed read at ${job.facts.activeFeedEvidence.lastCompleteReadAt}. Verify whether it is still accepting applications.`,
      );
    }

    // Fast path: fetch structured live ATS JSON directly over HTTP and verify
    // eligibility in one prompt-cached model turn (zero browser tabs, zero
    // multi-turn search:* browser reads). Falls back cleanly to the browser
    // on 404/HTML/unsupported hosts, incomplete payloads, or when the model
    // requests live browser verification.
    const chatWithTools = deps.aiClient.chatWithTools;
    const candidateAtsUrls = chatWithTools
      ? await candidateAtsUrlsFor(job, directExternalApplyUrl)
      : [];
    if (chatWithTools && candidateAtsUrls.length > 0) {
      const [
        readHttpPage,
        { probeStructuredAtsPosting, verifyStructuredAtsPosting },
      ] = await Promise.all([getHttpPageReader(), loadBrowserAgent()]);
      const contextWindowTokens =
        deps.aiClient.getStatus("discovery").modelContextWindowTokens ?? undefined;
      const storedFit: Record<string, unknown> | undefined =
        fitParts.length > 0
          ? {
              ...(job.fitScore !== null ? { fitScore: job.fitScore } : {}),
              ...(job.fitStale ? { fitStale: true } : {}),
              ...(job.fit?.closed ? { fitClosed: true } : {}),
              ...(job.fit?.eligibility
                ? { fitEligibility: job.fit.eligibility }
                : {}),
              ...(job.fit?.limit ? { fitLimit: job.fit.limit } : {}),
              ...(job.fitShort?.trim()
                ? { fitShort: job.fitShort.trim() }
                : {}),
              ...(fitSummary ? { fitSummary } : {}),
            }
          : undefined;
      const liveUnavailableEvidence: AtsAvailabilityEvidence[] = [];
      for (const atsUrl of candidateAtsUrls) {
        signal.throwIfAborted();
        const probed = await probeStructuredAtsPosting(
          { readPage: readHttpPage, signal },
          atsUrl,
          { companyHint: job.company },
        );
        if (probed.status === "unavailable") {
          liveUnavailableEvidence.push(probed.evidence);
          locationFacts.liveAtsAvailabilityEvidence = [
            ...liveUnavailableEvidence,
          ];
          deps.onUnavailableEvidence?.(job.id, probed.evidence);
          extraInstructions.push(
            `Live structured ATS check: ${probed.evidence.detail} Verify on the employer page whether this vacancy is closed.`,
          );
          continue;
        }
        if (probed.status !== "found") continue;
        const livePosting = probed.posting;
        try {
          const verified = await verifyStructuredAtsPosting({
            client: { chatWithTools },
            conversationKey: `posting_verify:${profile.id}`,
            ...(contextWindowTokens ? { contextWindowTokens } : {}),
            signal,
            profile,
            ...(savedAnswers?.length ? { savedAnswers } : {}),
            ...(countryOptionFallbacks?.length
              ? { countryOptionFallbacks }
              : {}),
            eligibilityConflictPolicy,
            requestedListing: {
              url: job.url,
              applyUrl: job.applyUrl ?? null,
              title: job.title,
              company: job.company,
              location: job.location,
              storedLocationFacts: locationFacts,
              ...(job.stageNote?.trim()
                ? { stageNote: job.stageNote.trim() }
                : {}),
              ...(sameUrlLedgerMatches.length > 0
                ? { sameUrlLedgerMatches }
                : {}),
              ...(companyHistory ? { companyHistory } : {}),
              ...(priorApplication
                ? {
                    priorApplication: priorApplication as unknown as Record<
                      string,
                      unknown
                    >,
                  }
                : {}),
              ...(storedFit ? { storedFit } : {}),
            },
            livePosting,
          });
          if (verified) return verified;
        } catch (error) {
          const {
            getRejectedModelRequest,
            getAiProviderAccessFailure,
            isAiProviderRateLimited,
            isAiServiceBusy,
          } = await loadAiProviders();
          if (
            signal.aborted ||
            (error instanceof Error && error.name === "AbortError") ||
            getRejectedModelRequest(error) ||
            getAiProviderAccessFailure(error) ||
            isAiProviderRateLimited(error) ||
            isAiServiceBusy(error)
          ) {
            throw error;
          }
          // Non-fatal verification error falls back cleanly to browser reading.
        }
        break;
      }
    }

    if (deps.waitForBrowserReady) {
      await deps.waitForBrowserReady();
      signal.throwIfAborted();
    }
    const runRead = (options: {
      startingUrl?: string;
      instructions: readonly string[];
    }) =>
      readListingInBrowser(deps, {
        listing: {
          url: job.url,
          title: job.title,
          text: [job.title, job.company, job.location, job.description].join(
            "\n",
          ),
        },
        ...(options.startingUrl ? { startingUrl: options.startingUrl } : {}),
        sourceId: sighting?.sourceId ?? job.sourceLabel,
        sourceLabel: sighting?.sourceLabel ?? job.sourceLabel,
        context: {
          profile,
          searchPreferences,
          ...(savedAnswers?.length ? { savedAnswers } : {}),
          ...(countryOptionFallbacks?.length ? { countryOptionFallbacks } : {}),
          readIntendedAccountEmail: async () =>
            intendedAccountEmail((await deps.readInputs()).profile),
          readBrowserPermissions: async () =>
            browserAgentPermissionsOf((await deps.readInputs()).settings),
        },
        verifyEligibility: true,
        eligibilityConflictPolicy,
        extraInstructions: options.instructions,
        ...(extraHostnames.length > 0 ? { extraHostnames } : {}),
        signal,
      });

    let discovery: DiscoveryRunResult;
    if (directExternalApplyUrl) {
      let directOpenFailure: string | null = null;
      let directDiscovery: DiscoveryRunResult | null = null;
      try {
        directDiscovery = await runRead({
          startingUrl: directExternalApplyUrl,
          instructions: extraInstructions,
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const {
          getRejectedModelRequest,
          getAiProviderAccessFailure,
          isAiProviderAccessMessage,
          isAiProviderRateLimited,
          isAiServiceBusy,
        } = await loadAiProviders();
        if (
          signal.aborted ||
          (error instanceof Error && error.name === "AbortError") ||
          getRejectedModelRequest(error) ||
          getAiProviderAccessFailure(error) ||
          isAiProviderAccessMessage(detail) ||
          isAiProviderRateLimited(error) ||
          isAiServiceBusy(error) ||
          detail === "Browser navigation is unavailable." ||
          /Close a browser tab before opening another/i.test(detail)
        ) {
          throw error;
        }
        directOpenFailure = detail;
      }
      // Browser navigation setup errors on a stale external applyUrl (e.g.
      // DNS/connection failures) fail before the agent runs and return an
      // empty discovery with agentMetadata=null. Fall back to the original
      // board listing so the model can follow any updated employer link.
      if (
        directDiscovery &&
        directDiscovery.jobs.length === 0 &&
        directDiscovery.agentMetadata === null &&
        directDiscovery.warning?.includes(
          `could not open ${directExternalApplyUrl}`,
        )
      ) {
        directOpenFailure = directDiscovery.warning;
        directDiscovery = null;
      }
      if (directDiscovery) {
        discovery = directDiscovery;
      } else {
        signal.throwIfAborted();
        const fallbackInstructions = extraInstructions.map((instruction) =>
          instruction === directUrlInstruction
            ? `Opening the direct employer application URL on record (${directExternalApplyUrl}) failed before the page loaded (${directOpenFailure ?? "navigation error"}). Opened the original board listing URL (${job.url}) instead: check whether the board listing is still open and provides a working or updated employer application link, or confirm that the employer posting is closed or unreachable.`
            : instruction,
        );
        discovery = await runRead({ instructions: fallbackInstructions });
      }
    } else {
      discovery = await runRead({ instructions: extraInstructions });
    }
    signal.throwIfAborted();
    const read = discovery.jobs.filter(
      (candidate) =>
        candidate.requestedListingMatch?.same === false ||
        Boolean(candidate.searchRejection) ||
        candidate.listingDetailFetch?.outcome === "enriched",
    );
    const { knownListingUrlKeys, knownSpecificApplyUrlKeys, matchesKnownUrl } =
      listingIdentity(job);
    // Only chain job-specific URLs discovered on candidates that already match
    // the requested vacancy (never generic company careers/board URLs).
    for (const candidate of read) {
      if (
        candidate.requestedListingMatch?.same === true ||
        (candidate.requestedListingMatch?.same !== false &&
          matchesKnownUrl(candidate))
      ) {
        const canonicalKey = isSpecificApplyUrl(candidate.canonicalUrl)
          ? normalizeListingUrlKey(candidate.canonicalUrl)
          : null;
        if (canonicalKey) knownSpecificApplyUrlKeys.add(canonicalKey);
        const specificApplyKey =
          candidate.applicationUrl &&
          isSpecificApplyUrl(candidate.applicationUrl)
            ? normalizeListingUrlKey(candidate.applicationUrl)
            : null;
        if (specificApplyKey) knownSpecificApplyUrlKeys.add(specificApplyKey);
      }
    }
    const matchesRequestedIdentity = (candidate: JobPosting) =>
      candidate.requestedListingMatch?.same === true ||
      (candidate.requestedListingMatch?.same !== false &&
        matchesKnownUrl(candidate));
    // Prefer the model's latest verdict for the requested vacancy. If a later
    // turn explicitly reports a role mismatch (`same: false`) after following
    // a link or for a requested URL, let that mismatch supersede an earlier
    // cached/board read instead of falling back to stale text.
    const latestMatched = findLast(read, matchesRequestedIdentity);
    const latestMismatch = findLast(
      read,
      (candidate) => candidate.requestedListingMatch?.same === false,
    );
    const mismatchCanonicalKey = latestMismatch
      ? normalizeListingUrlKey(latestMismatch.canonicalUrl)
      : null;
    const mismatchSupersedesMatched = Boolean(
      latestMismatch &&
      (!latestMatched ||
        (read.lastIndexOf(latestMismatch) > read.lastIndexOf(latestMatched) &&
          (Boolean(
            mismatchCanonicalKey &&
            (knownListingUrlKeys.has(mismatchCanonicalKey) ||
              knownSpecificApplyUrlKeys.has(mismatchCanonicalKey)),
          ) ||
            !latestMismatch.producingPageUrl ||
            !latestMatched.producingPageUrl ||
            latestMismatch.producingPageUrl !==
              latestMatched.producingPageUrl))),
    );
    const posting =
      (mismatchSupersedesMatched ? latestMismatch : latestMatched) ??
      findLast(
        read,
        (candidate) => candidate.requestedListingMatch?.same !== false,
      ) ??
      read.at(-1);
    if (!posting) {
      const warning = discovery.warning?.trim();
      const accessBlockerReason =
        discovery.agentMetadata?.accessBlockerReason ?? null;
      if (warning) {
        const {
          AI_MODEL_NOT_CONFIGURED_MESSAGE,
          NO_AI_PROVIDER_REASON,
          aiProviderAccessReasonFromMessage,
          isAiProviderAccessMessage,
        } = await loadAiProviders();
        if (isAiProviderAccessMessage(warning)) {
          const normalized =
            warning === NO_AI_PROVIDER_REASON
              ? AI_MODEL_NOT_CONFIGURED_MESSAGE
              : warning;
          throw new PostingAiAccessError(
            normalized,
            aiProviderAccessReasonFromMessage(normalized),
          );
        }
      }
      if (accessBlockerReason) {
        const defaultBlockerMessage =
          accessBlockerReason === "site_protection"
            ? "Could not verify this posting because a site security check blocked access."
            : accessBlockerReason === "auth_required"
              ? "Could not verify this posting because the site requires sign-in."
              : "Could not verify this posting because the site requires a manual step.";
        throw new PostingAccessBlockedError(
          accessBlockerReason,
          warning || defaultBlockerMessage,
        );
      }
      if (warning) throw new Error(warning);
      throw new Error("The browser agent did not finish reading this vacancy.");
    }
    return { ...posting, matchedByListingUrl: matchesKnownUrl(posting) };
  };
}
