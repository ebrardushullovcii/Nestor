import type {
  AssistantCardReview,
  AssistantConversationView,
  AssistantMessagePart,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { draftField, useDraftField } from "../../job-sites/openings/opening-draft";

export type ReviewAddress = Pick<
  AssistantCardReview,
  "conversationId" | "messageId" | "partIndex"
>;

// Keep UI state out of the Assistant's messages. A later message replacement
// gets a new part object and cannot inherit the earlier card's selection.
const restored = new WeakMap<AssistantMessagePart, AssistantCardReview>();

export function restoreCardReviews(
  view: Pick<AssistantConversationView, "cardReviews" | "messages">,
) {
  if (!view.cardReviews?.length) return;
  const messages = new Map(view.messages.map((m) => [m.id, m]));
  for (const review of view.cardReviews) {
    const message = messages.get(review.messageId);
    const part = message?.parts[review.partIndex];
    if (
      message?.conversationId === review.conversationId &&
      part?.type === review.type
    )
      restored.set(part, review);
  }
}

export function restoredReview(part: AssistantMessagePart) {
  return restored.get(part);
}

// Each review owns its save, even if switching conversations unmounts its
// editor. Coalesce simultaneous changes and never race older writes.
export function watchReview(
  part: AssistantMessagePart,
  snapshot: () => AssistantCardReview,
  fields: { subscribe(listener: () => void): unknown }[],
) {
  const status = draftField<"idle" | "saving" | "saved" | "failed">(
    restored.has(part) ? "saved" : "idle",
  );
  let pending = false;
  let saving = false;
  async function flush() {
    while (pending) {
      pending = false;
      const review = snapshot();
      try {
        await window.nestor.assistant.saveCardReview(review);
        if (!pending) status.set("saved");
      } catch {
        if (!pending) status.set("failed");
      }
    }
    saving = false;
  }
  function enqueue() {
    pending = true;
    if (saving) return;
    saving = true;
    status.set("saving");
    queueMicrotask(() => void flush());
  }
  for (const field of fields) field.subscribe(enqueue);
  return { status, retry: enqueue };
}

export function ReviewStorageWarning({
  storage,
  savedHint,
}: {
  storage: ReturnType<typeof watchReview>;
  savedHint?: string | undefined;
}) {
  const [state] = useDraftField(storage.status);
  if (state === "saved" && savedHint)
    return (
      <p data-answer-draft className="text-sm text-foreground-muted">
        {savedHint}
      </p>
    );
  if (state !== "failed") return null;
  return (
    <p className="text-sm text-danger" role="alert">
      Couldn’t save this review on this device. Keep Nestor open to retain your
      changes.{" "}
      <Button variant="soft" size="sm" onClick={storage.retry}>
        Retry saving review
      </Button>
    </p>
  );
}
