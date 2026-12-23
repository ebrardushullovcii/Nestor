import type { LiveTurn } from "@nestor/contracts";
import { isKeyFailure } from "@nestor/live-assistant";
import { useLiveValue } from "../state/live-store";

/** Why there is no answer. Nothing once the key it failed for is another. */
export function useTurnFailure({ status, error, createdAt }: LiveTurn) {
  const changedAt = useLiveValue((view) => view.status.aiChangedAt);
  if (status !== "failed") return null;
  if (changedAt && createdAt < changedAt && isKeyFailure(error)) return null;
  return error ?? "The answer failed.";
}
