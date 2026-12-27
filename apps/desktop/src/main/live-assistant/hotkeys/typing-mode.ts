import type { CaughtKey } from "@nestor/os-integration";
import { BrowserWindow, clipboard, systemPreferences } from "electron";
import type { PopupWindow } from "../popup/popup-window";
import type { CallKeys, TypingListener } from "./call-keys";

const ALLOW =
  "Allow Nestor under System Settings › Privacy & Security › Accessibility, then press the shortcut again.";
/** The computer's question would go over the meeting, and take the keyboard from it. */
const ALLOW_FIRST =
  "Typing to Nestor needs Accessibility. Allow Nestor under System Settings › Privacy & Security › Accessibility, or press the shortcut once while you're in Nestor and it asks.";
const LOST =
  "Typing to Nestor stopped: your computer took the keyboard back for a moment. Press the shortcut to go on.";
const HIDDEN = "Show Nestor again first: what you type shows in its popup.";
/** In stealth the popup never comes into view by itself. */
const UNSEEN = "Show the popup first: what you type shows there.";
/** Nothing would show what is typed. */
export class NothingShows extends Error {}
const IDLE_MS = 10_000;

function canType(popup: PopupWindow) {
  if (process.platform !== "darwin" && process.platform !== "win32")
    throw new Error("Typing from the meeting needs macOS or Windows.");
  if (popup.hidden()) throw new NothingShows(HIDDEN);
  if (popup.stealth() && !popup.visible()) throw new NothingShows(UNSEEN);
  if (
    process.platform === "darwin" &&
    !systemPreferences.isTrustedAccessibilityClient(false)
  ) {
    if (!BrowserWindow.getFocusedWindow()) throw new Error(ALLOW_FIRST);
    systemPreferences.isTrustedAccessibilityClient(true);
    throw new Error(ALLOW);
  }
}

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

/** Keys after a paste wait for it, so they land after its words. */
function inOrder() {
  let waiting: (() => void)[] | undefined;
  return {
    run(step: () => void) {
      if (waiting) waiting.push(step);
      else step();
    },
    cancel() {
      const pending = !!waiting;
      waiting = undefined;
      return pending;
    },
    async paste(append: (text: string) => void) {
      const steps: (() => void)[] = [];
      waiting = steps;
      const pasted = await clipboard.readText().catch(() => "");
      // A click can end typing and a new turn can start before the read returns.
      if (waiting !== steps) return;
      waiting = undefined;
      if (pasted) append(pasted);
      for (const step of steps) this.run(step);
    },
  };
}

/**
 * Typing to Nestor while the meeting keeps the keyboard: keys are caught
 * before any app gets them and their letters go to the popup's chat box.
 * The popup says so only once keys are caught. Enter sends and stops it, so
 * the next keys are the meeting's again; Escape, the shortcut again, a click,
 * another app in front, hiding Nestor, the call's end, or 10 seconds without a
 * key while nothing is waiting to be sent stop it too. What was typed and not
 * sent stays in the chat box.
 */
export function createTypingMode(
  popup: PopupWindow,
  tell: (message: string) => void,
  keys: CallKeys,
) {
  let on = false;
  let text = "";
  // Typing goes on while keys come, and while words wait to be sent.
  const idle = quiet(() => (text ? undefined : end()));
  const order = inOrder();
  const show = (shown: boolean) =>
    popup.tellChat({ type: "typing", on: shown, text }, shown);
  function end(why?: string) {
    if (!on) return;
    on = false;
    idle.stop();
    keys.type(undefined);
    show(false);
    text = "";
    const canceled = order.cancel();
    if (why) tell(why);
    else if (canceled)
      tell("Typing stopped before the paste finished. Paste again.");
  }
  function append(typed: string) {
    if (!on) return;
    idle.awake();
    text += typed;
    show(true);
  }
  function key(name: CaughtKey) {
    if (name === "escape") return end();
    idle.awake();
    if (name === "paste") return void order.paste(append);
    if (name === "enter") {
      // The helper stopped typing already. An Enter with nothing typed sends nothing.
      if (text.trim()) popup.tellChat({ type: "chat-key", key: "send", text });
      text = "";
      return end();
    }
    if (name === "word") text = text.replace(/\S*\s*$/u, "");
    else text = [...text].slice(0, -1).join("");
    show(true);
  }
  const listener: TypingListener = {
    // Steps that waited for a paste are dropped if typing ended meanwhile.
    text: (typed) => order.run(() => append(typed)),
    key: (name) => order.run(() => on && key(name)),
    typing: (caught) => (caught ? show(true) : end()),
    // Some keys may have reached the meeting: better to stop than type on.
    lost: () => end(LOST),
    // A click or another app in front: the person is working elsewhere.
    left: () => end(),
    ended: (message, denied) => end(denied ? ALLOW : message),
  };
  function start() {
    canType(popup);
    text = "";
    on = true;
    idle.awake();
    if (!keys.type(listener)) {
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
      order.run(() => {
        const typed = text;
        text = "";
        send(typed);
        if (!on) return;
        idle.awake();
        show(true);
      });
    },
  };
}
