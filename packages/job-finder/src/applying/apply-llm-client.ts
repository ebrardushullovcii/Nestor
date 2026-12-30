import type { LLMClient } from "@nestor/browser-agent";

/**
 * Adapts the product's AI client to the shape the apply loop expects.
 *
 * Returns null when this build has no model available. That is an outage, not
 * something the person can configure, and the caller says so in those words.
 */
export function toApplyLlmClient(
  aiClient: {
    getStatus?: () => {
      label: string;
      model: string | null;
      modelContextWindowTokens?: number | null;
    };
    chatWithTools?: (
      messages: Parameters<LLMClient["chatWithTools"]>[0],
      tools: Parameters<LLMClient["chatWithTools"]>[1],
      options?: Parameters<LLMClient["chatWithTools"]>[2] & {
        conversationKey?: string;
      },
    ) => ReturnType<LLMClient["chatWithTools"]>;
  },
  /**
   * One conversation for everything one person's applications ask the
   * model: form turns, question readings and answer checks lead with the
   * same instructions and facts, so the gateway serves that prefix from its
   * cache across a batch and across restarts.
   */
  conversationKey?: string,
): LLMClient | null {
  const chatWithTools = aiClient.chatWithTools;
  if (!chatWithTools) {
    return null;
  }
  return {
    chatWithTools: (messages, tools, options) =>
      chatWithTools(messages, tools, {
        ...(options ?? {}),
        ...(conversationKey ? { conversationKey } : {}),
      }),
  };
}
