import { useEffect, useState } from "react";
import type { useAssistant } from "../../shared/tools/assistant-provider";
import { type AssistantPartActions } from "./assistant-part-actions";
import type { RecommendationDrafts } from "../sources/recommended-sources-draft";
import type { useAssistantConversation } from "../conversation/use-assistant-conversation";

export function useAssistantPartActions(
  conversation: ReturnType<typeof useAssistantConversation>,
  assistant: ReturnType<typeof useAssistant>,
  showScreen: (route: string) => Promise<void>,
) {
  const { state, undo, resolveProposal, answerQuestion } = conversation;
  const [recommendationDrafts] = useState<RecommendationDrafts>(
    () => new Map(),
  );
  useEffect(() => {
    const chats = new Set(state.conversations.map((chat) => chat.id));
    for (const [key, draft] of recommendationDrafts) {
      if (
        !chats.has(draft.conversationId) &&
        draft.conversationId !== state.conversationId
      )
        recommendationDrafts.delete(key);
    }
  }, [recommendationDrafts, state.conversations, state.conversationId]);

  const actions: AssistantPartActions = {
    recommendationDrafts,
    onUndo: async (receiptId) =>
      undo(
        receiptId,
        await assistant?.captureContext({ mentions: [], attachments: [] }),
      ),
    onRemoveSite: async (siteId) => {
      const bridge = window.nestor?.jobs;
      if (!bridge) return { status: "unavailable" };
      const result = await bridge.run("remove_site", { id: siteId });
      return result.removed
        ? { status: "removed", undoId: result.undoId }
        : { status: "already_removed" };
    },
    onUndoSiteChange: async (undoId) => {
      const bridge = window.nestor?.jobs;
      if (!bridge) return false;
      const result = await bridge.run("undo_site_change", { undoId });
      return result.changed > 0;
    },
    onReadSites: async (siteIds) => {
      const bridge = window.nestor?.jobs;
      if (!bridge) throw new Error("Could not read Job sites.");
      const checked = await Promise.all(
        siteIds.map((id) => bridge.run("get_site", { id })),
      );
      return new Map(
        checked.flatMap((site) =>
          site ? [[site.id, site.enabled] as const] : [],
        ),
      );
    },
    onResolveProposal: resolveProposal,
    onAnswer: (questionId, answer) => {
      if (!assistant) return;
      return assistant
        .captureContext({ mentions: [], attachments: [] })
        .then((context) => answerQuestion({ questionId, answer, context }));
    },
    onOpenRoute: (route) => void showScreen(route),
  };

  return actions;
}
