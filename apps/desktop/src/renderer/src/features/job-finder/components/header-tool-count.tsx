import { cn } from "@renderer/lib/cn";

import {
  HEADER_TOOL_COUNT_ATTENTION_CLASS,
  HEADER_TOOL_COUNT_NEUTRAL_CLASS,
  HEADER_TOOL_COUNT_SLOT_CLASS,
  HEADER_TOOL_INLINE_COUNT_CLASS,
  formatHeaderToolCount,
} from "./header-tool";

/**
 * A header tool's count: a pill in the button's own row, after the label (or
 * after the icon when the label folds away), so it never covers the icon.
 * The pill sits in a fixed slot that stays in place when the count is zero, so
 * a count appearing, disappearing or going from 9 to 10 never moves the
 * header's other tools sideways.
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
  return (
    <span
      aria-hidden="true"
      className={HEADER_TOOL_COUNT_SLOT_CLASS}
      data-header-tool-count-slot
    >
      {props.count > 0 ? (
        <span
          className={cn(HEADER_TOOL_INLINE_COUNT_CLASS, toneClass)}
          data-header-tool-count={props.tone}
        >
          {formatHeaderToolCount(props.count)}
        </span>
      ) : null}
    </span>
  );
}
