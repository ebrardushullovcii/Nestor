import { useState } from "react";
import { useLiveStore } from "../state/live-store";
import type { LiveSettingsSection } from "@nestor/contracts";
import { SettingsScreen } from "./settings-screen";
import { LoadingNote } from "../shared/loading-note";

const NOTE = "p-5 text-sm text-muted-foreground";

/** Live Assistant's side of the Settings popup when it opens over Job Finder. */
export function LiveDefaults() {
  const snapshot = useLiveStore();
  const [section, select] = useState<LiveSettingsSection>("answers");
  if (snapshot.status === "error")
    return (
      <p role="status" className={NOTE}>
        {snapshot.message}
      </p>
    );
  if (snapshot.status !== "ready")
    return (
      <LoadingNote className={NOTE}>
        Loading Live Assistant settings…
      </LoadingNote>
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
