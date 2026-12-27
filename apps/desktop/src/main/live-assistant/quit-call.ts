import type { LiveQuitAsked } from "@nestor/contracts";
import { setTimeout as sleep } from "node:timers/promises";
import { stayOutOfDock } from "../setup/dock-presence";
import type { HostParts } from "./follow-core";

/** How long the first press waits for the second. */
const AGAIN_MS = 5_000;

/** Quitting takes two presses, of the shortcut or a button in the popup. */
export interface QuitPresses {
  readonly press: () => void;
  readonly asked: () => LiveQuitAsked | null;
}

/**
 * The first press only says in the popup that a second one quits. No dialog:
 * that would come up over the meeting and take its keyboard.
 */
export function createQuitPresses(
  { core, popup, broadcast }: Pick<HostParts, "core" | "popup" | "broadcast">,
  nestor: () => { unsaved: () => boolean; quit: () => void } | undefined,
): QuitPresses {
  let asked: LiveQuitAsked | null = null;
  let timer: NodeJS.Timeout | undefined;
  let leaving = false;
  function say(next: LiveQuitAsked | null) {
    clearTimeout(timer);
    if (asked === next) return;
    asked = next;
    broadcast.send({ type: "quit-asked", asked });
    if (next) timer = setTimeout(() => say(null), AGAIN_MS);
  }
  // With the call, what was asked in it is over too.
  core.subscribe((event) => {
    if (event.type !== "session" || event.session) return;
    leaving = false;
    say(null);
  });
  return {
    asked: () => asked,
    press() {
      const app = nestor();
      if (leaving || !app) return;
      if (asked) {
        leaving = true;
        say(null);
        return app.quit();
      }
      say({ unsaved: app.unsaved() });
      // In stealth nothing comes into view by itself.
      if (!popup.stealth() && !popup.visible()) popup.show();
    },
  };
}

/** Ending gives up on the last words after a minute. This is for when it hangs. */
const HANGS_MS = 65_000;

/** Ends the call as End does, so its last words are saved. Nothing comes into view for it. */
export async function endCallToQuit({
  core,
  broadcast,
  endSession,
}: Pick<HostParts, "core" | "broadcast"> & {
  endSession: (sessionId: string, closePins: boolean) => Promise<void>;
}) {
  const { session } = core.getState();
  if (!session) return;
  stayOutOfDock();
  broadcast.leave();
  await Promise.race([
    endSession(session.id, true),
    sleep(HANGS_MS, undefined, { ref: false }),
  ]);
}
