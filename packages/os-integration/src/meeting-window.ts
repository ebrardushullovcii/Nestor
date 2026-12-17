import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";

export interface MeetingTarget {
  readonly pid: number;
  readonly id: number;
  readonly title: string;
  /** Matches the audio selector, including disambiguated Windows processes. */
  readonly appId?: string;
  readonly appName?: string;
}

function invoke(binary: string, target?: MeetingTarget, passive = false) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      binary,
      [target ? "capture" : passive ? "passive" : "list", String(process.pid)],
      {
        windowsHide: true,
        timeout: 8000,
        maxBuffer: 12 * 1024 * 1024,
        encoding: "buffer",
      },
      (error, data) =>
        error
          ? reject(
              new Error(
                "Meeting window unavailable. Check permissions and select it again.",
              ),
            )
          : resolve(data),
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(target ? JSON.stringify(target) + "\n" : "");
  });
}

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
    (await invoke(binary, undefined, passive)).toString(),
  );
  if (!Array.isArray(data)) throw new Error("Unable to list windows.");
  return data.filter(isTarget).map(
    ({ id, pid, title, appId, appName }): MeetingTarget => ({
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
    }),
  );
}

export async function meetingImage(binary: string, target: MeetingTarget) {
  const data = await invoke(binary, target);
  if (
    data[0] !== 255 ||
    data[1] !== 216 ||
    data.at(-2) !== 255 ||
    data.at(-1) !== 217
  )
    throw new Error("No meeting image available.");
  return data.byteLength === data.buffer.byteLength
    ? new Uint8Array(data.buffer)
    : new Uint8Array(data);
}

export interface MeetingLabels {
  labels?: string[];
  error?: string;
  captionName?: string;
  borderName?: string;
  mixed?: boolean;
  activePair?: readonly string[];
}

interface SpeakerOptions {
  captionNames: boolean;
  visualSpeaker: boolean;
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

/** The native side never serializes caption text or tile pixels. */
function readLabels(
  line: string,
  options: SpeakerOptions,
): MeetingLabels | null {
  const data: unknown = JSON.parse(line);
  if (!data || typeof data !== "object") return null;
  if ("error" in data && typeof data.error === "string")
    return { error: data.error };
  if (
    !("labels" in data) ||
    !Array.isArray(data.labels) ||
    !data.labels.every((value) => typeof value === "string")
  )
    return null;
  const labels: string[] = data.labels;
  if (
    (options.captionNames || options.visualSpeaker) &&
    "mixed" in data &&
    data.mixed === true
  ) {
    if (
      options.visualSpeaker &&
      "activePair" in data &&
      Array.isArray(data.activePair) &&
      data.activePair.length === 2 &&
      data.activePair.every(validName) &&
      data.activePair[0] !== data.activePair[1]
    )
      return { labels, mixed: true, activePair: data.activePair };
    return { labels, mixed: true };
  }
  if (
    options.captionNames &&
    "captionName" in data &&
    validName(data.captionName)
  )
    return { labels, captionName: data.captionName };
  if (
    options.visualSpeaker &&
    "borderName" in data &&
    validName(data.borderName)
  )
    return { labels, borderName: data.borderName };
  return { labels };
}

/** One helper for the selection. Wait for each reply before asking for the next sample. */
export function watchMeeting(
  binary: string,
  target: MeetingTarget,
  receive: (data: MeetingLabels) => void,
  options: SpeakerOptions = { captionNames: false, visualSpeaker: false },
) {
  const args = ["watch"];
  if (options.captionNames) args.push("--caption-names");
  if (options.visualSpeaker) args.push("--visual-speaker");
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
    receive({ error: "closed" });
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
      if (data.error) stop();
      receive(data);
      if (!closed) timer = setTimeout(tick, 850);
    } catch {
      failed();
    }
  });
  child.stdin.write(JSON.stringify(target) + "\n");
  tick();
  return stop;
}
