/** `messages` is Anthropic's native Messages API (anthropic-messages.ts). */
export const modelApiModes = [
  "responses",
  "chat_completions",
  "messages",
] as const;
export type ModelApiMode = (typeof modelApiModes)[number];

export const modelReasoningEfforts = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type ModelReasoningEffort = (typeof modelReasoningEfforts)[number];

export const DEFAULT_OPENCODE_GO_BASE_URL = "https://opencode.ai/zen/go/v1";
// One owner-selected route for product inference. Role-specific effort and
// explicit operator overrides remain independent; no implicit model fallback.
export const DEFAULT_TEXT_MODEL = "muse-ember-1.1";
export const DEFAULT_TEXT_MODEL_API_MODE: ModelApiMode = "responses";
export const DEFAULT_TEXT_MODEL_REASONING_EFFORT: ModelReasoningEffort = "high";
export const DEFAULT_AGGRESSIVE_RESUME_MODEL = "muse-ember-1.1";
export const DEFAULT_AGGRESSIVE_RESUME_MODEL_API_MODE: ModelApiMode =
  "responses";
export const DEFAULT_AGGRESSIVE_RESUME_MODEL_REASONING_EFFORT: ModelReasoningEffort =
  "high";
export const DEFAULT_VISION_MODEL = DEFAULT_TEXT_MODEL;
export const DEFAULT_VISION_MODEL_API_MODE: ModelApiMode = "responses";
export const DEFAULT_VISION_MODEL_REASONING_EFFORT: ModelReasoningEffort =
  "high";
