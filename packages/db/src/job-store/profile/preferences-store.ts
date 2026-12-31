import type { JobStore } from "../shared/store";
import { createGoalsStore, GOALS_SCHEMA } from "./goals-store";
import { SETTINGS_SCHEMA } from "./settings-fields";
import { createSettingsStore } from "./settings-store";
import { TRACKER_STAGES_SCHEMA } from "./tracker-stages";

export const PREFERENCES_SCHEMA = [
  GOALS_SCHEMA,
  SETTINGS_SCHEMA,
  TRACKER_STAGES_SCHEMA,
].join("\n");

/** Read at startup without initializing an empty profile. */
export function readMacIcons(store: JobStore) {
  const row = store
    .sql(
      "SELECT show_in_menu_bar AS menu, show_in_dock AS dock FROM profile_settings WHERE id=1",
    )
    .get() as { menu: number | null; dock: number | null } | undefined;
  return { showInMenuBar: row?.menu !== 0, showInDock: row?.dock !== 0 };
}

export function createPreferencesStore(store: JobStore) {
  return {
    goals: createGoalsStore(store),
    settings: createSettingsStore(store),
  };
}
export type PreferencesStore = ReturnType<typeof createPreferencesStore>;
