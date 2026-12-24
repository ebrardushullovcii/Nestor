import type { LiveImageInput } from "@nestor/contracts";

const LIMIT = 48 * 1024 * 1024;

/**
 * Pictures sent during this call as they were sent, so the chat can show them at
 * once. In memory until it ends; `review/saved-pictures.ts` keeps the files.
 */
export function turnImages() {
  const kept = new Map<string, readonly LiveImageInput[]>();
  const size = () =>
    Array.from(kept.values())
      .flat()
      .reduce((sum, image) => sum + image.bytes.byteLength, 0);
  return {
    read: (turnId: string) => kept.get(turnId) ?? [],
    clear: () => kept.clear(),
    keep(turnId: string, images: readonly LiveImageInput[]) {
      if (!images.length) return;
      kept.set(turnId, images);
      for (const oldest of kept.keys()) {
        if (size() <= LIMIT) break;
        kept.delete(oldest);
      }
    },
  };
}
