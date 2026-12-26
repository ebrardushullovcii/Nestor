import { spawn } from "node:child_process";
import { helperKey } from "./key-ids";

/** `word`: Control+Backspace (Option+Backspace on a Mac); `paste`: Control+V (Command+V). */
export type CaughtKey =
  | "backspace"
  | "delete"
  | "enter"
  | "escape"
  | "word"
  | "paste";

export interface KeyCatch {
  /** Letters as the keyboard's layout makes them. */
  readonly text: (text: string) => void;
  readonly key: (key: CaughtKey) => void;
  /** Keys are kept from every app now, or not any more. */
  readonly typing: (on: boolean) => void;
  /** Windows: one of Nestor's shortcuts, as "vk:modifiers" (`windowsKey`). */
  readonly shortcut?: (id: string) => void;
  /** A click or another app in front ended typing: keys reach apps again. */
  readonly left?: () => void;
  /** The system took the keyboard back for a moment; keys may have reached an app. */
  readonly lost: () => void;
  /** It stopped without being asked. `denied`: a Mac has not allowed it. */
  readonly ended: (message: string, denied: boolean) => void;
}

export interface KeyHelper {
  /** Switches typing on or off in the running helper. */
  readonly type: (on: boolean) => void;
  readonly stop: () => void;
}

export interface KeyCatchOptions {
  /** Electron accelerators of Nestor's shortcuts: Windows' helper catches them, a Mac's lets them through. */
  readonly shortcuts?: readonly string[];
  /** Keys are kept from every app from the start. */
  readonly typing?: boolean;
  /** The shortcut that switches typing. The helper switches at once and says so. */
  readonly toggle?: string | undefined;
}

/** A helper still owes releases of keys held down; it ends once they're let go, within 30 seconds. */
const STOP_MS = 31_000;

/**
 * For a call: while typing, catches every key before any app gets them,
 * apart from modifiers and the system's. On Windows it also catches Nestor's
 * shortcuts for the whole call. It ends with Nestor too.
 */
export function catchKeys(
  binary: string,
  on: KeyCatch,
  { shortcuts = [], typing = false, toggle }: KeyCatchOptions = {},
): KeyHelper {
  const child = spawn(
    binary,
    [
      String(process.pid),
      typing ? "type" : "guard",
      shortcuts.flatMap((one) => helperKey(one) ?? []).join(","),
      (toggle && helperKey(toggle)) || "",
    ],
    { stdio: "pipe", windowsHide: true },
  );
  let stopped = false;
  let rest = "";
  let reason = "";
  const read = (line: string) => {
    const event = JSON.parse(line) as {
      text?: string;
      key?: CaughtKey;
      shortcut?: string;
      typing?: boolean;
      ready?: boolean;
      lost?: boolean;
      left?: boolean;
    };
    if (event.text) on.text(event.text);
    else if (event.key) on.key(event.key);
    else if (event.shortcut) on.shortcut?.(event.shortcut);
    else if (event.lost) on.lost();
    else if (event.left) on.left?.();
    else if (event.typing !== undefined) on.typing(event.typing);
  };
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) if (!stopped && line.trim()) read(line);
  });
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    reason = (reason + text).slice(-500);
  });
  child.stdin.on("error", () => undefined);
  const end = (message: string, denied = false) => {
    if (stopped) return;
    stopped = true;
    on.ended(message, denied);
  };
  child.on("error", (error) => end(error.message));
  child.on("close", (code) =>
    end(reason.trim() || "Nestor's keyboard helper stopped.", code === 77),
  );
  return {
    type(next) {
      if (!stopped) child.stdin.write(next ? "type\n" : "guard\n");
    },
    // The end of stdin lets it keep the releases it owes; a kill would hand them to the app.
    stop() {
      stopped = true;
      child.stdin.end();
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
      }, STOP_MS).unref();
    },
  };
}
