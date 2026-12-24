import type { Crop, FromOffscreen } from "./types";

export interface FrameRequest {
  id: string;
  sample?: true | undefined;
  since?: string | undefined;
  crop: Crop | undefined;
}
export type FrameReply = Extract<
  FromOffscreen,
  { type: "failed" | "image" | "unchanged" }
>;

// The last frame the app received, so a still view is not encoded again.
let sent:
  | { id: string; width: number; height: number; print: Pixels }
  | undefined;

type Pixels = Uint8ClampedArray;

function pixels(frame: OffscreenCanvas, width: number, height: number): Pixels {
  const ctx = new OffscreenCanvas(width, height).getContext("2d", {
    alpha: false,
    willReadFrequently: true,
  })!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(frame, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height).data;
}

// Sample the same canvas before it is released. This avoids decoding a full
// second copy of each shared tab frame in the desktop main process.
function luminance(frame: OffscreenCanvas) {
  const data = pixels(frame, 160, 96);
  const gray = new Uint8Array(data.length / 4);
  for (let i = 0; i < gray.length; i++) gray[i] = brightness(data, i * 4);
  return gray;
}
const brightness = (data: Pixels, at: number) =>
  (data[at]! + 2 * data[at + 1]! + data[at + 2]!) >> 2;

// Only video noise counts as unchanged. A typed word or a moved pointer is a
// new frame. The app decides separately whether it is a new slide.
// Video keeps color less exactly than brightness, so color may differ more.
function unchanged(a: Pixels, b: Pixels) {
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(brightness(a, i) - brightness(b, i)) > 6) return false;
    for (let color = i; color < i + 3; color++)
      if (Math.abs(a[color]! - b[color]!) > 20) return false;
  }
  return true;
}

function base64(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 32768)
    text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
}

/** Crops, scales and encodes one picture of the tab. */
export async function frameMessage(
  source: CanvasImageSource,
  { width, height }: { width: number; height: number },
  { id, sample, since, crop }: FrameRequest,
): Promise<FrameReply> {
  // A frame from before a resize has another shape. Rounding to even pixels
  // and page zoom move the ratio a little too.
  if (crop && Math.abs((crop.aspect * height) / width - 1) > 0.03)
    return { type: "failed", id, reason: "moved" };
  const [left, top, right, bottom] = crop?.box ?? [0, 0, 1, 1];
  const w = (right - left) * width,
    h = (bottom - top) * height;
  const scale = Math.min(
    1,
    1920 / Math.max(w, h),
    crop ? Math.max(crop.width / w, crop.height / h) : 1,
  );
  const size = { width: Math.round(w * scale), height: Math.round(h * scale) };
  const canvas = new OffscreenCanvas(size.width, size.height);
  canvas
    .getContext("2d", { alpha: false })!
    .drawImage(
      source,
      left * width,
      top * height,
      w,
      h,
      0,
      0,
      size.width,
      size.height,
    );
  const print = sample ? pixels(canvas, 320, 192) : undefined;
  if (
    print &&
    since &&
    sent?.id === since &&
    sent.width === size.width &&
    sent.height === size.height &&
    unchanged(sent.print, print)
  )
    return { type: "unchanged", id };
  const blob = await canvas.convertToBlob({
    type: "image/jpeg",
    quality: 0.85,
  });
  const jpeg = base64(new Uint8Array(await blob.arrayBuffer()));
  if (!jpeg || jpeg.length > 5_000_000) return { type: "failed", id };
  const gray = sample ? luminance(canvas) : undefined;
  sent = print ? { id, ...size, print } : undefined;
  return { type: "image", id, jpeg, ...(gray ? { sample: base64(gray) } : {}) };
}
