import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  type ReplyCheckPossibleMatch,
  type TrackerReplyChange,
} from "@nestor/contracts";
import {
  type SettledChange,
  type SettledMatch,
  changeKey,
} from "./reply-review-types";

import { measureRowHeight } from "./reply-review-rows";

export function replyChangeUndo({
  session,
  changeRefs,
  setBusy,
  setNotice,
  setSettledChanges,
  revision,
  setItems,
  setSettled,
  refresh,
  setError,
}: {
  session: RefObject<number>;
  changeRefs: RefObject<Map<string, HTMLLIElement>>;
  setBusy: (busy: boolean) => void;
  setNotice: (notice: string) => void;
  setSettledChanges: Dispatch<SetStateAction<Record<string, SettledChange>>>;
  revision: RefObject<number>;
  setItems: Dispatch<SetStateAction<TrackerReplyChange[] | null>>;
  setSettled: Dispatch<SetStateAction<Record<number, SettledMatch>>>;
  refresh: () => Promise<void>;
  setError: (error: string) => void;
}) {
  async function undo(change: TrackerReplyChange) {
    const started = session.current;
    const key = changeKey(change);
    const minHeight = measureRowHeight(changeRefs.current.get(key));
    setBusy(true);
    setNotice("");
    try {
      const { changed, skipped } = await window.nestor.tracker.run(
        "undo_tracker_change",
        { undoId: change.undoId, jobId: change.jobId },
      );
      if (started !== session.current) return;
      // Publish the successful Undo and replace its row with an inert settled
      // confirmation in place in the same render, even if the subscription's
      // list read is still in flight.
      const outcome: SettledChange["outcome"] = changed
        ? "undone"
        : skipped
          ? "kept_later"
          : "already_undone";
      setSettledChanges((current) => ({
        ...current,
        [key]: {
          change,
          outcome,
          skipped,
          ...(minHeight > 0 ? { minHeight } : {}),
        },
      }));
      if (changed) {
        revision.current++;
        setItems(
          (rows) =>
            rows?.filter(
              (row) =>
                row.jobId !== change.jobId || row.undoId !== change.undoId,
            ) ?? null,
        );
        setSettled((current) => {
          let removed = false;
          const next: Record<number, SettledMatch> = {};
          for (const [entryKey, entry] of Object.entries(current)) {
            if (entry.undoId === change.undoId) {
              removed = true;
              continue;
            }
            next[Number(entryKey)] = entry;
          }
          return removed ? next : current;
        });
      }
      setNotice(
        changed
          ? `Undid the update for ${change.company} · ${change.title}.${skipped ? " Kept later changes." : ""}`
          : skipped
            ? "Kept later changes. Nothing could be undone."
            : "That update was already undone.",
      );
      await refresh();
    } catch {
      if (started === session.current) setError("Couldn’t undo that update.");
    } finally {
      if (started === session.current) setBusy(false);
    }
  }

  return { undo };
}

export function replyMatchSettlement({
  session,
  cardRefs,
  setBusy,
  setNotice,
  setMatchError,
  setSettled,
  refresh,
}: {
  session: RefObject<number>;
  cardRefs: RefObject<Map<number, HTMLLIElement>>;
  setBusy: (busy: boolean) => void;
  setNotice: (notice: string) => void;
  setMatchError: (error: string) => void;
  setSettled: Dispatch<SetStateAction<Record<number, SettledMatch>>>;
  refresh: () => Promise<void>;
}) {
  async function settle(match: ReplyCheckPossibleMatch, jobId: number | null) {
    const started = session.current;
    const role = match.roles.find((entry) => entry.jobId === jobId);
    const minHeight = measureRowHeight(cardRefs.current.get(match.id));
    setBusy(true);
    setNotice("");
    setMatchError("");
    try {
      const result = await window.nestor.tracker.run("resolve_possible_match", {
        id: match.id,
        jobId,
      });
      if (started !== session.current) return;
      setSettled((current) => ({
        ...current,
        [match.id]: {
          match,
          action: !result.resolved
            ? "already_settled"
            : role
              ? "assigned"
              : "dismissed",
          ...(role ? { role } : {}),
          ...(role && result.resolved && !result.update
            ? { alreadyMatched: true }
            : {}),
          undoId: result.undoId,
          ...(minHeight > 0 ? { minHeight } : {}),
        },
      }));
      setNotice(
        !result.resolved
          ? "That reply was already settled."
          : !role
            ? "Dismissed the reply. Later checks won’t list it again."
            : result.update
              ? `Recorded the reply on ${role.company} · ${role.title}. You can undo it under Application changes.`
              : `Settled the reply. ${role.company} · ${role.title} already showed it.`,
      );
      await refresh();
    } catch {
      if (started === session.current) {
        setMatchError(
          jobId === null
            ? "Couldn’t dismiss that reply."
            : "Couldn’t assign that reply.",
        );
      }
    } finally {
      if (started === session.current) setBusy(false);
    }
  }

  return { settle };
}
