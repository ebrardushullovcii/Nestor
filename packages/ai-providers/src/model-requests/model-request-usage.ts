import type { ModelRequestUsage } from "@nestor/contracts";
import { randomUUID } from "node:crypto";
import type { ModelApiMode } from "../provider-routing/default-model-route";
import { normalizeModelUsage } from "./model-token-usage";
import { scopedModelRequestPurpose } from "./model-usage-scope";
import type { ModelUsagePayload } from "../transport/model-protocol-payloads";

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
const bytes = (value: unknown): number =>
  typeof value === "string" ? Buffer.byteLength(value, "utf8") : 0;

// A vision request may contain several megabytes of already encoded images.
// The live answer adapter constructs these data URLs from Buffer.toString("base64").
// Count their ASCII bytes in place, retaining the empty string's JSON quotes.
function liveInputBytes(material: object) {
  let images = 0;
  const json = JSON.stringify(material, (key, value: unknown) => {
    if (
      (key === "url" || key === "image_url") &&
      typeof value === "string" &&
      /^data:image\/[a-z0-9.+-]+;base64,/iu.test(value)
    ) {
      images += value.length;
      return "";
    }
    return value;
  });
  return images + Buffer.byteLength(json);
}

/** Only counts survive an attempt; no prompt, response, credential or page text. */
export function createModelRequestUsage(
  input: {
    url: string;
    body: Record<string, unknown>;
    apiMode: ModelApiMode;
    purpose?: string | undefined;
  },
  attempt: number,
) {
  let provider = "unknown";
  try {
    const parsed = new URL(input.url);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    if (
      (host === "opencode.ai" || host.endsWith(".opencode.ai")) &&
      (pathname.startsWith("/zen") || pathname.startsWith("/inference")) &&
      !pathname.includes("/go/") &&
      !pathname.endsWith("/go")
    ) {
      provider = `${parsed.origin}/zen`;
    } else {
      provider = parsed.origin;
    }
  } catch {
    /* No URL text in logs. */
  }
  // Only serialize the request body to estimate input tokens if the provider
  // omits usage counters; most providers report exact prompt/input tokens.
  let cachedInputBytes: number | undefined;
  const estimateInputBytes = (): number => {
    if (cachedInputBytes === undefined) {
      const material = {
        messages: input.body.messages ?? input.body.input,
        system: input.body.system,
        instructions: input.body.instructions,
        tools: input.body.tools,
        response_format: input.body.response_format ?? input.body.text,
      };
      cachedInputBytes =
        input.purpose === "live_assistant_answer"
          ? liveInputBytes(material)
          : Buffer.byteLength(JSON.stringify(material));
    }
    return cachedInputBytes;
  };
  let usage: ModelUsagePayload = {};
  let providerReportedCostUsd: number | undefined;
  const reasoningEffort =
    typeof input.body.reasoning_effort === "string"
      ? input.body.reasoning_effort
      : record(input.body.reasoning) &&
          typeof input.body.reasoning.effort === "string"
        ? input.body.reasoning.effort
        : record(input.body.output_config) &&
            typeof input.body.output_config.effort === "string"
          ? input.body.output_config.effort
          : undefined;
  const metadata = {
    requestId: randomUUID(),
    startedAt: new Date().toISOString(),
    provider,
    model: typeof input.body.model === "string" ? input.body.model : "unknown",
    purpose: scopedModelRequestPurpose(input.purpose) ?? "unspecified",
    attempt,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
  let deltaBytes = 0;
  let outputBytes = 0;
  const items = new Map<string | number, number>();
  let itemsBytesTotal = 0;
  const itemBytes = (item: Record<string, unknown>) =>
    bytes(item.arguments) +
    (Array.isArray(item.content)
      ? item.content.reduce<number>(
          (sum, part: unknown) => sum + (record(part) ? bytes(part.text) : 0),
          0,
        )
      : 0);
  const observe = (payload: unknown) => {
    if (!record(payload)) return;
    const response = record(payload.response) ? payload.response : payload;
    // Read counters without parsing output: a malformed or truncated answer
    // can still carry valid, billable provider usage.
    if (record(response.usage)) {
      const next = response.usage;
      const opencode = record(next.opencode) ? next.opencode : null;
      const reportedCost =
        typeof opencode?.list_cost === "number" &&
        Number.isFinite(opencode.list_cost) &&
        opencode.list_cost >= 0
          ? opencode.list_cost
          : typeof next.cost === "number" &&
              Number.isFinite(next.cost) &&
              next.cost >= 0
            ? next.cost
            : undefined;
      if (reportedCost !== undefined) providerReportedCostUsd = reportedCost;
      const promptDetails = record(next.prompt_tokens_details)
        ? next.prompt_tokens_details
        : record(next.input_tokens_details)
          ? next.input_tokens_details
          : {};
      const completionDetails = record(next.completion_tokens_details)
        ? next.completion_tokens_details
        : record(next.output_tokens_details)
          ? next.output_tokens_details
          : {};
      const hit = count(next.prompt_cache_hit_tokens),
        miss = count(next.prompt_cache_miss_tokens);
      usage = {
        ...usage,
        total_tokens: count(next.total_tokens) ?? usage.total_tokens,
        prompt_tokens:
          count(next.prompt_tokens ?? next.input_tokens) ??
          (hit !== undefined && miss !== undefined
            ? count(hit + miss)
            : undefined) ??
          usage.prompt_tokens,
        completion_tokens:
          count(next.completion_tokens ?? next.output_tokens) ??
          usage.completion_tokens,
        ...(next.prompt_tokens_details ||
        next.input_tokens_details ||
        usage.prompt_tokens_details
          ? {
              prompt_tokens_details: {
                cached_tokens:
                  count(promptDetails.cached_tokens) ??
                  usage.prompt_tokens_details?.cached_tokens,
              },
            }
          : {}),
        prompt_cache_hit_tokens:
          count(next.prompt_cache_hit_tokens) ?? usage.prompt_cache_hit_tokens,
        cache_creation_input_tokens:
          count(next.cache_creation_input_tokens) ??
          usage.cache_creation_input_tokens,
        ...(next.completion_tokens_details ||
        next.output_tokens_details ||
        usage.completion_tokens_details
          ? {
              completion_tokens_details: {
                reasoning_tokens:
                  count(completionDetails.reasoning_tokens) ??
                  usage.completion_tokens_details?.reasoning_tokens,
              },
            }
          : {}),
      };
    }
    // Deltas and final snapshots describe the same output. Never add both.
    if (
      typeof payload.type === "string" &&
      /^response\..*\.delta$/.test(payload.type)
    ) {
      deltaBytes += bytes(payload.delta);
    }
    const choices: unknown[] = Array.isArray(payload.choices)
      ? payload.choices
      : [];
    for (const choice of choices) {
      if (!record(choice) || !record(choice.delta)) continue;
      const delta = choice.delta;
      deltaBytes += bytes(delta.content) + bytes(delta.reasoning_content);
      if (Array.isArray(delta.tool_calls))
        for (const call of delta.tool_calls) {
          if (record(call) && record(call.function))
            deltaBytes += bytes(call.function.arguments);
        }
    }
    const first = choices[0];
    const message =
      record(first) && record(first.message) ? first.message : null;
    let snapshotBytes =
      bytes(message?.content) + bytes(message?.reasoning_content);
    if (Array.isArray(message?.tool_calls))
      for (const call of message.tool_calls) {
        if (record(call) && record(call.function))
          snapshotBytes += bytes(call.function.arguments);
      }
    snapshotBytes = Math.max(snapshotBytes, bytes(response.output_text));
    if (Array.isArray(response.output))
      snapshotBytes = response.output.reduce<number>(
        (sum, item: unknown) => sum + (record(item) ? itemBytes(item) : 0),
        0,
      );
    if (payload.type === "response.output_item.done" && record(payload.item)) {
      const id =
        typeof payload.item.id === "string"
          ? payload.item.id
          : typeof payload.output_index === "number"
            ? payload.output_index
            : "unknown";
      const nextItemBytes = itemBytes(payload.item);
      itemsBytesTotal += nextItemBytes - (items.get(id) ?? 0);
      items.set(id, nextItemBytes);
    }
    outputBytes = Math.max(
      outputBytes,
      snapshotBytes,
      deltaBytes,
      itemsBytesTotal,
    );
  };
  return {
    observe,
    metadata,
    observeText: (text: string) => {
      outputBytes = Math.max(outputBytes, bytes(text));
    },
    finish(outcome: ModelRequestUsage["outcome"]): {
      payload: ModelUsagePayload;
      event: ModelRequestUsage;
    } {
      const inputMissing = usage.prompt_tokens === undefined;
      const outputMissing = usage.completion_tokens === undefined;
      const estimatedInput = inputMissing
        ? Math.ceil(estimateInputBytes() / 4)
        : 0;
      const estimatedOutput = outputMissing ? Math.ceil(outputBytes / 4) : 0;
      const payload: ModelUsagePayload = {
        ...usage,
        ...(inputMissing || outputMissing
          ? {
              nestor_estimated: {
                calls: 1,
                inputTokens: estimatedInput,
                outputTokens: estimatedOutput,
                method: "utf8_bytes_div_4_visible_only" as const,
              },
            }
          : {}),
      };
      return {
        payload,
        event: {
          ...normalizeModelUsage(payload),
          ...(usage.total_tokens !== undefined
            ? { providerTotalTokens: usage.total_tokens }
            : {}),
          ...(usage.cache_creation_input_tokens !== undefined
            ? { cacheWriteInputTokens: usage.cache_creation_input_tokens }
            : {}),
          ...(providerReportedCostUsd !== undefined
            ? { providerReportedCostUsd }
            : {}),
          ...metadata,
          finishedAt: new Date().toISOString(),
          outcome,
        },
      };
    },
  };
}
