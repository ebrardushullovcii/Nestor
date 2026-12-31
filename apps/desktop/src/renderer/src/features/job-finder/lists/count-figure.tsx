import { cn } from "@renderer/lib/cn";
import { useEffect } from "react";

import { countText } from "./count-text";

const WIDTHS_KEY = "nestor.jobFinder.countWidths";

/** The last figure each slot showed, in characters, kept across launches. */
const slotWidths = readSlotWidths();

function readSlotWidths(): Map<string, number> {
  try {
    const saved: unknown = JSON.parse(
      window.localStorage.getItem(WIDTHS_KEY) ?? "{}",
    );
    return new Map(
      Object.entries(saved ?? {}).filter(
        (entry): entry is [string, number] => typeof entry[1] === "number",
      ),
    );
  } catch {
    return new Map();
  }
}

function rememberSlotWidth(slot: string, width: number) {
  if (slotWidths.get(slot) === width) return;
  slotWidths.set(slot, width);
  try {
    window.localStorage.setItem(
      WIDTHS_KEY,
      JSON.stringify(Object.fromEntries(slotWidths)),
    );
  } catch {
    // The width is only a layout hint.
  }
}

/**
 * A tab's or chip's count that never moves its neighbours when it lands.
 * "–" (not read yet) is narrower than the number that replaces it, so a
 * route entry nudged every tab after it 3–10 px. The figure sits in a slot at
 * least two digits wide (tabular figures, so 0–99 all fit), and the
 * placeholder of a slot that last showed a longer number keeps that width,
 * so the next visit or launch with "1,234" waiting moves nothing either.
 */
export function CountFigure(props: {
  /** Names the slot across mounts, e.g. "find-jobs:found". */
  slot: string;
  count: number;
  known: boolean;
  className?: string;
}) {
  const text = countText(props.count, props.known);
  const { known, slot } = props;
  useEffect(() => {
    if (known) rememberSlotWidth(slot, text.length);
  }, [known, slot, text.length]);
  const reserve = Math.max(
    2,
    props.known ? text.length : (slotWidths.get(props.slot) ?? 2),
  );
  return (
    <span
      className={cn("inline-block text-center tabular-nums", props.className)}
      data-count-figure
      style={{ minWidth: `${reserve}ch` }}
    >
      {text}
    </span>
  );
}
