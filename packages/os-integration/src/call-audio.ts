import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

/** Minimum versions of ScreenCaptureKit and WASAPI process loopback. */
export function callAudioHelper(platform: string, version: string) {
  const [major, , build] = version.split(".").map(Number);
  if (platform === "darwin" && Number(major) >= 13) return "call-audio";
  if (platform === "win32" && Number(build) >= 20348) return "call-audio.exe";
  return null;
}

function args(action: string) {
  return process.platform === "win32"
    ? [action, String(process.pid)]
    : [action];
}

export async function listAudioApplications(binary: string): Promise<unknown> {
  const { stdout } = await promisify(execFile)(binary, args("--list"), {
    windowsHide: true,
    timeout: 5000,
  });
  return JSON.parse(stdout);
}

/** A Mac's answer for all of its sound: "granted", "denied", or "" when it doesn't say. */
export async function allSoundAccess(binary: string) {
  const { stdout } = await promisify(execFile)(binary, ["--access"], {
    timeout: 5000,
  });
  return stdout.trim();
}

/** stdout reads can split even a single Float32 sample. Deliver whole 96 ms packets. */
export function audioPackets(send: (samples: Float32Array) => void) {
  let packet = new Float32Array(1536);
  let target = new Uint8Array(packet.buffer);
  let used = 0;
  return (bytes: Buffer) => {
    let offset = 0;
    while (offset < bytes.length) {
      const length = Math.min(target.length - used, bytes.length - offset);
      target.set(bytes.subarray(offset, offset + length), used);
      used += length;
      offset += length;
      if (used === target.length) {
        const complete = packet;
        packet = new Float32Array(1536);
        target = new Uint8Array(packet.buffer);
        used = 0;
        send(complete);
      }
    }
  };
}

export function captureApplicationAudio(
  binary: string,
  id: string,
  callbacks: {
    audio: (samples: Float32Array) => void;
    error: (message: string, denied?: boolean) => void;
  },
) {
  const child = spawn(binary, args(id), { stdio: "pipe", windowsHide: true });
  let closed = false;
  let reason = "";
  const stop = () => {
    if (closed) return;
    closed = true;
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  };
  const fail = (message: string, denied = false) => {
    if (closed) return;
    stop();
    callbacks.error(message, denied);
  };
  child.stdout.on(
    "data",
    audioPackets((samples) => {
      if (!closed) callbacks.audio(samples);
    }),
  );
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    reason = (reason + text).slice(-1000);
  });
  // Closing it can fail when the helper is already gone; "close" says why.
  child.stdin.on("error", () => undefined);
  child.on("error", (error: NodeJS.ErrnoException) => {
    console.error("[Call audio]", error);
    fail(
      "Can’t hear the chosen app.",
      error.code === "EACCES" || error.code === "EPERM",
    );
  });
  // Both native helpers use EX_NOPERM for explicit permission denials.
  // The first line is for the person, whatever follows is for the log.
  child.once("close", (code) => {
    const [message, ...detail] = reason.trim().split(/\r?\n/u);
    if (detail.length && !closed)
      console.error("[Call audio]", message, detail.join(" "));
    fail(
      message || "The app’s sound stopped. Check recording permission.",
      code === 77,
    );
  });
  return stop;
}
