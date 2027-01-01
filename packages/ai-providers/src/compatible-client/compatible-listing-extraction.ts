import type { ExtractJobsFromPageInput } from "../shared";
import { fitsOpenAiCompatibleUserPayload } from "../request-compaction/model-payload-compaction";
import { buildJobsExtractionPrompt } from "../listing-extraction/listing-extraction-prompt";
import { normalizeExtractedJobs } from "../listing-extraction/listing-response-normalization";
import { prepareExtractionSelectionContext } from "../listing-extraction/listing-selection-context";
import { modelConversationKeys } from "../model-requests/model-request-identity";
import type { CompatibleClientState } from "./compatible-client-state";

const SEARCH_RESULTS_MAX_MODEL_JOBS = 60;

export const SEARCH_SOCKET_IDLE_TIMEOUT_MS = 120_000;

export async function extractJobsFromPage(
  state: CompatibleClientState,
  input: ExtractJobsFromPageInput,
) {
  const {
    validatedOptions,
    modelContextWindowTokens,
    reasoningEffortFor,
    fetchModelJson,
    withWarmExtractionCache,
  } = state;
  const maxJobs = Math.max(0, Math.floor(input.maxJobs));
  const effectiveMaxJobs =
    input.pageType === "job_detail"
      ? Math.min(maxJobs, 1)
      : Math.min(maxJobs, SEARCH_RESULTS_MAX_MODEL_JOBS);
  if (effectiveMaxJobs === 0) {
    return [];
  }

  const pageHostLabel = (() => {
    try {
      return new URL(input.pageUrl).hostname;
    } catch {
      return "the configured job site";
    }
  })();
  const systemPrompt = buildJobsExtractionPrompt(input.pageType);
  const timeoutMs = validatedOptions?.requestTimeoutMs;
  const preparedSelection = prepareExtractionSelectionContext(
    input.selectionContext,
  );
  const selectionEvidence = preparedSelection.selectionContext
    ? { selectionContext: preparedSelection.selectionContext }
    : {};
  const excludedUrls = input.excludedCanonicalUrls?.length
    ? { excludedCanonicalUrls: input.excludedCanonicalUrls }
    : {};
  // Keep the entire unified system prompt and the shared selection prefix
  // ahead of pageType, the page, requested count and presentation details.
  const pageEvidence = {
    ...selectionEvidence,
    pageType: input.pageType,
    ...(input.pageType === "search_results"
      ? { maxJobs: effectiveMaxJobs }
      : {}),
    pageUrl: input.pageUrl,
    pageText: input.pageText,
    ...excludedUrls,
  };
  const lines =
    input.pageType === "job_detail" ? input.pageText.split("\n") : undefined;
  const numberedEvidence = lines && {
    ...selectionEvidence,
    pageType: input.pageType,
    pageTextHasLineNumbers: true,
    pageUrl: input.pageUrl,
    pageText: lines
      .map((line, index) => (line.trim() ? `${index + 1}: ${line}` : line))
      .join("\n"),
    ...excludedUrls,
  };
  // Line numbers are an optional presentation of the same text. If their
  // overhead would trigger request compaction, send the original evidence.
  const useLineReferences =
    numberedEvidence &&
    fitsOpenAiCompatibleUserPayload({
      operation: "extractJobsFromPage",
      modelContextWindowTokens,
      systemPrompt,
      userPayload: numberedEvidence,
    });
  const userPayload = useLineReferences ? numberedEvidence : pageEvidence;
  const serializedUserPayload = JSON.stringify(userPayload);
  const candidateStableLead = preparedSelection.wholeContextStable
    ? JSON.stringify(selectionEvidence).slice(0, -1)
    : preparedSelection.stablePrefix
      ? JSON.stringify({
          selectionContext: preparedSelection.stablePrefix,
        }).slice(0, -2)
      : undefined;
  const stableLead =
    candidateStableLead && serializedUserPayload.startsWith(candidateStableLead)
      ? candidateStableLead
      : undefined;
  const candidateSharedLead = preparedSelection.wholeContextShared
    ? stableLead
    : preparedSelection.sharedPrefix
      ? JSON.stringify({
          selectionContext: preparedSelection.sharedPrefix,
        }).slice(0, -2)
      : undefined;
  const sharedLead =
    candidateSharedLead && serializedUserPayload.startsWith(candidateSharedLead)
      ? candidateSharedLead
      : undefined;

  const conversationKey = modelConversationKeys.jobPageExtraction();
  // Plan 2B (ADR 0079 2026-12-02 amendment): live DeepSeek V4.1 Flash
  // matched benchmarks (including selectionContext rejection cases) showed
  // extractJobsFromPage gets 1.48x avg / 2.65x p95 speedup with 39/39
  // recall, 0 forbidden, 6/6 rejections, and 13/13 country expansion on
  // page_read ("low" default, overridable via
  // NESTOR_AI_PAGE_READ_REASONING_EFFORT).
  const extractionReasoningEffort = reasoningEffortFor("page_read");
  // When search-wide shared context is substantial (enough to earn its own
  // explicit cache breakpoint on Anthropic Messages / OpenAI Responses) and
  // distinct from site-scoped fields, place breakpoints at both boundaries
  // so multi-site runs reuse sharedLead and same-site pages reuse stableLead.
  const MIN_SHARED_LEAD_BREAKPOINT_CHARS = 1_024;
  const splitSharedLead =
    sharedLead !== undefined &&
    stableLead !== undefined &&
    stableLead.length > sharedLead.length &&
    stableLead.startsWith(sharedLead) &&
    sharedLead.length >= MIN_SHARED_LEAD_BREAKPOINT_CHARS;
  const sendExtraction = () =>
    fetchModelJson("extractJobsFromPage", systemPrompt, userPayload, {
      timeoutMs,
      ...(input.signal ? { signal: input.signal } : {}),
      conversationKey,
      promptCache: {
        stableSystem: systemPrompt,
        ...(splitSharedLead
          ? {
              stableLead: sharedLead,
              stableLeadEnd: stableLead.slice(sharedLead.length),
            }
          : stableLead
            ? { stableLead }
            : {}),
      },
      ...(input.pageType === "search_results"
        ? { preserveFullPayload: true }
        : {}),
      ...(input.onStreamEvent ? { onStreamEvent: input.onStreamEvent } : {}),
      reasoningEffort: extractionReasoningEffort,
    });
  const systemWaveKey = JSON.stringify([conversationKey, systemPrompt]);
  const sharedWaveKey = sharedLead
    ? JSON.stringify([conversationKey, systemPrompt, sharedLead])
    : undefined;
  const leadWaveKey = stableLead
    ? JSON.stringify([conversationKey, systemPrompt, stableLead])
    : undefined;
  const warmOptions = input.onStreamEvent
    ? { onStreamEvent: input.onStreamEvent }
    : undefined;
  // Coordinate search-wide shared prefix (system + shared selectionContext)
  // before parallel multi-site calls fan out, and site-scoped prefix (when
  // distinct) for parallel parts/pages of the same site. Record inner keys
  // warmed by the outer leader so same-site followers fan out in one wave
  // instead of serializing a second round-trip behind a new inner leader.
  const outerWaveKey = sharedWaveKey ?? systemWaveKey;
  const payload = await withWarmExtractionCache(
    outerWaveKey,
    input.signal,
    async (outerWave, timedOut) => {
      if (
        !leadWaveKey ||
        leadWaveKey === outerWaveKey ||
        timedOut ||
        outerWave.warmedInnerKeys.has(leadWaveKey)
      ) {
        return await sendExtraction();
      }
      return await withWarmExtractionCache(
        leadWaveKey,
        input.signal,
        async () => {
          const result = await sendExtraction();
          outerWave.warmedInnerKeys.add(leadWaveKey);
          return result;
        },
        warmOptions,
      );
    },
    warmOptions,
  );

  return normalizeExtractedJobs({
    payload,
    pageHostLabel,
    pageUrl: input.pageUrl,
    pageType: input.pageType,
    effectiveMaxJobs,
    descriptionSourceLines: useLineReferences ? lines : undefined,
  });
}
