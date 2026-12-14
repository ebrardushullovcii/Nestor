import {
  AI_ACCESS_STEPS,
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
} from "@nestor/ai-providers/access-state";

const OUTAGE_TEXT =
  "The assistant could not reach its AI service just now. Your message is kept; send it again in a moment.";

/**
 * The failure the person reads names what actually happened: a reply cut off
 * for length is not an outage, and a service that went quiet is not the
 * person's internet.
 */
export async function describeModelFailure(error: unknown): Promise<string> {
  // The AI account refused the call: only the person can fix that.
  const { getAiProviderAccessFailure } = await import("@nestor/ai-providers");
  const access = getAiProviderAccessFailure(error);
  if (access) {
    if (access.owner === "nestor")
      return "Nestor's AI service is paused. Your message is kept; send it again when it is back.";
    const step =
      access.message === AI_MODEL_NOT_CONFIGURED_MESSAGE
        ? access.message
        : AI_ACCESS_STEPS[access.reason];
    return `${step} Your message is kept; send it again once that is done.`;
  }
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  if (
    /\bincomplete\b|finish_reason[^a-z]*length|response:length|max(?:imum)?[\s_-]?(?:output[\s_-]?)?tokens/iu.test(
      message,
    )
  ) {
    return "The AI stopped before finishing its reply because the reply ran too long. Your message is kept; ask again, or ask for a shorter answer.";
  }
  if (/timed?\s?out|silence|idle/iu.test(message)) {
    return "The AI service stopped answering partway through. Your message is kept; send it again in a moment.";
  }
  return OUTAGE_TEXT;
}
