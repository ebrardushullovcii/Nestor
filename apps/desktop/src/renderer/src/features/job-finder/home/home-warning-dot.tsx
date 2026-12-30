/** A skeleton line one text line tall, for the blocks below. */
/** The calm warning mark (C2): a 6px dot beside neutral text, never amber copy. */
export function WarningDot() {
  return (
    <span aria-hidden className="flex h-lh shrink-0 items-center">
      <span className="size-1.5 rounded-full bg-(--warning-text)" />
    </span>
  );
}
