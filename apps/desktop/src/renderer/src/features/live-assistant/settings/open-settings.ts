import { createContext } from "react";
import type { SettingsSectionId } from "./settings-screen";

/** Opens Live Assistant settings at a section from anywhere in the module. */
export const OpenSettings = createContext<
  ((section: SettingsSectionId) => void) | null
>(null);
