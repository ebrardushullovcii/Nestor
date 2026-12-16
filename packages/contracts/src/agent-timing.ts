import { z } from "zod";

export const ModelTokenUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative(),
  // Separate from provider totals above. Absent on older or fully reported usage.
  estimated: z
    .object({
      calls: z.number().int().nonnegative().default(0),
      inputTokens: z.number().int().nonnegative().default(0),
      outputTokens: z.number().int().nonnegative().default(0),
      // Hidden reasoning, cache hits and provider billing cannot be inferred.
      method: z.literal("utf8_bytes_div_4_visible_only"),
    })
    .optional(),
});
export type ModelTokenUsage = z.infer<typeof ModelTokenUsageSchema>;
export interface ModelRequestUsage extends ModelTokenUsage {
  requestId: string;
  startedAt: string;
  finishedAt: string;
  provider: string;
  model: string;
  purpose: string;
  attempt: number;
  reasoningEffort?: string;
  providerReportedCostUsd?: number;
  outcome: "completed" | "failed" | "cancelled";
  httpStatus?: number;
  providerTotalTokens?: number;
  /** Input written to the prompt cache (Anthropic Messages); part of inputTokens. */
  cacheWriteInputTokens?: number;
  failureKind?:
    | "network"
    | "http_status"
    | "timeout"
    | "incomplete_stream"
    | "other"
    | "cancelled";
}
export interface ModelRequestAttempt {
  attempt: number;
}

export const ModelUsageTotalsSchema = ModelTokenUsageSchema.extend({
  calls: z.number().int().nonnegative(),
  unreportedCalls: z.number().int().nonnegative(),
});
export type ModelUsageTotals = z.infer<typeof ModelUsageTotalsSchema>;
export const ApplicationApplyUsageTotalsSchema = ModelUsageTotalsSchema.extend({
  preparationAttempts: z.number().int().nonnegative(),
});
export type ApplicationApplyUsageTotals = z.infer<
  typeof ApplicationApplyUsageTotalsSchema
>;

/** How one tool call in a model reply went. Value-free: never page or personal text. */
export const ApplyRequestToolStatusSchema = z.enum([
  "done",
  "failed",
  "refused",
  "finished",
  "stopped",
  "error",
  "idle",
  "not_attempted",
  "unknown_tool",
]);
export type ApplyRequestToolStatus = z.infer<
  typeof ApplyRequestToolStatusSchema
>;
/** Tool calls recorded per request; a longer reply keeps its first calls. */
export const APPLY_REQUEST_TOOL_CALLS_RECORDED = 200;

/** Durations overlap: tool time includes checks; auxiliary model calls may run during tools. */
const ApplyAgentTimingRecordSchema = z.object({
  totalMs: z.number().finite().nonnegative(),
  modelMs: z.number().finite().nonnegative(),
  modelTurns: z.number().int().nonnegative(),
  auxiliaryModelMs: z.number().finite().nonnegative(),
  auxiliaryModelCalls: z.number().int().nonnegative(),
  // Absent on runs from before provider requests were counted: not zero, unknown.
  transportCalls: z.number().int().nonnegative().optional(),
  transportRetries: z.number().int().nonnegative().optional(),
  tokenUsage: ModelTokenUsageSchema.extend({
    reportedCalls: z.number().int().nonnegative(),
    unreportedCalls: z.number().int().nonnegative(),
  }).optional(),
  questionReadingCalls: z.number().int().nonnegative().optional(),
  questionReadingMs: z.number().finite().nonnegative().optional(),
  answerCheckCalls: z.number().int().nonnegative().optional(),
  answerCheckMs: z.number().finite().nonnegative().optional(),
  toolMs: z.number().finite().nonnegative(),
  pageReadMs: z.number().finite().nonnegative(),
  pageReads: z.number().int().nonnegative(),
  writeMs: z.number().finite().nonnegative(),
  uploadMs: z.number().finite().nonnegative(),
  longestSteps: z
    .array(
      z.object({
        toolName: z.string().min(1).max(100),
        durationMs: z.number().finite().nonnegative(),
      }),
    )
    .max(5),
  requests: z
    .array(
      z.object({
        turn: z.number().int().positive(),
        historyChars: z.number().int().nonnegative(),
        observationChars: z.number().int().nonnegative(),
        // Optional so timing records from earlier runs still load.
        fieldsAttempted: z.number().int().nonnegative().optional(),
        fieldsFilled: z.number().int().nonnegative().optional(),
        storedFactFills: z.number().int().nonnegative().optional(),
        answersWaited: z.number().int().nonnegative().optional(),
        stepsAdvanced: z.number().int().nonnegative().optional(),
        uploadsAttached: z.number().int().nonnegative().optional(),
        // Diagnostics added later; absent on older records means not recorded.
        // Tool names and statuses of the calls in this reply, in order.
        toolNames: z
          .array(z.string().min(1).max(100))
          .max(APPLY_REQUEST_TOOL_CALLS_RECORDED)
          .optional(),
        toolStatuses: z
          .array(ApplyRequestToolStatusSchema)
          .max(APPLY_REQUEST_TOOL_CALLS_RECORDED)
          .optional(),
        // Hash of the page address (no query) and step the request decided on.
        pageStepHash: z.string().min(1).max(64).optional(),
        // Calls and fill_fields entries in this reply that never ran.
        unattemptedCount: z.number().int().nonnegative().optional(),
        // The connection went idle; the loop disconnected and asked again.
        reconnected: z.boolean().optional(),
        // The reply had words but no tool call.
        noToolReply: z.boolean().optional(),
        // 1-based preparation attempt of the application this request ran in.
        attemptIndex: z.number().int().positive().optional(),
      }),
    )
    .max(1000),
  // Preparation attempts on this application so far, this one included, so
  // per-run calls are not read as one attempt's spike. Absent on older runs.
  preparationAttempts: z.number().int().positive().optional(),
});
export type ApplyAgentTiming = z.infer<typeof ApplyAgentTimingRecordSchema>;
// Keep the timing schema from expanding through every workspace state schema.
export const ApplyAgentTimingSchema: z.ZodType<
  ApplyAgentTiming,
  z.ZodTypeDef,
  z.input<typeof ApplyAgentTimingRecordSchema>
> = ApplyAgentTimingRecordSchema;
