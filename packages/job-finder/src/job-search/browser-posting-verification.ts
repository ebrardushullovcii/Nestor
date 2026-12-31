import type * as AiProviders from "@nestor/ai-providers";
import {
  browserAgentPermissionsOf,
  intendedAccountEmail,
  type CandidateProfile,
  type DiscoveryAccessBlockerReason,
  type DiscoveryRunResult,
  type EligibilityConflictBehavior,
  type JobDetail,
  type JobPosting,
  type JobSearchPreferences,
  type SavedFitAnswer,
  type SavedOptionFallback,
} from "@nestor/contracts";
import { isSpecificApplyUrl } from "@nestor/db/job-store";
import {
  readListingInBrowser,
  type BrowserListingReadDeps,
} from "./browser-listing-read";
import {
  findLast,
  listingIdentity,
  normalizeListingUrlKey,
} from "./listing-read-identity";
import { PostingAccessBlockedError } from "./posting-read-errors";

export function createBrowserVerificationRead(
  deps: BrowserListingReadDeps & {
    readInputs(): Promise<{
      profile: CandidateProfile;
      settings: Parameters<typeof browserAgentPermissionsOf>[0];
    }>;
  },
  job: JobDetail,
  {
    profile,
    searchPreferences,
    savedAnswers,
    countryOptionFallbacks,
    eligibilityConflictPolicy,
    extraHostnames,
    signal,
    sighting,
  }: {
    profile: CandidateProfile;
    searchPreferences: JobSearchPreferences;
    savedAnswers: readonly SavedFitAnswer[] | undefined;
    countryOptionFallbacks: readonly SavedOptionFallback[] | undefined;
    eligibilityConflictPolicy: EligibilityConflictBehavior;
    extraHostnames: readonly string[];
    signal: AbortSignal;
    sighting: JobDetail["sightings"][number] | undefined;
  },
) {
  return (options: { startingUrl?: string; instructions: readonly string[] }) =>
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
}

export function isFatalDirectOpenError(
  error: unknown,
  signal: AbortSignal,
  detail: string,
  {
    getRejectedModelRequest,
    getAiProviderAccessFailure,
    isAiProviderAccessMessage,
    isAiProviderRateLimited,
    isAiServiceBusy,
  }: Pick<
    typeof AiProviders,
    | "getRejectedModelRequest"
    | "getAiProviderAccessFailure"
    | "isAiProviderAccessMessage"
    | "isAiProviderRateLimited"
    | "isAiServiceBusy"
  >,
) {
  return (
    signal.aborted ||
    (error instanceof Error && error.name === "AbortError") ||
    getRejectedModelRequest(error) ||
    getAiProviderAccessFailure(error) ||
    isAiProviderAccessMessage(detail) ||
    isAiProviderRateLimited(error) ||
    isAiServiceBusy(error) ||
    detail === "Browser navigation is unavailable." ||
    /Close a browser tab before opening another/i.test(detail)
  );
}

export function resolveDirectNavigation(
  directDiscovery: DiscoveryRunResult | null,
  directExternalApplyUrl: string,
  directOpenFailure: string | null,
) {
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
  return { directDiscovery, directOpenFailure };
}

export function listingFallbackInstructions(
  job: JobDetail,
  extraInstructions: readonly string[],
  {
    directExternalApplyUrl,
    directUrlInstruction,
    directOpenFailure,
  }: {
    directExternalApplyUrl: string;
    directUrlInstruction: string | undefined;
    directOpenFailure: string | null;
  },
) {
  return extraInstructions.map((instruction) =>
    instruction === directUrlInstruction
      ? `Opening the direct employer application URL on record (${directExternalApplyUrl}) failed before the page loaded (${directOpenFailure ?? "navigation error"}). Opened the original board listing URL (${job.url}) instead: check whether the board listing is still open and provides a working or updated employer application link, or confirm that the employer posting is closed or unreachable.`
      : instruction,
  );
}

export function selectVerifiedPosting(
  discovery: DiscoveryRunResult,
  job: JobDetail,
) {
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
        candidate.applicationUrl && isSpecificApplyUrl(candidate.applicationUrl)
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
  const mismatchSupersedesMatched = mismatchOverridesRead(
    read,
    latestMatched,
    latestMismatch,
    { mismatchCanonicalKey, knownListingUrlKeys, knownSpecificApplyUrlKeys },
  );
  const posting =
    (mismatchSupersedesMatched ? latestMismatch : latestMatched) ??
    findLast(
      read,
      (candidate) => candidate.requestedListingMatch?.same !== false,
    ) ??
    read.at(-1);
  return { posting, matchesKnownUrl };
}

function mismatchOverridesRead(
  read: JobPosting[],
  latestMatched: JobPosting | undefined,
  latestMismatch: JobPosting | undefined,
  {
    mismatchCanonicalKey,
    knownListingUrlKeys,
    knownSpecificApplyUrlKeys,
  }: {
    mismatchCanonicalKey: string | null;
    knownListingUrlKeys: Set<string>;
    knownSpecificApplyUrlKeys: Set<string>;
  },
) {
  return Boolean(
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
          latestMismatch.producingPageUrl !== latestMatched.producingPageUrl))),
  );
}

export function throwPostingReadFailure(
  warning: string | undefined,
  accessBlockerReason: DiscoveryAccessBlockerReason | null,
): never {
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
