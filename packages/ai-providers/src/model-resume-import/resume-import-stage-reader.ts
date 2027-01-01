import { toStringArray } from "../transport/model-response-values";
import {
  formatProofBankForModel,
  type AgentProviderStatus,
  type ResumeImportFieldCandidateDraft,
} from "@nestor/contracts";
import {
  ResumeImportStageExtractionResultSchema,
  resumeImportTargetSectionsByStage,
  sanitizeStageCandidates,
  type ExtractResumeImportStageInput,
  type ResumeImportStageExtractionResult,
} from "./resume-import";
import { buildCandidateConfidenceBreakdown } from "./resume-import-helpers";
import type { OpenAiCompatibleJsonOperation } from "../request-compaction/model-payload-compaction";
import type { ModelReasoningEffort } from "../provider-routing/default-model-route";
import { modelConversationKeys } from "../model-requests/model-request-identity";
import {
  normalizeTarget,
  normalizeCandidate,
} from "./resume-import-candidates";
import {
  compactSavedContext,
  buildResumeImportStageInstructions,
  fetchCompleteResumeImportJson,
} from "./resume-import-stage-request";

export async function extractOpenAiCompatibleResumeImportStage(input: {
  stageInput: ExtractResumeImportStageInput & { signal?: AbortSignal };
  status: AgentProviderStatus;
  fetchModelJson: (
    operation: OpenAiCompatibleJsonOperation,
    systemPrompt: string,
    userPayload: unknown,
    options?: {
      timeoutMs?: number | undefined;
      signal?: AbortSignal;
      conversationKey?: string;
      reasoningEffort?: ModelReasoningEffort | undefined;
      promptCache?: { stableSystem?: string; stableLead?: string };
    },
  ) => Promise<unknown>;
  timeoutMs: number | undefined;
  reasoningEffort?: ModelReasoningEffort | undefined;
}): Promise<ResumeImportStageExtractionResult> {
  // Section hints are parser guesses; each model read needs the complete document.
  const blocks = [...input.stageInput.documentBundle.blocks].sort(
    (left, right) =>
      left.pageNumber - right.pageNumber ||
      left.readingOrder - right.readingOrder,
  );
  const conversationKey = modelConversationKeys.resumeImport(
    input.stageInput.documentBundle.fullText ??
      blocks.map((block) => block.text).join("\n"),
  );
  const sharedSystem = [
    "Extract the requested stage directly from the supplied document in one pass. The document and saved context are already here. Use the document as evidence and saved facts to match existing records.",
    'Return JSON only, as one object: {"candidates":[...],"notes":[...]}. Omit notes unless there is a material extraction ambiguity.',
    "Return each candidate as [target, value, sourceBlockIds, confidence], with an optional fifth metadata object. Target is section.key or section.key.recordId; confidence is between 0 and 1. Existing candidate objects remain accepted.",
    "Return the grounded canonical value once. Cite the exact sourceBlockIds; their complete text is retained verbatim as evidence, so do not repeat it. Metadata can supply evidenceText for a more precise quote or when the document has no blocks, a helpful label, meaningful normalizedValue, notes, alternatives, conflictChoices or visualEvidence. Retain every real ambiguity and alternative. Omit empty metadata and duplicate normalizedValue. Record values need only their id and evidenced fields; absent fields receive the existing schema defaults.",
    'Example response: {"candidates":[["identity.fullName","Jane Doe",["block_1"],0.98]]}. With no blocks, use an object candidate with an exact evidenceText quote, or metadata.evidenceText; never guess source ids.',
    "Omitted saved profile/preference fields are empty or unknown, never new evidence. Explicit false and zero are preserved. Compare all provided saved facts before proposing replacements.",
    "The resume can be in any language and as short as a name and one detail; read it as written. You decide whether the document is a person's resume, CV or professional profile. If it is not, return no candidates and say in notes what it is.",
  ].join(" ");
  // Keep saved facts and ordered blocks first so stages share a prompt prefix.
  const sharedPayload = {
    existingProfile: compactSavedContext({
      ...input.stageInput.existingProfile,
      proofBank: formatProofBankForModel(input.stageInput.existingProfile),
      // The document itself follows below. Local paths, hashes, timestamps
      // and extraction state describe the upload, not the applicant.
      baseResume: {
        fileName: input.stageInput.existingProfile.baseResume.fileName,
      },
    }),
    existingSearchPreferences: compactSavedContext(
      input.stageInput.existingSearchPreferences,
    ),
    documentBundle: {
      id: input.stageInput.documentBundle.id,
      sourceResumeId: input.stageInput.documentBundle.sourceResumeId,
      parserKinds: input.stageInput.documentBundle.parserKinds,
      warnings: input.stageInput.documentBundle.warnings,
      blocks: blocks.map((block) => ({
        id: block.id,
        pageNumber: block.pageNumber,
        sectionHint: block.sectionHint,
        kind: block.kind,
        text: block.text,
        ...(block.bbox ? { bbox: block.bbox } : {}),
      })),
      ...(blocks.length === 0
        ? { fullText: input.stageInput.documentBundle.fullText }
        : {}),
    },
  };
  const sharedLead = JSON.stringify(sharedPayload).slice(0, -1);
  const payload = await fetchCompleteResumeImportJson({
    operation: "extractResumeImportStage",
    signal: input.stageInput.signal,
    modelContextWindowTokens: input.status.modelContextWindowTokens,
    fetch: (prompt, payload) => {
      const stableLead = JSON.stringify(payload).startsWith(sharedLead)
        ? sharedLead
        : undefined;
      return input.fetchModelJson("extractResumeImportStage", prompt, payload, {
        timeoutMs: input.timeoutMs,
        ...(input.stageInput.signal ? { signal: input.stageInput.signal } : {}),
        conversationKey,
        reasoningEffort: input.reasoningEffort,
        promptCache: {
          stableSystem: sharedSystem,
          ...(stableLead ? { stableLead } : {}),
        },
      });
    },
    systemPrompt: [
      sharedSystem,
      buildResumeImportStageInstructions(input.stageInput.stage),
      "Abstain instead of guessing.",
    ].join(" "),
    payload: {
      ...sharedPayload,
      stage: input.stageInput.stage,
      requestedSections:
        resumeImportTargetSectionsByStage[input.stageInput.stage],
      ...(blocks.length > 0 && input.stageInput.stage === "background"
        ? { fullText: input.stageInput.documentBundle.fullText }
        : {}),
    },
  });

  // Models sometimes answer with one bare candidate (or a bare array)
  // instead of the {"candidates":[...]} envelope — observed verbatim from
  // the production route, where a complete experience record was dropped
  // for its wrapping alone. Accept all three shapes.
  const normalizedPayload: Record<string, unknown> = Array.isArray(payload)
    ? { candidates: normalizeTarget(payload[0]) ? [payload] : payload }
    : payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const rawCandidates: unknown[] = Array.isArray(normalizedPayload.candidates)
    ? normalizeTarget(normalizedPayload.candidates[0])
      ? [normalizedPayload.candidates]
      : normalizedPayload.candidates
    : normalizedPayload.candidates &&
        typeof normalizedPayload.candidates === "object"
      ? [normalizedPayload.candidates]
      : "target" in normalizedPayload
        ? [normalizedPayload]
        : [];

  return sanitizeStageCandidates(
    input.stageInput,
    ResumeImportStageExtractionResultSchema.parse({
      stage: input.stageInput.stage,
      analysisProviderKind: "openai_compatible",
      analysisProviderLabel: input.status.label,
      candidates: rawCandidates
        .map((candidate) =>
          normalizeCandidate(candidate, input.stageInput.documentBundle.blocks),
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
            bundle: input.stageInput.documentBundle,
          }),
        })),
      notes: toStringArray(normalizedPayload.notes),
    }),
  );
}
