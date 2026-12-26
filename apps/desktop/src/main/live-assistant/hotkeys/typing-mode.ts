import { catchKeys, type CaughtKey } from "@nestor/os-integration";
import { app, systemPreferences } from "electron";
import path from "node:path";
import type { PopupWindow } from "../popup/popup-window";

export function keyCatcher() {
  return path.join(
    app.isPackaged
      ? process.resourcesPath
      : path.join(app.getAppPath(), "dist"),
    process.platform === "win32" ? "key-catcher.exe" : "key-catcher",
  );
}

const ALLOW =
  "Allow Nestor under System Settings → Privacy & Security → Accessibility, then press the shortcut again.";

/**
 * Typing to Nestor while the meeting keeps the keyboard: keys are caught
 * before any app gets them and their letters go to the popup's chat box.
 * Enter sends and typing goes on; Escape, the shortcut again or the call's
 * end stops it. What was typed and not sent stays in the chat box.
 */
export function createTypingMode(
  popup: PopupWindow,
  tell: (message: string) => void,
  shortcuts: () => readonly string[],
) {
  let stop: (() => void) | undefined;
  let text = "";
  const show = (on: boolean) => popup.tellChat({ type: "typing", on, text });
  function end(why?: string) {
    if (!stop) return;
    stop();
    stop = undefined;
    show(false);
    text = "";
    if (why) tell(why);
  }
  function key(name: CaughtKey) {
    if (name === "escape") return end();
    if (name === "enter") {
      popup.tellChat({ type: "chat-key", key: "send", text });
      text = "";
    } else text = [...text].slice(0, -1).join("");
    show(true);
  }
  function start() {
    if (process.platform !== "darwin" && process.platform !== "win32")
      throw new Error("Typing from the meeting needs macOS or Windows.");
    if (
      process.platform === "darwin" &&
      !systemPreferences.isTrustedAccessibilityClient(false)
    ) {
      systemPreferences.isTrustedAccessibilityClient(true);
      throw new Error(ALLOW);
    }
    text = "";
    stop = catchKeys(
      keyCatcher(),
      {
        text: (typed) => {
          text += typed;
          show(true);
        },
        key,
        // Some keys may have reached the meeting: better to stop than type on.
        lost: () =>
          end(
            "Typing to Nestor stopped: your computer took the keyboard back for a moment. Press the shortcut to go on.",
          ),
        ended: (message, denied) => {
          stop = undefined;
          show(false);
          text = "";
          tell(denied ? ALLOW : message);
        },
      },
      { shortcuts: shortcuts() },
    );
    show(true);
  }
  return {
    toggle: () => (stop ? end() : start()),
    end: () => end(),
  };
}
