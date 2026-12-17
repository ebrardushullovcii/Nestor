import {
  editableShortcut,
  shortcutConflict,
  shortcutInput,
} from "./shortcut-labels";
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
            hint={conflict ? shortcutConflict(conflict.reason) : undefined}
            invalid={Boolean(conflict)}
            placeholder="Off"
            value={editableShortcut(props.hotkeys[action] ?? "")}
            onSave={(value) =>
              props.onSave({ [action]: shortcutInput(value) || null })
            }
          />
        );
      })}
    </>
  );
}
