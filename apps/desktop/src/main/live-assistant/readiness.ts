import type { LiveReadiness } from "@nestor/contracts";
import { planHotkeys, type LiveAssistant } from "@nestor/live-assistant";
import { systemPreferences } from "electron";
import { createSessionHotkeys } from "./hotkeys/session-hotkeys";

// User-initiated, synchronous probe. Never replace the running call's bindings.
export function readiness(core: LiveAssistant): LiveReadiness {
  const { settings, session } = core.getState();
  if (session) throw new Error("Check shortcuts before starting the call.");
  const plan = planHotkeys(settings.hotkeys);
  const probe = createSessionHotkeys(() => undefined);
  try {
    const errors = [...plan.conflicts, ...probe.register(plan.bindings)];
    return {
      microphone: systemPreferences.getMediaAccessStatus("microphone"),
      screen:
        process.platform === "darwin"
          ? systemPreferences.getMediaAccessStatus("screen")
          : "not required",
      shortcuts: errors.map(
        (item) => item.accelerator + " (" + item.reason.replace("_", " ") + ")",
      ),
    };
  } finally {
    probe.release();
  }
}
