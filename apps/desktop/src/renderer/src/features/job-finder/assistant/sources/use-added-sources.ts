import type { AssistantMessagePart } from "@nestor/contracts";
import type { Dispatch, SetStateAction } from "react";
import { useEffect, useRef, useState } from "react";
import {
  describeFailure,
  type FailureDescription,
} from "../../shared/notices/describe-failure";
import { searchSelectedSites } from "../../shared/navigation/search-selected-sites";
import type { AssistantPartActions } from "../parts/assistant-part-actions";

export type AddedSourcesPart = Extract<
  AssistantMessagePart,
  { type: "added_sources" }
>;

export function useAddedSources(
  part: AddedSourcesPart,
  actions: AssistantPartActions,
) {
  const [undoBusy, setUndoBusy] = useState(false);
  const [removingIds, setRemovingIds] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const [removedIds, setRemovedIds] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const [rowUndoIds, setRowUndoIds] = useState<ReadonlyMap<number, number>>(
    () => new Map(),
  );
  const [note, setNote] = useState<string | FailureDescription | null>(null);

  const [starting, setStarting] = useState(false);
  const enabledIds = useAddedSiteAvailability(
    part,
    actions.onReadSites,
    setRemovedIds,
    setNote,
  );

  const undone = part.status === "undone";
  const partiallyUndone = part.status === "partially_undone";
  const searchIds = part.added
    .map((item) => item.id)
    .filter((id) => enabledIds?.has(id) && !removedIds.has(id));
  const searchAdded = async () => {
    if (undone || !searchIds.length || starting || !actions.onReadSites) return;
    setStarting(true);
    setNote(null);
    try {
      setNote(
        await searchSelectedSites(
          part.added.filter((site) => searchIds.includes(site.id)),
          actions,
        ),
      );
    } catch (error) {
      setNote(describeFailure(error, { action: "start the search" }));
    } finally {
      setStarting(false);
    }
  };
  const allIndividuallyRemoved =
    part.added.length > 0 &&
    part.added.every((item) => removedIds.has(item.id));
  // Hide Undo batch whenever the batch is no longer "applied" (once Undo runs,
  // its journal entry is consumed even on partial undo).
  const canUndoBatch =
    Boolean(part.receiptId) &&
    part.status === "applied" &&
    !allIndividuallyRemoved &&
    part.added.length > 0;

  const stopRemoving = (siteId: number) => {
    setRemovingIds((current) => {
      const next = new Set(current);
      next.delete(siteId);
      return next;
    });
  };

  const removeOne = async (siteId: number, label: string) => {
    setRemovingIds((current) => new Set(current).add(siteId));
    setNote(null);
    try {
      const outcome = actions.onRemoveSite
        ? await actions.onRemoveSite(siteId)
        : { status: "unavailable" as const };
      if (outcome.status === "removed") {
        setRemovedIds((current) => new Set(current).add(siteId));
        if (outcome.undoId !== null) {
          const undoId = outcome.undoId;
          setRowUndoIds((current) => new Map(current).set(siteId, undoId));
        }
        setNote(`Removed ${label}.`);
      } else if (outcome.status === "already_removed") {
        setRemovedIds((current) => new Set(current).add(siteId));
        setNote(`${label} was already removed.`);
      } else {
        setNote(`Could not remove ${label}.`);
      }
    } catch {
      setNote(`Could not remove ${label}.`);
    } finally {
      stopRemoving(siteId);
    }
  };

  const restoreOne = async (siteId: number, undoId: number, label: string) => {
    if (!actions.onUndoSiteChange) return;
    setRemovingIds((current) => new Set(current).add(siteId));
    setNote(null);
    try {
      const restored = await actions.onUndoSiteChange(undoId);
      setRowUndoIds((current) => {
        const next = new Map(current);
        next.delete(siteId);
        return next;
      });
      if (restored) {
        setRemovedIds((current) => {
          const next = new Set(current);
          next.delete(siteId);
          return next;
        });
        setNote(`Restored ${label}.`);
      } else {
        setNote(`Could not restore ${label}.`);
      }
    } catch {
      setNote(`Could not restore ${label}.`);
    } finally {
      stopRemoving(siteId);
    }
  };

  const undoBatch = () => {
    const receiptId = part.receiptId;
    if (!receiptId) return;
    setUndoBusy(true);
    setNote(null);
    void actions
      .onUndo(receiptId)
      .then((message) => {
        if (message) setNote(message);
      })
      .finally(() => setUndoBusy(false));
  };
  return {
    state: {
      undone,
      partiallyUndone,
      allIndividuallyRemoved,
      canUndoBatch,
      note,
    },
    rows: {
      removedIds,
      removingIds,
      enabledIds,
      rowUndoIds,
      locked: starting || undoBusy,
      removeOne,
      restoreOne,
      canRestore: Boolean(actions.onUndoSiteChange),
    },
    search: { starting, undoBusy, searchIds, searchAdded },
    undoBatch,
  };
}

function useAddedSiteAvailability(
  part: AddedSourcesPart,
  readSites: AssistantPartActions["onReadSites"],
  setRemovedIds: Dispatch<SetStateAction<ReadonlySet<number>>>,
  setNote: Dispatch<SetStateAction<string | FailureDescription | null>>,
) {
  const [enabledIds, setEnabledIds] = useState<ReadonlySet<number> | null>(
    null,
  );
  const checkSitesRef = useRef(readSites);
  checkSitesRef.current = readSites;
  const addedIdsKey = part.added.map((item) => item.id).join(",");

  useEffect(() => {
    const checkSites = checkSitesRef.current;
    if (!checkSites || part.status === "undone" || part.added.length === 0) {
      return;
    }
    const siteIds = part.added.map((item) => item.id);
    let live = true;
    let revision = 0;
    const syncExistence = () => {
      const request = ++revision;
      void checkSites(siteIds)
        .then((sites) => {
          if (!live || request !== revision) return;
          setRemovedIds(new Set(siteIds.filter((id) => !sites.has(id))));
          setEnabledIds(new Set(siteIds.filter((id) => sites.get(id))));
        })
        .catch(() => {
          if (live && request === revision) {
            setEnabledIds(null);
            setNote("Could not read Job sites. Check your sites in Profile.");
          }
        });
    };
    syncExistence();
    const stop = window.nestor?.jobs?.onChange((change) => {
      if (change.cause === "sites") syncExistence();
    });
    return () => {
      live = false;
      stop?.();
    };
  }, [addedIdsKey, part.added, part.status]);

  return enabledIds;
}
