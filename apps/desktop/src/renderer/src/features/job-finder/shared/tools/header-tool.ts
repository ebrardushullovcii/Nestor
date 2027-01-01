import { formatCompactCount } from "@renderer/lib/compact-count";

/**
 * The window header's tools (Search, Activity, Assistant, Browser, Needs you)
 * share one quiet ghost button: no border at rest, a neutral wash on hover, a
 * deeper one when pressed or open. Each is icon only below 75rem of header
 * (1200px at the default text size), icon plus label from there. The
 * breakpoint is a container query on the header in rem, not a viewport media
 * query in px: larger text (a bigger root font) folds the labels to icons the
 * way a narrow window does, instead of running "Job Finder" into "Search"; the
 * app's own zoom, which scales the root font and the window alike, keeps the
 * 1200px behaviour. A count (Activity, Needs you) sits in the row after the
 * label - after the icon when the label folds away - and collapses cleanly at
 * zero so idle header tools keep even spacing (`S1`).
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
 * room; when count is 0, `HeaderToolCount` returns `null` so no blank slot
 * widens the gap before the next tool.
 * Attention counts (Needs you) are the warning colour; activity counts are an
 * outlined neutral pill that reads on the header (3:1 edge, body-text figure).
 */
export const HEADER_TOOL_INLINE_COUNT_CLASS =
  "inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full px-1.5 text-xs leading-none font-medium tabular-nums";
/**
 * Corner count badge for dynamic background-state tools (Activity) so appearing
 * or clearing never shifts neighbouring header controls horizontally (`D4`) and
 * never leaves a blank spacing gap at zero (`S1`). It sits 4px up and out past
 * the button's top-right corner (the 6px gap to the next tool keeps it clear
 * of it), and its tool keeps `HEADER_TOOL_CORNER_COUNT_END_PAD_CLASS` so the
 * label's last letter ("y" of Activity) ends 2px before the pill's left edge
 * instead of under its ring.
 */
export const HEADER_TOOL_CORNER_COUNT_CLASS =
  "pointer-events-none absolute -top-1 -right-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-(length:--text-tiny) leading-none font-semibold tabular-nums";
/**
 * End padding of a tool that carries a corner count, at every count (0 too),
 * so the button keeps one width and the header never drifts as work starts
 * and ends: 16px, so the 16px pill drawn 6px past the edge leaves 6px clear
 * after the label (or, icon only, after the icon) without touching glyphs (`S1`).
 */
export const HEADER_TOOL_CORNER_COUNT_END_PAD_CLASS = "pr-4";
export const HEADER_TOOL_COUNT_NEUTRAL_CLASS =
  "border border-(--border-strong) bg-(--shell-header-bg) text-foreground";
export const HEADER_TOOL_COUNT_ATTENTION_CLASS =
  "border border-transparent bg-(--warning-text) text-(--background)";

/** A count as the header shows it. */
export function formatHeaderToolCount(count: number): string {
  return formatCompactCount(count);
}
