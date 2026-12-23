import type {
  LiveAssistantEvent,
  LiveAssistantSettings,
  LiveSession,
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
  let ending: { closePins: boolean; done: Promise<void> } | undefined;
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
    // Another End is on its way: both succeed, or both can be tried again.
    if (ending) return ending.done;
    ending = { closePins, done: Promise.resolve() };
    ending.done = end(session);
    return ending.done;
  };
  const end = async (session: LiveSession) => {
    endingChanged(true);
    try {
      await parts.core.endSession(
        session.status === "active"
          ? () => {
              finishApplication(session.id);
              return parts.broadcast.finishCapture(session.id);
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
