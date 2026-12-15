import type {
  LiveAssistantSettings,
  LiveHotkeyAction,
  LiveHotkeyConflict,
} from "@nestor/contracts";
import { TextSetting } from "./setting-fields";

export const ACTION_LABEL: Record<LiveHotkeyAction, string> = {
  answer_now: "Answer now",
  screenshot_and_answer: "Screenshot and answer",
  toggle_pause: "Pause or resume",
  toggle_layer: "Hide or restore Live Assistant and all popups",
  toggle_popup: "Show or hide the live popup",
  send_suggestion: "Send the newest suggestion",
  dismiss_suggestion: "Dismiss the newest suggestion",
};
const REASON: Record<LiveHotkeyConflict["reason"], string> = {
  invalid: "Not a valid shortcut, e.g. Alt+Shift+A.",
  duplicate: "Already used by another action.",
  in_use: "Another app holds this shortcut.",
};

/** One field per action; empty turns the hotkey off. */
export function HotkeySettings(props: {
  hotkeys: LiveAssistantSettings["hotkeys"];
  conflicts: readonly LiveHotkeyConflict[];
  onSave: (patch: Partial<LiveAssistantSettings["hotkeys"]>) => Promise<void>;
}) {
  return (
    <>
      {(Object.keys(ACTION_LABEL) as LiveHotkeyAction[]).map((action) => {
        const conflict = props.conflicts.find(
          (entry) => entry.action === action,
        );
        return (
          <TextSetting
            key={action}
            label={ACTION_LABEL[action]}
            hint={conflict ? REASON[conflict.reason] : undefined}
            invalid={Boolean(conflict)}
            placeholder="Off"
            value={props.hotkeys[action] ?? ""}
            onSave={(value) => props.onSave({ [action]: value.trim() || null })}
          />
        );
      })}
    </>
  );
}
