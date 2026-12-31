import type {
  AgentLoopMessage,
  AgentLoopToolCall,
} from "@nestor/agent-runtime";

export interface Step {
  content?: string;
  toolCalls?: AgentLoopToolCall[];
}

let callCounter = 0;

export function call(
  name: string,
  args: Record<string, unknown>,
): AgentLoopToolCall {
  callCounter += 1;
  return {
    id: `scripted_call_${callCounter}`,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}

export function jsonOf(content: string): Record<string, unknown> | null {
  const line = content.split("\n").slice(1).join("\n");
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function findLast(
  messages: readonly AgentLoopMessage[],
  pattern: RegExp,
): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const match = pattern.exec(messages[index]!.content);
    if (match?.[1]) return match[1];
  }
  return null;
}

export function contextResultSet(
  context: string,
  which: "Rows the person ticked" | "Whole filtered set" | "Rows painted",
): string | null {
  const pattern = new RegExp(`${which}[^:]*: result set (\\S+) `, "u");
  return pattern.exec(context)?.[1] ?? null;
}

export interface ScriptedToolResult {
  name: string;
  content: string;
}
