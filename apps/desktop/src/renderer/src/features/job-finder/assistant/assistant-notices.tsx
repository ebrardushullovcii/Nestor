import { X } from "lucide-react";

import type { AssistantConversationState } from "./conversation/assistant-conversation-state";
import type { useAssistantAiStatus } from "./use-assistant-ai-status";

export function AssistantServiceNotice({
  showScreen,
  state,
  ai,
}: {
  showScreen: (route: string) => Promise<void>;
  state: AssistantConversationState;
  ai: ReturnType<typeof useAssistantAiStatus>;
}) {
  const { needsAiSetup, aiSetupNotice } = ai;
  const lastReplyIsOutage =
    state.messages
      .at(-1)
      ?.parts.some(
        (part) => part.type === "notice" && part.kind === "outage",
      ) ?? false;

  // A failed turn already says this as its reply; warn before a message is sent.
  return needsAiSetup ? (
    <div
      className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-(--surface-panel-shell-border) bg-(--surface-panel) px-3 py-2 text-(length:--text-small) text-foreground"
      data-assistant-needs-ai-setup
      role="status"
    >
      <span className="flex min-w-0 flex-1 items-start gap-2">
        <span aria-hidden="true" className="flex h-lh shrink-0 items-center">
          <span className="size-1.5 rounded-full bg-(--warning-text)" />
        </span>
        <span className="min-w-0">{aiSetupNotice}</span>
      </span>
      <button
        className="inline-flex shrink-0 items-center gap-1 rounded-(--radius-small) px-1.5 py-0.5 font-medium text-(--link) transition-colors hover:text-(--link-hover) focus-ring"
        data-assistant-ai-settings
        onClick={() =>
          void showScreen("/job-finder/settings#settings-ai-behavior")
        }
        type="button"
      >
        AI settings
      </button>
    </div>
  ) : state.status && !state.status.available && !lastReplyIsOutage ? (
    <p
      className="shrink-0 border-b border-(--surface-panel-shell-border) px-3 py-2 text-(length:--text-small) text-muted-foreground"
      data-assistant-outage
    >
      {state.status.detail ??
        "The assistant's AI service is not reachable right now."}
    </p>
  ) : null;
}
export function AssistantError({
  error,
  clearError,
}: {
  error: string | null;
  clearError: () => void;
}) {
  return error ? (
    <div
      className="flex shrink-0 items-start gap-2 border-t border-(--surface-panel-shell-border) px-3 py-2 text-(length:--text-small)"
      role="alert"
    >
      <span className="min-w-0 flex-1">{error}</span>
      <button
        aria-label="Dismiss"
        className="text-muted-foreground hover:text-foreground"
        onClick={clearError}
        type="button"
      >
        <X aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  ) : null;
}
