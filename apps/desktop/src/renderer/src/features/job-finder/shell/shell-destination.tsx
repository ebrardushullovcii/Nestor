import { Count } from "@renderer/components/ui/count";

import { SidebarDestination } from "@renderer/components/workspace/workspace-sidebar";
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
  const countDescription = describeScreenCount(screen);
  return (
    <SidebarDestination
      active={selected}
      rail={isRail}
      label={screen.label}
      icon={screen.icon}
      accessibleName={getScreenAccessibleName(
        screen.label,
        screen.count,
        screen.countKind,
        screen.countNoun,
      )}
      description={
        screen.countKind === "inventory" ? countDescription : undefined
      }
      hint={
        countDescription ? `${screen.label} · ${countDescription}` : undefined
      }
      instant
      selectedIndicator={
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-0.5 bg-(--row-selected-bar)"
          data-sidebar-selected-bar
        />
      }
      onSelect={() => handleScreenChange(screen.id)}
    >
      {isRail ? (
        screen.count !== null ? (
          <ScreenCountBadge
            count={screen.count}
            kind={screen.countKind}
            markerOnly
            noun={screen.countNoun}
          />
        ) : null
      ) : (
        <ExpandedDestinationCount screen={screen} />
      )}
    </SidebarDestination>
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
