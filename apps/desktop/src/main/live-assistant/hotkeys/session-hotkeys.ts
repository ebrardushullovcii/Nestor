import type { LiveHotkeyAction } from "@nestor/contracts";
import type { HotkeyBinding } from "@nestor/live-assistant";
import { catchKeys } from "@nestor/os-integration";
import { globalShortcut } from "electron";
import { keyCatcher } from "./typing-mode";

const TEST_MS = 10_000;

/** Global hotkeys that exist only while a call runs; released one by one, never all. */
export interface SessionHotkeys {
  /** Replaces the registered set. */
  readonly register: (bindings: readonly HotkeyBinding[]) => void;
  /** The ones this computer won't give us, asked by taking each for an instant. */
  readonly refused: (accelerators: readonly string[]) => Set<string>;
  readonly release: () => void;
  /** The accelerators held now. */
  readonly accelerators: () => readonly string[];
  /** Waits for one press without running it: the action that arrived, or null. */
  readonly test: (
    bindings: readonly HotkeyBinding[],
  ) => Promise<LiveHotkeyAction | null>;
}

function take(accelerator: string, pressed: () => void) {
  try {
    return (
      !globalShortcut.isRegistered(accelerator) &&
      globalShortcut.register(accelerator, pressed)
    );
  } catch {
    return false;
  }
}

/**
 * Windows gives a shortcut's press to Nestor but its release to the app in
 * front, so a page would see the letter go up. A helper keeps those releases.
 */
function releaseGuard() {
  let stop: (() => void) | undefined;
  const end = () => {
    stop?.();
    stop = undefined;
  };
  return {
    hold(accelerators: readonly string[]) {
      end();
      if (process.platform !== "win32" || !accelerators.length) return;
      stop = catchKeys(
        keyCatcher(),
        {
          text: () => undefined,
          key: () => undefined,
          lost: () => undefined,
          ended: (message) => {
            stop = undefined;
            console.error("[Hotkeys] The release guard stopped.", message);
          },
        },
        { shortcuts: accelerators, guard: true },
      );
    },
    end,
  };
}

export function createSessionHotkeys(
  run: (action: LiveHotkeyAction) => void,
): SessionHotkeys {
  let registered: string[] = [];
  let inCall = false;
  const guard = releaseGuard();
  let heard: ((action: LiveHotkeyAction | null) => void) | undefined;
  const clear = () => {
    for (const accelerator of registered)
      globalShortcut.unregister(accelerator);
    registered = [];
  };
  function bind(bindings: readonly HotkeyBinding[]) {
    clear();
    for (const { action, accelerator } of bindings)
      if (take(accelerator, () => (heard ? heard(action) : run(action))))
        registered.push(accelerator);
  }
  function release() {
    inCall = false;
    heard?.(null);
    clear();
    guard.end();
  }
  return {
    register(bindings) {
      inCall = true;
      bind(bindings);
      guard.hold(registered);
    },
    accelerators: () => registered,
    refused: (accelerators) =>
      new Set(
        accelerators.filter((accelerator) => {
          if (registered.includes(accelerator)) return false;
          const free = take(accelerator, () => undefined);
          if (free) globalShortcut.unregister(accelerator);
          return !free;
        }),
      ),
    release,
    async test(bindings) {
      heard?.(null);
      if (!inCall) bind(bindings);
      let mine: typeof heard;
      const action = await new Promise<LiveHotkeyAction | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), TEST_MS);
        mine = (pressed) => {
          clearTimeout(timer);
          resolve(pressed);
        };
        heard = mine;
      });
      // A second test took over and still needs the shortcuts.
      if (heard === mine) {
        heard = undefined;
        if (!inCall) clear();
      }
      return action;
    },
  };
}
