import {
  ACTION_LABEL,
  SHORTCUT_GROUPS,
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
import { useLiveValue } from "../state/live-store";
import { OpenPrivacy } from "../readiness/privacy-access";
import { pressedKeys } from "./pressed-keys";
import { PopupMoveHint } from "../shared/popup-move-hint";

interface Props {
  hotkeys: LiveAssistantSettings["hotkeys"];
  conflicts: readonly LiveHotkeyConflict[];
  keyboardApps?: LiveAssistantStatus["keyboardApps"] | undefined;
  onSave: (patch: Partial<LiveAssistantSettings["hotkeys"]>) => Promise<void>;
}

/** Pressing the keys sets it, their names can be typed too, and empty turns it off. */
function ShortcutField(
  props: Omit<Props, "keyboardApps"> & { action: LiveHotkeyAction },
) {
  const { action, onSave } = props;
  const conflict = props.conflicts.find((entry) => entry.action === action);
  return (
    <TextSetting
      label={ACTION_LABEL[action]}
      hint={
        conflict
          ? shortcutConflict(conflict.reason)
          : action === "move_popup" && <PopupMoveHint />
      }
      invalid={Boolean(conflict && blocks(conflict))}
      footer={
        conflict?.alternative ? (
          <Button
            type="button"
            size="sm"
            variant="soft"
            className="justify-self-start"
            onClick={() => void onSave({ [action]: conflict.alternative })}
          >
            Use {shortcutText(conflict.alternative)}
          </Button>
        ) : null
      }
      placeholder="Off"
      pressed={pressedKeys}
      value={shortcutText(props.hotkeys[action] ?? "")}
      onSave={(value) => onSave({ [action]: shortcutInput(value) || null })}
    />
  );
}

/** One field per action, grouped by what they are for. */
export function HotkeySettings({ keyboardApps, ...props }: Props) {
  // Another app may have taken one since the last look.
  useEffect(() => {
    void window.nestor.liveAssistant.checkHotkeys().catch(() => undefined);
  }, []);
  return (
    <>
      {/* First, so what it found is never under the fold. */}
      <TestShortcuts apps={keyboardApps} />
      {SHORTCUT_GROUPS.map(({ title, actions }) => (
        <section
          key={title}
          aria-label={title}
          className="border-t border-(--surface-panel-border) py-5 last:pb-0"
        >
          <h3 className="pb-3 text-(length:--text-item) font-semibold text-(--text-headline)">
            {title}
          </h3>
          <div>
            {actions.map((action) => (
              <ShortcutField key={action} action={action} {...props} />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

const HOW_TO_TEST =
  "Press a saved shortcut within ten seconds. Its action won’t run.";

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
export function TestShortcuts(props: {
  apps: LiveAssistantStatus["keyboardApps"];
}) {
  const accessibility = useLiveValue((view) => view.access?.accessibility);
  const note = keyboardAppsNote(
    props.apps && accessibility === "granted"
      ? { ...props.apps, nestorFirst: true }
      : props.apps,
  );
  const [waiting, setWaiting] = useState(false);
  const [result, setResult] = useState("");
  useEffect(() => {
    if (waiting)
      return () => {
        void window.nestor.liveAssistant
          .cancelHotkeyTest()
          .catch(() => undefined);
      };
  }, [waiting]);
  const test = async () => {
    setWaiting(true);
    setResult("");
    try {
      const action = await window.nestor.liveAssistant.testHotkeys();
      setResult(
        action
          ? "Nestor received “" + ACTION_LABEL[action] + "”."
          : "Nothing reached Nestor. If you pressed a saved shortcut, another app or the system may be taking it.",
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
        <>
          {note ? <p className="text-xs text-foreground-soft">{note}</p> : null}
          {accessibility === "denied" ? (
            <div className="flex flex-wrap items-center gap-2 text-sm text-foreground-soft">
              Type to Nestor needs Accessibility.
              <OpenPrivacy
                page="accessibility"
                label="Open Settings"
                size="xs"
              />
            </div>
          ) : null}
        </>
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
