import type { LiveHotkeyAction } from "@nestor/contracts";
import type { LiveAssistant } from "@nestor/live-assistant";
import type { EventBroadcast } from "../event-broadcast";
import type { PopupWindow } from "../popup/popup-window";

interface CallActions {
  readonly core: LiveAssistant;
  readonly broadcast: EventBroadcast;
  readonly popup: PopupWindow;
}

const ACTIONS: Record<
  LiveHotkeyAction,
  (parts: CallActions) => Promise<unknown> | void
> = {
  toggle_popup: (parts) => parts.popup.toggle(),
  toggle_layer: ({ popup, broadcast, core }) => {
    if (!core.getState().session) return;
    const hidden = !popup.hidden();
    popup.setHidden(hidden);
    broadcast.send({ type: "layer", hidden });
    broadcast.minimize(hidden);
  },
  toggle_pause: ({ core, broadcast }) => {
    const { session, settings, status } = core.getState();
    const { microphone, systemAudio } = settings.capture;
    if (
      session?.status === "paused" &&
      status.transcription.ready &&
      (microphone || systemAudio) &&
      !broadcast.hasWorkspace()
    )
      throw new Error("Return to Live Assistant to resume transcription.");
    core.togglePause();
  },
  answer_now: (parts) => parts.core.answerNow(),
  send_suggestion: (parts) => parts.core.sendSuggestion(),
  dismiss_suggestion: (parts) => parts.core.dismissSuggestion(),
  async screenshot_and_answer({ core, broadcast }) {
    const id = core.getState().session?.id;
    broadcast.send({ type: "screenshot-error", message: null });
    try {
      await core.screenshotAndAnswer("");
    } catch (reason) {
      if (id && id === core.getState().session?.id) {
        const message =
          reason instanceof Error ? reason.message : "Screenshot failed.";
        broadcast.send({ type: "screenshot-error", message });
      }
      throw reason;
    }
  },
};

export async function runAction(
  parts: CallActions,
  action: LiveHotkeyAction,
): Promise<void> {
  await ACTIONS[action](parts);
}
