import {
  AgentProviderStatusSchema,
  BrowserVisualAnalysisInputSchema,
  BrowserVisualObservationSetSchema,
  type AgentProviderStatus,
  type BrowserVisualAnalysisInput,
  type BrowserVisualObservationSet,
} from "@nestor/contracts";
import { z } from "zod";
import {
  buildModelRequestBody,
  buildModelUrl,
  DEFAULT_OPENCODE_GO_BASE_URL,
  DEFAULT_VISION_MODEL,
  DEFAULT_VISION_MODEL_API_MODE,
  DEFAULT_VISION_MODEL_REASONING_EFFORT,
  modelApiModes,
  modelReasoningEfforts,
  parseModelApiMode,
  extractModelJsonFromPayload,
  parseModelReasoningEffort,
} from "../openai-compatible-transport";
import {
  parseConfiguredBoolean,
  parseConfiguredPositiveInteger,
  performModelRequest,
  resolveModelProgressIdleTimeoutMs,
} from "../model-request-transport";
import {
  buildModelRequestHeaders,
  modelConversationKeys,
} from "../model-request-identity";
import {
  uniqueBy,
  visualObservationKey,
  visualQuestionContextKey,
  normalizeVisualPayload,
} from "./browser-observation-payload";
import { createDeterministicBrowserVisualAnalysisProvider } from "./browser-observation-fallback";

const DEFAULT_BROWSER_VISUAL_MODEL = DEFAULT_VISION_MODEL;

const DEFAULT_BROWSER_VISUAL_BASE_URL = DEFAULT_OPENCODE_GO_BASE_URL;

export const OpenAiCompatibleBrowserVisualProviderOptionsSchema = z.object({
  apiKey: z.string().trim().min(1),
  baseUrl: z.string().trim().url(),
  model: z.string().trim().min(1),
  label: z.string().trim().min(1).optional(),
  apiMode: z.enum(modelApiModes).optional(),
  reasoningEffort: z.enum(modelReasoningEfforts).optional(),
  idleTimeoutMs: z.number().int().min(1_000).optional(),

  streaming: z.boolean().optional(),
  retryBaseDelayMs: z.number().int().min(0).optional(),
});

export type OpenAiCompatibleBrowserVisualProviderOptions = z.infer<
  typeof OpenAiCompatibleBrowserVisualProviderOptionsSchema
>;

export interface BrowserVisualAnalysisProvider {
  getStatus(): AgentProviderStatus;
  analyzeBrowserVisualSnapshot(
    input: BrowserVisualAnalysisInput,
  ): Promise<BrowserVisualObservationSet>;
}

type StringMap = Record<string, string | undefined>;

