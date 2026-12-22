import type {
  LiveAssistantEvent,
  LiveAssistantSettings,
} from "@nestor/contracts";
import type { LiveAssistant } from "@nestor/live-assistant";
import type { EventBroadcast } from "./event-broadcast";
import type { SessionHotkeys } from "./hotkeys/session-hotkeys";
import type { PopupWindow } from "./popup/popup-window";
import { finishApplication } from "./transcription/application-audio";

export interface HostParts {
  readonly broadcast: EventBroadcast;
  readonly core: LiveAssistant;
  readonly popup: PopupWindow;
  readonly hotkeys: SessionHotkeys;
  /** Takes or releases the shortcuts for the current call and settings. */
  readonly armHotkeys: () => void;
}

/** Windows and shortcuts follow the call. Returns how to end it, and whether that is under way. */
export function followCore(
  parts: HostParts,
  /** The last words can take a minute, so every window and the menu bar say so. */
  endingChanged: (ending: boolean) => void,
) {
  let ending: { closePins: boolean } | undefined;
  let settings: LiveAssistantSettings = parts.core.getState().settings;
  let inCall = false;
  const applySettings = (next: LiveAssistantSettings) => {
    const previous = settings;
    settings = next;
    parts.popup.apply(settings.popup);
    if (
      previous.popup.hideFromScreenShare !== settings.popup.hideFromScreenShare
    )
      parts.broadcast.protect(settings.popup.hideFromScreenShare);
    if (JSON.stringify(previous.hotkeys) !== JSON.stringify(settings.hotkeys))
      parts.armHotkeys();
  };
  const react = (event: LiveAssistantEvent) => {
    if (event.type === "settings") {
      applySettings(event.settings);
    } else if (
      event.type === "turn" &&
      event.turn.trigger === "screenshot" &&
      event.turn.status === "streaming"
    ) {
      parts.popup.show();
    } else if (
      event.type === "session" &&
      inCall !== (event.session !== null)
    ) {
      inCall = event.session !== null;
      parts.armHotkeys();
      if (inCall && settings.popup.showOnStart) parts.popup.show();
      if (!inCall) {
        parts.popup.endCall(ending?.closePins);
        parts.broadcast.send({ type: "layer", hidden: false });
        parts.broadcast.minimize(false);
      }
    }
  };
  parts.core.subscribe((event) => {
    parts.broadcast.send(event);
    react(event);
  });
  parts.armHotkeys();
  const endSession = async (sessionId: string, closePins: boolean) => {
    const { session } = parts.core.getState();
    if (session?.id !== sessionId) throw new Error("The call changed.");
    if (ending) return;
    ending = { closePins };
    endingChanged(true);
    try {
      await parts.core.endSession(
        session.status === "active"
          ? () => {
              finishApplication(sessionId);
              return parts.broadcast.finishCapture(sessionId);
            }
          : undefined,
      );
    } catch (error) {
      parts.broadcast.send({
        type: "problem",
        message: "Couldn’t end the call. Try again.",
      });
      throw error;
    } finally {
      ending = undefined;
      endingChanged(false);
    }
  };
  return { endSession, ending: () => !!ending };
}
