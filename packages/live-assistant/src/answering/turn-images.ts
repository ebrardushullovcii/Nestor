import type { LiveImageInput } from "@nestor/contracts";

const LIMIT = 48 * 1024 * 1024;

/**
 * Pictures sent during this call, so the chat can show them. Memory only: they
 * can show other people's names and messages, so history never keeps them.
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
