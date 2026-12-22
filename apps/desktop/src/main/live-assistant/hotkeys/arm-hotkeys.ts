import { planHotkeys, type LiveAssistant } from "@nestor/live-assistant";
import { findConflicts } from "./find-conflicts";
import type { SessionHotkeys } from "./session-hotkeys";

/** Holds the shortcuts during a call, and reports the ones that clash at any time. */
export function hotkeyArming(core: LiveAssistant, hotkeys: SessionHotkeys) {
  let round = 0;
  return () => {
    const { settings, session } = core.getState();
    if (session) hotkeys.register(planHotkeys(settings.hotkeys).bindings);
    else hotkeys.release();
    const mine = ++round;
    void findConflicts(core, hotkeys).then((conflicts) => {
      if (mine === round) core.reportHotkeyConflicts(conflicts);
    });
  };
}
