import {
  LIVE_KEY_PLACE,
  LIVE_KEY_REFUSED,
  type LiveTurn,
} from "@nestor/contracts";
import { isKeyFailure } from "@nestor/live-assistant";
import type { LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";

type Failed = Pick<LiveTurn, "status" | "error" | "createdAt">;

/** It failed for a missing or refused key, and the key is another one since. */
const isOver = ({ error, createdAt }: Failed, changedAt: string | undefined) =>
  !!changedAt && createdAt < changedAt && isKeyFailure(error);

/** The newest answer failed for its key, and so would the next one. */
export const keyFails = ({ turns, status }: LiveViewState) => {
  const newest = turns.at(-1);
  return (
    newest?.status === "failed" &&
    isKeyFailure(newest.error) &&
    !isOver(newest, status.aiChangedAt)
  );
};

/** Why there is no answer, and whether that is put right since. */
export function useTurnFailure(turn: Failed) {
  const changedAt = useLiveValue((view) => view.status.aiChangedAt);
  if (turn.status !== "failed") return null;
  const error = turn.error ?? "The answer failed.";
  if (isOver(turn, changedAt))
    return {
      text: error.endsWith(LIVE_KEY_REFUSED)
        ? "This wasn’t answered. The old key was refused."
        : "This wasn’t answered. No AI was set up.",
      over: true,
    };
  // The button below goes there.
  return { text: error.replace(LIVE_KEY_PLACE, ""), over: false };
}
