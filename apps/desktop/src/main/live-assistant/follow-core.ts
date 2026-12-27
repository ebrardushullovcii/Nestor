import type {
  LiveAssistantEvent,
  LiveAssistantSettings,
  LiveSession,
} from "@nestor/contracts";
import { waitingSuggestions, type LiveAssistant } from "@nestor/live-assistant";
import type { EventBroadcast } from "./windows/event-broadcast";
import type { SessionHotkeys } from "./hotkeys/session-hotkeys";
import type { MeetingWindow } from "./meeting/call-meeting";
import type { PopupWindow } from "./popup/popup-window";
import { finishApplication } from "./transcription/application-audio";
import { hideChanges, hideWorkspace } from "./windows/window-protection";

export interface HostParts {
  readonly broadcast: EventBroadcast;
  readonly core: LiveAssistant;
  readonly popup: PopupWindow;
  readonly hotkeys: SessionHotkeys;
  /** Takes or releases the shortcuts for the current call and settings. */
  readonly armHotkeys: () => void;
}

/** What there is to see now: questions that wait, or an answer on its way. */
function newsIn(event: LiveAssistantEvent) {
  if (event.type === "suggestions")
    return waitingSuggestions(event).map(({ id }) => id);
  const answers = event.type === "turn" && event.turn.status === "streaming";
  return answers ? [event.turn.id] : [];
}
/** A hidden popup comes back once for each of them. Hidden again, it stays so. */
function backForNews(popup: PopupWindow) {
  const seen = new Set<string>();
  return (event: LiveAssistantEvent) => {
    const news = newsIn(event).filter((id) => !seen.has(id));
    for (const id of news) seen.add(id);
    if (news.length) popup.comeBack();
  };
}

function callBegan(
  popup: PopupWindow,
  { showOnStart, shortcutBar }: LiveAssistantSettings["popup"],
) {
  hideChanges();
  popup.beginCall();
  if (showOnStart) popup.show();
  if (shortcutBar) popup.showShortcuts();
}

/** The meeting follows the call and its settings; the core and every window hear about the meeting. */
export function followMeeting(
  core: LiveAssistant,
  meeting: MeetingWindow,
  broadcast: EventBroadcast,
) {
  meeting.watch(core.getState().settings, {
    emit: (event) => broadcast.send(event),
    changed: () => core.meetingChanged(),
    allowPictures: () => {
      if (!core.getState().settings.questions.screenQuestions)
        core.updateSettings({ questions: { screenQuestions: true } });
    },
  });
  core.subscribe((event) => meeting.event(event));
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
      hideWorkspace(settings.popup.hideFromScreenShare);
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
      // In stealth nothing comes into view by itself.
      if (!settings.popup.stealth) parts.popup.show();
    } else if (
      event.type === "session" &&
      inCall !== (event.session !== null)
    ) {
      inCall = event.session !== null;
      parts.armHotkeys();
      if (inCall) callBegan(parts.popup, settings.popup);
      if (!inCall) {
        parts.popup.endCall(ending?.closePins);
        parts.broadcast.send({ type: "layer", hidden: false });
        // In stealth the main window stays where it is until they open it.
        if (!settings.popup.stealth) parts.broadcast.hideMain(false, false);
      }
    }
  };
  const comeBack = backForNews(parts.popup);
  parts.core.subscribe((event) => {
    parts.broadcast.send(event);
    react(event);
    comeBack(event);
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
