import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";

export interface MeetingTarget {
  readonly pid: number;
  readonly id: number;
  readonly title: string;
  /** Matches the audio selector, including disambiguated Windows processes. */
  readonly appId?: string;
  readonly appName?: string;
  /** Windows only: stays above other windows, like picture-in-picture. */
  readonly floating?: boolean;
  /** Listed for its title only: it can't be pictured while it is minimized. */
  readonly hidden?: boolean;
}

/** Why the helper can't use the window. The native sides use the same words and exit codes. */
export type MeetingProblem =
  | "access"
  | "hidden"
  /** macOS only: other windows hide all of a browser window, so it stops drawing. */
  | "covered"
  | "changed"
  | "closed"
  | "ambiguous"
  /** macOS Screen Recording is not allowed. */
  | "permission"
  /** The helper hung and was stopped. */
  | "slow"
  | "unavailable";
const exitProblem: Record<number, MeetingProblem> = {
  3: "hidden",
  4: "changed",
  5: "closed",
  6: "permission",
  7: "covered",
};
const problems: readonly string[] = [
  "access",
  "ambiguous",
  ...Object.values(exitProblem),
];
const isProblem = (value: string): value is MeetingProblem =>
  problems.includes(value);

/** A failed window list or capture, with a reason the app can explain. */
export class MeetingUnavailable extends Error {
  constructor(readonly problem: MeetingProblem) {
    super("Meeting window " + problem);
  }
}

/** Milliseconds each command may take. A picture takes 200 to 400. */
const limits = {
  capture: 3000,
  "looked-at": 3000,
  display: 3000,
  list: 8000,
  passive: 8000,
  shortcuts: 8000,
  behind: 3000,
};

function invoke(
  binary: string,
  command: keyof typeof limits,
  { target, args = [] }: { target?: MeetingTarget; args?: string[] } = {},
) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      binary,
      [command, String(process.pid), ...args],
      {
        windowsHide: true,
        timeout: limits[command],
        // One that hangs may not listen to anything milder.
        killSignal: "SIGKILL",
        maxBuffer: 12 * 1024 * 1024,
        encoding: "buffer",
      },
      (error, data) =>
        error
          ? reject(
              new MeetingUnavailable(
                error.killed
                  ? "slow"
                  : (exitProblem[Number(error.code)] ?? "unavailable"),
              ),
            )
          : resolve(data),
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(target ? JSON.stringify(target) + "\n" : "");
  });
}

/** macOS only: Nestor steps back from the front, and its windows stay as they are. */
export const appBehindToFront = async (binary: string) =>
  void (await invoke(binary, "behind"));

function isTarget(value: unknown): value is MeetingTarget {
  return (
    !!value &&
    typeof value === "object" &&
    "id" in value &&
    Number.isSafeInteger(value.id) &&
    "pid" in value &&
    Number.isSafeInteger(value.pid) &&
    value.pid !== process.pid &&
    "title" in value &&
    typeof value.title === "string" &&
    !!value.title.trim()
  );
}

/** Background suggestions must never trigger the screen recording prompt. */
export async function meetingWindows(binary: string, passive = false) {
  const data: unknown = JSON.parse(
    (await invoke(binary, passive ? "passive" : "list")).toString(),
  );
  if (!Array.isArray(data)) throw new Error("Unable to list windows.");
  return data.filter(isTarget).map(
    ({ id, pid, title, appId, appName, floating, hidden }): MeetingTarget => ({
      id,
      pid,
      title,
      ...(typeof appId === "string" &&
      /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,254}$/.test(appId)
        ? { appId }
        : {}),
      ...(typeof appName === "string" && appName.trim() && appName.length <= 255
        ? { appName }
        : {}),
      ...(floating === true ? { floating } : {}),
      ...(hidden === true ? { hidden } : {}),
    }),
  );
}

export async function meetingImage(binary: string, target: MeetingTarget) {
  return jpeg(await invoke(binary, "capture", { target }));
}

/**
 * The front window on a display (`area`: its x, y, width and height as the
 * system counts them), or the focused window without one. Never one of
 * Nestor's own. "hidden" when there is none.
 */
export async function lookedAtImage(binary: string, area?: readonly number[]) {
  const data = await invoke(binary, "looked-at", on(area));
  const end = data.indexOf(10);
  const shown: unknown = JSON.parse(data.subarray(0, end).toString());
  const app =
    shown &&
    typeof shown === "object" &&
    "app" in shown &&
    typeof shown.app === "string"
      ? shown.app
      : null;
  return { app, bytes: jpeg(data.subarray(end + 1)) };
}

/** All of that display, or of the one with the pointer, without Nestor. */
export const displayImage = async (binary: string, area?: readonly number[]) =>
  jpeg(await invoke(binary, "display", on(area)));

