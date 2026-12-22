import type { LiveHotkeyAction, LiveSound } from "@nestor/contracts";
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
  screenshot_and_answer: (parts) => parts.core.screenshotAndAnswer(""),
};

/** The worst of both sides: broken, a muted microphone, or only quiet. */
function soundOf(
  sound: LiveSound | undefined,
): "heard" | "quiet" | "muted" | "broken" {
  if (!sound) return "heard";
  const { me, them, captions } = sound;
  const states = [me.problem?.state, them.problem?.state, captions?.state];
  if (
    ["lost", "reconnecting", "stopped"].some((s) => states.some((x) => x === s))
  )
    return "broken";
  if (states.includes("muted")) return "muted";
  return states.some(Boolean) ? "quiet" : "heard";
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
    paused: session.status === "paused",
    sound: soundOf(core.getState().sound),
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
  await ACTIONS[action](parts);
}
