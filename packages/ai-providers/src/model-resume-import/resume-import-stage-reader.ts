import { toStringArray } from "../transport/model-response-values";
import {
  formatProofBankForModel,
  type AgentProviderStatus,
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
    'Return each candidate as {"target":"section.key" or "section.key.recordId","value":...,"sourceBlockIds":[...],"confidence":0 to 1}. Every candidate is its own object inside the candidates array.',
    "Return the grounded canonical value once. Cite the exact sourceBlockIds; their complete text is retained verbatim as evidence, so do not repeat it. A candidate can also carry evidenceText for a more precise quote or when the document has no blocks, a helpful label, meaningful normalizedValue, notes, alternatives, conflictChoices or visualEvidence. Retain every real ambiguity and alternative. Omit empty extras and duplicate normalizedValue. Record values need only their id and evidenced fields; absent fields receive the existing schema defaults.",
    'Example response: {"candidates":[{"target":"identity.fullName","value":"Jane Doe","sourceBlockIds":["block_1"],"confidence":0.98},{"target":"contact.email","value":"jane@example.com","sourceBlockIds":["block_2"],"confidence":0.98}]}. With no blocks, give an exact evidenceText quote; never guess source ids.',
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
  const readStage = (correction?: string) =>
    fetchCompleteResumeImportJson({
      operation: "extractResumeImportStage",
      signal: input.stageInput.signal,
      modelContextWindowTokens: input.status.modelContextWindowTokens,
      fetch: (prompt, payload) => {
        const stableLead = JSON.stringify(payload).startsWith(sharedLead)
          ? sharedLead
          : undefined;
        return input.fetchModelJson(
          "extractResumeImportStage",
          prompt,
          payload,
          {
            timeoutMs: input.timeoutMs,
            ...(input.stageInput.signal
              ? { signal: input.stageInput.signal }
              : {}),
            conversationKey,
            reasoningEffort: input.reasoningEffort,
            promptCache: {
              stableSystem: sharedSystem,
              ...(stableLead ? { stableLead } : {}),
            },
          },
        );
      },
      systemPrompt: [
        sharedSystem,
        buildResumeImportStageInstructions(input.stageInput.stage),
        "Abstain instead of guessing.",
        ...(correction ? [correction] : []),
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

  let reply = readReply(await readStage(), blocks);
  // A slip in the reply's JSON shape must not lose facts the model did read.
  if (reply.unreadable)
    reply = readReply(
      await readStage(
        `Your previous reply could not be read in full: ${reply.unreadable}. Return the complete answer again, with every candidate as its own object inside the candidates array.`,
      ),
      blocks,
    );

  return sanitizeStageCandidates(
    input.stageInput,
    ResumeImportStageExtractionResultSchema.parse({
      stage: input.stageInput.stage,
      analysisProviderKind: "openai_compatible",
      analysisProviderLabel: input.status.label,
      candidates: reply.candidates.map((candidate) => ({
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
      notes: reply.notes,
    }),
  );
}

function readReply(
  payload: unknown,
  blocks: readonly { id: string; text: string }[],
) {
  // Models sometimes answer with one bare candidate (or a bare array)
  // instead of the {"candidates":[...]} envelope. Accept all three shapes.
  const envelope: Record<string, unknown> = Array.isArray(payload)
    ? { candidates: payload }
    : payload && typeof payload === "object"
      ? "target" in payload
        ? { candidates: [payload] }
        : (payload as Record<string, unknown>)
      : {};
  const entries: unknown[] = Array.isArray(envelope.candidates)
    ? envelope.candidates
    : envelope.candidates
      ? [envelope.candidates]
      : [];
  const candidates = entries.flatMap(
    (entry) => normalizeCandidate(entry, blocks) ?? [],
  );
  const strayKeys = Object.keys(envelope).filter(
    (key) => key !== "candidates" && normalizeTarget(key),
  );
  const unreadable = [
    ...(candidates.length < entries.length
      ? [
          `${entries.length - candidates.length} of ${entries.length} entries in candidates are not candidate objects with a valid target`,
        ]
      : []),
    ...(strayKeys.length
      ? [`${strayKeys.join(", ")} stood outside the candidates array`]
      : []),
  ].join("; ");
  return { candidates, notes: toStringArray(envelope.notes), unreadable };
}
