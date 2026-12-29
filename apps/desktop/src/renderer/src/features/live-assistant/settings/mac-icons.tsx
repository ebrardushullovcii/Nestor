import { Problem, useAttempt } from "../shared/attempt";
import { ToggleSetting } from "../shared/setting-fields";
import { useLiveValue } from "../state/live-store";

/** These switches belong to the app, so both windows follow the saved choice. */
export function MacIconSettings() {
  const icons = useLiveValue((view) => view.macIcons);
  const { attempt, problem } = useAttempt();
  if (!icons) return null;
  const { showInMenuBar, showInDock, shortcutUnavailable } = icons;
  const bridge = window.nestor.liveAssistant;
  return (
    <>
      <ToggleSetting
        label="Show Nestor in the menu bar"
        checked={showInMenuBar}
        onChange={(value) =>
          void attempt(() => bridge.setMacIcon({ showInMenuBar: value }))
        }
      />
      <ToggleSetting
        label="Show Nestor in the Dock"
        checked={showInDock}
        hint={
          shortcutUnavailable
            ? "The reopen shortcut is taken. Nestor stays in the Dock so you can reopen it."
            : !showInDock && !showInMenuBar
              ? "Press ⌥⇧⌘N to reopen Nestor, or choose Open Nestor in the popup menu."
              : "Also controls Command-Tab. With both icons off, ⌥⇧⌘N reopens Nestor."
        }
        onChange={(value) =>
          void attempt(() => bridge.setMacIcon({ showInDock: value }))
        }
      />
      <Problem text={problem} />
    </>
  );
}
