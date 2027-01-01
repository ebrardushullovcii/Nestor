import { getAiProviderPreset } from "@nestor/contracts";
import { useEffect } from "react";
import {
  AI_PROVIDER_STATE_CHANGED_EVENT,
  useAiConnectionState,
} from "../shared/notices/ai-connection-status";

import type { AssistantConversationState } from "./conversation/assistant-conversation-state";

export function useAssistantAiStatus(
  status: AssistantConversationState["status"],
  refreshStatus: () => Promise<void>,
) {
  // "No API key yet" is a setup step, not an outage: say what to do and
  // where, and hold Send until the AI can answer.
  //
  // Both reads follow Settings: the status and the provider state were read
  // once at launch, so a provider configured afterwards (or a key the main
  // process loaded late) left this saying "AI isn't set up" while Settings
  // showed the configured provider. They are read again whenever Settings
  // saves AI changes and when the window regains focus.
  useEffect(() => {
    const reread = () => void refreshStatus();
    window.addEventListener(AI_PROVIDER_STATE_CHANGED_EVENT, reread);
    window.addEventListener("focus", reread);
    return () => {
      window.removeEventListener(AI_PROVIDER_STATE_CHANGED_EVENT, reread);
      window.removeEventListener("focus", reread);
    };
  }, [refreshStatus]);
  const aiConnection = useAiConnectionState(status);
  const needsAiSetup = Boolean(
    status &&
    !status.available &&
    !status.scripted &&
    aiConnection &&
    !aiConnection.effective.hasApiKey,
  );
  // A provider already chosen in Settings is not "not set up": say which one
  // is selected and that its key could not be used, so this never contradicts
  // Settings.
  const aiSetupNotice =
    aiConnection && aiConnection.effective.source !== "default"
      ? `AI is unavailable right now. ${getAiProviderPreset(aiConnection.effective.providerId).label} is selected, but no API key is available for it.`
      : "AI isn’t set up yet. Choose a provider and add an API key to start chatting.";
  return { needsAiSetup, aiSetupNotice };
}
