import { toStringArray } from "../transport/model-response-values";
import {
  type ResumeImportFieldCandidateDraft,
  AgentProviderStatusSchema,
  NonEmptyStringSchema,
} from "@nestor/contracts";
import { z } from "zod";
import {
  ResumeVisionExtractionResultSchema,
  type ResumeVisionProvider,
} from "../model-resume-import/resume-import";
import {
  DEFAULT_VISION_MODEL,
  modelApiModes,
  modelReasoningEfforts,
} from "../provider-routing/default-model-route";
import {
  normalizeVisualEvidence,
  normalizeVisionCandidate,
} from "./resume-image-candidates";
import { createDeterministicResumeVisionProvider } from "./resume-image-text-fallback";
import { fetchVisionJson } from "./resume-image-model-request";

export const DEFAULT_RESUME_VISION_MODEL = DEFAULT_VISION_MODEL;

export const DEFAULT_VISION_CONTEXT_WINDOW_TOKENS = 128_000;

export const DEFAULT_VISION_RESERVED_HEADROOM_TOKENS = 30_000;

export const MAX_PAGES_PER_BATCH = 8;

export const OpenAiCompatibleResumeVisionProviderOptionsSchema = z.object({
  apiKey: NonEmptyStringSchema,
  baseUrl: z.string().trim().url(),
  model: NonEmptyStringSchema,
  label: NonEmptyStringSchema.optional(),
  apiMode: z.enum(modelApiModes).optional(),
  reasoningEffort: z.enum(modelReasoningEfforts).optional(),
  contextWindowTokens: z.number().int().min(1_000).optional(),
  reservedHeadroomTokens: z.number().int().min(1_000).optional(),
  idleTimeoutMs: z.number().int().min(1_000).optional(),

  streaming: z.boolean().optional(),
  retryBaseDelayMs: z.number().int().min(0).optional(),
  maxPagesPerBatch: z.number().int().min(1).max(16).optional(),
});

export type OpenAiCompatibleResumeVisionProviderOptions = z.infer<
  typeof OpenAiCompatibleResumeVisionProviderOptionsSchema
>;

export type StringMap = Record<string, string | undefined>;

function pageBatches<T>(values: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    batches.push(values.slice(index, index + size));
  }
  return batches;
}

