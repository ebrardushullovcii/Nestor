import { useState } from "react";
import { useLiveStore } from "../state/live-store";
import type { LiveSettingsSection } from "@nestor/contracts";
import { SettingsScreen } from "./settings-screen";
import { LoadingNote } from "../shell/loading-note";

export function LiveDefaults() {
  const snapshot = useLiveStore();
  const [section, select] = useState<LiveSettingsSection>("audio");
  if (snapshot.status === "error")
    return <p role="status">{snapshot.message}</p>;
  if (snapshot.status !== "ready")
    return <LoadingNote>Loading Live Assistant settings…</LoadingNote>;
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
