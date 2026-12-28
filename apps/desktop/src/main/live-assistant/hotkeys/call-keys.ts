import {
  catchKeys,
  helperKey,
  type KeyCatch,
  type KeyHelper,
} from "@nestor/os-integration";
import { systemPreferences } from "electron";
import { keyCatcher } from "../native-helpers";

/** Where typed keys go while typing to Nestor. */
export type TypingListener = Pick<
  KeyCatch,
  "text" | "key" | "edit" | "typing" | "lost" | "ended" | "left"
>;

export interface CallKeys {
  /** Nestor's shortcuts for this call, and the one that types; the same set keeps the helper running. */
  readonly hold: (accelerators: readonly string[], toggle?: string) => void;
  readonly end: () => void;
  /** Hands every key to `listener`, or none with undefined. False: no helper can run. */
  readonly type: (listener: TypingListener | undefined) => boolean;
  /** In stealth the page doesn't see the shortcuts' Alt and Shift either. */
  readonly hide: (on: boolean) => void;
}

interface Wanted {
  readonly accelerators: readonly string[];
  readonly toggle?: string | undefined;
}

/** A Mac helper can catch keys without asking. */
const ready = () =>
  process.platform === "darwin" &&
  systemPreferences.isTrustedAccessibilityClient(false);

/**
 * The helper runs all call, not only while typing, and catches Nestor's
 * shortcuts before other apps: on Windows always, on a Mac once Accessibility
 * is allowed.
 */
export const guarding = () => process.platform === "win32" || ready();

const named = (one: Wanted) => [...one.accelerators, one.toggle].join(",");

/** Electron may have bindings the Mac helper can't catch (e.g. F24). */
function nativeBindings(accelerators: readonly string[]) {
  return process.platform === "darwin"
    ? accelerators.filter((key) => helperKey(key) !== null)
    : accelerators;
}

/** A helper that stops by itself is started again this many times in a call. */
const RESTARTS = 3;

/** Where shortcuts are guarded all call (Windows, a Mac with Accessibility), another helper takes over. */
function restarter(start: () => void, tell: (message: string) => void) {
  let count = 0;
  return {
    reset: () => (count = 0),
    after() {
      if (!guarding()) return;
      if (count >= RESTARTS)
        return tell(
          "Nestor's keyboard helper keeps stopping, so the page may see its shortcuts' letters.",
        );
      count += 1;
      setTimeout(start, 500 * count);
    },
  };
}

/**
 * One helper while there are shortcuts to guard. It catches their press and
 * release, before any other app with the same shortcut, so no app sees their
 * letter and the system never thinks it is still down. On Windows it runs from
 * the call's start; on a Mac from its start once Accessibility is allowed,
 * else from the first typing, which asks for it.
 * Typing switches in the running helper, so it starts at once. A Mac without
 * shortcuts only needs a helper for the duration of explicit typing.
 */
export function createCallKeys(
  shortcut: (id: string) => void,
  tell: (message: string) => void,
): CallKeys {
  let helper: (KeyHelper & { readonly keys: string }) | undefined;
  let wanted: Wanted | undefined;
  let typist: TypingListener | undefined;
  let hiding = false;
  const drop = () => {
    const was = typist;
    typist = undefined;
    return was;
  };
  function stop() {
    helper?.stop();
    helper = undefined;
    drop()?.typing(false);
  }
  function start(typing: boolean) {
    if (!wanted) return;
    const { accelerators, toggle } = wanted;
    const options = { shortcuts: accelerators, toggle, typing };
    helper = {
      ...catchKeys(keyCatcher(), on, options),
      keys: named(wanted),
    };
    if (hiding) helper.hide(true);
  }
  const again = restarter(() => {
    if (wanted?.accelerators.length && !helper && guarding()) start(false);
  }, tell);
  const on: KeyCatch = {
    text: (text) => typist?.text(text),
    key: (key) => typist?.key(key),
    edit: (key) => typist?.edit(key),
    // The helper switches by itself on the typing shortcut, Escape, a click or
    // another app in front, before Nestor hears of it, and follows Nestor
    // after: typing shows once it has switched.
    typing: (typing) => {
      if (typing && typist) typist.typing(true);
      else if (typing !== !!typist) helper?.type(!!typist);
    },
    shortcut,
    lost: () => typist?.lost(),
    left: () => drop()?.left?.(),
    ended: (message, denied) => {
      helper = undefined;
      console.error("[Hotkeys] The keyboard helper stopped.", message);
      drop()?.ended(message, denied);
      if (wanted?.accelerators.length && !denied) again.after();
    },
  };
  return {
    hold(accelerators, toggle) {
      const next = { accelerators: nativeBindings(accelerators), toggle };
      wanted = next;
      if (helper?.keys === named(next)) return;
      stop();
      again.reset();
      if (next.accelerators.length && guarding()) start(false);
    },
    end() {
      wanted = undefined;
      stop();
    },
    type(listener) {
      if (!helper && listener && wanted && process.platform === "darwin") {
        typist = listener;
        start(true);
        return true;
      }
      if (!helper) return !listener;
      typist = listener;
      if (!listener && !wanted?.accelerators.length) stop();
      else helper.type(!!listener);
      return true;
    },
    hide(on) {
      hiding = on;
      helper?.hide(on);
    },
  };
}
