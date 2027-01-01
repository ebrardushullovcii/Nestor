import { type LiveTurn, type SessionHostContext } from "../session-state/session-host-state";
import { buildChangePreview } from "../../shared/change-diff";
import {
  type AssistantChangeReceipt,
  type AssistantMessagePart,
} from "@nestor/contracts";
import { type AssistantTurnSession } from "./tool-kit";

/** A change card's title: the first sentence, kept short. */
function shortChangeTitle(summary: string): string {
  const first = summary.split(/(?<=[.!?])\s/u)[0]?.trim() ?? summary;
  return first.length > 90 ? `${first.slice(0, 87).trimEnd()}…` : first;
}

export function turnChangeTools(
  this: Pick<
    SessionHostContext,
    "createId" | "now" | "repository" | "syncChangeCard"
  >,
  live: LiveTurn,
  conversationId: string,
): Pick<
  AssistantTurnSession,
  | "recordChange"
  | "getReceipt"
  | "listReceipts"
  | "saveReceipt"
  | "createProposal"
> {
  return {
    recordChange: async (input) => {
      const receipt: AssistantChangeReceipt = {
        id: this.createId("assistant_receipt"),
        conversationId,
        messageId: live.replyMessageId,
        operationId: null,
        target: input.target,
        targetId: input.targetId,
        summary: input.summary,
        fieldLabels: [
          ...new Set(
            input.entries.map(
              (entry) => entry.label ?? entry.path.at(-1) ?? "value",
            ),
          ),
        ].slice(0, 60),
        entries: [...input.entries],
        ...(input.undoCommand ? { undoCommand: input.undoCommand } : {}),
        createdAt: this.now(),
        status: "applied",
        undoneAt: null,
        undoConflicts: [],
      };
      await this.repository.upsertChangeReceipt(receipt);
      const part: AssistantMessagePart = {
        type: "change",
        receiptId: receipt.id,
        target: receipt.target,
        targetId: receipt.targetId,
        summary: shortChangeTitle(receipt.summary),
        // A record added or removed says so on the card; "Changed" is only
        // for values edited in place.
        fields: [
          ...new Set(
            input.entries.map((entry) => {
              const label = entry.label ?? entry.path.at(-1) ?? "value";
              return (
                entry.kind === "insert"
                  ? `Added ${label}`
                  : entry.kind === "remove"
                    ? `Removed ${label}`
                    : label
              ).slice(0, 160);
            }),
          ),
        ].slice(0, 40),
        preview: buildChangePreview(input.entries),
        status: "applied",
        unsaved: false,
      };
      return { receipt, part };
    },
    getReceipt: async (id) => {
      const receipt = await this.repository.getChangeReceipt(id);
      return receipt && receipt.conversationId === conversationId
        ? receipt
        : null;
    },
    listReceipts: () => this.repository.listChangeReceipts(conversationId),
    saveReceipt: async (receipt) => {
      await this.repository.upsertChangeReceipt(receipt);
      // A card made earlier in this same turn is not stored yet.
      live.outputs.parts = live.outputs.parts.map((part) =>
        (part.type === "change" || part.type === "added_sources") &&
        part.receiptId === receipt.id
          ? { ...part, status: receipt.status }
          : part,
      );
      // The change card follows its receipt, whether the undo came from
      // the card or from the conversation ("undo that").
      await this.syncChangeCard(receipt);
    },
    createProposal: async (input) => {
      const proposal = {
        ...input,
        id: this.createId("assistant_proposal"),
        conversationId,
        messageId: live.replyMessageId,
        status: "pending" as const,
        createdAt: this.now(),
        resolvedAt: null,
      };
      await this.repository.upsertProposal(proposal);
      const part: AssistantMessagePart = {
        type: "proposal",
        proposalId: proposal.id,
        kind: proposal.kind,
        summary: proposal.summary,
        status: "pending",
        targetId: proposal.targetId,
        items: proposal.items.map((item) => ({
          id: item.id,
          label: item.label,
          detail: item.detail ?? null,
        })),
        source: {
          store: "assistant",
          legacyMessageId: null,
          patchGroupIds: [],
        },
      };
      return { proposal, part };
    },
  };
}
