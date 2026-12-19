import type { LiveHotkeyAction, LiveHotkeyConflict } from "@nestor/contracts";
import type { HotkeyBinding } from "@nestor/live-assistant";
import { globalShortcut } from "electron";

/** Global hotkeys that exist only while a call runs; released one by one, never all. */
export interface SessionHotkeys {
  /** Replaces the registered set; returns the ones the OS refused. */
  readonly register: (
    bindings: readonly HotkeyBinding[],
  ) => LiveHotkeyConflict[];
  readonly release: () => void;
}

export function createSessionHotkeys(
  run: (action: LiveHotkeyAction) => void,
): SessionHotkeys {
  let registered: string[] = [];
  const release = () => {
    for (const accelerator of registered)
      globalShortcut.unregister(accelerator);
    registered = [];
  };
  return {
    register(bindings) {
      release();
      const refused: LiveHotkeyConflict[] = [];
      for (const { action, accelerator } of bindings) {
        let ok = false;
        try {
          ok =
            !globalShortcut.isRegistered(accelerator) &&
            globalShortcut.register(accelerator, () => run(action));
        } catch {
          ok = false;
        }
        if (ok) registered.push(accelerator);
        else refused.push({ action, accelerator, reason: "in_use" });
      }
      return refused;
    },
    release,
  };
}
