import type {
  AgentLoopMessage,
  SupersededRewrite,
} from "@nestor/agent-runtime";
import type { SearchRun } from "./search-run";

/**
 * The agent that searches one site for jobs, and the agent that checks a
 * source: the same loop with the same tools and a different goal.
 *
 * It browses with the ordinary powers a person has, saves what it finds, is
 * told what was new and what it already had, and decides when the source is
 * done. Repeated bot-check interstitials are facts handed to the model;
 * job details always come from the model reading the page (extract_jobs),
 * never from a scraper.
 */

/**
 * Dynamic working-context threshold for folding older turns into exact
 * readable `read_context_history` archives: ~85% of the active model's
 * context window (e.g. ~633K chars for a 196K-token model), with a safe 64K
 * fallback when the window is unknown (ADR 0079: never cap far below the
 * model's actual window).
 */
const DEFAULT_SEARCH_CONTEXT_WINDOW_TOKENS = 64_000;

const SEARCH_COMPACTION_CHARS_PER_TOKEN = 3.8;

const SEARCH_COMPACTION_WINDOW_RATIO = 0.85;

/**
 * Cache-friendly checkpoint batch threshold for folding superseded search
 * page views and consumed payloads into compact lossless-fact receipts.
 * Keeps the prefix strictly append-only between checkpoints while preventing
 * superseded DOM snapshots from accumulating to 256K+ chars (67k–226k tokens).
 */
export const SEARCH_SUPERSEDED_CONTENT_BATCH_CHARS = 48_000;

export function computeSearchCompactionMaxChars(
  modelContextWindowTokens?: number,
): number {
  const windowTokens =
    typeof modelContextWindowTokens === "number" &&
    Number.isFinite(modelContextWindowTokens) &&
    modelContextWindowTokens > 0
      ? modelContextWindowTokens
      : DEFAULT_SEARCH_CONTEXT_WINDOW_TOKENS;
  return Math.max(
    1,
    Math.floor(
      windowTokens *
        SEARCH_COMPACTION_CHARS_PER_TOKEN *
        SEARCH_COMPACTION_WINDOW_RATIO,
    ),
  );
}

/**
 * Minimum size for folding an already-consumed `read_context_part` or
 * `read_page_api` raw tool result from an earlier turn into a compact receipt
 * while keeping the current turn's active part and small summaries intact.
 */
const CONSUMED_PAYLOAD_FOLD_MIN_CHARS = 8_000;

const CONSUMED_API_FOLD_MARKER = "[Consumed read_page_api payload folded";

export function supersededConsumedSearchPayloads(
  messages: readonly AgentLoopMessage[],
): SupersededRewrite[] {
  let lastAssistantIndex = -1;
  const toolNameByCallId = new Map<string, string>();
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message?.role !== "assistant") continue;
    lastAssistantIndex = index;
    for (const call of message.toolCalls ?? []) {
      toolNameByCallId.set(call.id, call.function.name);
    }
  }
  if (lastAssistantIndex <= 0) return [];

  const rewrites: SupersededRewrite[] = [];
  for (let index = 0; index < lastAssistantIndex; index += 1) {
    const message = messages[index];
    if (
      message?.role !== "tool" ||
      message.content.length < CONSUMED_PAYLOAD_FOLD_MIN_CHARS
    ) {
      continue;
    }
    const toolName = toolNameByCallId.get(message.toolCallId);
    if (toolName === "read_context_part") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(message.content);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        continue;
      }
      const chunk = parsed as Record<string, unknown>;
      if (
        typeof chunk.id !== "string" ||
        typeof chunk.offset !== "number" ||
        typeof chunk.end !== "number" ||
        typeof chunk.totalChars !== "number" ||
        typeof chunk.text !== "string"
      ) {
        continue;
      }
      const nextOffset =
        typeof chunk.nextOffset === "number"
          ? String(chunk.nextOffset)
          : "null";
      rewrites.push({
        index,
        content: `[Consumed read_context_part payload folded: id=${JSON.stringify(chunk.id)}, chars ${chunk.offset}..${chunk.end} of ${chunk.totalChars}, nextOffset=${nextOffset}. Re-read with read_context_part if needed.]`,
      });
      continue;
    }
    if (
      toolName === "read_page_api" &&
      !message.content.includes(CONSUMED_API_FOLD_MARKER)
    ) {
      if (message.content.startsWith("GET ")) {
        const lines = message.content.split("\n");
        const headerLines: string[] = [];
        for (const line of lines.slice(0, 3)) {
          if (
            headerLines.length === 0 ||
            line.startsWith("Content type:") ||
            line.startsWith("Redirect location:")
          ) {
            headerLines.push(line);
          } else {
            break;
          }
        }
        rewrites.push({
          index,
          content: [
            ...headerLines,
            `${CONSUMED_API_FOLD_MARKER} (${message.content.length} chars raw response). Re-read with read_page_api if needed.]`,
          ].join("\n"),
        });
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(message.content);
      } catch {
        parsed = null;
      }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const summary = parsed as Record<string, unknown>;
        const compactSummary = Object.fromEntries(
          [
            "url",
            "status",
            "statusText",
            "contentType",
            "redirectLocation",
            "totalBytes",
            "totalChars",
            "collection",
            "itemCount",
            "postingCollections",
            "read_context_part",
          ]
            .filter((key) => summary[key] !== undefined)
            .map((key) => [key, summary[key]]),
        );
        rewrites.push({
          index,
          content: `${JSON.stringify(compactSummary)}\n${CONSUMED_API_FOLD_MARKER} (${message.content.length} chars). Re-read with read_context_part or read_page_api if needed.]`,
        });
      } else {
        rewrites.push({
          index,
          content: `${CONSUMED_API_FOLD_MARKER} (${message.content.length} chars raw response). Re-read with read_page_api if needed.]`,
        });
      }
    }
  }
  return rewrites;
}

function mergeSupersededRewrites(
  primary: readonly SupersededRewrite[],
  extra: readonly SupersededRewrite[],
): SupersededRewrite[] {
  if (extra.length === 0) return [...primary];
  if (primary.length === 0) return [...extra];
  const seen = new Set(primary.map((entry) => entry.index));
  return [...primary, ...extra.filter((entry) => !seen.has(entry.index))].sort(
    (left, right) => left.index - right.index,
  );
}

/**
 * Preferred UTF-16 character chunk size for lossless `read_context_part`
 * snapshots (such as large `read_page_api` responses and hidden-control dumps).
 * Sized so ~100 KB API responses read in 1-2 turns instead of 13 while
 * `createContextParts` still clamps to the active model window and halves on
 * provider input-limit recovery.
 */
export const SEARCH_CONTEXT_PART_CHARS = 112_000;

export function supersededContent(
  run: SearchRun,
  messages: readonly AgentLoopMessage[],
) {
  return mergeSupersededRewrites(
    run.views.supersededContent(messages),
    supersededConsumedSearchPayloads(messages),
  );
}
