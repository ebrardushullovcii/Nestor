import type { LiveImageInput } from "@nestor/contracts";
import type { LiveSharedViews } from "@nestor/live-assistant";
import { ShareFrames, makeSampler, preview } from "./share-frames";

type Capture = () => Promise<LiveImageInput>;
type Run = {
  lifetime: AbortController;
  frames: ShareFrames;
  sample: ReturnType<typeof makeSampler>;
  changed: () => void;
  waiting: Set<() => void>;
  timer?: ReturnType<typeof setTimeout>;
};

function wake(run: Run) {
  for (const resolve of run.waiting) resolve();
  run.waiting.clear();
}
function next(run: Run, signal: AbortSignal, ms: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      run.waiting.delete(done);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
    run.waiting.add(done);
  });
}

export class ShareTracker {
  private run: Run | undefined;
  private busy = false;
  private sequence = 0;
  constructor(
    private readonly capture: Capture,
    private readonly sharing: () => boolean,
    private readonly sampleFor?: (bytes: Uint8Array) => Uint8Array | undefined,
  ) {}
  get count() {
    return this.run?.frames.count;
  }
  stop() {
    const run = this.run;
    this.run = undefined;
    if (!run) return;
    clearTimeout(run.timer);
    run.lifetime.abort();
    wake(run);
  }
  sync(enabled: boolean, changed: () => void) {
    if (!enabled) return this.stop();
    if (this.run) return;
    this.sequence++;
    const run = {
      lifetime: new AbortController(),
      frames: new ShareFrames(),
      sample: makeSampler(),
      changed,
      waiting: new Set<() => void>(),
    };
    this.run = run;
    this.schedule(run, 0);
  }
  private schedule(run: Run, ms: number) {
    clearTimeout(run.timer);
    run.timer = setTimeout(() => void this.poll(run), ms);
  }
  private async poll(run: Run) {
    if (this.run !== run) return;
    if (!this.sharing()) return this.stop();
    if (this.busy) return this.schedule(run, 150);
    this.busy = true;
    const { frames } = run;
    let delay = 850;
    const before = frames.count;
    const started = Date.now();
    try {
      const image = await this.capture();
      if (this.run !== run || !this.sharing()) return;
      delay = frames.add({
        image,
        sample: this.sampleFor?.(image.bytes) ?? run.sample(image),
        time: Date.now(),
      });
      // Count acquisition latency toward the interval between samples.
      // Retain a short idle period even with a slow background tab.
      delay = Math.max(100, delay - (Date.now() - started));
    } catch {
      frames.prune(Date.now());
      frames.miss();
    } finally {
      this.busy = false;
      if (this.run === run) {
        if (before !== frames.count) run.changed();
        this.schedule(run, run.waiting.size ? Math.min(delay, 450) : delay);
        wake(run);
      }
    }
  }
  private requireRun(after?: string) {
    if (!this.run)
      throw new Error(
        "No active share. Choose the current window or tab again.",
      );
    if (after && !after.startsWith(this.sequence + "."))
      throw new Error("Share changed. Try again.");
    return this.run;
  }
  async collect(options: {
    signal: AbortSignal;
    after?: string;
    unfolding: boolean;
  }): Promise<LiveSharedViews> {
    const run = this.requireRun(options.after);
    const { signal, after, unfolding } = options;
    signal.throwIfAborted();
    const start = Date.now();
    const earliest = start + (unfolding ? 1750 : 0);
    const deadline = start + 6500;
    const { frames } = run;
    const sequence = this.sequence;
    const revision = () => sequence + "." + frames.revision;
    // Require a fresh sample after the request even when a prior slide was stable.
    if (!this.busy) this.schedule(run, 0);
    do {
      await next(run, signal, Math.max(1, deadline - Date.now()));
      if (signal.aborted || this.run !== run || !this.sharing()) break;
      const now = Date.now();
      if (now >= deadline) break;
      if (
        now >= earliest &&
        revision() !== after &&
        frames.settled(now, unfolding)
      ) {
        const version = revision();
        return {
          lifetime: run.lifetime.signal,
          images: frames.images(),
          version,
          current: () =>
            this.run === run &&
            this.sharing() &&
            frames.ready &&
            revision() === version,
          preview,
        };
      }
    } while (Date.now() < deadline);
    throw new Error(
      "No clear, stable view yet. Try again when the shared content is visible.",
    );
  }
}
