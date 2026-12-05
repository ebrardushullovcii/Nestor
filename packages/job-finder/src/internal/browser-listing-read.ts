import type { JobFinderAiClient } from "@nestor/ai-providers";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  browserAgentPermissionsOf,
  intendedAccountEmail,
  toJobSearchGoals,
  type BrowserAgentPermissions,
  type CandidateProfile,
  type DiscoveryRunResult,
  type FitCompanyApplicationHistory,
  type JobDetail,
  type JobListingFactsInput,
  type JobPosting,
  type JobFinderSettings,
  type JobSearchPreferences,
} from "@nestor/contracts";

/** What the model reading a vacancy in Nestor's browser is given about the person. */
export interface BrowserListingReadContext {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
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
    sourceId: string;
    sourceLabel: string;
    context: BrowserListingReadContext;
    signal: AbortSignal;
    extraInstructions?: readonly string[];
    extraHostnames?: readonly string[];
  },
): Promise<DiscoveryRunResult> {
  if (!deps.browserRuntime.runAgentDiscovery)
    throw new Error("Browser navigation is unavailable.");
  const { context } = input;
  const browserPermissions = context.readBrowserPermissions
    ? await context.readBrowserPermissions()
    : context.browserPermissions;
  return deps.browserRuntime.runAgentDiscovery("target_site", {
    ...(browserPermissions ? { browserPermissions } : {}),
    ...(context.readBrowserPermissions
      ? { readBrowserPermissions: context.readBrowserPermissions }
      : {}),
    ...(context.readIntendedAccountEmail
      ? { readIntendedAccountEmail: context.readIntendedAccountEmail }
      : {}),
    dedicatedPage: true,
    requestedListing: input.listing,
    retainAllFound: true,
    userProfile: context.profile,
    searchPreferences: toJobSearchGoals(context.searchPreferences),
    startingUrls: [input.listing.url],
    searchRequest: {
      intent:
        "Read this supplied vacancy in full and keep its complete text. This is a listing read, not a fit decision; do not reject it for preferences or expected fit.",
      breadth: "wide",
      freshness: "any",
      sourceIds: [input.sourceId],
    },
    navigationHostnames: [
      ...new Set([
        new URL(input.listing.url).hostname,
        ...(input.extraHostnames ?? []),
      ]),
    ],
    siteLabel: input.sourceLabel,
    siteInstructions: [
      "Read the supplied vacancy in full, including every requirement and any direct application link shown. This is a search listing read only, not an application and not a fit decision: retain this vacancy regardless of its expected fit. Preserve its complete text in description. Missing metadata is unknown, not a reason to drop a vacancy. Do not apply.",
      "When this page shows only part of the vacancy and points to the employer's own posting, such as an Apply on company website link, open that posting and read the vacancy there. When the page already carries the vacancy's full description, finish normally with needsPerson: false even if the Apply button requires signing in or completing a profile — leave applicationUrl null when no direct employer apply URL exists.",
      "If a missing or expired vacancy redirects to the board's main jobs index or search home, keep the vacancy's requested URL and record it as unavailable with closedReason. Leave finish.listingIndexUrl unset. Use that field for a distinct sub-index represented by the card, such as an employer's multi-role page or a category directory, so the search can collect its vacancies separately.",
      "Only sign in or set needsPerson: true when the vacancy's own description cannot be read without the person. Use this browser's imported session and the saved vault sign-in or Google sign-in when needed. Attempt permitted sign-in and site checks before asking the person. Never ask for or expose a password the vault can type. If a real attempt still leaves the vacancy unreadable, hand off on the open page with exactly what happened.",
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
) => Promise<JobPosting>;

/** Recorded prior application snapshot for one posting, supplied as facts to the reader model. */
export interface PriorPostingApplicationFact {
  state: string;
  postingClosed: boolean;
  disposition: string | null;
  error: string | null;
}

/** A saved job's posting, read by the model in Nestor's browser. */
export function createBrowserPostingReader(
  deps: BrowserListingReadDeps & {
    /** The person's profile and settings, read fresh for each read. */
    readInputs(): Promise<{
      profile: CandidateProfile;
      searchPreferences: JobSearchPreferences;
      settings: JobFinderSettings;
    }>;
    /** Recorded sends, stops, and outcomes for the employer, to verify active cooldowns or caps. */
    readCompanyHistory?: (
      company: string,
    ) => FitCompanyApplicationHistory | undefined;
    /** Recorded latest application snapshot for this posting, supplied as facts (not a code veto). */
    readPriorApplication?: (
      jobId: number,
    ) => PriorPostingApplicationFact | undefined;
  },
): PostingReader {
  return async (job, signal) => {
    const { profile, searchPreferences } = await deps.readInputs();
    const sighting =
      job.sightings.find((entry) => entry.url === job.url) ?? job.sightings[0];
    const companyHistory = deps.readCompanyHistory?.(job.company);
    const extraInstructions: string[] = [
      "Pre-writer posting verification: check whether this vacancy is currently open and accepting active applications for this candidate before a tailored resume is written. Even if full description text is visible on the page, confirm current live open and eligibility status (do not stop early on cached board text if the employer application destination is closed or restricted). Report a rejection (via extract_jobs rejected or save_jobs_from_data closedReason/rejection) ONLY for hard unavailability or ineligibility: category 'closed' if the posting is closed, expired, filled, or removed; category 'not_a_listing' if it is a waitlist, closed intake, or talent pool not accepting active applications for an open role; category 'place' if the posting or employer page states an explicit country, region, physical-residence, or work-authorization restriction that excludes this candidate given their location and work eligibility; category 'person_exclusion' if the posting or employer states an active application cooldown, re-application waiting period, or exhausted application cap given the recorded company application history; category 'unreadable' if the live posting cannot be loaded or verified. Do not reject for ordinary role fit, skill gaps, salary, or preferences.",
    ];
    const extraHostnames: string[] = [];
    const applyUrl = job.applyUrl?.trim();
    if (applyUrl && applyUrl !== job.url) {
      const parsedApplyUrl = URL.parse(applyUrl);
      if (
        parsedApplyUrl &&
        (parsedApplyUrl.protocol === "http:" ||
          parsedApplyUrl.protocol === "https:")
      ) {
        extraHostnames.push(parsedApplyUrl.hostname);
        extraInstructions.push(
          `Direct employer application URL on record for this posting: ${applyUrl}. If the board page does not itself confirm live application availability (for example, an aggregator listing whose description text stays cached), open this employer URL (or follow the page's Apply link) to confirm the posting is still open and eligible while keeping the complete vacancy description in description.`,
        );
      }
    }
    if (job.stageNote?.trim()) {
      extraInstructions.push(
        `Stored stage note for this posting (prior note only — verify current status directly on the live page): ${JSON.stringify(job.stageNote.trim())}.`,
      );
    }
    if (
      companyHistory &&
      (companyHistory.priorSends.length > 0 ||
        companyHistory.priorStops.length > 0 ||
        (companyHistory.recordedOutcomes?.length ?? 0) > 0)
    ) {
      extraInstructions.push(
        `Recorded company application history for ${job.company} (facts for checking whether an employer cooldown or application cap applies): ${JSON.stringify(companyHistory)}`,
      );
    }
    const priorApplication = deps.readPriorApplication?.(job.id);
    if (priorApplication) {
      extraInstructions.push(
        `Stored prior application record for this posting (prior history only — verify current status directly on the live employer page before deciding whether to reject): ${JSON.stringify(priorApplication)}.`,
      );
    }
    if (job.facts.employerPageLocation) {
      extraInstructions.push(
        `Previously observed employer-page location evidence for this posting: ${JSON.stringify(job.facts.employerPageLocation)}`,
      );
    }
    const fitParts: string[] = [];
    if (job.fitScore !== null) fitParts.push(`fitScore=${job.fitScore}`);
    if (job.fitStale) fitParts.push("fitStale=true");
    if (job.fit?.limit)
      fitParts.push(`fitLimit=${JSON.stringify(job.fit.limit)}`);
    if (job.fitShort?.trim())
      fitParts.push(`fitShort=${JSON.stringify(job.fitShort.trim())}`);
    const fitSummary = job.fit?.summary?.trim() || job.fitSummary?.trim();
    if (fitSummary) fitParts.push(`fitSummary=${JSON.stringify(fitSummary)}`);
    if (fitParts.length > 0) {
      extraInstructions.push(
        `Stored prior fit assessment for this posting (prior assessment only — verify eligibility directly on the live employer page before deciding whether to reject): ${fitParts.join("; ")}.`,
      );
    }
    const discovery = await readListingInBrowser(deps, {
      listing: {
        url: job.url,
        title: job.title,
        text: [job.title, job.company, job.location, job.description].join(
          "\n",
        ),
      },
      sourceId: sighting?.sourceId ?? job.sourceLabel,
      sourceLabel: sighting?.sourceLabel ?? job.sourceLabel,
      context: {
        profile,
        searchPreferences,
        readIntendedAccountEmail: async () =>
          intendedAccountEmail((await deps.readInputs()).profile),
        readBrowserPermissions: async () =>
          browserAgentPermissionsOf((await deps.readInputs()).settings),
      },
      extraInstructions,
      ...(extraHostnames.length > 0 ? { extraHostnames } : {}),
      signal,
    });
    signal.throwIfAborted();
    const read = discovery.jobs.filter(
      (candidate) =>
        candidate.requestedListingMatch?.same === false ||
        Boolean(candidate.searchRejection) ||
        candidate.listingDetailFetch?.outcome === "enriched",
    );
    // The reading model says which vacancy it read is the requested one.
    const posting =
      read.find((candidate) => candidate.requestedListingMatch?.same) ??
      read.find(
        (candidate) => candidate.requestedListingMatch?.same !== false,
      ) ??
      read[0];
    if (!posting)
      throw new Error(
        discovery.warning ??
          "The browser agent did not finish reading this vacancy.",
      );
    return posting;
  };
}
