import {
  catchKeys,
  type CaughtKey,
  type KeyHelper,
} from "@nestor/os-integration";
import { clipboard, systemPreferences } from "electron";
import type { PopupWindow } from "../popup/popup-window";
import { keyCatcher, type CallKeys, type TypingListener } from "./call-keys";

const ALLOW =
  "Allow Nestor under System Settings → Privacy & Security → Accessibility, then press the shortcut again.";
const LOST =
  "Typing to Nestor stopped: your computer took the keyboard back for a moment. Press the shortcut to go on.";

function canType() {
  if (process.platform !== "darwin" && process.platform !== "win32")
    throw new Error("Typing from the meeting needs macOS or Windows.");
  if (
    process.platform === "darwin" &&
    !systemPreferences.isTrustedAccessibilityClient(false)
  ) {
    systemPreferences.isTrustedAccessibilityClient(true);
    throw new Error(ALLOW);
  }
}

/**
 * Typing to Nestor while the meeting keeps the keyboard: keys are caught
 * before any app gets them and their letters go to the popup's chat box.
 * The popup says so only once keys are caught. Enter sends and typing goes
 * on; Escape, the shortcut again, a click, another app in front, 10 seconds
 * without a key or the call's end stops it. What was typed and not sent
 * stays in the chat box.
 */
const IDLE_MS = 10_000;

/** `done` after a quiet while; each `awake` starts the wait again. */
function quiet(done: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    awake: () => {
      clearTimeout(timer);
      timer = setTimeout(done, IDLE_MS);
    },
    stop: () => clearTimeout(timer),
  };
}

export function createTypingMode(
  popup: PopupWindow,
  tell: (message: string) => void,
  keys: CallKeys,
) {
  let on = false;
  let mac: KeyHelper | undefined;
  let text = "";
  // Typing goes on while keys come; after a quiet while it stops by itself.
  const idle = quiet(() => end());
  const awake = idle.awake;
  const show = (shown: boolean) =>
    popup.tellChat({ type: "typing", on: shown, text });
  function end(why?: string) {
    if (!on) return;
    on = false;
    idle.stop();
    mac?.stop();
    mac = undefined;
    keys.type(undefined);
    show(false);
    text = "";
    if (why) tell(why);
  }
  async function paste() {
    const pasted = await clipboard.readText().catch(() => "");
    if (!on || !pasted) return;
    text += pasted;
    show(true);
  }
  function key(name: CaughtKey) {
    if (name === "escape") return end();
    awake();
    if (name === "enter") {
      popup.tellChat({ type: "chat-key", key: "send", text });
      text = "";
    } else if (name === "word") text = text.replace(/\S*\s*$/u, "");
    else if (name === "paste") return void paste();
    else text = [...text].slice(0, -1).join("");
    show(true);
  }
  const listener: TypingListener = {
    text: (typed) => {
      awake();
      text += typed;
      show(true);
    },
    key,
    typing: (caught) => (caught ? show(true) : end()),
    // Some keys may have reached the meeting: better to stop than type on.
    lost: () => end(LOST),
    // A click or another app in front: the person is working elsewhere.
    left: () => end(),
    ended: (message, denied) => {
      mac = undefined;
      end(denied ? ALLOW : message);
    },
  };
  function start() {
    canType();
    text = "";
    on = true;
    awake();
    if (process.platform === "darwin") mac = catchKeys(keyCatcher(), listener);
    else if (!keys.type(listener)) {
      on = false;
      throw new Error(
        "Typing to Nestor needs its keyboard helper, which isn't running. End the call and start it again.",
      );
    }
  }
  return {
    toggle: () => (on ? end() : start()),
    end: () => end(),
    /** Hands the words typed and not sent yet to a send or request, which takes them along. */
    take(send: (typed: string) => void) {
      const typed = text;
      text = "";
      send(typed);
      if (on) show(true);
    },
  };
}
