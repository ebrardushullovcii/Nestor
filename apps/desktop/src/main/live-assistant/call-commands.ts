import type {
  LiveAssistantState,
  LiveHotkeyAction,
  LiveSoundState,
} from "@nestor/contracts";
import {
  NothingHeard,
  plainFailure,
  type LiveAssistant,
} from "@nestor/live-assistant";
import { screenshotToChat } from "./meeting/screen-capture";
import type { EventBroadcast } from "./windows/event-broadcast";
import type { PopupWindow } from "./popup/popup-window";
import { finishApplication } from "./transcription/application-audio";
import { NothingShows } from "./hotkeys/typing-mode";
import type { QuitPresses } from "./quit-call";

interface CallActions {
  readonly ending: () => boolean;
  readonly core: LiveAssistant;
  readonly broadcast: EventBroadcast;
  readonly popup: PopupWindow;
  readonly quit: Pick<QuitPresses, "press">;
  /** This computer was asked for a picture of the screen. */
  readonly asked?: () => void;
  readonly typing?: {
    readonly toggle: () => void;
    readonly end: () => void;
    readonly after: (send: () => void) => void;
  };
}

/** Sent as their own message, with whatever is in the chat box. */
const ASKED = {
  ask_shorter: "Make that answer shorter: only what I need to say.",
  ask_detail: "Go deeper on that answer, with more detail.",
  ask_code: "Write the code for this.",
  ask_simpler: "Explain that more simply.",
} as const;
/** Sends the chat box, with `asked` after its words. */
function send({ popup, typing }: CallActions, text = "") {
  const tell = () => popup.tellChat({ type: "chat-key", key: "send", text });
  if (typing) typing.after(tell);
  else tell();
}
const ask = (asked: string) => (parts: CallActions) => send(parts, asked);

const addScreenshot = ({ popup, asked }: CallActions) =>
  screenshotToChat(
    popup.bounds,
    () => asked?.(),
    (event) => popup.tellChat(event),
  );

/** What was heard until the press is still written down. */
export function togglePause(core: LiveAssistant) {
  const { session } = core.getState();
  if (session?.status === "active") finishApplication(session.id);
  core.togglePause();
}

const ACTIONS: Record<
  LiveHotkeyAction,
  (parts: CallActions) => Promise<unknown> | void
> = {
  // Hiding the popup ends typing: keys would be caught with nothing to show for it.
  toggle_popup: ({ popup, typing }) => {
    if (popup.visible()) typing?.end();
    popup.toggle();
  },
  toggle_layer: ({ popup, broadcast, core, typing }) => {
    if (!core.getState().session) return;
    const hidden = !popup.hidden();
    if (hidden) typing?.end();
    popup.setHidden(hidden);
    broadcast.send({ type: "layer", hidden });
    broadcast.hideMain(hidden, core.getState().settings.popup.stealth);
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
    togglePause(core);
  },
  answer_now: ({ core, broadcast }) =>
    core.answerNow().catch((error: unknown) => {
      if (!(error instanceof NothingHeard)) throw error;
      const { message } = error;
      broadcast.send({ type: "problem", message, untilHeard: true });
    }),
  send_suggestion: (parts) => parts.core.sendSuggestion(),
  dismiss_suggestion: (parts) => parts.core.dismissSuggestion(),
  screenshot_and_answer: (parts) => parts.core.screenshotAndAnswer(""),
  toggle_stealth: ({ core }) => {
    const { stealth } = core.getState().settings.popup;
    core.updateSettings({ popup: { stealth: !stealth } });
  },
  add_screenshot: addScreenshot,
  send_chat: (parts) => send(parts),
  scroll_up: ({ popup }) => popup.tellChat({ type: "chat-key", key: "up" }),
  scroll_down: ({ popup }) => popup.tellChat({ type: "chat-key", key: "down" }),
  toggle_typing({ typing, broadcast }) {
    try {
      typing?.toggle();
    } catch (error) {
      if (!(error instanceof NothingShows)) throw error;
      const { message } = error;
      broadcast.send({ type: "problem", message, untilShown: true });
    }
  },
  ask_shorter: ask(ASKED.ask_shorter),
  ask_detail: ask(ASKED.ask_detail),
  ask_code: ask(ASKED.ask_code),
  ask_simpler: ask(ASKED.ask_simpler),
  toggle_shortcuts: ({ core, popup }) => {
    if (!core.getState().session || popup.hidden()) return;
    const shortcutBar = popup.toggleShortcuts();
    core.updateSettings({ popup: { shortcutBar } });
  },
  quit_app: ({ core, quit }) => {
    if (core.getState().session) quit.press();
  },
};

const WORST_FIRST: readonly LiveSoundState[] = [
  ...(["refused", "lost", "reconnecting", "stopped"] as const),
  ...(["unread", "muted"] as const),
  ...(["behind", "starting", "silent", "quiet"] as const),
];
/** The worst of both sides and the captions. */
function soundOf({
  sound,
  settings,
}: LiveAssistantState): LiveSoundState | "heard" {
  const { me, them, captions } = sound ?? {};
  const states = [me?.problem?.state, them?.problem?.state, captions?.state];
  const worst = WORST_FIRST.find((state) => states.includes(state));
  const nothing = settings.capture.systemAudio && !them?.heard;
  return worst ?? (nothing ? "silent" : "heard");
}

/** The running call as the menu bar and tray show it. */
export function runningCall(
  parts: CallActions & { tell: (message: string) => void },
  end: (sessionId: string, closePins: boolean) => Promise<void>,
) {
  const { core, popup, broadcast } = parts;
  const { session } = core.getState();
  if (!session) return null;
  const run = (action: LiveHotkeyAction) =>
    void runAction(parts, action).catch((error: unknown) => {
      if (core.getState().settings.popup.stealth)
        parts.tell(plainFailure(error));
      else broadcast.reveal();
    });
  return {
    ending: parts.ending(),
    paused: session.status === "paused",
    sound: soundOf(core.getState()),
    popupShown: popup.visible(),
    stealth: popup.stealth(),
    togglePopup: () => run(popup.hidden() ? "toggle_layer" : "toggle_popup"),
    togglePause: () => run("toggle_pause"),
    end: () => void end(session.id, true).catch(() => undefined),
  };
}

/**
 * What still works while a call ends: how its windows are seen, quitting, and
 * typing, so that its shortcut always stops it; the call's end stops it anyway.
 */
const WHILE_ENDING = new Set<LiveHotkeyAction>([
  "toggle_popup",
  "toggle_layer",
  "toggle_stealth",
  "toggle_typing",
  "toggle_shortcuts",
  "quit_app",
]);

export async function runAction(
  parts: CallActions,
  action: LiveHotkeyAction,
): Promise<void> {
  if (parts.ending() && !WHILE_ENDING.has(action))
    throw new Error("The call is ending.");
  await ACTIONS[action](parts);
}

/** An answer nobody sees is no use: where only the controls are on screen, the popup opens for it. */
export function runShortcut(parts: CallActions, action: LiveHotkeyAction) {
  if (action === "answer_now" || action === "send_suggestion")
    parts.popup.reveal();
  return runAction(parts, action);
}
