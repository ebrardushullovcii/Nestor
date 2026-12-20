import { cn } from "@renderer/lib/cn";

import {
  HEADER_TOOL_CORNER_COUNT_CLASS,
  HEADER_TOOL_COUNT_ATTENTION_CLASS,
  HEADER_TOOL_COUNT_NEUTRAL_CLASS,
  HEADER_TOOL_INLINE_COUNT_CLASS,
  formatHeaderToolCount,
} from "./header-tool";

/**
 * A header tool's count. Inline (Needs you) sits after the label; corner
 * (Activity) anchors at the top-right edge of the button so dynamic background
 * counts never shift neighbouring header tools (`D4`) or leave an empty gap at
 * zero (`S1`).
 * The figure is announced through the button's own name, never twice.
 */
export function HeaderToolCount(props: {
  count: number;
  tone: "neutral" | "attention";
  placement?: "inline" | "corner";
}) {
  if (props.count <= 0) {
    return null;
  }
  const toneClass =
    props.tone === "attention"
      ? HEADER_TOOL_COUNT_ATTENTION_CLASS
      : HEADER_TOOL_COUNT_NEUTRAL_CLASS;
  const placementClass =
    props.placement === "corner"
      ? HEADER_TOOL_CORNER_COUNT_CLASS
      : HEADER_TOOL_INLINE_COUNT_CLASS;
  const figure = formatHeaderToolCount(props.count);
  return (
    <span
      aria-hidden="true"
      className={cn(placementClass, toneClass)}
      data-header-tool-count={props.tone}
    >
      {figure}
    </span>
  );
}
