import type { LivePrivacyPage } from "@nestor/contracts";
import { shell, systemPreferences } from "electron";

/** What this computer lets Nestor hear and see. */
export const privacyAccess = (): Record<LivePrivacyPage, string> => ({
  microphone: systemPreferences.getMediaAccessStatus("microphone"),
  screen:
    process.platform === "darwin"
      ? systemPreferences.getMediaAccessStatus("screen")
      : "not required",
});

const MAC = "x-apple.systempreferences:com.apple.preference.security?";
const PAGES: Record<LivePrivacyPage, { mac: string; windows: string }> = {
  microphone: {
    mac: MAC + "Privacy_Microphone",
    windows: "ms-settings:privacy-microphone",
  },
  screen: {
    mac: MAC + "Privacy_ScreenCapture",
    windows: "ms-settings:privacy",
  },
};

export const openPrivacy = (page: LivePrivacyPage) =>
  shell.openExternal(
    process.platform === "darwin" ? PAGES[page].mac : PAGES[page].windows,
  );
