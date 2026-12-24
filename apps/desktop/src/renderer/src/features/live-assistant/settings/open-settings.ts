import type { LiveSettingsSection } from "@nestor/contracts";
import { createContext, useContext } from "react";
import { popupSend } from "../popup/popup-view";

/** A page of the settings, or Job Finder's own page for the CV. */
export type SettingsPage = LiveSettingsSection | "cv";

/** Opens Live Assistant settings at a section from anywhere in the main window. */
export const OpenSettings = createContext<
  ((page: SettingsPage) => void) | null
>(null);

/** The same from any window: a popup asks the main window to open them. */
export function useOpenSettings() {
  const here = useContext(OpenSettings);
  return (
    here ??
    ((page: SettingsPage) =>
      popupSend(page === "cv" ? { cv: true } : { settings: page }))
  );
}
