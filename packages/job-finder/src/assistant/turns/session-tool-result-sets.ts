import { type SessionHostContext } from "../session-state/session-host-state";
import { type AssistantResultSet } from "@nestor/contracts";
import { type AssistantTurnSession } from "./tool-kit";

export function turnResultSetTools(
  this: Pick<SessionHostContext, "createId" | "now" | "repository">,
  conversationId: string,
): Pick<
  AssistantTurnSession,
  "createResultSet" | "getResultSet" | "listResultSets" | "saveResultSet"
> {
  return {
    createResultSet: async (input) => {
      const resultSet: AssistantResultSet = {
        id: this.createId("result_set"),
        conversationId,
        kind: input.kind,
        label: input.label.slice(0, 200),
        itemIds: [...input.itemIds].slice(0, 3000),
        source: input.source,
        coverage: input.coverage ?? null,
        pageItems: [...(input.pageItems ?? [])].slice(0, 500),
        pageUrl: input.pageUrl ?? null,
        createdAt: this.now(),
      };
      await this.repository.upsertResultSet(resultSet);
      return resultSet;
    },
    getResultSet: async (id) => {
      const found = await this.repository.getResultSet(id);
      return found && found.conversationId === conversationId ? found : null;
    },
    listResultSets: () => this.repository.listResultSets(conversationId),
    saveResultSet: (resultSet) => this.repository.upsertResultSet(resultSet),
  };
}
