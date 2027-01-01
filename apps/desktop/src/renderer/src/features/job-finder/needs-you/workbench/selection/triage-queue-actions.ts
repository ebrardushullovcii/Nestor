import type { NeedsYouTriage, NeedsYouTriageItem } from "@nestor/contracts";
import type { Dispatch, SetStateAction } from "react";
import { plural } from "../../../shared/triage-format";
import type { OlderAction } from "../../list/rows/older-waiting";
import type { useSettledCards } from "../cards/settled-cards";
import { recheckLine, stopLine } from "./triage-command-copy";
import type { useUndoableAction } from "../use-triage";
import { runTriage } from "../use-triage";

export function triageSelectionActions({
  setTriage,
  setSelected,
  setBusy,
}: {
  setTriage: (update: (value: NeedsYouTriage) => NeedsYouTriage) => void;
  setSelected: Dispatch<SetStateAction<ReadonlySet<number>>>;
  setBusy: Dispatch<SetStateAction<boolean>>;
}) {
  /** Takes items off the screen at once; the next read confirms it. */
  const drop = (ids: readonly number[]) => {
    const gone = new Set(ids);
    const keep = (item: NeedsYouTriageItem) => !gone.has(item.task.id);
    setTriage((value) => ({
      ...value,
      answerOnce: value.answerOnce.filter(
        (group) => !group.taskIds.some((id) => gone.has(id)),
      ),
      onPage: value.onPage
        .map((group) => ({ ...group, items: group.items.filter(keep) }))
        .filter((group) => group.items.length > 0),
      writeUpload: value.writeUpload.filter(keep),
    }));
    setSelected((value) => new Set([...value].filter((id) => !gone.has(id))));
  };
  const act = async (work: () => Promise<boolean>) => {
    setBusy(true);
    try {
      return await work();
    } finally {
      setBusy(false);
    }
  };
  return { drop, act };
}

export function triageSkipAction({
  act,
  settled,
  undoable,
  toggle,
}: {
  act: (work: () => Promise<boolean>) => Promise<boolean>;
  settled: ReturnType<typeof useSettledCards>;
  undoable: ReturnType<typeof useUndoableAction>;
  toggle: (ids: readonly number[], on: boolean) => void;
}) {
  const skip = (ids: readonly number[], card?: string) =>
    act(async () => {
      // A card that settles in place carries the receipt and its Undo; the
      // toast is only for skips with no card to settle (bulk, older items).
      const inPlace = card !== undefined && settled.canSettle(card);
      const result = await undoable(
        () => runTriage("skip_needs_you", { taskIds: [...ids] }),
        (result) => {
          const kept = result.kept
            ? ` ${plural(result.kept, "application was left as it is", "applications were left as they are")}: running or checking in the background, waiting for a sent form's proof, or closed.`
            : "";
          if (inPlace && (result.skipped || result.closedItems)) return null;
          if (result.skipped)
            return `Skipped ${plural(result.skipped, "application", "applications")}.${kept}`;
          if (result.closedItems)
            return "Closed. No application was waiting on it.";
          return {
            title: kept
              ? `Nothing skipped.${kept}`
              : "Nothing skipped: a job site step stays until the site can be read.",
            tone: "warning",
          };
        },
      );
      // A partial skip can leave a shared question, a site sign-in or a
      // running application behind. Only the refreshed store knows which.
      if (result && (result.skipped || result.closedItems)) {
        toggle(ids, false);
        if (card)
          settled.settle(card, {
            label: result.skipped
              ? `Skipped ${plural(result.skipped, "job", "jobs")}${
                  result.kept
                    ? ` · ${plural(result.kept, "application", "applications")} left as is (running, awaiting proof or closed)`
                    : ""
                }`
              : "Closed. No application was waiting on it",
            undoId: result.undoId,
          });
      }
      return result !== null;
    });
  return { skip };
}

export function triageBulkActions({
  act,
  settled,
  undoable,
  toggle,
  drop,
  setBusy,
}: {
  act: (work: () => Promise<boolean>) => Promise<boolean>;
  settled: ReturnType<typeof useSettledCards>;
  undoable: ReturnType<typeof useUndoableAction>;
  toggle: (ids: readonly number[], on: boolean) => void;
  drop: (ids: readonly number[]) => void;
  setBusy: Dispatch<SetStateAction<boolean>>;
}) {
  const decline = (ids: readonly number[], card: string) =>
    act(async () => {
      const inPlace = settled.canSettle(card);
      const done = await undoable(
        () => runTriage("decline_needs_you", { taskIds: [...ids] }),
        (result) =>
          inPlace
            ? null
            : {
                title: [
                  "Won’t ask again.",
                  result.queued
                    ? `${plural(result.queued, "application continues", "applications continue")} without it.`
                    : "",
                ]
                  .filter(Boolean)
                  .join(" "),
                description:
                  "Kept in your Profile’s standing facts, where you can change it.",
              },
      );
      if (done) {
        toggle(ids, false);
        settled.settle(card, {
          label: [
            "Won’t be asked again · kept in your Profile’s standing facts",
            done.queued
              ? `${plural(done.queued, "application continues", "applications continue")}`
              : "",
          ]
            .filter(Boolean)
            .join(" · "),
          undoId: done.undoId,
        });
        drop(ids);
      }
      return done !== null;
    });
  const recheckQuestions = async (ids: readonly number[]) => {
    const result = await undoable(
      () => runTriage("recheck_needs_you", { taskIds: [...ids] }),
      (r) =>
        r.resolved || r.rechecking
          ? recheckLine(r)
          : { title: recheckLine(r), tone: "warning" },
    );
    if (!result) return null;
    toggle(ids, false);
    return { label: recheckLine(result), undoId: result.undoId };
  };
  const bulkAction = async (action: OlderAction, ids: readonly number[]) => {
    setBusy(true);
    try {
      if (action === "recheck") return await recheckQuestions(ids);
      const result = await undoable(
        () => runTriage("skip_needs_you", { taskIds: [...ids] }),
        (r) =>
          r.skipped || r.closedItems
            ? stopLine(r)
            : { title: stopLine(r), tone: "warning" },
      );
      if (result && (result.skipped || result.closedItems)) toggle(ids, false);
      return result ? { label: stopLine(result), undoId: result.undoId } : null;
    } finally {
      setBusy(false);
    }
  };
  const park = (ids: readonly number[], parked: boolean) =>
    act(async () => {
      const done = await undoable(
        () => runTriage("park_needs_you", { taskIds: [...ids], parked }),
        (result) =>
          parked
            ? `Parked ${plural(result.changed, "item", "items")}. Other jobs at these employers continue.`
            : `Brought back ${plural(result.changed, "item", "items")}.`,
      );
      if (done && parked) toggle(ids, false);
      return done !== null;
    });
  const archive = (ids: readonly number[]) =>
    act(
      async () =>
        (await undoable(
          () => runTriage("archive_closed_needs_you", { taskIds: [...ids] }),
          (result) =>
            `Archived ${plural(result.archived, "closed item", "closed items")}.`,
        )) !== null,
    );
  return { decline, recheckQuestions, bulkAction, park, archive };
}
