import type {
  LiveAssistantState,
  LiveHotkeyAction,
  LiveSoundState,
} from "@nestor/contracts";
import { NothingHeard, type LiveAssistant } from "@nestor/live-assistant";
import type { EventBroadcast } from "../event-broadcast";
import type { PopupWindow } from "../popup/popup-window";
import { finishApplication } from "../transcription/application-audio";

interface CallActions {
  readonly ending: () => boolean;
  readonly core: LiveAssistant;
  readonly broadcast: EventBroadcast;
  readonly popup: PopupWindow;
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
  parts: CallActions,
  end: (sessionId: string, closePins: boolean) => Promise<void>,
) {
  const { core, popup, broadcast } = parts;
  const { session } = core.getState();
  if (!session) return null;
  const run = (action: LiveHotkeyAction) =>
    void runAction(parts, action).catch(() => broadcast.reveal());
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

export async function runAction(
  parts: CallActions,
  action: LiveHotkeyAction,
): Promise<void> {
  if (parts.ending() && action !== "toggle_popup" && action !== "toggle_layer")
    throw new Error("The call is ending.");
  await ACTIONS[action](parts);
}

/** An answer nobody sees is no use: where only the controls are on screen, the popup opens for it. */
export function runShortcut(parts: CallActions, action: LiveHotkeyAction) {
  if (action === "answer_now" || action === "send_suggestion")
    parts.popup.reveal();
  return runAction(parts, action);
}
