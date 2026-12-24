import type { LiveSettingsSection } from "@nestor/contracts";
import { createContext, useContext } from "react";
import { popupSend } from "../popup/popup-view";

/** Opens Live Assistant settings at a section from anywhere in the main window. */
export const OpenSettings = createContext<
  ((section: LiveSettingsSection) => void) | null
>(null);

/** The same from any window: a popup asks the main window to open them. */
export function useOpenSettings() {
  const here = useContext(OpenSettings);
  return here ?? ((settings: LiveSettingsSection) => popupSend({ settings }));
}
