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
import { useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { desktopPlatform } from "@renderer/components/workspace/platform";
import { SettingRow, TextSetting } from "./setting-fields";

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
  // Another app may have taken one since the last look.
  useEffect(() => {
    void window.nestor.liveAssistant.checkHotkeys().catch(() => undefined);
  }, []);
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
            fix={
              conflict?.alternative ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="mt-2"
                  onClick={() =>
                    void props.onSave({ [action]: conflict.alternative })
                  }
                >
                  Use {editableShortcut(conflict.alternative)}
                </Button>
              ) : null
            }
            placeholder="Off"
            value={editableShortcut(props.hotkeys[action] ?? "")}
            onSave={(value) =>
              props.onSave({ [action]: shortcutInput(value) || null })
            }
          />
        );
      })}
      <TestShortcuts />
    </>
  );
}

/** Two Mac apps can both register one shortcut, so only a real press tells. */
function TestShortcuts() {
  const [waiting, setWaiting] = useState(false);
  const [result, setResult] = useState("");
  const test = async () => {
    setWaiting(true);
    setResult("");
    try {
      const action = await window.nestor.liveAssistant.testHotkeys();
      setResult(
        action
          ? "Nestor received “" + ACTION_LABEL[action] + "”."
          : "Nothing reached Nestor. If you pressed a shortcut from this list, another app or the system may be taking it.",
      );
    } catch {
      setResult("Couldn’t test shortcuts. Try again.");
    } finally {
      setWaiting(false);
    }
  };
  return (
    <SettingRow
      label="Test a shortcut"
      hint={
        (desktopPlatform() === "darwin"
          ? "macOS can’t always tell when another app shares a shortcut. "
          : "") +
        "Press one within ten seconds. Its action doesn’t run. If another app reacts too, use a different one here."
      }
    >
      <div className="grid justify-items-start gap-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={waiting}
          onClick={() => void test()}
        >
          {waiting ? "Press a shortcut now…" : "Test"}
        </Button>
        <span role="status" className="text-sm text-foreground-soft">
          {result}
        </span>
      </div>
    </SettingRow>
  );
}
