import {
  aiProviderAccessReasonFromMessage,
  isAiProviderAccessMessage,
} from "@nestor/contracts";

/** An access failure can resume on its own. Use the same recorded errors as Apply. */
export function aiAccessWait(error: string | null | undefined) {
  if (!isAiProviderAccessMessage(error)) return null;
  const reason = aiProviderAccessReasonFromMessage(error);
  const cause = reason
    ? {
        funding: "Your AI account has reached its credit or usage limit.",
        authentication: "The AI service didn’t accept your API key.",
        permission: "Your AI account can’t use the selected model.",
        route: "The selected AI model is unavailable or hasn’t been set up.",
      }[reason]
    : "AI service is temporarily unavailable.";
  const account = Boolean(reason && reason !== "route");
  return {
    label: "Waiting for AI access",
    cause,
    account,
    needsAction: Boolean(reason),
    next: account ? "Check AI account" : reason ? "Open AI settings" : "Waiting for AI",
    recovery:
      "Apply will retry automatically when AI access returns. Stop Apply first if you want to apply by hand.",
  };
}
