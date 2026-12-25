import {
  LIVE_KEY_PLACE,
  LIVE_KEY_REFUSED,
  LIVE_UNREACHED,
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

/** That company refused the key it has now. The failure begins with its name. */
export const keyRefused =
  (company: string) =>
  (view: LiveViewState): boolean =>
    keyFails(view) &&
    view.turns.at(-1)?.error === company + " " + LIVE_KEY_REFUSED;

/** An AI at an address they typed, which can be wrong, or a developer's own tool. */
const atOwnAddress = ({ settings: { answer }, status }: LiveViewState) =>
  !!status.answer.local ||
  [answer, answer.technical, answer.vision].some(
    (route) => route?.providerId === "custom",
  );

/**
 * Another key for a refused one, a first company, or the AI settings: they say
 * where the key of an own address is, but don't bring the internet back.
 */
function remedy(error: string, ownAddress: boolean) {
  if (error.endsWith(LIVE_KEY_REFUSED)) return ownAddress ? "settings" : "key";
  if (isKeyFailure(error)) return "company";
  return error !== LIVE_UNREACHED || ownAddress ? "settings" : null;
}

/**
 * Why there is no answer, whether that is put right since, and what can put it
 * right.
 */
export function useTurnFailure(turn: Failed) {
  const changedAt = useLiveValue((view) => view.status.aiChangedAt);
  const ownAddress = useLiveValue(atOwnAddress);
  if (turn.status !== "failed") return null;
  const error = turn.error ?? "The answer failed.";
  if (isOver(turn, changedAt))
    return {
      text: error.endsWith(LIVE_KEY_REFUSED)
        ? "This wasn’t answered. Your old AI key was refused."
        : "This wasn’t answered. No AI was set up.",
      over: true,
      refused: false,
      fix: null,
    };
  // The button below goes there.
  return {
    text: error.replace(LIVE_KEY_PLACE, ""),
    over: false,
    /** Asked again it would be refused again. */
    refused: error.endsWith(LIVE_KEY_REFUSED),
    fix: remedy(error, !!ownAddress),
  };
}
