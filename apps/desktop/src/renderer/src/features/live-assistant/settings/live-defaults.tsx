import { useState } from "react";
import { useLiveStore } from "../state/live-store";
import { SettingsScreen, type SettingsSectionId } from "./settings-screen";

export function LiveDefaults() {
  const snapshot = useLiveStore();
  const [section, select] = useState<SettingsSectionId>("audio");
  if (snapshot.status !== "ready")
    return (
      <p role="status">
        {snapshot.status === "error"
          ? snapshot.message
          : "Loading Live Assistant settings…"}
      </p>
    );
  const { view } = snapshot;
  return (
    <SettingsScreen
      active={!!view.session}
      settings={view.settings}
      status={view.status}
      section={section}
      select={select}
    />
  );
}
