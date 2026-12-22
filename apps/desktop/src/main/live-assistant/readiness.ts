import type { LiveReadiness } from "@nestor/contracts";
import type { LiveAssistant } from "@nestor/live-assistant";
import { systemPreferences } from "electron";
import { findConflicts } from "./hotkeys/find-conflicts";
import type { SessionHotkeys } from "./hotkeys/session-hotkeys";

export async function readiness(
  core: LiveAssistant,
  hotkeys: SessionHotkeys,
): Promise<LiveReadiness> {
  return {
    microphone: systemPreferences.getMediaAccessStatus("microphone"),
    screen:
      process.platform === "darwin"
        ? systemPreferences.getMediaAccessStatus("screen")
        : "not required",
    shortcuts: (await findConflicts(core, hotkeys)).map(
      ({ accelerator, reason }) =>
        accelerator +
        " (" +
        (reason === "system" ? "used by macOS" : reason.replace("_", " ")) +
        ")",
    ),
  };
}
