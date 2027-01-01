import {
  parseToolArguments,
  type AgentLoopTool,
  type AgentLoopToolContext,
  type AgentLoopToolOutcome,
} from "@nestor/agent-runtime";
import { describeBrowserError } from "@nestor/contracts";

/** The small pieces every tool for a web page is made of. */

export function asNonBlank(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function ok(content: string, progress = false): AgentLoopToolOutcome {
  return { kind: "ok", content, progress };
}

interface PageToolText {
  name: string;
  description: string;
  properties?: Record<string, unknown>;
  required?: string[];
}

/** One tool: what the model is told about it, and what a call does. */
export function pageTool(
  { name, description, properties = {}, required }: PageToolText,
  run: (
    args: Record<string, unknown>,
    context: AgentLoopToolContext,
  ) => AgentLoopToolOutcome | Promise<AgentLoopToolOutcome>,
): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name,
        description,
        parameters: {
          type: "object",
          properties,
          ...(required ? { required } : {}),
        },
      },
    },
    execute: async (raw, context) => run(parseToolArguments(raw), context),
  };
}

export const ONE_ELEMENT = {
  ref: {
    type: "string",
    description: "Optional handle of one element. Omit for the whole page.",
  },
};

const DIRECTIONS = ["down", "up", "top", "bottom"] as const;
export const SCROLL_DIRECTION = {
  direction: { type: "string", enum: [...DIRECTIONS] },
};

export function scrollDirection(args: Record<string, unknown>) {
  const requested = asNonBlank(args.direction);
  return DIRECTIONS.find((entry) => entry === requested) ?? "down";
}

export function waitMilliseconds(args: Record<string, unknown>): number {
  return typeof args.milliseconds === "number"
    ? Math.max(0, args.milliseconds)
    : 1_000;
}

/** A tool that fails because of the browser says so in the same words everywhere. */
export function withBrowserErrors(
  tools: readonly AgentLoopTool[],
  noAnswer: string,
): AgentLoopTool[] {
  return tools.map((tool) => ({
    ...tool,
    failureKind: "browser" as const,
    describeError:
      tool.describeError ??
      ((error: unknown) => describeBrowserError(error, noAnswer)),
  }));
}
