import type {
  AgentLoopMessage,
  SupersededRewrite,
} from "@nestor/agent-runtime";
import type { ApplyViewHistory } from "./view-history";
import { formatSupersededApplyViewReceipt } from "./view-history";

const CONSUMED_PART_FOLD_MIN_CHARS = 8_000;

const SUPERSEDED_READ_TOOL_FOLD_MIN_CHARS = 4_000;

const SUPERSEDED_READ_TOOLS = new Set(["read_text", "inspect_pickers"]);

const ARCHIVE_READ_TOOLS = new Set([
  "read_context_part",
  "read_context_history",
]);

function indexAssistantToolCalls(messages: readonly AgentLoopMessage[]): {
  lastAssistantIndex: number;
  toolNameByCallId: Map<string, string>;
} {
  let lastAssistantIndex = -1;
  const toolNameByCallId = new Map<string, string>();
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages.at(index);
    if (message?.role !== "assistant") continue;
    lastAssistantIndex = index;
    for (const call of message.toolCalls ?? []) {
      toolNameByCallId.set(call.id, call.function.name);
    }
  }
  return { lastAssistantIndex, toolNameByCallId };
}

function isViewBearingMessage(
  message: AgentLoopMessage | undefined,
  toolNameByCallId: ReadonlyMap<string, string>,
): boolean {
  if (!message) return false;
  if (message.role === "user") return true;
  if (message.role !== "tool") return false;
  const toolName = toolNameByCallId.get(message.toolCallId);
  return !toolName || !ARCHIVE_READ_TOOLS.has(toolName);
}

/**
 * Returns the start index of the tool batch (owning assistant message) when
 * `messageIndex` is a tool result, or `messageIndex` itself for a user message.
 */
function owningBatchStartIndex(
  messages: readonly AgentLoopMessage[],
  messageIndex: number,
): number {
  const target = messages.at(messageIndex);
  if (target?.role !== "tool") return messageIndex;
  for (let index = messageIndex - 1; index >= 0; index -= 1) {
    const message = messages.at(index);
    if (message?.role === "tool") continue;
    return message?.role === "assistant" ? index : messageIndex;
  }
  return messageIndex;
}

function foldConsumedReadContextParts(
  messages: readonly AgentLoopMessage[],
  lastAssistantIndex: number,
  toolNameByCallId: ReadonlyMap<string, string>,
  rewrites: Map<number, string>,
): void {
  if (lastAssistantIndex <= 0) return;

  for (let index = 0; index < lastAssistantIndex; index += 1) {
    const message = messages.at(index);
    if (
      message?.role !== "tool" ||
      message.content.length < CONSUMED_PART_FOLD_MIN_CHARS
    ) {
      continue;
    }
    const toolName = toolNameByCallId.get(message.toolCallId);
    if (
      toolName !== "read_context_part" &&
      toolName !== "read_context_history"
    ) {
      continue;
    }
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
    if (toolName === "read_context_part") {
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
      rewrites.set(
        index,
        `[Consumed read_context_part payload folded: id=${JSON.stringify(chunk.id)}, chars ${chunk.offset}..${chunk.end} of ${chunk.totalChars}, nextOffset=${nextOffset}. Re-read with read_context_part if needed.]`,
      );
      continue;
    }
    if (
      typeof chunk.archive === "number" &&
      typeof chunk.totalMessages === "number"
    ) {
      rewrites.set(
        index,
        `[Consumed read_context_history payload folded: archive=${chunk.archive}, ${chunk.totalMessages} messages (${message.content.length} chars). Re-read with read_context_history if needed.]`,
      );
    }
  }
}

/**
 * Returns in-place rewrites for superseded historical page snapshots and
 * screenshots strictly preceding the current live epoch, plus consumed
 * large `read_context_part` payloads from earlier turns.
 */
