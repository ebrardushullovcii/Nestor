import type { connectAssistantMcp } from "../mcp";
import type { AssistantTurnSession } from "./tool-kit";
import { toConversationTool } from "./tool-kit";
import type { buildAssistantToolCatalog as BuildAssistantCatalog } from "../tools";
import { type AssistantHostPorts } from "./tool-contracts";
import { type LiveTurn, type SessionHostContext } from "../session-state/session-host-state";
import {
  assistantModelToolDefinition,
  assistantToolGroupValues,
} from "./tool-kit";

export function turnToolCatalog(
  this: Pick<SessionHostContext, "options">,
  {
    live,
    resolvedPorts,
    buildAssistantToolCatalog,
  }: {
    live: LiveTurn;
    resolvedPorts: AssistantHostPorts;
    buildAssistantToolCatalog: typeof BuildAssistantCatalog;
  },
) {
  const catalogMode = this.options.catalogMode ?? "grouped";
  const loadedToolNames = new Set<string>();
  const catalogOptions = {
    commands: resolvedPorts.commands ?? [],
    mode: catalogMode,
    browserAvailable: Boolean(resolvedPorts.browser),
    screen: live.sourceMessage?.context?.screen ?? null,
    onLoadToolNames: (names: readonly string[]) => {
      for (const name of names) loadedToolNames.add(name);
    },
  };
  const allTools = buildAssistantToolCatalog({
    ...catalogOptions,
    loadedGroups: assistantToolGroupValues,
  });
  return { allTools, catalogOptions, loadedToolNames };
}

export function turnToolDefinitions(
  buildAssistantToolCatalog: typeof BuildAssistantCatalog,
  { catalogOptions, loadedToolNames }: ReturnType<typeof turnToolCatalog>,
) {
  const definitions = () =>
    buildAssistantToolCatalog({
      ...catalogOptions,
      loadedToolNames: [...loadedToolNames],
    }).map(assistantModelToolDefinition);

  return definitions;
}

export function turnConversationTools(
  this: Pick<SessionHostContext, "service" | "withOperationRecord">,
  {
    mcp,
    resolvedPorts,
    session,
    live,
  }: {
    mcp: Awaited<ReturnType<typeof connectAssistantMcp>>;
    resolvedPorts: AssistantHostPorts;
    session: AssistantTurnSession;
    live: LiveTurn;
  },
) {
  return mcp.tools.map((definition) =>
    this.withOperationRecord(
      toConversationTool(
        definition,
        { service: this.service, ports: resolvedPorts, session },
        live.outputs,
      ),
      live,
      definition.effect,
    ),
  );
}