const on = (area?: readonly number[]) =>
  area ? { args: [area.map(Math.round).join(",")] } : {};

function jpeg(data: Buffer) {
  if (
    data[0] !== 255 ||
    data[1] !== 216 ||
    data.at(-2) !== 255 ||
    data.at(-1) !== 217
  )
    throw new MeetingUnavailable("unavailable");
  return data.byteLength === data.buffer.byteLength
    ? new Uint8Array(data.buffer)
    : new Uint8Array(data);
}

const keyPairs = (data: unknown) =>
  Array.isArray(data)
    ? data.filter(
        (item): item is [number, number] =>
          Array.isArray(item) &&
          item.length === 2 &&
          item.every((value) => Number.isSafeInteger(value)),
      )
    : [];

/**
 * macOS only, as [key code, Carbon modifiers]: the shortcuts it keeps for
 * itself, and which of the asked "code:modifiers" another app holds alone.
 * `watchers`: apps that read keys before others, which may keep some.
 */
export async function takenShortcuts(binary: string, asked: string[]) {
  const data = JSON.parse(
    (await invoke(binary, "shortcuts", { args: asked })).toString(),
  ) as { system?: unknown; held?: unknown; watchers?: unknown };
  const watchers = Array.isArray(data.watchers)
    ? data.watchers.filter((name): name is string => typeof name === "string")
    : [];
  return { system: keyPairs(data.system), held: keyPairs(data.held), watchers };
}

export interface MeetingLabels {
  labels?: string[];
  error?: MeetingProblem;
  captionName?: string;
  mixed?: boolean;
}

interface SpeakerOptions {
  speakerNames: boolean;
}

function validName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[\p{L}\p{M}][\p{L}\p{M}\p{N} .’'_-]{0,69}$/u.test(value) &&
    !/\b(?:you|me|muted|not|nobody|someone|no one|participants?|unknown|everyone|speaker|unidentified|stop|start)\b/i.test(
      value,
    )
  );
}

/** The native side never serializes caption text. */
function readLabels(
  line: string,
  options: SpeakerOptions,
): MeetingLabels | null {
  const data: unknown = JSON.parse(line);
  if (!data || typeof data !== "object") return null;
  if ("error" in data && typeof data.error === "string")
    return { error: isProblem(data.error) ? data.error : "unavailable" };
  if (
    !("labels" in data) ||
    !Array.isArray(data.labels) ||
    !data.labels.every((value) => typeof value === "string")
  )
    return null;
  const labels: string[] = data.labels;
  if (!options.speakerNames) return { labels };
  if ("mixed" in data && data.mixed === true) return { labels, mixed: true };
  if ("captionName" in data && validName(data.captionName))
    return { labels, captionName: data.captionName };
  return { labels };
}

/**
 * Keeps one helper on the selection. A hidden or renamed window can return, so
 * only a closed one ends the watch. A helper that dies is started again.
 */
export function watchMeeting(
  binary: string,
  target: MeetingTarget,
  receive: (data: MeetingLabels) => void,
  options: SpeakerOptions = { speakerNames: false },
) {
  let stopHelper: () => void = () => undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  const died = () => {
    failures++;
    timer = setTimeout(start, Math.min(30_000, 2000 * failures));
    receive({ error: "unavailable" });
  };
  const start = () => {
    try {
      stopHelper = runHelper(
        { binary, target, options },
        (data) => {
          if (!data.error) failures = 0;
          receive(data);
        },
        died,
      );
    } catch {
      // The computer has no room for another process right now.
      died();
    }
  };
  start();
  return () => {
    clearTimeout(timer);
    stopHelper();
  };
}

/** Wait for each reply before asking for the next sample. */
function runHelper(
  {
    binary,
    target,
    options,
  }: { binary: string; target: MeetingTarget; options: SpeakerOptions },
  receive: (data: MeetingLabels) => void,
  died: () => void,
) {
  const args = ["watch"];
  if (options.speakerNames) args.push("--caption-names");
  const child = spawn(binary, args, { windowsHide: true, stdio: "pipe" });
  let closed = false;
  let timer: ReturnType<typeof setTimeout>;
  const stop = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  };
  const failed = () => {
    if (closed) return;
    stop();
    died();
  };
  const tick = () => {
    if (closed) return;
    timer = setTimeout(failed, 3500);
    child.stdin.write("sample\n");
  };
  child.on("error", failed).once("close", failed);
  child.stdin.on("error", failed);
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    if (closed) return;
    clearTimeout(timer);
    try {
      const data = readLabels(line, options);
      if (!data) return failed();
      if (data.error === "closed") stop();
      receive(data);
      // Look less often while there is nothing to read.
      if (!closed) timer = setTimeout(tick, data.error ? 1500 : 850);
    } catch {
      failed();
    }
  });
  child.stdin.write(JSON.stringify(target) + "\n");
  tick();
  return stop;
}