export function createOpenAiCompatibleBrowserVisualAnalysisProvider(
  options: OpenAiCompatibleBrowserVisualProviderOptions,
): BrowserVisualAnalysisProvider {
  const configuredOptions =
    OpenAiCompatibleBrowserVisualProviderOptionsSchema.safeParse(options);
  const validatedOptions = configuredOptions.success
    ? configuredOptions.data
    : null;
  const status = AgentProviderStatusSchema.parse({
    kind: "openai_compatible_vision",
    role: "vision",
    ready: configuredOptions.success,
    label: validatedOptions?.label ?? "Browser visual analysis",
    model: validatedOptions?.model ?? null,
    baseUrl: validatedOptions?.baseUrl ?? null,
    modelContextWindowTokens: null,
    reservedHeadroomTokens: null,
    requestTimeoutMs: null,
    detail: configuredOptions.success
      ? "The configured vision provider classifies bounded browser screenshots into schema-validated observations only."
      : "The configured browser vision provider settings are invalid; deterministic visual fallback will be used.",
  });
  const fallback = createDeterministicBrowserVisualAnalysisProvider(
    "Deterministic browser visual fallback ran alongside the configured vision provider.",
  );

  async function fetchVisualJson(
    input: BrowserVisualAnalysisInput,
  ): Promise<unknown> {
    if (!validatedOptions) {
      throw new Error(
        "The configured browser vision provider settings are invalid.",
      );
    }

    const includeImagePayload =
      Boolean(input.snapshot.dataUrl) &&
      input.snapshot.retention.redactionLevel !== "sensitive";

    const apiMode = validatedOptions.apiMode ?? "chat_completions";
    const payload = await performModelRequest({
      purpose: "browser_visual_analysis",
      url: buildModelUrl(validatedOptions.baseUrl, apiMode),
      headers: buildModelRequestHeaders({
        apiKey: validatedOptions.apiKey,
        baseUrl: validatedOptions.baseUrl,
        conversationKey: modelConversationKeys.pageExtraction(
          input.snapshot.url ?? "",
        ),
      }),
      body: buildModelRequestBody({
        apiMode,
        model: validatedOptions.model,
        reasoningEffort: validatedOptions.reasoningEffort,
        reasoningSummary: validatedOptions.streaming !== false,
        jsonOutput: true,
        messages: [
          {
            role: "system",
            content: [
              "You classify a browser screenshot into safe structured observations.",
              "Return JSON only. Do not provide browser actions, selectors, generated answers, saved jobs, final submit advice, or site-specific workflow rules.",
              "Allowed content: blockers, visibleControls, jobCardClues, applyPathClues, fieldControls, validationErrors, buttonStates, questionContexts, recoveryNotes, uncertainty, observations, and reconciliations.",
              "Keep findings generic and descriptive; no CSS selectors, no click/fill/navigate instructions, and no final-submit guidance.",
            ].join(" "),
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  snapshot: {
                    id: input.snapshot.id,
                    purpose: input.snapshot.purpose,
                    mode: input.snapshot.mode,
                    url: input.snapshot.url,
                    pageTitle: input.snapshot.pageTitle,
                    label: input.snapshot.label,
                    warnings: input.snapshot.warnings,
                  },
                  context: input.context,
                  outputContract: {
                    summary: "short descriptive text or null",
                    blockers: "string[]",
                    visibleControls: "string[]",
                    jobCardClues: "string[]",
                    applyPathClues: "string[]",
                    fieldControls: "string[]",
                    validationErrors: "string[]",
                    buttonStates: "string[]",
                    recoveryNotes: "string[]",
                    uncertainty: "string[]",
                    observations:
                      "array of {label,description,kind,confidence,severity,tags}; kind must be blocker, visible_control, job_card_clue, apply_path_clue, field_control, validation_error, button_state, upload_control, question_context, recovery_note, or uncertainty; severity must be info, warning, or critical; no selectors/actions",
                    reconciliations:
                      "Return an empty array; DOM reconciliation is performed locally.",
                  },
                }),
              },
              ...(includeImagePayload
                ? [
                    {
                      type: "image_url",
                      image_url: {
                        url: input.snapshot.dataUrl!,
                        detail:
                          input.snapshot.mode === "full_page"
                            ? "high"
                            : "auto",
                      },
                    },
                  ]
                : []),
            ],
          },
        ],
      }),
      apiMode,
      idleTimeoutMs: validatedOptions.idleTimeoutMs,
      modelProgressIdleTimeoutMs: resolveModelProgressIdleTimeoutMs({
        reasoningSummary: validatedOptions.streaming !== false,
        idleTimeoutMs: validatedOptions.idleTimeoutMs,
      }),
      streaming: validatedOptions.streaming,
      retryBaseDelayMs: validatedOptions.retryBaseDelayMs,
    });

    return extractModelJsonFromPayload(payload);

  }

  return {
    getStatus() {
      return status;
    },
    async analyzeBrowserVisualSnapshot(input) {
      const analysisInput = BrowserVisualAnalysisInputSchema.parse(input);
      const fallbackResult =
        await fallback.analyzeBrowserVisualSnapshot(analysisInput);

      if (!validatedOptions || !analysisInput.snapshot.dataUrl) {
        return BrowserVisualObservationSetSchema.parse({
          ...fallbackResult,
          fallbackUsed: Boolean(validatedOptions),
        });
      }

      if (analysisInput.snapshot.retention.redactionLevel === "sensitive") {
        return BrowserVisualObservationSetSchema.parse({
          ...fallbackResult,
          uncertainty: [
            ...fallbackResult.uncertainty,
            "Sensitive visual snapshot was not uploaded to the configured vision provider; deterministic visual fallback was used.",
          ],
          fallbackUsed: true,
        });
      }

      try {
        const payload = await fetchVisualJson(analysisInput);
        const primary = normalizeVisualPayload({
          rawPayload: payload,
          analysisInput,
          status,
        });

        return BrowserVisualObservationSetSchema.parse({
          ...primary,
          blockers: [
            ...new Set([...primary.blockers, ...fallbackResult.blockers]),
          ],
          visibleControls: [
            ...new Set([
              ...primary.visibleControls,
              ...fallbackResult.visibleControls,
            ]),
          ],
          jobCardClues: [
            ...new Set([
              ...primary.jobCardClues,
              ...fallbackResult.jobCardClues,
            ]),
          ],
          applyPathClues: [
            ...new Set([
              ...primary.applyPathClues,
              ...fallbackResult.applyPathClues,
            ]),
          ],
          fieldControls: [
            ...new Set([
              ...primary.fieldControls,
              ...fallbackResult.fieldControls,
            ]),
          ],
          validationErrors: [
            ...new Set([
              ...primary.validationErrors,
              ...fallbackResult.validationErrors,
            ]),
          ],
          buttonStates: [
            ...new Set([
              ...primary.buttonStates,
              ...fallbackResult.buttonStates,
            ]),
          ],
          recoveryNotes: [
            ...new Set([
              ...primary.recoveryNotes,
              ...fallbackResult.recoveryNotes,
            ]),
          ],
          observations: uniqueBy(
            [...primary.observations, ...fallbackResult.observations],
            visualObservationKey,
          ),
          questionContexts: uniqueBy(
            [...primary.questionContexts, ...fallbackResult.questionContexts],
            visualQuestionContextKey,
          ),
          uncertainty: [
            ...new Set([...primary.uncertainty, ...fallbackResult.uncertainty]),
          ],
          fallbackUsed: false,
        });
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Browser visual provider failed.";

        return BrowserVisualObservationSetSchema.parse({
          ...fallbackResult,
          providerKind: status.kind,
          providerLabel: status.label,
          rejectedOutputReasons: [
            ...fallbackResult.rejectedOutputReasons,
            message,
          ],
          uncertainty: [
            ...fallbackResult.uncertainty,
            "Configured browser visual provider failed; deterministic visual fallback was used.",
          ],
          fallbackUsed: true,
        });
      }
    },
  };
}

