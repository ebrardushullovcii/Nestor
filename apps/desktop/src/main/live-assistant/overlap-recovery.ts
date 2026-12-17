import {
  type LiveAudioChunkInput,
  type LiveOverlapJob,
  LiveOverlapResultSchema,
} from "@nestor/contracts";
import { utilityProcess } from "electron";
import path from "node:path";
import { speechModelFolder } from "./speech-model";

type Paths = { dir: string; home: string };
type Clip = { time: number; audio: Float32Array };
const maxMs = 12000;
class BufferWindow {
  private packets: Clip[] = [];
  private expiry: NodeJS.Timeout | undefined;
  add(time: number, audio: Float32Array) {
    if (this.expiry) this.expiry.refresh();
    else this.expiry = setTimeout(() => this.clear(), maxMs).unref();
    this.packets.push({ time, audio });
    while (this.packets.length > 132 || this.packets[0]!.time < time - maxMs)
      this.packets.shift();
  }
  range(start: number, end: number) {
    const frames = this.packets.filter(
      (p) => p.time > start && p.time <= end + 64,
    );
    const size = frames.reduce((n, p) => n + p.audio.length, 0);
    if (!size || Math.abs(size / 16 - (end - start)) > 260) return;
    const samples = new Float32Array(size);
    let offset = 0;
    for (const frame of frames) {
      samples.set(frame.audio, offset);
      offset += frame.audio.length;
    }
    return samples;
  }
  clear() {
    clearTimeout(this.expiry);
    this.expiry = undefined;
    this.packets = [];
  }
}

function run(paths: Paths, voices: Float32Array[], signal: AbortSignal) {
  return new Promise<string[]>((resolve) => {
    const worker = utilityProcess.fork(
      path.join(paths.dir, "overlap-worker.cjs"),
      [],
      { serviceName: "Separate overlapping voices" },
    );
    const timeout = setTimeout(cancel, 4500);
    let done = false;
    function cancel() {
      finish([]);
    }
    function finish(lines: string[], kill = true) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      if (kill) worker.kill();
      resolve(lines);
    }
    signal.addEventListener("abort", cancel, { once: true });
    worker.once("error", cancel);
    worker.once("exit", () => finish([], false));
    worker.once("message", (lines: unknown) =>
      finish(LiveOverlapResultSchema.safeParse(lines).data ?? []),
    );
    worker.postMessage({
      folder: speechModelFolder(paths.home, "parakeet"),
      model: path.join(speechModelFolder(paths.home, "overlap"), "split.onnx"),
      voices,
    } satisfies LiveOverlapJob);
  });
}

// Only enabled during a selected, active Parakeet call. Keep one mono
// window and up to two independent tab tracks. No audio files or IDs.
export class OverlapRecovery {
  private mono = new BufferWindow();
  private tracks = new Map<string, BufferWindow>();
  private active: AbortController | undefined;
  constructor(private paths?: Paths) {}
  clear() {
    this.active?.abort();
    this.clearTracks();
    this.mono.clear();
  }
  private clearTracks() {
    for (const buffer of this.tracks.values()) buffer.clear();
    this.tracks.clear();
  }
  track(name: string, samples: Float32Array) {
    if (!this.tracks.has(name) && this.tracks.size >= 2) this.clearTracks();
    const buffer = this.tracks.get(name) ?? new BufferWindow();
    this.tracks.set(name, buffer);
    buffer.add(Date.now(), samples);
  }
  write(chunk: LiveAudioChunkInput) {
    const samples = new Float32Array(chunk.bytes.length / 2);
    const view = new DataView(
      chunk.bytes.buffer,
      chunk.bytes.byteOffset,
      chunk.bytes.byteLength,
    );
    for (let i = 0; i < samples.length; i++)
      samples[i] = view.getInt16(i * 2, true) / 32768;
    this.mono.add(Date.parse(chunk.endedAt), samples);
  }
  async recover(
    chunk: LiveAudioChunkInput,
    signal: AbortSignal,
    names: readonly string[],
  ) {
    const start = Date.parse(chunk.startedAt),
      end = Date.parse(chunk.endedAt);
    if (
      !this.paths ||
      signal.aborted ||
      end - start > maxMs ||
      end - start < 800
    )
      return;
    const mono = this.mono.range(start, end);
    if (!mono) return;
    const tracks = names.map((name) => ({
      name,
      samples: this.tracks.get(name)?.range(start, end),
    }));
    const pair = tracks.flatMap((t) => (t.samples ? [t.samples] : []));
    const direct = pair.length === 2;
    const controller = new AbortController();
    this.active = controller;
    try {
      const lines = await run(
        this.paths,
        direct ? pair : [mono],
        AbortSignal.any([signal, controller.signal]),
      );
      if (lines.length !== 2 || controller.signal.aborted || signal.aborted)
        return;
      return lines.map((text, index) => ({
        text,
        speakerName: direct ? tracks[index]?.name : undefined,
      }));
    } finally {
      if (this.active === controller) this.active = undefined;
    }
  }
}
