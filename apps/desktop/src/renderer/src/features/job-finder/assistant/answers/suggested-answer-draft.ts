import { useState } from "react";
import type {
  AssistantAnswerReview,
  AssistantMessagePart,
} from "@nestor/contracts";
import { draftField } from "../../job-sites/openings/opening-draft";
import { restoredReview, watchReview, type ReviewAddress } from "./card-review";

type Card = Extract<AssistantMessagePart, { type: "suggested_answers" }>;

function createDraft(part: Card, address?: ReviewAddress) {
  const value = restoredReview(part);
  const saved = value?.type === "suggested_answers" ? value : undefined;
  const selected = draftField(new Set(saved?.selected));
  const edits = draftField(new Map(saved?.edits));
  const batches = draftField<AssistantAnswerReview["batches"]>(
    saved?.batches ?? [],
  );
  return {
    selected,
    edits,
    batches,
    busy: draftField(false),
    notice: draftField<string | null>(null),
    error: draftField<string | { key: string; message: string } | null>(null),
    storage:
      address &&
      watchReview(
        part,
        () => ({
          type: "suggested_answers",
          ...address,
          selected: [...selected.read()],
          edits: [...edits.read()],
          batches: batches.read(),
        }),
        [selected, edits, batches],
      ),
  };
}

// Share pending actions with returning mounts. On restart only the choices
// and receipts return, never the live questions that authorized a selection.
const reviews = new Map<string, Map<string, ReturnType<typeof createDraft>>>();

export function forgetAnswerReviews(conversationId: string) {
  reviews.delete(conversationId);
}

export function useAnswerDraft(
  part: Card,
  address?: ReviewAddress,
  cardId?: string,
) {
  const [draft] = useState(
    () =>
      (address && cardId && reviews.get(address.conversationId)?.get(cardId)) ||
      createDraft(part, address),
  );
  function remember() {
    if (!address || !cardId) return;
    const cards =
      reviews.get(address.conversationId) ??
      new Map<string, ReturnType<typeof createDraft>>();
    cards.set(cardId, draft);
    reviews.set(address.conversationId, cards);
  }
  return { draft, remember };
}
