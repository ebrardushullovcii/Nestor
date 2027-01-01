import type { SiteSearchActions } from "../../shared/navigation/search-selected-sites";
import { type RecommendationDrafts } from "../sources/recommended-sources-draft";

/**
 * Compact results: a change summary with Undo, a small diff, rows that open
 * the real records, a question with its choices, a checklist. No big card
 * for every sentence.
 */

type AssistantSiteRemoveResult =
  | { status: "removed"; undoId: number | null }
  | { status: "already_removed" }
  | { status: "unavailable" };

export interface AssistantPartActions extends SiteSearchActions {
  recommendationDrafts?: RecommendationDrafts;
  onUndo: (receiptId: string) => Promise<string | null>;
  onRemoveSite?: (siteId: number) => Promise<AssistantSiteRemoveResult>;
  onUndoSiteChange?: (undoId: number) => Promise<boolean>;
  onResolveProposal: (input: {
    messageId: string;
    proposalId: string;
    action: "accept" | "reject";
  }) => Promise<void>;
  onAnswer: (questionId: string, answer: string) => void | Promise<void>;
}
