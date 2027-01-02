import { type LiveTurn, type SessionHostContext } from "./session-host-state";
import {
  type AssistantChangeReceipt,
  type AssistantMessage,
  type AssistantMessagePart,
  type AssistantResolveProposalInput,
  type AssistantUndoChangeResult,
  type ProfileCopilotPatchOperation,
} from "@nestor/contracts";
import { type AssistantTurnSession } from "../turns/tool-kit";

export const sessionChanges = {
  // ---------------------------------------------------------------------------
  // Proposals and undo
  // ---------------------------------------------------------------------------
  resolveProposal(
    input: AssistantResolveProposalInput,
  ): Promise<AssistantMessage> {
    const key = `${input.conversationId}:${input.proposalId}`;
    const existing = this.resolvingProposals.get(key);
    if (existing) return existing;
    const work = this.resolveProposalOnce(input);
    this.resolvingProposals.set(key, work);
    void work
      .finally(() => this.resolvingProposals.delete(key))
      .catch(() => undefined);
    return work;
  },

  async resolveProposalOnce(
    input: AssistantResolveProposalInput,
  ): Promise<AssistantMessage> {
    let afterConfirmation: (() => Promise<unknown>) | null = null;
    const message = await this.repository.getMessage(input.messageId);
    const { proposalMessage, index, part } = locateProposal(message, input);
    if (part.status !== "pending") return proposalMessage;
    const extraParts: AssistantMessagePart[] = [];
    if (input.action === "reject") {
      if (part.source.store === "profile_copilot") {
        for (const groupId of part.source.patchGroupIds) {
          await this.service.rejectProfileCopilotPatchGroup(groupId);
        }
      } else {
        const proposal = await this.repository.getProposal(part.proposalId);
        if (proposal) {
          await this.repository.upsertProposal({
            ...proposal,
            status: "rejected",
            resolvedAt: this.now(),
          });
        }
      }
    } else if (part.source.store === "profile_copilot") {
      for (const groupId of part.source.patchGroupIds) {
        await this.service.applyProfileCopilotPatchGroup(groupId);
      }
    } else {
      const proposal = await this.repository.getProposal(part.proposalId);
      if (!proposal) throw new Error("That proposal is gone.");
      const chosen = proposal.items.filter(
        (item) => !input.itemIds?.length || input.itemIds.includes(item.id),
      );
      const session = this.detachedSession(
        input.conversationId,
        proposalMessage.id,
      );
      if (proposal.kind === "job_finder_action") {
        if (proposal.status !== "pending") return proposalMessage;
        const [resolvedPorts, { executeRegisteredAssistantAction }] =
          await Promise.all([
            this.resolveHostPorts(),
            import("../tools/registered-action-tools"),
          ]);
        for (const item of chosen) {
          const work = () =>
            executeRegisteredAssistantAction(
              item.payload,
              {
                service: this.service,
                ports: resolvedPorts,
                session,
              },
              true,
            );
          const payload = item.payload as { actionId?: string };
          if (payload.actionId === "reset-workspace") {
            afterConfirmation = work;
            continue;
          }
          requireAccepted(await work());
        }
      } else if (proposal.kind === "profile_operations") {
        const result = await this.service.applyAssistantProfileOperations({
          operations: chosen.map(
            (item) => item.payload as ProfileCopilotPatchOperation,
          ),
          summary: proposal.summary,
          messageId: proposalMessage.id,
        });
        const entries = result.changes.flatMap((change) =>
          change.entries.map((entry) => ({
            ...entry,
            path: [change.target, ...entry.path],
          })),
        );
        if (entries.length > 0) {
          const recorded = await session.recordChange({
            target: result.changes[0]!.target,
            targetId: null,
            summary: proposal.summary,
            entries,
          });
          extraParts.push(recorded.part);
        }
      }
      await this.repository.upsertProposal({
        ...proposal,
        status: "applied",
        resolvedAt: this.now(),
      });
    }
    const updated = resolvedProposalMessage({
      message: proposalMessage,
      index,
      part,
      input,
      extraParts,
      now: () => this.now(),
    });
    await this.repository.upsertMessage(updated);
    await this.emit(input.conversationId, null, {
      type: "message_updated",
      message: updated,
    });
    this.ports.publishWorkspaceUpdate();
    // Reset and restore replace this conversation; finish its confirmation first.
    if (afterConfirmation) {
      try {
        const result = (await afterConfirmation()) as {
          status?: string;
          summary?: string;
        };
        if (result.status === "refused") throw new Error(result.summary);
      } catch (error) {
        // A failed replacement keeps the original conversation and its retry card.
        if (await this.repository.getMessage(proposalMessage.id)) {
          const proposal = await this.repository.getProposal(part.proposalId);
          if (proposal)
            await this.repository.upsertProposal({
              ...proposal,
              status: "pending",
              resolvedAt: null,
            });
          await this.repository.upsertMessage(proposalMessage);
          await this.emit(input.conversationId, null, {
            type: "message_updated",
            message: proposalMessage,
          });
        }
        throw error;
      }
    }
    return updated;
  },

  async undoChange(
    conversationId: string,
    receiptId: string,
    context?: AssistantMessage["context"],
  ): Promise<AssistantUndoChangeResult> {
    const session = {
      ...this.detachedSession(conversationId, null),
      context: context ?? null,
    };
    const [resolvedPorts, { undoReceipt }] = await Promise.all([
      this.resolveHostPorts(),
      import("../tools"),
    ]);
    const result = await undoReceipt(
      { service: this.service, session, ports: resolvedPorts },
      receiptId,
    );
    // The model did not see the card press; tell it, so later turns do not
    // explain the change away or build on the undone text.
    await this.repository.appendTranscript(conversationId, "person_undo", [
      {
        role: "user",
        content: `[Job Finder, not the person] The person pressed Undo on the change "${result.receipt.summary}". Result: ${result.message}`,
      },
    ]);
    return { receipt: result.receipt, message: result.message };
  },

  async syncChangeCard(receipt: AssistantChangeReceipt): Promise<void> {
    if (!receipt.messageId) return;
    const message = await this.repository.getMessage(receipt.messageId);
    if (!message) return;
    let changed = false;
    const parts = message.parts.map((part) => {
      if (
        (part.type === "change" || part.type === "added_sources") &&
        part.receiptId === receipt.id &&
        part.status !== receipt.status
      ) {
        changed = true;
        return { ...part, status: receipt.status };
      }
      return part;
    });
    if (!changed) return;
    const updated: AssistantMessage = {
      ...message,
      parts,
      updatedAt: this.now(),
    };
    await this.repository.upsertMessage(updated);
    await this.emit(message.conversationId, null, {
      type: "message_updated",
      message: updated,
    });
  },

  /** A session for actions the person takes from a message (Undo, Accept). */
  detachedSession(
    conversationId: string,
    messageId: string | null,
  ): AssistantTurnSession {
    const controller = new AbortController();
    const fake: LiveTurn = {
      turn: {
        id: "detached",
        conversationId,
        trigger: "message",
        sourceMessageId: null,
        status: "running",
        generation: 0,
        startedAt: this.now(),
        endedAt: null,
        model: null,
        usage: null,
        error: null,
        planId: null,
      },
      controller,
      generation: 0,
      replyMessageId: messageId ?? "detached",
      draftText: "",
      attempt: 0,
      activity: null,
      lastSignalAt: Date.now(),
      stallTimer: null,
      stallShown: false,
      modelCallInFlight: false,
      lease: null,
      sourceMessage: null,
      answeringPerson: false,
      outputs: { parts: [], endTurn: null, activity: [], touched: [] },
      lastPersistedDraftAt: 0,
      runsStarted: [],
    };
    return this.createTurnSession(fake, {
      name: "detached",
      scripted: true,
      capabilities: {
        contextWindowTokens: 1,
        reservedOutputTokens: 1,
        images: false,
      },
      createModel: () => {
        throw new Error("No model in a detached session.");
      },
      summarize: null,
    });
  },
} satisfies ThisType<
  Pick<
    SessionHostContext,
    | "createTurnSession"
    | "detachedSession"
    | "emit"
    | "now"
    | "ports"
    | "repository"
    | "resolveHostPorts"
    | "resolveProposalOnce"
    | "resolvingProposals"
    | "service"
  >
>;

function locateProposal(
  message: AssistantMessage | null,
  input: AssistantResolveProposalInput,
) {
  if (!message || message.conversationId !== input.conversationId) {
    throw new Error("That message is gone.");
  }
  const index = message.parts.findIndex(
    (part) => part.type === "proposal" && part.proposalId === input.proposalId,
  );
  const part = message.parts[index];
  if (!part || part.type !== "proposal")
    throw new Error("That proposal is gone.");

  return { proposalMessage: message, index, part };
}
function requireAccepted(result: { status?: string; summary?: string }) {
  if (result.status === "refused") throw new Error(result.summary);
}
function resolvedProposalMessage({
  message,
  index,
  part,
  input,
  extraParts,
  now,
}: {
  message: AssistantMessage;
  index: number;
  part: ReturnType<typeof locateProposal>["part"];
  input: AssistantResolveProposalInput;
  extraParts: AssistantMessagePart[];
  now: () => string;
}): AssistantMessage {
  const parts = [...message.parts];
  parts[index] = {
    ...part,
    status: input.action === "accept" ? "applied" : "rejected",
  };
  return {
    ...message,
    parts: [...parts, ...extraParts].slice(0, 60),
    updatedAt: now(),
  };
}
