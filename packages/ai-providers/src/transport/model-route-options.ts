import {
  DEFAULT_TEXT_MODEL,
  modelApiModes,
  modelReasoningEfforts,
  type ModelApiMode,
  type ModelReasoningEffort,
} from "../provider-routing/default-model-route";

export function parseModelApiMode(
  value: string | undefined,
): ModelApiMode | undefined {
  const normalized = value?.trim().toLowerCase();
  return modelApiModes.find((mode) => mode === normalized);
}

export function parseModelReasoningEffort(
  value: string | undefined,
): ModelReasoningEffort | undefined {
  const normalized = value?.trim().toLowerCase();
  return modelReasoningEfforts.find((effort) => effort === normalized);
}

/**
 * Work that can select its own reasoning effort. An unnamed task uses the
 * client's agent effort.
 */
const modelReasoningTasks = [
  "resume_writer",
  "resume_import",
  "listing_read",
  "search",
  "page_read",
  "fit_batch",
  "listing_screen",
  "claim_check",
  "apply",
] as const;

export type ModelReasoningTask = (typeof modelReasoningTasks)[number];

/** Explicit task overrides take priority over defaults or the main effort. */
const TASK_REASONING_EFFORT_ENV: Record<ModelReasoningTask, string> = {
  resume_writer: "NESTOR_AI_RESUME_WRITER_REASONING_EFFORT",
  resume_import: "NESTOR_AI_RESUME_IMPORT_REASONING_EFFORT",
  listing_read: "NESTOR_AI_LISTING_READ_REASONING_EFFORT",
  search: "NESTOR_AI_SEARCH_REASONING_EFFORT",
  page_read: "NESTOR_AI_PAGE_READ_REASONING_EFFORT",
  fit_batch: "NESTOR_AI_FIT_REASONING_EFFORT",
  listing_screen: "NESTOR_AI_LISTING_SCREEN_REASONING_EFFORT",
  claim_check: "NESTOR_AI_CLAIM_CHECK_REASONING_EFFORT",
  apply: "NESTOR_AI_APPLY_REASONING_EFFORT",
};

/**
 * Task effort defaults benchmarked on DeepSeek V4.1 Flash (Dec 2 and Dec 9,
 * 2026). They apply only while a DeepSeek model is active: Muse Ember 1.1 at
 * `low` misread 5 of 7 sources (8 false non-vacancies), so Ember and every
 * other model keep the main effort on every task (owner approval 2026-12-11,
 * ADR 0079 amendment). Explicit `NESTOR_AI_*_REASONING_EFFORT` variables
 * always win.
 *
 * - page_read: 2.11x avg / 2.42x p95 faster page reads (47/47 fields) and
 *   1.48x avg / 2.65x p95 faster extractJobsFromPage (39/39 recall).
 * - fit_batch: medium curbs runaway 11k+ thinking essays per batch.
 * - listing_screen: low curbs ~95% invisible reasoning output on card triage.
 */
const DEEPSEEK_TASK_REASONING_EFFORT_DEFAULTS: Partial<
  Record<ModelReasoningTask, ModelReasoningEffort>
> = {
  page_read: "low",
  fit_batch: "medium",
  listing_screen: "low",
};

function isDeepSeekModel(model: string | undefined): boolean {
  return (model ?? "").trim().toLowerCase().includes("deepseek");
}

/**
 * Resolves per-task effort for the route's model. `model` defaults to the
 * primary route model from the same environment.
 */
export function resolveTaskReasoningEffortsFromEnvironment(
  env: Record<string, string | undefined>,
  model: string = env.NESTOR_AI_MODEL?.trim() || DEFAULT_TEXT_MODEL,
): Partial<Record<ModelReasoningTask, ModelReasoningEffort>> {
  const defaults = isDeepSeekModel(model)
    ? DEEPSEEK_TASK_REASONING_EFFORT_DEFAULTS
    : {};
  const efforts: Partial<Record<ModelReasoningTask, ModelReasoningEffort>> = {};
  for (const task of modelReasoningTasks) {
    const effort =
      parseModelReasoningEffort(env[TASK_REASONING_EFFORT_ENV[task]]) ??
      defaults[task];
    if (effort) efforts[task] = effort;
  }
  return efforts;
}

function stripModelVendorPrefix(model: string): string {
  const slashIndex = model.indexOf("/");
  return slashIndex >= 0 ? model.slice(slashIndex + 1) : model;
}

const MODEL_CONTEXT_WINDOW_TOKENS: ReadonlyArray<{
  matches: (model: string) => boolean;
  tokens: number;
}> = [
  {
    matches: (model) =>
      model.startsWith("muse-ember-1.1") ||
      model === "muse-ember-1.0" ||
      model === "muse-ember" ||
      model.startsWith("muse-spark-1.") ||
      model === "deepseek-v4.1-flash-1214",
    tokens: 1_048_576,
  },
  {
    matches: (model) =>
      model === "deepseek-v4.1-flash" ||
      model === "deepseek-v4.1-flash-fast" ||
      model === "deepseek-v4.1-flash-ultra-fast" ||
      model === "deepseek-v4-flash" ||
      model === "deepseek-v4-pro" ||
      model === "claude-opus-5-5",
    tokens: 1_000_000,
  },
];

const DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS = 196_000;

/**
 * The context window request compaction and status use for a route: the
 * configured value, else the published window of a known model, else the
 * conservative default.
 */
export function resolveModelContextWindowTokens(
  model: string | undefined,
  configured?: number,
): number {
  if (configured) return configured;
  const normalized = stripModelVendorPrefix((model ?? "").trim().toLowerCase());
  return (
    MODEL_CONTEXT_WINDOW_TOKENS.find((entry) => entry.matches(normalized))
      ?.tokens ?? DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS
  );
}

export function buildModelUrl(baseUrl: string, apiMode: ModelApiMode): string {
  if (apiMode === "messages")
    return `${baseUrl.replace(/\/+$/u, "").replace(/\/v1$/u, "")}/v1/messages`;
  const normalizedBaseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL(
    apiMode === "responses" ? "responses" : "chat/completions",
    normalizedBaseUrl,
  ).toString();
}

export function buildChatCompletionsUrl(baseUrl: string): string {
  return buildModelUrl(baseUrl, "chat_completions");
}

export function buildAudioTranscriptionsUrl(baseUrl: string): string {
  const normalizedBaseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL("audio/transcriptions", normalizedBaseUrl).toString();
}
