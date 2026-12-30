import { Count } from "@renderer/components/ui/count";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";

import { SIDEBAR_DESTINATION_LABEL_CLASS } from "@renderer/components/workspace/workspace-sidebar";
import type {
  ScreenCountKind,
  ShellScreenDefinition,
} from "./shell-destinations";
/**
 * A destination count sits at the right edge of its row, in tabular figures,
 * with at least a fixed-width column so a count changing from 9 to 10 or
 * appearing at all never moves the label; a wider figure ("12,345") takes its
 * own room instead of running into the label. It follows the row's colour
 * (muted at rest).
 */
const DESTINATION_COUNT_INLINE_LAYOUT_CLASS =
  "ml-auto min-w-9 shrink-0 justify-end text-current";
/**
 * A scoped count in words ("10 to review", "37 sent"): the same 12px tabular
 * figure as the inventory count beside it. If it ever outgrows the row, the
 * count's words give way (the row's tooltip and description keep them), never
 * the destination's name.
 */
const DESTINATION_COUNT_SCOPED_CLASS =
  "ml-auto min-w-0 truncate text-xs tabular-nums text-current";
/**
 * The attention state (Needs you): the same slot, in the warning colours, so
 * "work waiting on you" is told apart from inventory before reading.
 */
const DESTINATION_COUNT_ATTENTION_CLASS =
  "ml-auto inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-(--warning-surface) px-1.5 text-xs font-medium text-(--warning-text) tabular-nums";
/**
 * On the icon rail every count moves to its own line under the icon, inside
 * the 44px item: up to "9,999" (then "12.3k") fits without touching the
 * glyph or being cut by the rail's edge.
 */
const DESTINATION_COUNT_RAIL_MARKER_LAYOUT_CLASS = "shrink-0 px-1.5";
/**
 * One-line 36px destination: icon, label, right-aligned count. The row has no
 * colour transition of its own: selection changes in the same frame as the
 * page, so the row being left never keeps a fading tint beside the new page.
 */
export const SHELL_SIDEBAR_ROW_CLASS =
  "job-finder-sidebar-row relative inline-flex h-9 w-full min-w-0 max-w-full items-center gap-2.5 overflow-hidden rounded-(--radius-button) px-2.5 text-left text-sm font-normal text-foreground-soft outline-none focus-ring focus-visible:-outline-offset-2";
/**
 * An icon-only rail item (Home, Profile, Settings, the shortcuts and fold
 * controls): the expanded row's 36px height with the icon centred, so its
 * tint is a compact pill with no empty line under the glyph.
 */
export const SHELL_SIDEBAR_ROW_COLLAPSED_CLASS = "h-9 justify-center px-0";
/**
 * A rail item for a destination that carries a count: a 44px slot holding the
 * icon and its count stacked and centred. The slot keeps its height when the
 * count is zero or not yet loaded (the icon alone centres in it), so a count
 * arriving or clearing never moves the rows beneath.
 */
const SHELL_SIDEBAR_ROW_COLLAPSED_COUNTED_CLASS =
  "h-11 flex-col justify-center gap-0.5 px-0 text-center";
/**
 * With a figure under the icon the stack sits 1px low: the figure's 16px line
 * leaves room under its digits that the glyph above does not, so centring the
 * boxes left the digits closer to the tint's foot than the icon to its top.
 * Inked, this is about 7px clear at both ends.
 */
const SHELL_SIDEBAR_ROW_COLLAPSED_WITH_FIGURE_CLASS = "pt-0.5";
// The keyboard-shortcuts reference is one small square beside Settings at the
// foot of the sidebar: it opens a dialog, so it is not a destination row.
export const SHELL_SIDEBAR_SHORTCUTS_BUTTON_CLASS =
  "inline-flex size-9 shrink-0 items-center justify-center rounded-(--radius-button) text-foreground-soft outline-none transition-colors duration-(--duration-fast) focus-ring focus-visible:-outline-offset-2";
