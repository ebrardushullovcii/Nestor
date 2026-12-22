import {
  LIVE_ASSISTANT_CHANNELS,
  type LiveAssistantEvent,
} from "@nestor/contracts";
import { plainFailure } from "@nestor/live-assistant";
import type { WebContents } from "electron";
import type { PopupWindow } from "./popup-window";

/**
 * Runs what a popup button asked for. The detached controls have no room for
 * a message, so their failures show in the window with the answers.
 */
export async function explainInChat(
  popup: PopupWindow,
  sender: WebContents,
  action: () => unknown,
) {
  try {
    await action();
  } catch (error) {
    const chat = popup.chatFor(sender);
    if (chat === sender || chat.isDestroyed()) throw error;
    const event: LiveAssistantEvent = {
      type: "screenshot-error",
      message: plainFailure(error),
    };
    chat.send(LIVE_ASSISTANT_CHANNELS.event, event);
  }
}
