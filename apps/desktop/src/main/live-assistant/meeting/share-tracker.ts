import type { LiveImageInput } from "@nestor/contracts";
import { ShareFrames, makeSampler } from "./share-frames";

type Capture = () => Promise<LiveImageInput>;
type Run = {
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
    wake(run);
  }
  sync(enabled: boolean, changed: () => void) {
    if (!enabled) return this.stop();
    if (this.run) return;
    const run = {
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
  private live(run: Run) {
    return this.run === run && this.sharing();
  }
  /** The clear view that was on screen at that moment, or the newest one. */
  view(at: number) {
    const { run } = this;
    return run && this.live(run) ? run.frames.at(at, Date.now()) : undefined;
  }
  /** The clear views in order, for a task that scrolls or keeps growing. */
  async collect({
    signal,
    unfolding,
  }: {
    signal: AbortSignal;
    unfolding: boolean;
  }): Promise<readonly LiveImageInput[]> {
    const { run } = this;
    if (!run) throw new Error("Nothing is shared.");
    signal.throwIfAborted();
    const start = Date.now();
    // A moving share never settles, so a question waits only this long for it.
    const [settle, limit] = unfolding ? [1750, 6500] : [0, 4000];
    const deadline = start + limit;
    const { frames } = run;
    // Require a fresh sample after the request even when a prior slide was stable.
    if (!this.busy) this.schedule(run, 0);
    while (Date.now() < deadline) {
      await next(run, signal, Math.max(1, deadline - Date.now()));
      if (signal.aborted || !this.live(run)) break;
      const now = Date.now();
      if (now < start + settle || now >= deadline) continue;
      if (frames.settled(now, unfolding)) return frames.images();
    }
    signal.throwIfAborted();
    const latest = frames.latest(Date.now());
    if (!this.live(run) || !latest.length)
      throw new Error("No clear view of the shared content yet.");
    return latest;
  }
}
