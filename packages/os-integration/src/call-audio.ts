import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

export async function listAudioApplications(binary: string): Promise<unknown> {
  const { stdout } = await promisify(execFile)(binary, ["--list"], {
    timeout: 5000,
  });
  return JSON.parse(stdout);
}

/** stdout reads can split even a single Float32 sample. Deliver whole 96 ms packets. */
export function audioPackets(send: (samples: Float32Array) => void) {
  const size = 1536 * 4;
  let pending: Buffer = Buffer.alloc(0);
  return (bytes: Buffer) => {
    const data = pending.length ? Buffer.concat([pending, bytes]) : bytes;
    let offset = 0;
    for (; offset + size <= data.length; offset += size) {
      const packet = new Float32Array(1536);
      new Uint8Array(packet.buffer).set(data.subarray(offset, offset + size));
      send(packet);
    }
    pending = data.subarray(offset);
  };
}

export function captureApplicationAudio(
  binary: string,
  id: string,
  callbacks: {
    audio: (samples: Float32Array) => void;
    error: (message: string) => void;
  },
) {
  const child = spawn(binary, [id], { stdio: "pipe" });
  let closed = false;
  let reason = "";
  const stop = () => {
    if (closed) return;
    closed = true;
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  };
  const fail = (message: string) => {
    if (closed) return;
    stop();
    callbacks.error(message);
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
  child.once("error", (error) => fail(error.message));
  child.once("close", () =>
    fail(
      reason.trim() ||
        "Application audio stopped. Check recording permission and try again.",
    ),
  );
  return stop;
}
