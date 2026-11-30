import { cn } from "@renderer/lib/cn";

import {
  HEADER_TOOL_COUNT_ATTENTION_CLASS,
  HEADER_TOOL_COUNT_NEUTRAL_CLASS,
  HEADER_TOOL_INLINE_COUNT_CLASS,
  formatHeaderToolCount,
} from "./header-tool";

/**
 * A header tool's count: a pill in the button's own row, after the label (or
 * after the icon when the label folds away), so it never covers the icon.
 * The figure is announced through the button's own name, never twice.
 */
export function HeaderToolCount(props: {
  count: number;
  tone: "neutral" | "attention";
}) {
  if (props.count <= 0) return null;
  const toneClass =
    props.tone === "attention"
      ? HEADER_TOOL_COUNT_ATTENTION_CLASS
      : HEADER_TOOL_COUNT_NEUTRAL_CLASS;
  return (
    <span
      aria-hidden="true"
      className={cn(HEADER_TOOL_INLINE_COUNT_CLASS, toneClass)}
      data-header-tool-count={props.tone}
    >
      {formatHeaderToolCount(props.count)}
    </span>
  );
}
