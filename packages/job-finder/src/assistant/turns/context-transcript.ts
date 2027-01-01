import type { AgentLoopMessage } from "@nestor/agent-runtime";
import type { AssistantCheckpoint } from "@nestor/contracts";
import type { AssistantTranscriptItem } from "@nestor/db";
import { z } from "zod";

const StoredMessageSchema = z.union([
  z.object({ role: z.literal("user"), content: z.string() }),
  z.object({
    role: z.literal("assistant"),
    content: z.string(),
    toolCalls: z
      .array(
        z.object({
          id: z.string(),
          type: z.literal("function"),
          function: z.object({ name: z.string(), arguments: z.string() }),
        }),
      )
      .optional(),
    continuation: z
      .object({
        kind: z.enum(["reasoning_content", "message_content"]),
        route: z.string(),
        text: z.string(),
      })
      .optional(),
  }),
  z.object({
    role: z.literal("tool"),
    toolCallId: z.string(),
    content: z.string(),
  }),
]);

export function toModelMessage(
  item: AssistantTranscriptItem,
): AgentLoopMessage | null {
  const parsed = StoredMessageSchema.safeParse(item.message);
  return parsed.success ? (parsed.data as AgentLoopMessage) : null;
}

export function renderCheckpoint(checkpoint: AssistantCheckpoint): string {
  const section = (title: string, items: readonly string[]) =>
    items.length > 0 ? [`${title}:`, ...items.map((item) => `- ${item}`)] : [];
  return [
    "[Summary of the earlier part of this conversation. search_conversation finds the exact older messages.]",
    ...(checkpoint.goal ? [`Goal: ${checkpoint.goal}`] : []),
    ...section(
      "What the person asked for and corrected",
      checkpoint.activeInstructions.map((entry) => entry.text),
    ),
    ...section("Constraints", checkpoint.constraints),
    ...section(
      "Records involved",
      checkpoint.entities.map(
        (entity) =>
          `${entity.kind} ${entity.id}${entity.label ? ` (${entity.label})` : ""}`,
      ),
    ),
    ...section("Findings", checkpoint.findings),
    ...section("Unfinished", checkpoint.unfinishedSteps),
    ...section("Open questions", checkpoint.pendingQuestions),
  ].join("\n");
}

/** Finished turns need requests and receipts, not private reasoning or old
 * page snapshots. The full transcript remains available to history tools. */
export function completedTurnContext(
  items: readonly AssistantTranscriptItem[],
  activeTurnId: string,
  recover: boolean,
): AssistantTranscriptItem[] {
  const results = new Map<string, { summary: string; changes: string }>();
  for (const item of items) {
    const message = toModelMessage(item);
    if (message?.role === "tool") {
      const lines = message.content.split("\n");
      results.set(message.toolCallId, {
        summary: lines[0] ?? "",
        changes: lines.find((line) => line.startsWith('{"changes":')) ?? "",
      });
    }
  }
  return items.flatMap((item) => {
    if (item.turnId === activeTurnId) return [item];
    const message = toModelMessage(item);
    if (!message) return [];
    if (message.role === "tool") return [];
    if (message.role === "user")
      return [
        {
          ...item,
          message: {
            role: "user",
            content: message.content
              .replace(/<context>[\s\S]*?<\/context>/gu, "")
              .trim(),
          },
        },
      ];
    if (message.role === "assistant" && message.toolCalls?.length) {
      if (recover) {
        const changes = message.toolCalls.flatMap(
          (call) => results.get(call.id)?.changes || [],
        );
        return changes.length
          ? [
              {
                ...item,
                message: {
                  role: "assistant",
                  content: `[Saved change receipts]\n${changes.join("\n")}`,
                },
              },
            ]
          : [];
      }
      const receipts = message.toolCalls.map((call) => {
        const outcome = results.get(call.id);
        // A comparison is part of the visible reply. A follow-up such as
        // "add the last two" needs the original order and complete links.
        const args =
          call.function.name === "recommend_job_sources" ||
          call.function.name === "suggest_need_answers"
            ? call.function.arguments
            : call.function.arguments.slice(0, 1000);
        return `${call.function.name} ${args}: ${outcome?.summary ?? "No recorded result; check current state."}${outcome?.changes ? `\n${outcome.changes}` : ""}`;
      });
      return [
        {
          ...item,
          message: {
            role: "assistant",
            content: `[Earlier action receipts]\n${receipts.join("\n")}`,
          },
        },
      ];
    }
    return [
      { ...item, message: { role: "assistant", content: message.content } },
    ];
  });
}

export function compose({
  systemPrompt,
  checkpoint,
  tail,
  turnMessages,
  pinned = null,
  currentContext,
}: {
  systemPrompt: string;
  checkpoint: AssistantCheckpoint | null;
  tail: readonly AssistantTranscriptItem[];
  turnMessages: readonly AgentLoopMessage[];
  pinned?: string | null;
  currentContext: string | undefined;
}): AgentLoopMessage[] {
  const history = tail
    .map(toModelMessage)
    .filter((message): message is AgentLoopMessage => message !== null);
  // A stored tail must start at a person message so no tool result is orphaned.
  const start = history.findIndex((message) => message.role === "user");
  const messages: AgentLoopMessage[] = [
    { role: "system", content: systemPrompt },
    ...(checkpoint
      ? [
          {
            role: "user" as const,
            content: pinned
              ? `${renderCheckpoint(checkpoint)}\n\n${pinned}`
              : renderCheckpoint(checkpoint),
          },
        ]
      : pinned
        ? [{ role: "user" as const, content: pinned }]
        : []),
    ...(start > 0 ? history.slice(start) : start === 0 ? history : []),
    ...turnMessages,
  ];
  if (currentContext) {
    const at = messages.findLastIndex((message) => message.role === "user");
    const message = messages[at];
    if (message)
      messages[at] = {
        ...message,
        content: `${message.content.replace(/<context>[\s\S]*?<\/context>/gu, "").trim()}\n${currentContext}`,
      };
  }
  return messages;
}
