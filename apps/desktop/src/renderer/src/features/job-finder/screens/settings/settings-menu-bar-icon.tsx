import {
  showsInMenuBar,
  type JobFinderSettings,
  type UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";
import { useEffect, useState } from "react";

import { ToggleField } from "../../components/toggle-field";

/** Mac only. Saves when flipped, and goes back if the save fails. */
export function SettingsMenuBarIcon(props: {
  settings: JobFinderSettings;
  onUpdateWorkspaceBehavior: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
}) {
  const saved = showsInMenuBar(props.settings);
  const [checked, setChecked] = useState(saved);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setChecked(saved);
  }, [saved]);
  const update = async (next: boolean) => {
    setChecked(next);
    setFailed(false);
    const result = await Promise.resolve(
      props.onUpdateWorkspaceBehavior({ showInMenuBar: next }),
    ).catch(() => false);
    if (result !== false) return;
    setChecked(!next);
    setFailed(true);
  };
  return (
    <ToggleField
      checked={checked}
      description="When this is off and the window is closed, open Nestor again from Spotlight or Raycast."
      {...(failed
        ? { hint: "That change was not saved. Try the switch again." }
        : {})}
      label="Show Nestor in the menu bar"
      onCheckedChange={(next) => void update(next)}
    />
  );
}
