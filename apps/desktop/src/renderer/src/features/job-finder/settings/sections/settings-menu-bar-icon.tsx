import {
  showsInMenuBar,
  type JobFinderSettings,
  type UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";
import { useState } from "react";
import { ToggleField } from "../../shared/fields/toggle-field";

/** Mac only. Both choices are shared with Live Assistant. */
export function SettingsMenuBarIcon(props: {
  settings: JobFinderSettings;
  onUpdateWorkspaceBehavior: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
}) {
  const [failed, setFailed] = useState(false);
  const update = async (patch: UpdateWorkspaceBehaviorInput) => {
    setFailed(false);
    const result = await Promise.resolve(
      props.onUpdateWorkspaceBehavior(patch),
    ).catch(() => false);
    if (result === false) setFailed(true);
  };
  return (
    <>
      <ToggleField
        checked={showsInMenuBar(props.settings)}
        description="Open Nestor and manage calls from the menu bar."
        label="Show Nestor in the menu bar"
        onCheckedChange={(showInMenuBar) => void update({ showInMenuBar })}
      />
      <ToggleField
        checked={props.settings.showInDock !== false}
        description={
          props.settings.showInDock === false && !showsInMenuBar(props.settings)
            ? "Press ⌥⇧⌘N to reopen Nestor. If the shortcut is taken, the Dock icon stays."
            : "Also controls Command-Tab. With both icons off, ⌥⇧⌘N reopens Nestor."
        }
        {...(failed
          ? { hint: "That change was not saved. Try the switch again." }
          : {})}
        label="Show Nestor in the Dock"
        onCheckedChange={(showInDock) => void update({ showInDock })}
      />
    </>
  );
}
