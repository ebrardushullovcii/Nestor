/** Number keys always use the same layout. Only arrow steps adapt to the display. */
export function PopupMoveHint() {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-foreground-soft">
      <span
        role="img"
        aria-label="Top row 1, 2, 3. Middle row 4, 5, 6. Bottom row 7, 8, 9."
        className="grid grid-cols-3 gap-px overflow-hidden rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-panel-border) text-xs font-medium text-foreground tabular-nums"
      >
        {[..."123456789"].map((key) => (
          <span key={key} className="w-6 bg-(--surface-well) text-center">
            {key}
          </span>
        ))}
      </span>
      <span className="min-w-0 basis-[18ch] grow">
        Release, then press 1–9 to jump.
        <br />
        Or move with arrows. Esc to finish.
      </span>
    </span>
  );
}
