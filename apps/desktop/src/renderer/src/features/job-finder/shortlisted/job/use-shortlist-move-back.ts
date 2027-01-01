import type { JobSelectionInput } from "@nestor/contracts";
import type { RefObject } from "react";
import type {
  ShortlistActionState,
  ShortlistBusyAction,
} from "../shortlist-screen-model";
import type { useToast } from "@renderer/components/ui/toast";
import { useCallback } from "react";
import { NO_SELECTION, plural } from "../../lists";
import { describeError } from "../resume/notices/resume-command-error";

export function useShortlistMoveBack({
  target,
  latest,
  setBusy,
  showToast,
}: {
  target: (selected: boolean) => JobSelectionInput | null;
  latest: RefObject<ShortlistActionState>;
  setBusy: (action: ShortlistBusyAction) => void;
  showToast: ReturnType<typeof useToast>["showToast"];
}) {
  /** Sends the ticked jobs, or the open one, back to Find jobs, with Undo. */
  const moveBack = useCallback(
    async (selected = false) => {
      const input = target(selected);
      if (!input || latest.current.busy !== null) return;
      const { view, tab } = latest.current;
      const source = latest.current.tabs[tab];
      const gone = (id: number) =>
        "ids" in input
          ? input.ids.includes(id)
          : !(input.except ?? []).includes(id);
      setBusy("move");
      try {
        await view.flush(input);
        if (latest.current.tabs[tab].key === source.key) {
          source.list.removeRows(gone);
          if (selected) source.setSelection(NO_SELECTION);
        }
        const result = await window.nestor.jobs.run("move_jobs", {
          selection: input,
          to: "found",
        });
        const { moveId } = result;
        // The rows left at once; if the store moved none, show what it holds.
        if (result.moved === 0) void source.list.refresh();
        showToast({
          id: "shortlisted-move",
          title: `Moved ${plural(result.moved, "job")} back to Find jobs`,
          tone: "success",
          ...(moveId !== null
            ? {
                action: {
                  label: "Undo",
                  onClick: () =>
                    void window.nestor.jobs.run("undo_move", { moveId }),
                },
              }
            : {}),
        });
      } catch (error) {
        showToast({ title: describeError(error), tone: "warning" });
        void source.list.refresh();
      } finally {
        setBusy(null);
      }
    },
    [showToast, target],
  );

  return { moveBack };
}
