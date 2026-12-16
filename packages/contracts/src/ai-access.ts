import { AI_MODEL_NOT_CONFIGURED_MESSAGE } from "./activity";

/**
 * The access messages are persisted on failed work. Keep the renderer,
 * queue recovery and Stop on the same identities, including earlier versions.
 */
export type AiAccessReason =
  | "funding"
  | "authentication"
  | "permission"
  | "route";

/** What happened and the step only the account holder can take. */
export const AI_ACCESS_STEPS: Readonly<Record<AiAccessReason, string>> = {
  funding:
    "Your AI account has run out of credit, so the AI could not do this and nothing was changed. Top it up from Needs you.",
  authentication:
    "The AI service did not accept Nestor's API key, so the AI could not do this and nothing was changed. Fix the key from Needs you.",
  permission:
    "The AI service refused this API key access to the model, so the AI could not do this and nothing was changed. Give the key access from Needs you.",
  route:
    "The selected AI model or endpoint is unavailable. Open Settings > AI to test a different model, such as deepseek-v4.1-flash on OpenCode Go or muse-ember-1.1 on the Meta Model API.",
};

/** The sentence failed work records for each reason. */
export const AI_ACCESS_MESSAGES: Readonly<Record<AiAccessReason, string>> = {
  funding: `${AI_ACCESS_STEPS.funding} Nestor picks this up again by itself once the AI answers.`,
  authentication: `${AI_ACCESS_STEPS.authentication} Nestor picks this up again by itself once the AI answers.`,
  permission: `${AI_ACCESS_STEPS.permission} Nestor picks this up again by itself once the AI answers.`,
  route: `${AI_ACCESS_STEPS.route} Nestor picks this up again by itself once the AI answers.`,
};

/**
 * What failed work records when Nestor's own bundled key is refused: the
 * person has nothing to do, and the work continues once it is back.
 */
export const AI_SERVICE_PAUSED_MESSAGE =
  "Nestor's AI service is paused, so nothing was changed. Your work continues by itself when it is back.";

/** Why a stage could not call a model when no provider/API key is configured. */
export const NO_AI_PROVIDER_REASON = "No AI model is available right now.";

/**
 * What earlier versions recorded for the same failures. Work saved with it
 * is still waiting on the account and is picked up the same way.
 */
const EARLIER_ROUTE_ACCESS_MESSAGES = [
  "The AI service no longer serves the selected model or route (HTTP 404), so the AI could not do this and nothing was changed. Open Settings > AI to switch in one click to paid muse-ember-1.1 (Meta Model API) or deepseek-v4.1-flash (OpenCode Zen, OpenCode Go, or OpenRouter). Nestor picks this up again by itself once the AI answers.",
  "The AI service no longer serves the selected model or route (HTTP 404), so the AI could not do this and nothing was changed. Choose an available model in Settings > AI, such as muse-ember-1.1 or deepseek-v4.1-flash. Nestor picks this up again by itself once the AI answers.",
];

const EARLIER_ACCESS_MESSAGES = [
  "The AI service is unavailable right now. Nothing was changed. Try again after the service is restored.",
  ...EARLIER_ROUTE_ACCESS_MESSAGES,
];

const KNOWN_ACCESS_MESSAGES: readonly string[] = [
  ...Object.values(AI_ACCESS_MESSAGES),
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  NO_AI_PROVIDER_REASON,
  AI_SERVICE_PAUSED_MESSAGE,
  ...EARLIER_ACCESS_MESSAGES,
];

const AI_ACCESS_REASON_VALUES = Object.keys(AI_ACCESS_MESSAGES) as AiAccessReason[];

/** Recover the recorded message, including when a worker prefixed the operation. */
function recordedAccessMessage(text: string | null | undefined) {
  if (!text) return undefined;
  const value = text.trim();
  return KNOWN_ACCESS_MESSAGES.find(
    (message) =>
      value === message ||
      value.endsWith(`: ${message}`) ||
      value.endsWith(`\n${message}`),
  );
}

/** True when failed work recorded an AI account failure, now or earlier. */
export function isAiProviderAccessMessage(
  text: string | null | undefined,
): boolean {
  return recordedAccessMessage(text) !== undefined;
}

/** Resolves the structured AI access reason from a canonical AI access message, or undefined. */
export function aiProviderAccessReasonFromMessage(
  text: string | null | undefined,
): AiAccessReason | undefined {
  const value = recordedAccessMessage(text);
  if (
    value === AI_MODEL_NOT_CONFIGURED_MESSAGE ||
    value === NO_AI_PROVIDER_REASON ||
    (value !== undefined && EARLIER_ROUTE_ACCESS_MESSAGES.includes(value))
  ) {
    return "route";
  }
  return AI_ACCESS_REASON_VALUES.find(
    (reason) => value === AI_ACCESS_MESSAGES[reason],
  );
}
