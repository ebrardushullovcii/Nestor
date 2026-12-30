import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
} from "react";
import {
  type ReplyCheckState,
  type TrackerReplyChange,
} from "@nestor/contracts";

import {
  type SettledMatch,
  changeKey,
  type PossibleMatchEntry,
  type SettledChange,
  type ChangeScope,
  type ChangeEntry,
} from "./reply-review-types";

export function measureRowHeight(node: HTMLLIElement | undefined): number {
  if (!node) return 0;
  const rectHeight = node.getBoundingClientRect().height;
  return rectHeight > 0 ? rectHeight : node.offsetHeight;
}

export function useRememberedReplyMatches({
  open,
  possibleMatches,
  setSettled,
  setSessionOrder,
}: {
  open: boolean;
  possibleMatches: ReplyCheckState["possibleMatches"];
  setSettled: Dispatch<SetStateAction<Record<number, SettledMatch>>>;
  setSessionOrder: Dispatch<SetStateAction<number[]>>;
}) {
  useEffect(() => {
    if (!open) return;
    const liveIds = new Set((possibleMatches ?? []).map((match) => match.id));
    setSettled((current) => {
      let changed = false;
      const next: Record<number, SettledMatch> = {};
      for (const [key, entry] of Object.entries(current)) {
        const id = Number(key);
        if (!liveIds.has(id)) {
          if (!entry.seenRemoved) {
            next[id] = { ...entry, seenRemoved: true };
            changed = true;
          } else {
            next[id] = entry;
          }
          continue;
        }
        // If an Undo outside this dialog restored the match after it left
        // possibleMatches, clear its settled placeholder so it becomes active.
        if (entry.seenRemoved) {
          changed = true;
          continue;
        }
        next[id] = entry;
      }
      return changed ? next : current;
    });
  }, [open, possibleMatches]);

  useEffect(() => {
    if (!open) return;
    const liveIds = (possibleMatches ?? []).map((match) => match.id);
    setSessionOrder((prev) => {
      const seen = new Set(prev);
      const added = liveIds.filter((id) => !seen.has(id));
      return added.length ? [...prev, ...added] : prev;
    });
  }, [open, possibleMatches]);
}

export function useReplyChangeOrder({
  open,
  items,
  setChangeOrder,
}: {
  open: boolean;
  items: TrackerReplyChange[] | null;
  setChangeOrder: Dispatch<SetStateAction<string[]>>;
}) {
  useEffect(() => {
    if (!open || !items) return;
    const liveKeys = items.map(changeKey);
    setChangeOrder((prev) => {
      if (!prev.length) return liveKeys;
      const seen = new Set(prev);
      const added = liveKeys.filter((key) => !seen.has(key));
      return added.length ? [...added, ...prev] : prev;
    });
  }, [open, items]);
}

export function orderedMatchEntries({
  possibleMatches,
  sessionOrder,
  settled,
}: {
  possibleMatches: ReplyCheckState["possibleMatches"];
  sessionOrder: number[];
  settled: Record<number, SettledMatch>;
}) {
  const liveById = new Map(
    (possibleMatches ?? []).map((match) => [match.id, match]),
  );
  const orderedIds: number[] = [];
  const seenIds = new Set<number>();
  for (const id of sessionOrder) {
    if (id in settled || liveById.has(id)) {
      orderedIds.push(id);
      seenIds.add(id);
    }
  }
  for (const match of possibleMatches ?? []) {
    if (!seenIds.has(match.id)) {
      orderedIds.push(match.id);
      seenIds.add(match.id);
    }
  }
  const matchEntries: PossibleMatchEntry[] = orderedIds.map((id) => {
    const settledEntry = settled[id];
    if (settledEntry) return { kind: "settled", ...settledEntry };
    return { kind: "active", match: liveById.get(id)! };
  });

  return { matchEntries };
}

export function useReplyReviewRowRefs({
  cardRefs,
  changeRefs,
}: {
  cardRefs: RefObject<Map<number, HTMLLIElement>>;
  changeRefs: RefObject<Map<string, HTMLLIElement>>;
}) {
  const registerCard = useCallback((id: number, node: HTMLLIElement | null) => {
    if (node) cardRefs.current.set(id, node);
    else cardRefs.current.delete(id);
  }, []);
  const registerChangeRow = useCallback(
    (key: string, node: HTMLLIElement | null) => {
      if (node) changeRefs.current.set(key, node);
      else changeRefs.current.delete(key);
    },
    [],
  );

  return { registerCard, registerChangeRow };
}

export function orderedChangeEntries({
  items,
  changeOrder,
  settledChanges,
  scope,
}: {
  items: TrackerReplyChange[] | null;
  changeOrder: string[];
  settledChanges: Record<string, SettledChange>;
  scope: ChangeScope;
}) {
  const liveChangesByKey = new Map(
    (items ?? []).map((row) => [changeKey(row), row]),
  );
  const orderedChangeKeys: string[] = [];
  const seenChangeKeys = new Set<string>();
  for (const key of changeOrder) {
    if (key in settledChanges || liveChangesByKey.has(key)) {
      orderedChangeKeys.push(key);
      seenChangeKeys.add(key);
    }
  }
  for (const row of items ?? []) {
    const key = changeKey(row);
    if (!seenChangeKeys.has(key)) {
      orderedChangeKeys.push(key);
      seenChangeKeys.add(key);
    }
  }
  const changeEntries: ChangeEntry[] = orderedChangeKeys.map((key) => {
    const settledEntry = settledChanges[key];
    if (settledEntry) return { kind: "settled", ...settledEntry };
    return { kind: "active", change: liveChangesByKey.get(key)! };
  });
  const shownEntries =
    items === null
      ? null
      : changeEntries.filter(
          (entry) =>
            scope === "all" || (entry.change.source ?? "mailbox") === scope,
        );
  const activeShownCount =
    shownEntries?.filter((entry) => entry.kind === "active").length ?? 0;

  return { shownEntries, activeShownCount };
}