/**
 * Only the hover wash eases in (the transition is declared on `:hover`, so a
 * row the pointer is not on changes at once). Pointer-down is the press
 * wash, immediate and local: no bar, no weight, nothing selected until the
 * click lands.
 */
export const SHELL_SIDEBAR_ROW_INACTIVE_CLASS =
  "hover:bg-accent hover:text-foreground hover:transition-colors hover:duration-(--duration-fast) active:bg-pressed active:transition-none";
// The selected destination: accent tint, a 2px accent bar on the leading
// edge (drawn inside the box, so nothing moves), medium weight, accent icon.
// Identical in both themes.
const SHELL_SIDEBAR_ROW_ACTIVE_CLASS =
  "bg-(--nav-active-surface) font-medium text-(--nav-active-foreground) [&>svg]:text-primary [&>span>svg]:text-primary";
/** The selected row's 2px leading bar, its own element so it can settle. */
const SHELL_SIDEBAR_SELECTED_BAR_CLASS =
  "pointer-events-none absolute inset-y-0 left-0 w-0.5 bg-(--row-selected-bar)";
function SidebarDestinationLabel({
  label,
  collapsed,
}: {
  label: string;
  collapsed: boolean;
}) {
  return (
    <span
      className={cn(SIDEBAR_DESTINATION_LABEL_CLASS, collapsed && "sr-only")}
      data-sidebar-destination-label
    >
      {label}
    </span>
  );
}
interface ScreenCountBadgeProps {
  count: number;
  kind: ScreenCountKind;
  /** Attention only: the noun that keeps the number from reading as inventory. */
  noun?: string | undefined;
  /** Collapsed rail: no room for the noun, marker treatment only. */
  markerOnly?: boolean | undefined;
}

let shellCountFormatter: Intl.NumberFormat | null = null;
function formatShellCount(count: number): string {
  if (count < 1000 && count > -1000) return String(count);
  shellCountFormatter ??= new Intl.NumberFormat("en-US");
  return shellCountFormatter.format(count);
}

function ScreenCountBadge({
  count,
  kind,
  markerOnly,
  noun,
}: ScreenCountBadgeProps) {
  if (kind === "attention" && !markerOnly) {
    // The noun stays in the accessible name; the warning colours are what
    // tell a sighted reader this number is work waiting on them.
    return (
      <span aria-hidden="true" className={DESTINATION_COUNT_ATTENTION_CLASS}>
        {formatShellCount(count)}
        {noun ? <span className="sr-only"> {noun}</span> : null}
      </span>
    );
  }

  // On the 60px rail a four-digit figure ("5,429") filled the item edge to
  // edge and touched the active highlight: from 1,000 the rail says "5.4k"
  // (rounded to the nearest tenth, e.g. 2,085 -> "2.1k") with clear room each
  // side, and the exact figure stays in the rail button's HintTip.
  if (markerOnly && count >= 1000 && count < 10_000) {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-4 max-w-full shrink-0 items-center justify-center rounded-full px-1.5 text-xs leading-4 font-medium tabular-nums text-current"
        data-slot="count"
        data-variant="rail-marker"
      >
        {`${(Math.round(count / 100) / 10).toLocaleString()}k`}
      </span>
    );
  }

  // Inventory, and every count on the rail: the shared primitive owns the
  // shape. It is announced through the row's own accessible name, never twice.
  return (
    <Count
      aria-hidden="true"
      className={
        markerOnly
          ? DESTINATION_COUNT_RAIL_MARKER_LAYOUT_CLASS
          : DESTINATION_COUNT_INLINE_LAYOUT_CLASS
      }
      value={count}
      variant={markerOnly ? "rail-marker" : "inline"}
    />
  );
}

function getScreenAccessibleName(
  label: string,
  count: number | null,
  kind: ScreenCountKind,
  noun?: string,
): string {
  return kind === "attention" && count !== null && count > 0
    ? `${label}: ${formatShellCount(count)} ${noun ?? "need attention"}`
    : label;
}

