import type { z, ZodTypeAny } from "zod";
import type { AssistantWorkspaceCommands } from "./workspace-commands";
import type { AssistantToolGroup } from "../turns/tool-kit";

type JobFinderActionSafety = "read" | "local" | "confirm" | "application";
export interface JobFinderActionContext {
  service: AssistantWorkspaceCommands;
  /** Desktop-owned operations, shared with the existing IPC handlers. */
  host?: (actionId: string, input: unknown) => Promise<unknown>;
}

export interface RegisteredJobFinderAction<R = unknown> {
  input: z.ZodType<unknown>;
  group: AssistantToolGroup;
  safety: JobFinderActionSafety;
  description: string;
  tool?: { name: string; custom?: boolean };
  run(value: unknown, context: JobFinderActionContext): Promise<R>;
}

export function action<S extends ZodTypeAny>(
  input: S,
  {
    group,
    safety,
    description,
  }: Pick<RegisteredJobFinderAction, "group" | "safety" | "description">,
  execute: (
    input: z.output<S>,
    context: JobFinderActionContext,
  ) => Promise<unknown>,
  tool?: { name: string; custom?: boolean },
): RegisteredJobFinderAction {
  return {
    input,
    group,
    safety,
    description,
    ...(tool ? { tool } : {}),
    run: (value: unknown, context: JobFinderActionContext) =>
      execute(input.parse(value) as z.output<S>, context),
  };
}

export function desktopAction<S extends ZodTypeAny>(
  id: string,
  input: S,
  {
    group,
    safety,
    description,
  }: Pick<RegisteredJobFinderAction, "group" | "safety" | "description">,
  tool?: { name: string; custom?: boolean },
) {
  return action(
    input,
    { group: group, safety: safety, description: description },
    async (value, context) => {
      if (!context.host) throw new Error("That desktop action is unavailable.");
      return context.host(id, value);
    },
    tool,
  );
}