export function createOpenAiCompatibleResumeVisionProvider(
  options: OpenAiCompatibleResumeVisionProviderOptions,
): ResumeVisionProvider {
  const configuredOptions =
    OpenAiCompatibleResumeVisionProviderOptionsSchema.safeParse(options);
  const validatedOptions = configuredOptions.success
    ? configuredOptions.data
    : null;
  const contextWindowTokens =
    validatedOptions?.contextWindowTokens ??
    DEFAULT_VISION_CONTEXT_WINDOW_TOKENS;
  const reservedHeadroomTokens =
    validatedOptions?.reservedHeadroomTokens ??
    DEFAULT_VISION_RESERVED_HEADROOM_TOKENS;
  const status = AgentProviderStatusSchema.parse({
    kind: "openai_compatible_vision",
    role: "vision",
    ready: configuredOptions.success,
    label: validatedOptions?.label ?? "Resume visual scan",
    model: validatedOptions?.model ?? null,
    baseUrl: validatedOptions?.baseUrl ?? null,
    modelContextWindowTokens: configuredOptions.success
      ? contextWindowTokens
      : null,
    reservedHeadroomTokens: configuredOptions.success
      ? reservedHeadroomTokens
      : null,
    requestTimeoutMs: null,
    detail: configuredOptions.success
      ? "The configured vision provider reads locally generated resume page images. App code validates the result before reconciliation."
      : "The configured vision provider settings are invalid; resume import will use text extraction and deterministic visual fallback only.",
  });

  return {
    getStatus() {
      return status;
    },
    async extractResumeVision(input) {
      input.signal?.throwIfAborted();
      const fallback = createDeterministicResumeVisionProvider(
        "Deterministic fallback ran alongside the configured resume vision provider.",
      );
      const fallbackResult = await fallback.extractResumeVision(input);
      input.signal?.throwIfAborted();

      if (!validatedOptions || input.visionArtifact.pages.length === 0) {
        return fallbackResult;
      }

      const candidates: ResumeImportFieldCandidateDraft[] = [];
      const notes: string[] = [];
      const warnings: string[] = [...input.visionArtifact.warnings];
      const maxPagesPerBatch =
        validatedOptions.maxPagesPerBatch ?? MAX_PAGES_PER_BATCH;

      // Filter pages with valid dataUrl before batching
      const visiblePages = input.visionArtifact.pages.filter(
        (page) => page.dataUrl !== null,
      );

      if (visiblePages.length === 0) {
        return fallbackResult;
      }

      try {
        for (const batch of pageBatches(visiblePages, maxPagesPerBatch)) {
          const payload = await fetchVisionJson(validatedOptions, batch, input);
          input.signal?.throwIfAborted();
          const record =
            payload && typeof payload === "object" && !Array.isArray(payload)
              ? (payload as Record<string, unknown>)
              : {};
          if (!Array.isArray(record.candidates)) {
            throw new Error(
              "The resume visual scan did not return a candidates array.",
            );
          }
          const batchCandidates = record.candidates.flatMap((candidate) => {
            const fallbackPage = batch[0];
            if (!fallbackPage) {
              return [];
            }

            const visualEvidence =
              candidate &&
              typeof candidate === "object" &&
              !Array.isArray(candidate)
                ? (normalizeVisualEvidence(
                    fallbackPage,
                    (candidate as Record<string, unknown>).visualEvidence,
                  ) ?? [])
                : [];
            const pageNumber = visualEvidence[0]?.pageNumber ?? null;
            const page =
              batch.find((entry) => entry.pageNumber === pageNumber) ??
              fallbackPage;
            return page
              ? [
                  normalizeVisionCandidate(
                    candidate,
                    page,
                    input.documentBundle,
                  ),
                ].filter(
                  (entry): entry is ResumeImportFieldCandidateDraft =>
                    entry !== null,
                )
              : [];
          });
          const rejectedCount =
            record.candidates.length - batchCandidates.length;
          if (rejectedCount > 0) {
            warnings.push(
              `${rejectedCount} resume visual candidate(s) were ignored because their targets did not match the required section and key format.`,
            );
            if (batchCandidates.length === 0) {
              throw new Error(
                "The resume visual scan returned candidates, but none had a valid target with a section and key. No model extraction was accepted.",
              );
            }
          }
          candidates.push(...batchCandidates);
          notes.push(...toStringArray(record.notes));
          warnings.push(...toStringArray(record.warnings));
        }

        return ResumeVisionExtractionResultSchema.parse({
          analysisProviderKind: "openai_compatible_vision",
          analysisProviderLabel: status.label,
          candidates: [...candidates, ...fallbackResult.candidates],
          notes,
          warnings,
          primaryErrorMessage: null,
          fallbackUsed: false,
        });
      } catch (error) {
        input.signal?.throwIfAborted();
        const message =
          error instanceof Error
            ? error.message
            : "Resume vision provider failed.";
        // Every candidate below comes from the deterministic provider, so the
        // reported kind and label must be the deterministic ones. Reporting
        // the configured vision provider here made a timed-out scan
        // indistinguishable from a model scan everywhere the run is shown.
        return ResumeVisionExtractionResultSchema.parse({
          analysisProviderKind: fallbackResult.analysisProviderKind,
          analysisProviderLabel: fallbackResult.analysisProviderLabel,
          candidates: fallbackResult.candidates,
          warnings: [...fallbackResult.warnings, message],
          notes: [
            ...fallbackResult.notes,
            "Configured resume vision provider failed; deterministic visual fallback was used.",
          ],
          primaryErrorMessage: message,
          fallbackUsed: true,
          fallback: {
            kind: /timed out after \d+s/i.test(message)
              ? ("timeout" as const)
              : ("provider_error" as const),
            reason: message,
          },
        });
      }
    },
  };
}
