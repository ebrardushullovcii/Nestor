import { cn } from "@renderer/lib/cn";

import {
  HEADER_TOOL_COUNT_ATTENTION_CLASS,
  HEADER_TOOL_COUNT_NEUTRAL_CLASS,
  HEADER_TOOL_COUNT_OVERLAY_CLASS,
  HEADER_TOOL_COUNT_SLOT_CLASS,
  HEADER_TOOL_INLINE_COUNT_CLASS,
  formatHeaderToolCount,
} from "./header-tool";

/**
 * A header tool's count: a pill in the button's own row, after the label (or
 * after the icon when the label folds away), so it never covers the icon.
 * The pill sits in a fixed slot that stays in place when the count is zero, so
 * a count appearing, disappearing or going from 9 to 10 never moves the
 * header's other tools sideways; a two-digit pill overlays the slot's end
 * padding instead of widening it.
 * The figure is announced through the button's own name, never twice.
 */
export function HeaderToolCount(props: {
  count: number;
  tone: "neutral" | "attention";
}) {
  const toneClass =
    props.tone === "attention"
      ? HEADER_TOOL_COUNT_ATTENTION_CLASS
      : HEADER_TOOL_COUNT_NEUTRAL_CLASS;
  const figure = props.count > 0 ? formatHeaderToolCount(props.count) : null;
  return (
    <span
      aria-hidden="true"
      className={HEADER_TOOL_COUNT_SLOT_CLASS}
      data-header-tool-count-slot
    >
      {figure !== null ? (
        <span
          className={cn(
            HEADER_TOOL_INLINE_COUNT_CLASS,
            toneClass,
            figure.length <= 2 && HEADER_TOOL_COUNT_OVERLAY_CLASS,
          )}
          data-header-tool-count={props.tone}
        >
          {figure}
        </span>
      ) : null}
    </span>
  );
}
