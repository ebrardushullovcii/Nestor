import type * as AiProviders from "@nestor/ai-providers";
import type { PriorPostingSendMatch } from "@nestor/db/applications";
import type {
  AtsAvailabilityEvidence,
  CandidateProfile,
  DiscoveryRunResult,
  EligibilityConflictBehavior,
  FitCompanyApplicationHistory,
  JobDetail,
  JobFinderSettings,
  JobPosting,
  JobSearchPreferences,
  ReadDiscoveryPostingPage,
  SavedFitAnswer,
  SavedOptionFallback,
} from "@nestor/contracts";
import type { BrowserListingReadDeps } from "./browser-listing-read";
import {
  createAtsCandidateUrlReader,
  createPostingReadClients,
} from "./posting-read-clients";
import {
  appendCurrentPostingFacts,
  appendDirectApplyDestination,
  appendPriorApplication,
  appendPriorAvailability,
  appendPriorFit,
  postingEligibilityInstructions,
  recordedCompanyHistory,
  type PriorPostingApplicationFact,
} from "./posting-verification-facts";
import {
  storedFitEvidence,
  recordUnavailableEvidence,
  verificationPayload,
  isFatalVerificationError,
} from "./structured-posting-verification";
import {
  createBrowserVerificationRead,
  resolveDirectNavigation,
  isFatalDirectOpenError,
  listingFallbackInstructions,
  selectVerifiedPosting,
  throwPostingReadFailure,
} from "./browser-posting-verification";
import { PostingAiAccessError } from "./posting-read-errors";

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

type BrowserPostingReaderDeps = BrowserListingReadDeps & {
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
};

/** A saved job's posting, verified via direct structured ATS JSON when available and otherwise read in Nestor's browser. */
export function createBrowserPostingReader(
  deps: BrowserPostingReaderDeps,
): PostingReader {
  const { loadAiProviders, loadBrowserAgent, getHttpPageReader } =
    createPostingReadClients(deps.readHttpPage);
  const candidateAtsUrlsFor = createAtsCandidateUrlReader(loadBrowserAgent);
  return async (job, signal) => {
    const { profile, searchPreferences, settings } = await deps.readInputs();
    const {
      browserFacts,
      structuredFacts,
      destination,
      extraInstructions,
      fitParts,
      fitSummary,
    } = prepareSavedPostingVerification(deps, job, {
      profile,
      searchPreferences,
      settings,
      signal,
    });
    const { directExternalApplyUrl, directUrlInstruction } = destination;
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
        deps.aiClient.getStatus("discovery").modelContextWindowTokens ??
        undefined;
      const storedFit = storedFitEvidence(job, fitParts, fitSummary);
      const liveUnavailableEvidence: AtsAvailabilityEvidence[] = [];
      for (const atsUrl of candidateAtsUrls) {
        signal.throwIfAborted();
        const probed = await probeStructuredAtsPosting(
          { readPage: readHttpPage, signal },
          atsUrl,
          { companyHint: job.company },
        );
        if (probed.status === "unavailable") {
          recordUnavailableEvidence(deps, job, probed.evidence, {
            liveUnavailableEvidence,
            locationFacts: structuredFacts.locationFacts,
            extraInstructions,
          });
          continue;
        }
        if (probed.status !== "found") continue;
        const livePosting = probed.posting;
        try {
          const verified = await verifyStructuredAtsPosting({
            ...verificationPayload(
              job,
              {
                chatWithTools,
                contextWindowTokens,
                ...browserFacts,
              },
              { ...structuredFacts, storedFit },
            ),
            livePosting,
          });
          if (verified) return verified;
        } catch (error) {
          const provider = await loadAiProviders();
          if (isFatalVerificationError(error, signal, provider)) throw error;
          // Non-fatal verification error falls back cleanly to browser reading.
        }
        break;
      }
    }

    if (deps.waitForBrowserReady) {
      await deps.waitForBrowserReady();
      signal.throwIfAborted();
    }
    const runRead = createBrowserVerificationRead(deps, job, browserFacts);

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
        const provider = await loadAiProviders();
        if (isFatalDirectOpenError(error, signal, detail, provider))
          throw error;
        directOpenFailure = detail;
      }
      ({ directDiscovery, directOpenFailure } = resolveDirectNavigation(
        directDiscovery,
        directExternalApplyUrl,
        directOpenFailure,
      ));
      if (directDiscovery) {
        discovery = directDiscovery;
      } else {
        signal.throwIfAborted();
        const fallbackInstructions = listingFallbackInstructions(
          job,
          extraInstructions,
          { directExternalApplyUrl, directUrlInstruction, directOpenFailure },
        );
        discovery = await runRead({ instructions: fallbackInstructions });
      }
    } else {
      discovery = await runRead({ instructions: extraInstructions });
    }
    signal.throwIfAborted();
    const { posting, matchesKnownUrl } = selectVerifiedPosting(discovery, job);
    if (!posting) {
      const { warning, accessBlockerReason } =
        postingReadFailureDetails(discovery);
      if (warning) {
        const provider = await loadAiProviders();
        throwPostingAiError(warning, provider);
      }
      throwPostingReadFailure(warning, accessBlockerReason);
    }
    return { ...posting, matchedByListingUrl: matchesKnownUrl(posting) };
  };
}

