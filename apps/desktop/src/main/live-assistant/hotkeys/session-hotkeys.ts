import type { LiveHotkeyAction } from "@nestor/contracts";
import type { HotkeyBinding } from "@nestor/live-assistant";
import { windowsKey } from "@nestor/os-integration";
import { globalShortcut } from "electron";
import { createCallKeys, type CallKeys } from "./call-keys";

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
  /** Windows: the helper that also catches typed keys. */
  readonly keys: CallKeys;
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

/** One press can arrive twice, from Windows and from the key helper. */
const TWICE_MS = 300;

export function createSessionHotkeys(
  run: (action: LiveHotkeyAction) => void,
): SessionHotkeys {
  let registered: HotkeyBinding[] = [];
  let inCall = false;
  let heard: ((action: LiveHotkeyAction | null) => void) | undefined;
  let last = { action: "", from: "", at: 0 };
  const pressed = (action: LiveHotkeyAction, from: string) => {
    const at = Date.now();
    if (last.action === action && last.from !== from && at - last.at < TWICE_MS)
      return;
    last = { action, from, at };
    if (heard) heard(action);
    else run(action);
  };
  // Windows gives a shortcut's press to Nestor but its release to the app in
  // front, so the helper takes both and says which shortcut it was.
  const keys = createCallKeys((id) => {
    const binding = registered.find(
      ({ accelerator }) => windowsKey(accelerator) === id,
    );
    if (binding) pressed(binding.action, "helper");
  });
  const accelerators = () => registered.map((one) => one.accelerator);
  const clear = () => {
    for (const { accelerator } of registered)
      globalShortcut.unregister(accelerator);
    registered = [];
  };
  function bind(bindings: readonly HotkeyBinding[]) {
    clear();
    for (const binding of bindings)
      if (take(binding.accelerator, () => pressed(binding.action, "system")))
        registered.push(binding);
  }
  function release() {
    inCall = false;
    heard?.(null);
    clear();
    keys.end();
  }
  return {
    register(bindings) {
      inCall = true;
      bind(bindings);
      keys.hold(
        accelerators(),
        registered.find((one) => one.action === "toggle_typing")?.accelerator,
      );
    },
    accelerators,
    keys,
    refused: (asked) =>
      new Set(
        asked.filter((accelerator) => {
          if (accelerators().includes(accelerator)) return false;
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
