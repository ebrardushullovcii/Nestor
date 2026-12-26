import { spawn } from "node:child_process";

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
  /** Windows: switches typing on or off in the running helper. */
  readonly type: (on: boolean) => void;
  readonly stop: () => void;
}

export interface KeyCatchOptions {
  /** Electron accelerators of Nestor's shortcuts: on Windows the helper catches them. */
  readonly shortcuts?: readonly string[];
  /** Keys are kept from every app from the start. A Mac helper always does. */
  readonly typing?: boolean;
  /** Windows: the shortcut that switches typing. The helper switches at once and says so. */
  readonly toggle?: string | undefined;
}

const NAMED: Record<string, number> = {
  space: 0x20,
  tab: 0x09,
  enter: 0x0d,
  return: 0x0d,
  escape: 0x1b,
  esc: 0x1b,
  backspace: 0x08,
  delete: 0x2e,
  up: 0x26,
  down: 0x28,
  left: 0x25,
  right: 0x27,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  plus: 0xbb,
  "`": 0xc0,
  "-": 0xbd,
  "=": 0xbb,
  "[": 0xdb,
  "]": 0xdd,
  "\\": 0xdc,
  ";": 0xba,
  "'": 0xde,
  ",": 0xbc,
  ".": 0xbe,
  "/": 0xbf,
};
const MODIFIER: Record<string, number> = {
  alt: 1,
  option: 1,
  shift: 2,
  control: 4,
  ctrl: 4,
  command: 4,
  cmd: 4,
  commandorcontrol: 4,
  cmdorctrl: 4,
  super: 8,
  meta: 8,
};

/** "vk:modifiers" for the helper: Alt 1, Shift 2, Control 4, Windows 8. */
export function windowsKey(accelerator: string) {
  const parts = accelerator.toLowerCase().split("+");
  const key = parts.pop() ?? "";
  let mods = 0;
  for (const part of parts) mods |= MODIFIER[part] ?? 0;
  const function_ = /^f([1-9]|1[0-9]|2[0-4])$/u.exec(key);
  const vk = /^[a-z0-9]$/u.test(key)
    ? key.toUpperCase().charCodeAt(0)
    : function_
      ? 0x6f + Number(function_[1])
      : NAMED[key];
  return vk === undefined ? null : vk + ":" + mods;
}

/**
 * On Windows, for a whole call: catches Nestor's shortcuts, and while typing
 * every key, before any app gets them. On a Mac: catches every key, apart
 * from modifiers and Option+Shift shortcuts, for as long as it runs. Either
 * ends with Nestor too.
 */
export function catchKeys(
  binary: string,
  on: KeyCatch,
  { shortcuts = [], typing = false, toggle }: KeyCatchOptions = {},
): KeyHelper {
  const child = spawn(
    binary,
    process.platform === "win32"
      ? [
          String(process.pid),
          typing ? "type" : "guard",
          shortcuts.flatMap((one) => windowsKey(one) ?? []).join(","),
          (toggle && windowsKey(toggle)) || "",
        ]
      : [],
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
    // A Mac helper types from the moment it is ready.
    else if (event.ready && process.platform === "darwin") on.typing(true);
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
      if (!stopped && process.platform === "win32")
        child.stdin.write(next ? "type\n" : "guard\n");
    },
    stop() {
      stopped = true;
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },
  };
}
