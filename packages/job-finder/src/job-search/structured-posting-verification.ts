import type * as AiProviders from "@nestor/ai-providers";
import type { JobFinderAiClient } from "@nestor/ai-providers";
import type {
  AtsAvailabilityEvidence,
  CandidateProfile,
  EligibilityConflictBehavior,
  FitCompanyApplicationHistory,
  JobDetail,
  SavedFitAnswer,
  SavedOptionFallback,
} from "@nestor/contracts";
import type { PriorPostingSendMatch } from "@nestor/db/applications";
import type { PriorPostingApplicationFact } from "./posting-verification-facts";

export function storedFitEvidence(
  job: JobDetail,
  fitParts: readonly string[],
  fitSummary: string | undefined,
): Record<string, unknown> | undefined {
  return fitParts.length > 0
    ? {
        ...(job.fitScore !== null ? { fitScore: job.fitScore } : {}),
        ...(job.fitStale ? { fitStale: true } : {}),
        ...(job.fit?.closed ? { fitClosed: true } : {}),
        ...(job.fit?.eligibility
          ? { fitEligibility: job.fit.eligibility }
          : {}),
        ...(job.fit?.limit ? { fitLimit: job.fit.limit } : {}),
        ...(job.fitShort?.trim() ? { fitShort: job.fitShort.trim() } : {}),
        ...(fitSummary ? { fitSummary } : {}),
      }
    : undefined;
}

export function recordUnavailableEvidence(
  deps: {
    onUnavailableEvidence?: (
      jobId: number,
      evidence: AtsAvailabilityEvidence,
    ) => void;
  },
  job: JobDetail,
  evidence: AtsAvailabilityEvidence,
  {
    liveUnavailableEvidence,
    locationFacts,
    extraInstructions,
  }: {
    liveUnavailableEvidence: AtsAvailabilityEvidence[];
    locationFacts: Record<string, unknown>;
    extraInstructions: string[];
  },
) {
  liveUnavailableEvidence.push(evidence);
  locationFacts.liveAtsAvailabilityEvidence = [...liveUnavailableEvidence];
  deps.onUnavailableEvidence?.(job.id, evidence);
  extraInstructions.push(
    `Live structured ATS check: ${evidence.detail} Verify on the employer page whether this vacancy is closed.`,
  );
}

export function verificationPayload(
  job: JobDetail,
  {
    chatWithTools,
    contextWindowTokens,
    signal,
    profile,
    savedAnswers,
    countryOptionFallbacks,
    eligibilityConflictPolicy,
  }: {
    chatWithTools: NonNullable<JobFinderAiClient["chatWithTools"]>;
    contextWindowTokens: number | undefined;
    signal: AbortSignal;
    profile: CandidateProfile;
    savedAnswers: readonly SavedFitAnswer[] | undefined;
    countryOptionFallbacks: readonly SavedOptionFallback[] | undefined;
    eligibilityConflictPolicy: EligibilityConflictBehavior;
  },
  {
    locationFacts,
    sameUrlLedgerMatches,
    companyHistory,
    priorApplication,
    storedFit,
  }: {
    locationFacts: Record<string, unknown>;
    sameUrlLedgerMatches: readonly PriorPostingSendMatch[];
    companyHistory: FitCompanyApplicationHistory | undefined;
    priorApplication: PriorPostingApplicationFact | undefined;
    storedFit: Record<string, unknown> | undefined;
  },
) {
  return {
    client: { chatWithTools },
    conversationKey: `posting_verify:${profile.id}`,
    ...(contextWindowTokens ? { contextWindowTokens } : {}),
    signal,
    profile,
    ...(savedAnswers?.length ? { savedAnswers } : {}),
    ...(countryOptionFallbacks?.length ? { countryOptionFallbacks } : {}),
    eligibilityConflictPolicy,
    requestedListing: {
      url: job.url,
      applyUrl: job.applyUrl ?? null,
      title: job.title,
      company: job.company,
      location: job.location,
      storedLocationFacts: locationFacts,
      ...(job.stageNote?.trim() ? { stageNote: job.stageNote.trim() } : {}),
      ...(sameUrlLedgerMatches.length > 0 ? { sameUrlLedgerMatches } : {}),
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
  };
}

export function isFatalVerificationError(
  error: unknown,
  signal: AbortSignal,
  {
    getRejectedModelRequest,
    getAiProviderAccessFailure,
    isAiProviderRateLimited,
    isAiServiceBusy,
  }: Pick<
    typeof AiProviders,
    | "getRejectedModelRequest"
    | "getAiProviderAccessFailure"
    | "isAiProviderRateLimited"
    | "isAiServiceBusy"
  >,
) {
  return (
    signal.aborted ||
    (error instanceof Error && error.name === "AbortError") ||
    getRejectedModelRequest(error) ||
    getAiProviderAccessFailure(error) ||
    isAiProviderRateLimited(error) ||
    isAiServiceBusy(error)
  );
}
