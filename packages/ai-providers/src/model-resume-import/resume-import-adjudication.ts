import { toStringArray } from "../transport/model-response-values";
import {
  formatProofBankForModel,
  type AgentProviderStatus,
  type ResumeImportFieldCandidateDraft,
} from "@nestor/contracts";
import {
  ResumeImportAdjudicationResultSchema,
  type AdjudicateResumeImportCandidatesInput,
  type ResumeImportAdjudicationResult,
} from "./resume-import";
import { buildCandidateConfidenceBreakdown } from "./resume-import-helpers";
import type { OpenAiCompatibleJsonOperation } from "../request-compaction/model-payload-compaction";
import { modelConversationKeys } from "../model-requests/model-request-identity";
import { normalizeCandidate } from "./resume-import-candidates";
import { fetchCompleteResumeImportJson } from "./resume-import-stage-request";

// Post-adjudication confidence weighting: adjudicated candidates are assigned a lower
// normalization risk and higher conflict risk compared with extract-path defaults,
// reflecting the pro-normalization review pass that produced them.
const POST_ADJ_NORMALIZATION_RISK = 0.1;

const POST_ADJ_CONFLICT_RISK = 0.34;

export async function adjudicateOpenAiCompatibleResumeImportCandidates(input: {
  adjudicationInput: AdjudicateResumeImportCandidatesInput;
  status: AgentProviderStatus;
  fetchModelJson: (
    operation: OpenAiCompatibleJsonOperation,
    systemPrompt: string,
    userPayload: unknown,
    options?: {
      timeoutMs?: number | undefined;
      signal?: AbortSignal;
      conversationKey?: string;
    },
  ) => Promise<unknown>;
  timeoutMs: number | undefined;
}): Promise<ResumeImportAdjudicationResult> {
  const conversationKey = modelConversationKeys.resumeImport(
    input.adjudicationInput.documentBundle.fullText ??
      input.adjudicationInput.documentBundle.blocks
        .map((block) => block.text)
        .join("\n"),
  );
  const payload = await fetchCompleteResumeImportJson({
    operation: "adjudicateResumeImportCandidates",
    signal: input.adjudicationInput.signal,
    modelContextWindowTokens: input.status.modelContextWindowTokens,
    fetch: (prompt, payload) =>
      input.fetchModelJson(
        "adjudicateResumeImportCandidates",
        prompt,
        payload,
        {
          timeoutMs: input.timeoutMs,
          conversationKey,
          ...(input.adjudicationInput.signal
            ? { signal: input.adjudicationInput.signal }
            : {}),
        },
      ),
    systemPrompt: [
      "You adjudicate conflicting resume import candidates produced by document text extraction and visual scan extraction.",
      "Return JSON only with candidates, notes, and warnings arrays.",
      "Use Pro-style normalization only: produce validated import candidate drafts when a safer normalized value can be grounded in the supplied candidates and document blocks.",
      "Distinguish a desired pay target from a minimum acceptable amount. Only an explicit floor or range supplies a search minimum.",
      "Do not invent values. Do not write to the canonical profile. If the conflict is still ambiguous, return no candidates and explain the review need in notes.",
      "Each candidate must include target, label, value, normalizedValue when useful, evidenceText, sourceBlockIds, confidence, notes, alternatives, and may include visualEvidence.",
      "Each candidate target must be an object, not a string.",
      'Example candidate: {"target":{"section":"experience","key":"record","recordId":"experience_1"},"label":"Current role","value":{"title":"Engineer"},"confidence":0.9,"evidenceText":"Senior Engineer at Acme","sourceBlockIds":["b1"],"notes":[],"alternatives":[],"conflictChoices":[{"id":"c1","sourceLabel":"Text extraction","sourceKind":"document_text","confidence":0.85,"valuePreview":"Engineer","recommended":true}],"visualEvidence":[]}',
    ].join(" "),
    payload: {
      existingProfile: {
        ...input.adjudicationInput.existingProfile,
        proofBank: formatProofBankForModel(
          input.adjudicationInput.existingProfile,
        ),
      },
      existingSearchPreferences:
        input.adjudicationInput.existingSearchPreferences,
      documentBundle: {
        id: input.adjudicationInput.documentBundle.id,
        sourceFileKind: input.adjudicationInput.documentBundle.sourceFileKind,
        quality: input.adjudicationInput.documentBundle.quality ?? null,
        warnings: input.adjudicationInput.documentBundle.warnings,
        ...(input.adjudicationInput.documentBundle.blocks.length === 0
          ? { fullText: input.adjudicationInput.documentBundle.fullText }
          : {}),
        blocks: input.adjudicationInput.documentBundle.blocks.map((block) => ({
          id: block.id,
          pageNumber: block.pageNumber,
          sectionHint: block.sectionHint,
          kind: block.kind,
          text: block.text,
        })),
      },
      candidates: input.adjudicationInput.candidates,
    },
  });

  const normalizedPayload =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const candidates = Array.isArray(normalizedPayload.candidates)
    ? normalizedPayload.candidates
        .map((candidate) =>
          normalizeCandidate(
            candidate,
            input.adjudicationInput.documentBundle.blocks,
          ),
        )
        .filter((candidate): candidate is ResumeImportFieldCandidateDraft =>
          Boolean(candidate),
        )
        .map((candidate) => ({
          ...candidate,
          confidenceBreakdown: buildCandidateConfidenceBreakdown({
            candidate: {
              target: candidate.target,
              confidence: candidate.confidence,
              sourceBlockIds: candidate.sourceBlockIds,
            },
            bundle: input.adjudicationInput.documentBundle,
            normalizationRisk: POST_ADJ_NORMALIZATION_RISK,
            conflictRisk: POST_ADJ_CONFLICT_RISK,
          }),
        }))
    : [];

  return ResumeImportAdjudicationResultSchema.parse({
    candidates,
    notes: toStringArray(normalizedPayload.notes),
    warnings: [...toStringArray(normalizedPayload.warnings)],
  });
}
