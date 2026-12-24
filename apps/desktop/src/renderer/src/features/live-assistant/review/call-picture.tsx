import type { LiveCallPicture } from "@nestor/contracts";

/** Stand-in until the saved pictures are merged: what it showed, in words. */
export function CallPicture({ picture }: { picture: LiveCallPicture }) {
  return (
    <p className="rounded-(--radius-button) bg-(--surface-well) px-3 py-2 text-(length:--text-small) leading-5 text-foreground-soft">
      {picture.shows || picture.name}
    </p>
  );
}