export function createBrowserVisualAnalysisProviderFromEnvironment(
  env: StringMap = process.env,
): BrowserVisualAnalysisProvider {
  const apiKey =
    env.NESTOR_BROWSER_VISION_API_KEY ??
    env.NESTOR_AI_VISION_API_KEY ??
    env.NESTOR_AI_API_KEY;

  if (!apiKey) {
    return createDeterministicBrowserVisualAnalysisProvider();
  }

  return createOpenAiCompatibleBrowserVisualAnalysisProvider({
    apiKey,
    baseUrl:
      env.NESTOR_BROWSER_VISION_BASE_URL ??
      env.NESTOR_AI_VISION_BASE_URL ??
      env.NESTOR_AI_BASE_URL ??
      DEFAULT_BROWSER_VISUAL_BASE_URL,
    model:
      env.NESTOR_BROWSER_VISION_MODEL ??
      env.NESTOR_AI_VISION_MODEL ??
      DEFAULT_BROWSER_VISUAL_MODEL,
    apiMode:
      parseModelApiMode(
        env.NESTOR_BROWSER_VISION_API_MODE ?? env.NESTOR_AI_VISION_API_MODE,
      ) ?? DEFAULT_VISION_MODEL_API_MODE,
    reasoningEffort:
      parseModelReasoningEffort(
        env.NESTOR_BROWSER_VISION_REASONING_EFFORT ??
          env.NESTOR_AI_VISION_REASONING_EFFORT,
      ) ?? DEFAULT_VISION_MODEL_REASONING_EFFORT,
    label: "Browser visual analysis",
    idleTimeoutMs: parseConfiguredPositiveInteger(env.NESTOR_AI_IDLE_TIMEOUT_MS),

    streaming: parseConfiguredBoolean(env.NESTOR_AI_STREAMING),
    retryBaseDelayMs: parseConfiguredPositiveInteger(
      env.NESTOR_AI_RETRY_BASE_DELAY_MS,
      0,
    ),
  });
}
