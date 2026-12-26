import {
  catchKeys,
  type KeyCatch,
  type KeyHelper,
} from "@nestor/os-integration";
import { app, systemPreferences } from "electron";
import path from "node:path";

function keyCatcher() {
  return path.join(
    app.isPackaged
      ? process.resourcesPath
      : path.join(app.getAppPath(), "dist"),
    process.platform === "win32" ? "key-catcher.exe" : "key-catcher",
  );
}

/** Where typed keys go while typing to Nestor. */
export type TypingListener = Pick<
  KeyCatch,
  "text" | "key" | "typing" | "lost" | "ended" | "left"
>;

export interface CallKeys {
  /** Nestor's shortcuts for this call, and the one that types; the same set keeps the helper running. */
  readonly hold: (accelerators: readonly string[], toggle?: string) => void;
  readonly end: () => void;
  /** Hands every key to `listener`, or none with undefined. False: no helper can run. */
  readonly type: (listener: TypingListener | undefined) => boolean;
}

interface Wanted {
  readonly accelerators: readonly string[];
  readonly toggle?: string | undefined;
}

/** A Mac helper can catch keys without asking. */
const ready = () =>
  process.platform === "darwin" &&
  systemPreferences.isTrustedAccessibilityClient(false);

/** The helper runs all call, guarding Nestor's shortcuts, not only while typing. */
const guarding = () => process.platform === "win32" || ready();

/** A helper that stops by itself is started again this many times in a call. */
const RESTARTS = 3;

/** Where shortcuts are guarded all call (Windows, a Mac with Accessibility), another helper takes over. */
function restarter(start: () => void, tell: (message: string) => void) {
  let count = 0;
  return {
    reset: () => (count = 0),
    after(message: string) {
      if (!guarding()) return;
      if (count >= RESTARTS)
        return tell(
          `Nestor's keyboard helper keeps stopping, so the page may see its shortcuts' letters. ${message}`,
        );
      count += 1;
      setTimeout(start, 500 * count);
    },
  };
}

/**
 * One helper for the rest of a call. It catches Nestor's shortcuts, press and
 * release, before any other app with the same shortcut, so no app sees their
 * letter and the system never thinks it is still down. On Windows it runs from
 * the call's start; on a Mac from its start once Accessibility is allowed,
 * else from the first typing, which asks for it.
 * Typing switches in the running helper, so it starts at once.
 */
export function createCallKeys(
  shortcut: (id: string) => void,
  tell: (message: string) => void,
): CallKeys {
  let helper: KeyHelper | undefined;
  let running = "";
  let wanted: Wanted | undefined;
  let typist: TypingListener | undefined;
  const drop = () => {
    const was = typist;
    typist = undefined;
    return was;
  };
  const named = (one: Wanted) => [...one.accelerators, one.toggle].join(",");
  function stop() {
    helper?.stop();
    helper = undefined;
    running = "";
    drop()?.typing(false);
  }
  function start(typing: boolean) {
    if (!wanted) return;
    running = named(wanted);
    helper = catchKeys(keyCatcher(), on, {
      shortcuts: wanted.accelerators,
      toggle: wanted.toggle,
      typing,
    });
  }
  const again = restarter(() => {
    if (wanted && !helper && guarding()) start(false);
  }, tell);
  const on: KeyCatch = {
    text: (text) => typist?.text(text),
    key: (key) => typist?.key(key),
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
      running = "";
      console.error("[Hotkeys] The keyboard helper stopped.", message);
      drop()?.ended(message, denied);
      if (wanted && !denied) again.after(message);
    },
  };
  return {
    hold(accelerators, toggle) {
      const next = { accelerators, toggle };
      wanted = next;
      if (helper && named(next) === running) return;
      stop();
      again.reset();
      if (process.platform === "win32" ? accelerators.length > 0 : ready())
        start(false);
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
      helper.type(!!listener);
      return true;
    },
  };
}
