import type { LiveImageInput } from "@nestor/contracts";
import { nativeImage, type NativeImage } from "electron";

/**
 * Of the shorter side, so a long page keeps its width. Code in a small size
 * stays readable, also from a 4K screen without scaling.
 */
const SHORT_SIDE = 1600;
const QUALITY = 80;

function fitted(image: NativeImage) {
  const { width, height } = image.getSize();
  const scale = SHORT_SIDE / Math.min(width, height);
  if (scale >= 1) return image;
  return image.resize({ width: Math.round(width * scale), quality: "best" });
}

/** Every fourth byte says how solid a pixel is. */
function seeThrough(image: NativeImage) {
  const pixels = image.toBitmap();
  for (let at = 3; at < pixels.length; at += 4)
    if (pixels[at] !== 255) return true;
  return false;
}

/**
 * Pictures of the meeting are small JPEGs already, and a photo made smaller
 * here would lose which side is up. What is see-through would turn black.
 */
export function smallerPicture(
  image: LiveImageInput,
): Omit<LiveImageInput, "name"> {
  if (image.mimeType !== "image/png") return image;
  const small = fitted(nativeImage.createFromBuffer(Buffer.from(image.bytes)));
  if (small.isEmpty() || seeThrough(small)) return image;
  const bytes = new Uint8Array(small.toJPEG(QUALITY));
  return bytes.byteLength < image.bytes.byteLength
    ? { mimeType: "image/jpeg", bytes }
    : image;
}
