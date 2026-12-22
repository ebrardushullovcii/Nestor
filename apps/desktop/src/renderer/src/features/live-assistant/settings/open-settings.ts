import type { LiveSettingsSection } from "@nestor/contracts";
import { createContext } from "react";

/** Opens Live Assistant settings at a section from anywhere in the module. */
export const OpenSettings = createContext<
  ((section: LiveSettingsSection) => void) | null
>(null);
