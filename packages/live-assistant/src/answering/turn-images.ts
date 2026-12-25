import type { LiveImageInput } from "@nestor/contracts";
import type { EarlierTurn } from "./call-history";

const LIMIT = 48 * 1024 * 1024;
/** Of one request. Base64 makes them a third larger, and some take 32 MB in all. */
const SENT = 20 * 1024 * 1024;

const sizeOf = (images: readonly LiveImageInput[]) =>
  images.reduce((sum, { bytes }) => sum + bytes.byteLength, 0);

/** The earlier questions with the newest pictures that go along beside its `own`. */
export function newestPictures(
  earlier: readonly EarlierTurn[],
  own: readonly LiveImageInput[],
): readonly EarlierTurn[] {
  let left = SENT - sizeOf(own);
  return earlier
    .toReversed()
    .map((one) => {
      left -= sizeOf(one.images);
      return left < 0 ? { ...one, images: [] } : one;
    })
    .toReversed();
}

interface Kept {
  readonly images: readonly LiveImageInput[];
  /** Of the pictures that may still go out when it was asked. */
  readonly version: number;
}

/**
 * Pictures sent during this call as they were sent: the chat shows them, **Try
 * again** sends them once more and later questions carry them. In memory until
 * it ends; `review/saved-pictures.ts` keeps the files.
 */
export function turnImages() {
  const kept = new Map<string, Kept>();
  /** By model: the questions whose pictures it didn't take again. */
  const refused = new Map<string, Set<string>>();
  const size = () =>
    sizeOf(Array.from(kept.values()).flatMap(({ images }) => images));
  return {
    read: (turnId: string) => kept.get(turnId)?.images ?? [],
    version: (turnId: string) => kept.get(turnId)?.version,
    clear() {
      kept.clear();
      refused.clear();
    },
    keep(turnId: string, images: readonly LiveImageInput[], version: number) {
      if (!images.length) return;
      kept.set(turnId, { images, version });
      for (const oldest of kept.keys()) {
        if (size() <= LIMIT) break;
        kept.delete(oldest);
      }
    },
    /** Not offered to it again, or every later question would fail first. */
    refuse(model: string, turnIds: readonly string[]) {
      const before = refused.get(model) ?? [];
      refused.set(model, new Set([...before, ...turnIds]));
    },
    isRefused: (model: string, turnId: string) =>
      !!refused.get(model)?.has(turnId),
  };
}
export type TurnImages = ReturnType<typeof turnImages>;
