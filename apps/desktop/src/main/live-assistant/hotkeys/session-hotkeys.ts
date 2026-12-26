import type { LiveHotkeyAction } from "@nestor/contracts";
import type { HotkeyBinding } from "@nestor/live-assistant";
import { helperKey } from "@nestor/os-integration";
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
  /** The call's key helper, which also catches typed keys. */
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

/** One press can arrive from Windows and from the key helper: it counts once. */
function onePress(to: (action: LiveHotkeyAction) => void) {
  let last = { action: "", from: "", at: 0 };
  return (action: LiveHotkeyAction, from: string) => {
    const at = Date.now();
    if (last.action === action && last.from !== from && at - last.at < TWICE_MS)
      return;
    last = { action, from, at };
    to(action);
  };
}

export function createSessionHotkeys(
  run: (action: LiveHotkeyAction) => void,
  tell: (message: string) => void,
): SessionHotkeys {
  let registered: HotkeyBinding[] = [];
  // All of the call's shortcuts, also those another app took: the helper catches them first.
  let wanted: readonly HotkeyBinding[] = [];
  let inCall = false;
  let heard: ((action: LiveHotkeyAction | null) => void) | undefined;
  const pressed = onePress((action) => (heard ? heard(action) : run(action)));
  // The call's key helper takes a shortcut's press and release, and says which.
  const named = (id: string) =>
    wanted.find(({ accelerator }) => helperKey(accelerator) === id);
  const keys = createCallKeys((id) => {
    const binding = named(id);
    if (binding) pressed(binding.action, "helper");
  }, tell);
  const accelerators = () => registered.map((one) => one.accelerator);
  const clear = () => {
    for (const { accelerator } of registered)
      globalShortcut.unregister(accelerator);
    registered = [];
    wanted = [];
  };
  // The helper is only stopped when none of the shortcuts are wanted any more.
  const done = () => {
    clear();
    keys.end();
  };
  function bind(bindings: readonly HotkeyBinding[]) {
    clear();
    wanted = bindings;
    for (const binding of bindings)
      if (take(binding.accelerator, () => pressed(binding.action, "system")))
        registered.push(binding);
    keys.hold(
      bindings.map((one) => one.accelerator),
      bindings.find((one) => one.action === "toggle_typing")?.accelerator,
    );
  }
  function release() {
    inCall = false;
    heard?.(null);
    done();
  }
  return {
    register(bindings) {
      inCall = true;
      bind(bindings);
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
        if (!inCall) done();
      }
      return action;
    },
  };
}
