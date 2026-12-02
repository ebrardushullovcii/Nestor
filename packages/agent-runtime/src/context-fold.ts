import type { AgentLoopMessage } from "./agent-loop";
import { contextMessageChars } from "./context-history";

/**
 * A rewrite of one earlier message the host has superseded: a page view the
 * model has since acted past, kept as a one-line receipt. `dropImages` also
 * folds a screenshot attached to that message.
 */
export interface SupersededRewrite {
  index: number;
  content: string;
  dropImages?: boolean;
}

function rewritten(
  message: AgentLoopMessage,
  rewrite: SupersededRewrite,
  note: string,
): AgentLoopMessage {
  const content = `${rewrite.content}${note}`;
  if (message.role === "tool" && rewrite.dropImages && message.images)
    return {
      role: "tool",
      toolCallId: message.toolCallId,
      content,
    };
  return { ...message, content };
}

function changes(message: AgentLoopMessage, rewrite: SupersededRewrite) {
  return (
    rewrite.content !== message.content ||
    (rewrite.dropImages === true &&
      message.role === "tool" &&
      Boolean(message.images?.length))
  );
}

function wireChars(message: AgentLoopMessage, escapeContent = false): number {
  return (
    contextMessageChars(message) +
    (escapeContent
      ? JSON.stringify(message.content).length - message.content.length
      : 0) +
    (message.role === "tool"
      ? (message.images ?? []).reduce(
          (sum, image) => sum + image.dataUrl.length,
          0,
        )
      : 0)
  );
}

/**
 * Once cumulative superseded content reaches this size, fold in one batch
 * even when the retained tail is larger so stale page views cannot grow
 * monotonically across long runs.
 */
const MAX_DEFERRED_SUPERSEDED_CHARS = 48_000;
/**
 * When multiple superseded views have accumulated, allow payback across
 * this many remaining turns rather than requiring single-turn payback.
 */
const MULTI_REWRITE_PAYBACK_TURNS = 3;

/**
 * Folds superseded content in one batch once the savings outweigh the
 * cache-rewrite cost (immediately on the next request, across a few turns
 * once multiple superseded views accumulate, or once cumulative superseded
 * content passes MAX_DEFERRED_SUPERSEDED_CHARS).
 *
 * A configured batch threshold instead waits until the superseded wire
 * content reaches that threshold. Each receipt names its exact archive.
 */
export function foldSupersededContent(
  messages: readonly AgentLoopMessage[],
  rewrites: readonly SupersededRewrite[],
  archive: (messages: AgentLoopMessage[]) => number | string,
  /** How many leading messages the previous model request sent. */
  sentBefore: number,
  /** A fixed batch threshold takes precedence over cache payback estimates. */
  batchChars?: number,
): AgentLoopMessage[] | null {
  const valid = rewrites.filter((rewrite) => {
    const message = messages[rewrite.index];
    return (
      message !== undefined &&
      message.role !== "system" &&
      changes(message, rewrite)
    );
  });
  if (!valid.length) return null;
  const preview = batchChars === undefined ? [...messages] : null;
  let freed = 0;
  for (const rewrite of valid) {
    const message = messages[rewrite.index]!;
    const next = rewritten(message, rewrite, "");
    freed +=
      wireChars(message, batchChars !== undefined) -
      wireChars(next, batchChars !== undefined);
    if (preview) preview[rewrite.index] = next;
  }
  if (batchChars !== undefined) {
    if (freed < batchChars) return null;
  } else if (preview) {
    const first = valid.reduce(
      (first, rewrite) => Math.min(first, rewrite.index),
      messages.length,
    );
    const resent = preview
      .slice(first, Math.max(first, sentBefore))
      .reduce((sum, message) => sum + wireChars(message), 0);
    const worthFolding =
      freed >= resent ||
      freed >= MAX_DEFERRED_SUPERSEDED_CHARS ||
      (valid.length >= 2 &&
        freed > 0 &&
        freed * MULTI_REWRITE_PAYBACK_TURNS >= resent);
    if (!worthFolding) return null;
  }
  const folded = [...messages];
  for (const rewrite of valid) {
    const message = messages[rewrite.index]!;
    const id = archive([message]);
    folded[rewrite.index] = rewritten(
      message,
      rewrite,
      typeof id === "number"
        ? ` [Exact earlier message: read_context_history archive ${id}.]`
        : ` [Exact earlier message: read_context_part(${JSON.stringify({ id, offset: 0 })}).]`,
    );
  }
  return folded;
}
