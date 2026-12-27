import {
  ANSWER_NOW,
  blocks,
  shortcutText,
  shortcutConflict,
  shortcutInput,
} from "../shared/shortcut-labels";
import type {
  LiveAssistantSettings,
  LiveAssistantStatus,
  LiveHotkeyAction,
  LiveHotkeyConflict,
} from "@nestor/contracts";
import { useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { SettingRow, TextSetting } from "../shared/setting-fields";

export const ACTION_LABEL: Record<LiveHotkeyAction, string> = {
  answer_now: ANSWER_NOW,
  screenshot_and_answer: "Screenshot and answer",
  toggle_pause: "Pause or resume",
  toggle_layer: "Hide everything, or bring it back",
  toggle_popup: "Show or hide only the popup",
  send_suggestion: "Answer the waiting question",
  dismiss_suggestion: "Dismiss the waiting question",
  toggle_stealth: "Stealth on or off",
  add_screenshot: "Add a screenshot to the chat",
  send_chat: "Send the chat, or answer what they said",
  scroll_up: "Scroll the answers up",
  scroll_down: "Scroll the answers down",
  toggle_typing: "Type to Nestor from the meeting, or stop",
  ask_shorter: "Ask: shorter",
  ask_detail: "Ask: more detail",
  ask_code: "Ask: write the code",
  ask_simpler: "Ask: explain it simpler",
};
/** One field per action; empty turns the hotkey off. */
export function HotkeySettings(props: {
  hotkeys: LiveAssistantSettings["hotkeys"];
  conflicts: readonly LiveHotkeyConflict[];
  keyboardApps?: LiveAssistantStatus["keyboardApps"] | undefined;
  onSave: (patch: Partial<LiveAssistantSettings["hotkeys"]>) => Promise<void>;
}) {
  // Another app may have taken one since the last look.
  useEffect(() => {
    void window.nestor.liveAssistant.checkHotkeys().catch(() => undefined);
  }, []);
  return (
    <>
      {/* First, so what it found is never under the fold. */}
      <TestShortcuts apps={props.keyboardApps} />
      {(Object.keys(ACTION_LABEL) as LiveHotkeyAction[]).map((action) => {
        const conflict = props.conflicts.find(
          (entry) => entry.action === action,
        );
        return (
          <TextSetting
            key={action}
            label={ACTION_LABEL[action]}
            hint={conflict ? shortcutConflict(conflict.reason) : undefined}
            invalid={Boolean(conflict && blocks(conflict))}
            footer={
              conflict?.alternative ? (
                <Button
                  type="button"
                  size="sm"
                  variant="soft"
                  className="justify-self-start"
                  onClick={() =>
                    void props.onSave({ [action]: conflict.alternative })
                  }
                >
                  Use {shortcutText(conflict.alternative)}
                </Button>
              ) : null
            }
            placeholder="Off"
            value={shortcutText(props.hotkeys[action] ?? "")}
            onSave={(value) =>
              props.onSave({ [action]: shortcutInput(value) || null })
            }
          />
        );
      })}
    </>
  );
}

const HOW_TO_TEST =
  "Press one within ten seconds. Its action doesn’t run. If another app reacts too, use a different one here.";

const inWords = (names: readonly string[]) =>
  names.length > 1
    ? names.slice(0, -1).join(", ") + " and " + names.at(-1)
    : (names[0] ?? "");

/** macOS never says which shortcuts these apps keep, only that they read keys first. */
function keyboardAppsNote(apps: LiveAssistantStatus["keyboardApps"]) {
  if (!apps?.names.length) return null;
  const who =
    inWords(apps.names) +
    (apps.names.length > 1 ? " also read" : " also reads");
  return apps.nestorFirst
    ? who +
        " the keyboard and may use some of these shortcuts. In a call they go to Nestor first."
    : who +
        " the keyboard and may take some of these shortcuts first. Allow Nestor under Privacy & Security › Accessibility, and in a call they go to Nestor first.";
}

/** Two Mac apps can both register one shortcut, so only a real press tells. */
function TestShortcuts(props: { apps: LiveAssistantStatus["keyboardApps"] }) {
  const note = keyboardAppsNote(props.apps);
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
      // The answer takes the explanation's place, level with the button.
      hint={<span role="status">{result || HOW_TO_TEST}</span>}
      footer={
        note ? <p className="text-xs text-foreground-soft">{note}</p> : null
      }
    >
      <Button
        type="button"
        size="sm"
        variant="soft"
        disabled={waiting}
        onClick={() => void test()}
      >
        {waiting ? "Press a shortcut now…" : "Test"}
      </Button>
    </SettingRow>
  );
}