export function supersededContent(
  views: ApplyViewHistory,
  messages: readonly AgentLoopMessage[],
): SupersededRewrite[] {
  const rewrites = new Map<number, string>();
  const screenshots = new Set<number>();
  const { lastAssistantIndex, toolNameByCallId } =
    indexAssistantToolCalls(messages);

  if (views.currentEpoch) {
    const latestView =
      views.currentEpoch.deltas.at(-1) ?? views.currentEpoch.base;
    let liveLatestIndex = -1;
    let liveBaseIndex = -1;
    // Scan only real observation-bearing messages (never assistant quotes
    // or read_context_part / read_context_history readbacks).
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages.at(index);
      if (!isViewBearingMessage(message, toolNameByCallId)) continue;
      if (latestView.text && message?.content.includes(latestView.text)) {
        liveLatestIndex = index;
      }
    }
    if (liveLatestIndex >= 0) {
      for (let index = 0; index <= liveLatestIndex; index += 1) {
        const message = messages.at(index);
        if (!isViewBearingMessage(message, toolNameByCallId)) continue;
        if (
          views.currentEpoch.base.text &&
          message?.content.includes(views.currentEpoch.base.text)
        ) {
          liveBaseIndex = index;
        }
      }
    }

    if (liveBaseIndex >= 0 && liveLatestIndex >= liveBaseIndex) {
      for (let i = 0; i < views.pendingEpochs.length; ) {
        const epoch = views.pendingEpochs.at(i);
        if (!epoch || epoch.id === views.currentEpoch.id) {
          i += 1;
          continue;
        }
        // Replace longest view texts first so a shorter delta cannot clip a full view.
        const epochViews = [epoch.base, ...epoch.deltas].sort(
          (a, b) => b.text.length - a.text.length,
        );
        let foundAny = false;
        for (const view of epochViews) {
          if (!view.text) continue;
          const receipt = formatSupersededApplyViewReceipt(view, latestView.id);
          if (view.text.length <= receipt.length) continue;
          for (let index = 0; index < liveBaseIndex; index += 1) {
            const message = messages.at(index);
            if (!isViewBearingMessage(message, toolNameByCallId)) continue;
            const content = rewrites.get(index) ?? message?.content ?? "";
            if (!content.includes(view.text)) continue;
            foundAny = true;
            rewrites.set(index, content.split(view.text).join(receipt));
          }
        }
        if (!foundAny) {
          views.pendingEpochs.splice(i, 1);
        } else {
          i += 1;
        }
      }

      // Fold screenshots only after the model has seen them AND a later
      // observation batch has superseded their screen (never fold images
      // from the newest tool batch or the same batch as liveBaseIndex),
      // unless an earlier screenshot on the same screen is provably
      // byte-identical to a newer live screenshot.
      const liveBaseBatchStart = owningBatchStartIndex(messages, liveBaseIndex);
      const screenshotFoldCutoff =
        lastAssistantIndex >= 0
          ? Math.min(liveBaseBatchStart, lastAssistantIndex)
          : liveBaseBatchStart;
      const seenLiveImageSets = new Set<string>();
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages.at(index);
        if (
          message?.role !== "tool" ||
          !message.images ||
          message.images.length === 0
        ) {
          continue;
        }
        if (index < screenshotFoldCutoff) {
          screenshots.add(index);
          const content = rewrites.get(index) ?? message.content;
          rewrites.set(
            index,
            `${content}\n[Screenshot folded: later page view ${latestView.id} replaced this page.]`,
          );
          continue;
        }
        if (
          ARCHIVE_READ_TOOLS.has(toolNameByCallId.get(message.toolCallId) ?? "")
        ) {
          continue;
        }
        const imageKey = JSON.stringify(
          message.images.map((image) => [image.label, image.dataUrl]),
        );
        if (
          seenLiveImageSets.has(imageKey) &&
          lastAssistantIndex >= 0 &&
          index < lastAssistantIndex
        ) {
          screenshots.add(index);
          const content = rewrites.get(index) ?? message.content;
          rewrites.set(
            index,
            `${content}\n[Screenshot folded: byte-identical image is already present in a newer live screenshot.]`,
          );
        } else {
          seenLiveImageSets.add(imageKey);
        }
      }

      // Fold large read_text / inspect_pickers results from strictly earlier
      // screens (losslessly archived via read_context_part by foldSupersededContent).
      const screenToolFoldCutoff =
        lastAssistantIndex >= 0
          ? Math.min(liveBaseBatchStart, lastAssistantIndex)
          : liveBaseBatchStart;
      for (let index = 0; index < screenToolFoldCutoff; index += 1) {
        if (rewrites.has(index)) continue;
        const message = messages.at(index);
        if (
          message?.role !== "tool" ||
          message.content.length < SUPERSEDED_READ_TOOL_FOLD_MIN_CHARS
        ) {
          continue;
        }
        const toolName = toolNameByCallId.get(message.toolCallId);
        if (!toolName || !SUPERSEDED_READ_TOOLS.has(toolName)) continue;
        rewrites.set(
          index,
          `[Superseded ${toolName} result (${message.content.length} chars) from an earlier screen folded; replaced by ${latestView.id}.]`,
        );
      }
    }
  }

  foldConsumedReadContextParts(
    messages,
    lastAssistantIndex,
    toolNameByCallId,
    rewrites,
  );

  return [...rewrites]
    .sort(([left], [right]) => left - right)
    .map(([index, content]) => ({
      index,
      content,
      ...(screenshots.has(index) ? { dropImages: true } : {}),
    }));
}
