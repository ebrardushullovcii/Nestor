import { type SessionHostContext } from "../session-state/session-host-state";
import { type AssistantTurnSession } from "./tool-kit";

export function turnPlanTools(
  this: Pick<SessionHostContext, "repository" | "savePlan">,
  conversationId: string,
): Pick<AssistantTurnSession, "grants" | "plans"> {
  return {
    grants: {
      list: () => this.repository.listGrants(conversationId),
      save: (grant) => this.repository.upsertGrant(grant),
    },
    plans: {
      active: async () =>
        (
          await this.repository.listPlans({
            conversationId,
            status: "active",
          })
        )[0] ?? null,
      save: (plan) => this.savePlan(plan),
    },
  };
}
