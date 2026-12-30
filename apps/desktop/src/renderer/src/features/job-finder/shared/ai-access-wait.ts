import {
  AI_ACCESS_CAUSE,
  aiProviderAccessReasonFromMessage,
  isAiProviderAccessMessage,
  type ApplicationReason,
} from "@nestor/contracts";

/**
 * What an application waiting for AI access needs from the person, by its
 * status: a step on their AI account (Needs you has it), or the model
 * setting. Null when the application is not waiting for AI access.
 */
export function aiAccessStep(
  reason: ApplicationReason,
): { account: boolean } | null {
  switch (reason) {
    case "ai_funding":
    case "ai_authentication":
    case "ai_permission":
      return { account: true };
    case "ai_route":
    case "ai_unavailable":
      return { account: false };
    default:
      return null;
  }
}

/**
 * The cause behind an AI access failure a command reported in its own
 * message (a draft that could not be written), or null for any other
 * failure. An application's own wait is read from its status, never here.
 */
export function aiAccessFailureCause(
  message: string | null | undefined,
): string | null {
  if (!isAiProviderAccessMessage(message)) return null;
  return AI_ACCESS_CAUSE[
    aiProviderAccessReasonFromMessage(message) ?? "unavailable"
  ];
}
