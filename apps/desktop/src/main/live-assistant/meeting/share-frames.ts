import { createHash } from "node:crypto";
import type { LiveImageInput } from "@nestor/contracts";
import { nativeImage } from "electron";

const width = 160;
const height = 96;
const lifetime = 30_000;
const freshness = 5000;
const bytesLimit = 6 * 1024 * 1024;
/** How long something that unfolds has to stay the same to count as settled. */
export const UNFOLDING_MS = 1750;
type View = {
  image: LiveImageInput;
  sample: Uint8Array;
  time: number;
  /** When this view was first on screen. */
  since?: number;
};

function decode(image: LiveImageInput) {
  const { bytes } = image;
  const decoded = nativeImage.createFromBuffer(
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  );
  if (decoded.isEmpty()) throw new Error("Unreadable meeting image.");
  return decoded;
}

// Compare only the interior. Meeting controls, the pointer and a small
// animated tile should not turn one page of code into several attachments.
function sampleImage(image: LiveImageInput) {
  const pixels = decode(image)
    .resize({ width, height, quality: "good" })
    .toBitmap();
  const sample = new Uint8Array(width * height);
  for (let i = 0; i < sample.length; i++) {
    const offset = i * 4;
    sample[i] =
      (pixels[offset]! + 2 * pixels[offset + 1]! + pixels[offset + 2]!) >> 2;
  }
  return sample;
}

export function makeSampler() {
  let last: { digest: string; sample: Uint8Array } | undefined;
  return (image: LiveImageInput) => {
    const digest = createHash("sha256").update(image.bytes).digest("hex");
    if (last?.digest === digest) return last.sample;
    const sample = sampleImage(image);
    last = { digest, sample };
    return sample;
  };
}

function detailed(sample: Uint8Array, top: number, left: number) {
  let edges = 0;
  for (let y = top; y < top + 8; y++) {
    for (let i = y * width + left; i < y * width + left + 8; i++) {
      if (
        Math.abs(sample[i]! - sample[i - 1]!) > 13 ||
        Math.abs(sample[i]! - sample[i - width]!) > 13
      )
        edges++;
      if (edges >= 3) return true;
    }
  }
  return false;
}

function hasContent(sample: Uint8Array) {
  let cells = 0;
  // Distributed edges work on both light and dark slides.
  for (let top = 8; top < height - 8; top += 8) {
    for (let left = 8; left < width - 8; left += 8) {
      if (detailed(sample, top, left) && ++cells >= 8) return true;
    }
  }
  return false;
}

function same(a: Uint8Array, b: Uint8Array) {
  if (a === b) return true;
  let changed = 0;
  for (let y = 8; y < height - 8; y++)
    for (let i = y * width + 8; i < y * width + width - 8; i++)
      if (Math.abs(a[i]! - b[i]!) > 16 && ++changed > 175) return false;
  return true;
}

const named = (views: readonly View[]) =>
  views.map(({ image }, index) => ({
    ...image,
    name: "shared-view-" + (index + 1) + ".jpg",
  }));

/** Bounded compressed frames. Only a tiny luminance sample survives decoding. */
export class ShareFrames {
  private views: View[] = [];
  private candidate: Uint8Array | undefined;
  private newest: View | undefined;
  private repeats = 0;
  private lastChange = 0;
  ready = false;
  get count() {
    return this.views.length;
  }
  get size() {
    return this.views.reduce((sum, v) => sum + v.image.bytes.byteLength, 0);
  }
  images() {
    return named(this.views);
  }
  /** What the share shows now, still or not, after the views already kept. */
  latest(now: number) {
    this.prune(now);
    const { newest, views } = this;
    if (!newest || now - newest.time > freshness) return [];
    const last = views.at(-1);
    return named(
      last && same(last.sample, newest.sample)
        ? views
        : [...views.slice(-5), newest],
    );
  }
  /** Reuse a historical view only inside its observed interval. After a
   * change or missed sample, capture again instead of sending the old slide. */
  at(moment: number, now: number): LiveImageInput | undefined {
    this.prune(now);
    const then = this.views.findLast(
      ({ since, time }) => (since ?? time) <= moment && moment <= time,
    );
    if (then) return then.image;
    const last = this.views.at(-1);
    if (this.ready && last && now - last.time < freshness) return last.image;
    return undefined;
  }
  miss() {
    this.ready = false;
    this.repeats = 0;
    this.candidate = undefined;
    this.newest = undefined;
  }
  prune(now: number) {
    this.views = this.views.filter((frame) => now - frame.time < lifetime);
    if (!this.views.length) this.ready = false;
  }
  add(view: View) {
    const { sample, time } = view;
    this.prune(time);
    if (view.image.bytes.length > bytesLimit || !hasContent(sample)) {
      this.miss();
      return 750;
    }
    if (!this.candidate || !same(this.candidate, sample)) {
      this.miss();
      this.lastChange = time;
      this.newest = view;
      this.candidate = sample;
      return 340;
    }
    this.newest = view;
    this.ready = true;
    const index = this.views.findIndex((prev) => same(prev.sample, sample));
    // Still the same view as last time, so it has been there since then.
    const last = this.views[index];
    const since =
      last && index === this.views.length - 1
        ? (last.since ?? last.time)
        : this.lastChange;
    if (index >= 0) this.views.splice(index, 1);
    this.views.push({ ...view, since });
    while (this.views.length > 6 || this.size > bytesLimit) this.views.shift();
    return Math.min(1800, 500 + this.repeats++ * 300);
  }
  settled(now: number, extra: boolean) {
    return this.ready && now - this.lastChange >= (extra ? UNFOLDING_MS : 300);
  }
}