/**
 * A destination count in words, exact and with what it counts ("2 to
 * review"): the row's accessible description and, with its label, its
 * tooltip, so a count that covers part of a screen says which part and a
 * rail figure shortened to "12.3k" has the exact number one hover away. The
 * accessible name stays the destination's own name.
 */
function describeScreenCount(screen: {
  count: number | null;
  countNoun?: string | undefined;
}): string | undefined {
  if (screen.count === null || screen.count <= 0) return undefined;
  return `${formatShellCount(screen.count)} ${screen.countNoun ?? ""}`.trimEnd();
}

export function ShellDestination({
  screen,
  selected,
  isRail,
  handleScreenChange,
}: {
  screen: ShellScreenDefinition;
  selected: boolean;
  isRail: boolean;
  handleScreenChange: (screen: string) => void;
}) {
  const isActive = selected;
  const countDescription = describeScreenCount(screen);
  const hasTooltip = isRail || Boolean(countDescription);
  const row = (
    <button
      aria-current={isActive ? "page" : undefined}
      aria-label={getScreenAccessibleName(
        screen.label,
        screen.count,
        screen.countKind,
        screen.countNoun,
      )}
      className={cn(
        SHELL_SIDEBAR_ROW_CLASS,
        isRail &&
          (screen.carriesCount
            ? SHELL_SIDEBAR_ROW_COLLAPSED_COUNTED_CLASS
            : SHELL_SIDEBAR_ROW_COLLAPSED_CLASS),
        isRail &&
          screen.count !== null &&
          SHELL_SIDEBAR_ROW_COLLAPSED_WITH_FIGURE_CLASS,
        isActive
          ? SHELL_SIDEBAR_ROW_ACTIVE_CLASS
          : SHELL_SIDEBAR_ROW_INACTIVE_CLASS,
      )}
      key={hasTooltip ? undefined : screen.id}
      onClick={() => handleScreenChange(screen.id)}
      // Inventory counts say what they count; attention counts already
      // do in their name.
      aria-description={
        screen.countKind === "inventory" ? countDescription : undefined
      }
      type="button"
    >
      {isActive ? (
        <span
          aria-hidden="true"
          className={SHELL_SIDEBAR_SELECTED_BAR_CLASS}
          data-sidebar-selected-bar
        />
      ) : null}
      <screen.icon aria-hidden="true" className="size-4 shrink-0" />
      {isRail && screen.count !== null ? (
        // The count's line under the icon. Without a count there is no
        // line, and the icon centres in its item.
        <span className="flex h-4 w-full justify-center" data-rail-count>
          <ScreenCountBadge
            count={screen.count}
            kind={screen.countKind}
            markerOnly
            noun={screen.countNoun}
          />
        </span>
      ) : null}
      <SidebarDestinationLabel collapsed={isRail} label={screen.label} />
      {isRail ? null : <ExpandedDestinationCount screen={screen} />}
    </button>
  );
  if (!hasTooltip) return row;
  if (isRail) {
    return (
      <HintTip
        content={
          countDescription
            ? `${screen.label} · ${countDescription}`
            : screen.label
        }
        delayDuration={0}
        key={screen.id}
        side="right"
      >
        {row}
      </HintTip>
    );
  }
  return (
    <HintTip
      content={`${screen.label} · ${countDescription}`}
      key={screen.id}
      side="right"
    >
      {row}
    </HintTip>
  );
}

function ExpandedDestinationCount({
  screen,
}: {
  screen: ShellScreenDefinition;
}) {
  if (screen.count === null) return null;
  return screen.countScoped ? (
    // The scope in words at rest: "2 to review", "1 sent".
    <span
      aria-hidden="true"
      className={DESTINATION_COUNT_SCOPED_CLASS}
      data-sidebar-count-scoped
    >
      {formatShellCount(screen.count)}{" "}
      <span className="text-foreground-soft">{screen.countNoun}</span>
    </span>
  ) : (
    <ScreenCountBadge
      count={screen.count}
      kind={screen.countKind}
      markerOnly={false}
      noun={screen.countNoun}
    />
  );
}
