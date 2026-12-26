import {
  catchKeys,
  windowsKey,
  type KeyCatch,
  type KeyHelper,
} from "@nestor/os-integration";
import { app } from "electron";
import path from "node:path";

export function keyCatcher() {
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
  /** Hands every key to `listener`, or none with undefined. False: no helper runs. */
  readonly type: (listener: TypingListener | undefined) => boolean;
}

/**
 * Windows, for a whole call: one helper catches Nestor's shortcuts, press and
 * release, so no app sees their letter and Windows never thinks it is still
 * down, and while typing catches every key. Typing switches in the running
 * helper, so it starts at once. Elsewhere it does nothing.
 */
export function createCallKeys(shortcut: (id: string) => void): CallKeys {
  let helper: KeyHelper | undefined;
  let held = "";
  let typist: TypingListener | undefined;
  const drop = () => {
    const was = typist;
    typist = undefined;
    return was;
  };
  function end() {
    helper?.stop();
    helper = undefined;
    held = "";
    drop()?.typing(false);
  }
  const on: KeyCatch = {
    text: (text) => typist?.text(text),
    key: (key) => typist?.key(key),
    // The helper switches by itself on the typing shortcut, before Nestor
    // has run it, and follows Nestor after: typing shows once it has switched.
    typing: (typing) => {
      if (typing && typist) typist.typing(true);
      else if (typing !== !!typist) helper?.type(!!typist);
    },
    shortcut,
    lost: () => typist?.lost(),
    // The helper has stopped typing itself.
    left: () => drop()?.left?.(),
    ended: (message) => {
      helper = undefined;
      held = "";
      console.error("[Hotkeys] The keyboard helper stopped.", message);
      drop()?.ended(message, false);
    },
  };
  return {
    hold(accelerators, toggle) {
      if (process.platform !== "win32") return;
      const ids = accelerators.flatMap((one) => windowsKey(one) ?? []);
      const set = [...ids, toggle ?? ""].join(",");
      if (helper && set === held) return;
      end();
      if (!ids.length) return;
      held = set;
      helper = catchKeys(keyCatcher(), on, { shortcuts: accelerators, toggle });
    },
    end,
    type(listener) {
      if (!helper) return false;
      typist = listener;
      helper.type(!!listener);
      return true;
    },
  };
}