function readVerificationContext(
  deps: BrowserPostingReaderDeps,
  job: JobDetail,
  profile: CandidateProfile,
  settings: JobFinderSettings,
) {
  const eligibilityConflictPolicy =
    deps.resolveEligibilityConflictPolicy?.(job, settings) ?? "skip";
  const sighting =
    job.sightings.find((entry) => entry.url === job.url) ?? job.sightings[0];
  const companyHistory = recordedCompanyHistory(
    deps.readCompanyHistory?.(job.company),
  );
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
  return {
    eligibilityConflictPolicy,
    sighting,
    companyHistory,
    sameUrlLedgerMatches,
    savedAnswers,
    countryOptionFallbacks,
  };
}

function postingReadFailureDetails(discovery: DiscoveryRunResult) {
  const warning = discovery.warning?.trim();
  const accessBlockerReason =
    discovery.agentMetadata?.accessBlockerReason ?? null;
  return { warning, accessBlockerReason };
}

function throwPostingAiError(
  warning: string,
  {
    AI_MODEL_NOT_CONFIGURED_MESSAGE,
    NO_AI_PROVIDER_REASON,
    aiProviderAccessReasonFromMessage,
    isAiProviderAccessMessage,
  }: Pick<
    typeof AiProviders,
    | "AI_MODEL_NOT_CONFIGURED_MESSAGE"
    | "NO_AI_PROVIDER_REASON"
    | "aiProviderAccessReasonFromMessage"
    | "isAiProviderAccessMessage"
  >,
) {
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

function prepareSavedPostingVerification(
  deps: BrowserPostingReaderDeps,
  job: JobDetail,
  {
    profile,
    searchPreferences,
    settings,
    signal,
  }: Awaited<ReturnType<BrowserPostingReaderDeps["readInputs"]>> & {
    signal: AbortSignal;
  },
) {
  const {
    eligibilityConflictPolicy,
    sighting,
    companyHistory,
    sameUrlLedgerMatches,
    savedAnswers,
    countryOptionFallbacks,
  } = readVerificationContext(deps, job, profile, settings);
  const { conflictSettledAtApply, extraInstructions } =
    postingEligibilityInstructions(eligibilityConflictPolicy);
  const { extraHostnames, directExternalApplyUrl, directUrlInstruction } =
    appendDirectApplyDestination(job, extraInstructions);
  const locationFacts = appendCurrentPostingFacts(extraInstructions, job, {
    profile,
    conflictSettledAtApply,
    sameUrlLedgerMatches,
    companyHistory,
  });
  const priorApplication = deps.readPriorApplication?.(job.id);
  appendPriorApplication(extraInstructions, priorApplication);
  const { fitParts, fitSummary } = appendPriorFit(
    extraInstructions,
    job,
    eligibilityConflictPolicy,
    conflictSettledAtApply,
  );
  appendPriorAvailability(extraInstructions, job);

  return {
    browserFacts: {
      profile,
      searchPreferences,
      savedAnswers,
      countryOptionFallbacks,
      eligibilityConflictPolicy,
      extraHostnames,
      signal,
      sighting,
    },
    structuredFacts: {
      locationFacts,
      sameUrlLedgerMatches,
      companyHistory,
      priorApplication,
    },
    destination: { directExternalApplyUrl, directUrlInstruction },
    extraInstructions,
    fitParts,
    fitSummary,
  };
}
