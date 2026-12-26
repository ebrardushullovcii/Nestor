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

/**
 * Catches every key before any app gets it, apart from modifiers and the
 * Alt+Shift shortcuts, until the returned stop runs. The helper ends with
 * Nestor too.
 */
export function catchKeys(binary: string, on: KeyCatch) {
  const child = spawn(
    binary,
    process.platform === "win32" ? [String(process.pid)] : [],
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
