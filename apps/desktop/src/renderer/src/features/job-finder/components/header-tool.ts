import { formatCompactCount } from "@renderer/lib/compact-count";

/**
 * The window header's tools (Search, Activity, Assistant, Browser, Needs you)
 * share one quiet ghost button: no border at rest, a neutral wash on hover, a
 * deeper one when pressed or open. Each has a fixed width at every window
 * size - icon only below 75rem of header (1200px at the default text size),
 * icon plus label from there. The breakpoint is a container query on the
 * header in rem, not a viewport media query in px: larger text (a bigger root
 * font) folds the labels to icons the way a narrow window does, instead of
 * running "Job Finder" into "Search"; the app's own zoom, which scales the
 * root font and the window alike, keeps the 1200px behaviour. A count
 * (Activity, Needs you) sits in the row after the label - after the icon when
 * the label folds away - so a count of any length leaves the icon whole.
 * A tool that can carry a count (Activity, Needs you) keeps a fixed slot for
 * it even at zero, so a count coming and going never shifts its neighbours.
 */
export const HEADER_TOOL_CLASS =
  "relative inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-(--radius-button) border border-transparent px-2 text-(length:--text-small) font-medium whitespace-nowrap text-foreground-soft outline-none transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground active:bg-pressed focus-ring";

/** Pressed / open state of a header tool (Assistant open, Needs you page). */
export const HEADER_TOOL_ACTIVE_CLASS =
  "bg-accent-tint text-foreground hover:bg-accent-tint";

/**
 * The label beside a header tool's icon: shown from 75rem of header (the
 * header is the `shell-header` query container, job-finder-shell.tsx).
 */
export const HEADER_TOOL_LABEL_CLASS =
  "hidden @min-[75rem]/shell-header:inline";

/** The icon box of a header tool. */
export const HEADER_TOOL_ICON_CLASS = "relative inline-flex size-4 shrink-0";

/**
 * A count in the tool's own row, after the label (Activity, Needs you): a
 * pill on the icon's corner grew left over the 16px icon and covered it. In
 * the row, the icon, the label and any number of digits each keep their
 * room; the button grows by the pill and its 6px gap while it has a count.
 * Attention counts (Needs you) are the warning colour; activity counts are an
 * outlined neutral pill that reads on the header (3:1 edge, body-text figure).
 */
export const HEADER_TOOL_INLINE_COUNT_CLASS =
  "inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full px-1.5 text-xs leading-none font-medium tabular-nums";
/**
 * The fixed room a count takes in its tool's row: one 20px slot, so 0 → 1 →
 * 99 keeps every tool where it was. A two-digit pill (about 26px) is drawn
 * from the slot's start and runs into the button's own 8px end padding
 * instead of widening the slot, so an empty slot leaves a small blank
 * rather than a wide gap before the next tool. Longer figures (rare) sit
 * in the row and grow the slot rather than clip.
 */
export const HEADER_TOOL_COUNT_SLOT_CLASS =
  "relative inline-flex h-4.5 min-w-5 shrink-0 items-center justify-start";
/** A count of up to two characters, drawn over the slot (see above). */
export const HEADER_TOOL_COUNT_OVERLAY_CLASS = "absolute top-0 left-0";
export const HEADER_TOOL_COUNT_NEUTRAL_CLASS =
  "border border-(--border-strong) bg-(--shell-header-bg) text-foreground";
export const HEADER_TOOL_COUNT_ATTENTION_CLASS =
  "border border-transparent bg-(--warning-text) text-(--background)";

/** A count as the header shows it. */
export function formatHeaderToolCount(count: number): string {
  return formatCompactCount(count);
}
