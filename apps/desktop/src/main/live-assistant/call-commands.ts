import type {
  LiveAssistantState,
  LiveHotkeyAction,
  LiveSoundState,
} from "@nestor/contracts";
import {
  NothingHeard,
  plainFailure,
  sightProblem,
  type LiveAssistant,
} from "@nestor/live-assistant";
import { captureScreen, notAsking } from "./meeting/screen-capture";
import type { EventBroadcast } from "./windows/event-broadcast";
import type { PopupWindow } from "./popup/popup-window";
import { finishApplication } from "./transcription/application-audio";
import { NothingShows } from "./hotkeys/typing-mode";

interface CallActions {
  readonly ending: () => boolean;
  readonly core: LiveAssistant;
  readonly broadcast: EventBroadcast;
  readonly popup: PopupWindow;
  /** This computer was asked for a picture of the screen. */
  readonly asked?: () => void;
  readonly typing?: {
    readonly toggle: () => void;
    readonly end: () => void;
    readonly take: (send: (typed: string) => void) => void;
  };
}

/** Sent as their own message, with whatever is in the chat box. */
const ASKED = {
  ask_shorter: "Make that answer shorter: only what I need to say.",
  ask_detail: "Go deeper on that answer, with more detail.",
  ask_code: "Write the code for this.",
  ask_simpler: "Explain that more simply.",
} as const;
/** Sends the chat box, with the words typed from the meeting and `asked` after it. */
function send({ popup, typing }: CallActions, asked = "") {
  const tell = (typed: string) => {
    const text = [typed.trimEnd(), asked].filter(Boolean).join("\n");
    popup.tellChat({ type: "chat-key", key: "send", text });
  };
  if (typing) typing.take(tell);
  else tell("");
}
const ask = (asked: string) => (parts: CallActions) => send(parts, asked);

/** A picture into the popup's chat box, not sent yet. More can follow. */
async function addScreenshot({ popup, asked }: CallActions) {
  popup.tellChat({ type: "problem", message: null });
  try {
    // Only a picture the Mac may ask for counts as asked.
    if (!notAsking()) asked?.();
    const image = await captureScreen(popup.bounds());
    popup.tellChat({ type: "draft-image", image });
  } catch (error) {
    popup.tellChat({ type: "problem", ...sightProblem(error), question: "" });
  }
}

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
    broadcast.minimize(hidden, core.getState().settings.popup.stealth);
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
    togglePopup: () => run(popup.hidden() ? "toggle_layer" : "toggle_popup"),
    togglePause: () => run("toggle_pause"),
    end: () => void end(session.id, true).catch(() => undefined),
  };
}

/**
 * What still works while a call ends: how its windows are seen, and typing,
 * so that its shortcut always stops it; the call's end stops it anyway.
 */
const WHILE_ENDING = new Set<LiveHotkeyAction>([
  "toggle_popup",
  "toggle_layer",
  "toggle_stealth",
  "toggle_typing",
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
