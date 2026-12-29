import type {
  LiveHotkeyAction,
  LiveHotkeyConflict,
  LiveMacIcons,
} from "@nestor/contracts";
import {
  type HotkeyBinding,
  otherShortcuts,
  planHotkeys,
  type LiveAssistant,
} from "@nestor/live-assistant";
import { helperKey } from "@nestor/os-integration";
import { globalShortcut } from "electron";
import { REOPEN, reserveReopenForCall } from "../../setup/mac-icons";
import { createCallKeys, guarding, type CallKeys } from "./call-keys";
import { takenOnMac, keyboardWatchers } from "./system-shortcuts";

const TEST_MS = 10_000;

/** Global hotkeys that exist only while a call runs; released one by one, never all. */
export interface SessionHotkeys {
  /** Replaces the registered set. */
  readonly register: (bindings: readonly HotkeyBinding[]) => void;
  /** The ones this computer won't give us, asked by taking each for an instant. */
  readonly refused: (accelerators: readonly string[]) => Set<string>;
  readonly release: () => void;
  readonly cancelTest: () => void;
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

const TWICE_MS = 300;
/** Windows waits up to a second before it repeats a held key. */
const HELD_MS = 1_100;

/**
 * Held, a shortcut comes once from the key helper and on a Mac. Windows repeats
 * it when it comes from there, which must not confirm quitting.
 */
const repeats = (action: LiveHotkeyAction, from: string) =>
  action === "quit_app" && from === "system" && process.platform === "win32";

/** One press can arrive from Windows and from the key helper: it counts once. */
function onePress(to: (action: LiveHotkeyAction) => void) {
  let last = { action: "", from: "", at: 0 };
  return (action: LiveHotkeyAction, from: string) => {
    const at = Date.now();
    if (last.action === action && last.from !== from && at - last.at < TWICE_MS)
      return;
    const held =
      repeats(action, from) && last.action === action && at - last.at < HELD_MS;
    last = { action, from, at };
    if (held) return;
    to(action);
  };
}

function followReopen(
  bindings: readonly HotkeyBinding[],
  changed: (icons: LiveMacIcons) => void,
) {
  if (process.platform !== "darwin") return;
  const key = helperKey(REOPEN);
  const reserved = bindings.some(
    ({ accelerator }) => helperKey(accelerator) === key,
  );
  const icons = reserveReopenForCall(reserved);
  if (icons) changed(icons);
}

export function createSessionHotkeys(
  run: (action: LiveHotkeyAction) => void,
  tell: (message: string) => void,
  iconsChanged: (icons: LiveMacIcons) => void,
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
    followReopen(wanted, iconsChanged);
  };
  function bind(bindings: readonly HotkeyBinding[]) {
    clear();
    wanted = bindings;
    followReopen(wanted, iconsChanged);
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
      // A pre-call test must never consume the first real shortcut.
      if (!inCall) heard?.(null);
      inCall = true;
      bind(bindings);
    },
    accelerators,
    keys,
    refused: (asked) => unavailable(asked, accelerators()),
    release,
    cancelTest: () => heard?.(null),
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

/** The shortcuts that won't work on this computer, each with a free one to use instead, and the ones another app shares. */
async function findConflicts(
  core: LiveAssistant,
  hotkeys: Pick<SessionHotkeys, "refused">,
): Promise<LiveHotkeyConflict[]> {
  const { bindings, conflicts } = planHotkeys(core.getState().settings.hotkeys);
  const refused = hotkeys.refused(bindings.map((item) => item.accelerator));
  const taken = await takenOnMac(bindings.map((item) => item.accelerator));
  // Where the helper catches them first, another app only shares one.
  const other = guarding() ? "shared" : "in_use";
  const all: LiveHotkeyConflict[] = [...conflicts];
  for (const { action, accelerator } of bindings) {
    const found = taken.get(accelerator);
    const reason =
      found === "system"
        ? found
        : found || refused.has(accelerator)
          ? other
          : undefined;
    if (reason) all.push({ action, accelerator, reason });
  }
  if (!all.some((item) => item.reason !== "shared")) return all;
  const used = new Set(bindings.map((item) => item.accelerator));
  const spare = otherShortcuts().filter((name) => !used.has(name));
  const busy = [hotkeys.refused(spare), await takenOnMac(spare)];
  const free = spare.filter((name) => !busy.some((names) => names.has(name)));
  return all.map((conflict) => {
    if (conflict.reason === "shared") return conflict;
    const alternative = free.shift();
    return alternative ? { ...conflict, alternative } : conflict;
  });
}

/** Holds the shortcuts during a call, and reports the ones that clash at any time. */
export function hotkeyArming(core: LiveAssistant, hotkeys: SessionHotkeys) {
  let round = 0;
  return () => {
    const { settings, session } = core.getState();
    if (session) hotkeys.register(planHotkeys(settings.hotkeys).bindings);
    else hotkeys.release();
    const mine = ++round;
    void Promise.all([findConflicts(core, hotkeys), keyboardWatchers()]).then(
      ([conflicts, names]) => {
        if (mine !== round) return;
        core.reportHotkeyConflicts({
          hotkeyConflicts: conflicts,
          ...(names.length && {
            keyboardApps: { names, nestorFirst: guarding() },
          }),
        });
      },
    );
  };
}

function unavailable(asked: readonly string[], ours: readonly string[]) {
  return new Set(
    asked.filter((accelerator) => {
      if (ours.includes(accelerator)) return false;
      const free = take(accelerator, () => undefined);
      if (free) globalShortcut.unregister(accelerator);
      return !free;
    }),
  );
}
