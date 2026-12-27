import { BrowserWindow, systemPreferences } from "electron";
import type { PopupWindow } from "../popup/popup-window";
import type { CallKeys, TypingListener } from "./call-keys";
import { createChatBoxKeys } from "./chat-box-keys";

const ALLOW =
  "Allow Nestor under System Settings › Privacy & Security › Accessibility, then press the shortcut again.";
/** The computer's question would go over the meeting, and take the keyboard from it. */
const ALLOW_FIRST =
  "Typing to Nestor needs Accessibility. Allow Nestor under System Settings › Privacy & Security › Accessibility, or press the shortcut once while you're in Nestor and it asks.";
const LOST =
  "Typing to Nestor stopped: your computer took the keyboard back for a moment. Press the shortcut to go on.";
const GONE =
  "Typing to Nestor stopped: its popup was closed or loaded again. Press the shortcut to go on.";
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
  if (popup.stealth() && !popup.chatVisible()) throw new NothingShows(UNSEEN);
  if (
    process.platform === "darwin" &&
    !systemPreferences.isTrustedAccessibilityClient(false)
  ) {
    if (!BrowserWindow.getFocusedWindow()) throw new Error(ALLOW_FIRST);
    systemPreferences.isTrustedAccessibilityClient(true);
    throw new Error(ALLOW);
  }
}

/** `done` after a quiet while with nothing to wait for; each `awake` starts the wait again. */
function quiet(nothing: () => Promise<boolean>, done: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const over = async () => {
    const mine = timer;
    if ((await nothing()) && timer === mine) done();
  };
  return {
    awake: () => {
      clearTimeout(timer);
      timer = setTimeout(() => void over(), IDLE_MS);
    },
    stop: () => {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

/**
 * Typing to Nestor while the meeting keeps the keyboard: keys are caught
 * before any app gets them and typed in the popup's chat box.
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
  const box = createChatBoxKeys(popup, () => end(GONE));
  // Typing goes on while keys come, and while words wait to be sent.
  const idle = quiet(box.empty, () => end());
  function end(why?: string) {
    if (!on) return;
    on = false;
    idle.stop();
    keys.type(undefined);
    box.close();
    if (why) tell(why);
  }
  const listener: TypingListener = {
    text(typed) {
      idle.awake();
      box.text(typed);
    },
    edit(key) {
      idle.awake();
      box.edit(key);
    },
    key(name) {
      // The helper stopped typing already.
      if (name === "enter") box.enter();
      end();
    },
    typing: (caught) => (caught ? box.open() : end()),
    // Some keys may have reached the meeting: better to stop than type on.
    lost: () => end(LOST),
    // A click or another app in front: the person is working elsewhere.
    left: () => end(),
    ended: (message, denied) => end(denied ? ALLOW : message),
  };
  function start() {
    canType(popup);
    on = true;
    idle.awake();
    if (!keys.type(listener)) {
      on = false;
      idle.stop();
      throw new Error(
        "Typing to Nestor needs its keyboard helper, which isn't running. End the call and start it again.",
      );
    }
  }
  return {
    toggle: () => (on ? end() : start()),
    end: () => end(),
    /** The chat says that its box has the cursor. */
    ready: box.ready,
    /** Runs a send or request once every letter typed before it is in the chat box. */
    after(send: () => unknown) {
      if (on) idle.awake();
      box.after(send);
    },
  };
}
