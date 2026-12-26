import { spawn } from "node:child_process";

export type CaughtKey = "backspace" | "delete" | "enter" | "escape";

export interface KeyCatch {
  /** Letters as the keyboard's layout makes them. */
  readonly text: (text: string) => void;
  readonly key: (key: CaughtKey) => void;
  /** The system took the keyboard back for a moment; keys may have reached an app. */
  readonly lost: () => void;
  /** It stopped without being asked. `denied`: a Mac has not allowed it. */
  readonly ended: (message: string, denied: boolean) => void;
}

export interface KeyCatchOptions {
  /** Electron accelerators of Nestor's shortcuts: on Windows their release never reaches an app. */
  readonly shortcuts?: readonly string[];
  /** Windows only: catches nothing but those releases, for a whole call. */
  readonly guard?: boolean;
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
 * Catches every key before any app gets it, apart from modifiers and the
 * Alt+Shift shortcuts, until the returned stop runs. The helper ends with
 * Nestor too.
 */
export function catchKeys(
  binary: string,
  on: KeyCatch,
  { shortcuts = [], guard = false }: KeyCatchOptions = {},
) {
  const child = spawn(
    binary,
    process.platform === "win32"
      ? [
          String(process.pid),
          guard ? "guard" : "type",
          shortcuts.flatMap((one) => windowsKey(one) ?? []).join(","),
        ]
      : [],
    { stdio: "pipe", windowsHide: true },
  );
  let stopped = false;
  let rest = "";
  let reason = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (stopped || !line.trim()) continue;
      const event = JSON.parse(line) as {
        text?: string;
        key?: CaughtKey;
        lost?: boolean;
      };
      if (event.text) on.text(event.text);
      else if (event.key) on.key(event.key);
      else if (event.lost) on.lost();
    }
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
    end(reason.trim() || "Typing to Nestor stopped.", code === 77),
  );
  return () => {
    stopped = true;
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  };
}
