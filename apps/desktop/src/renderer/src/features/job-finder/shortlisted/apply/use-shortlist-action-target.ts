import type { RefObject } from "react";
import type { ShortlistActionState } from "../shortlist-screen-model";
import type { useToast } from "@renderer/components/ui/toast";
import { unsavedText } from "./shortlist-action-target";
import { type JobSelectionInput } from "@nestor/contracts";
import { useCallback } from "react";

export function useShortlistActionTarget({
  latest,
  showToast,
}: {
  latest: RefObject<ShortlistActionState>;
  showToast: ReturnType<typeof useToast>["showToast"];
}) {
  /** The resume pane always acts on the open job. Only the list and its
   * explicitly labelled batch actions can use checked rows. */
  const target = useCallback((selected: boolean): JobSelectionInput | null => {
    const { selection, activeId, filter } = latest.current;
    if (!selected) return activeId === null ? null : { ids: [activeId] };
    if (selection.all) return { filter, except: [...selection.ids] };
    return selection.ids.size > 0 ? { ids: [...selection.ids] } : null;
  }, []);

  /** Whether an action takes in the open job before its text is saved; says so. */
  const waitsForText = useCallback(
    (input: JobSelectionInput, readyOnly = false): boolean => {
      const { activeId, list } = latest.current;
      const text = activeId === null ? null : unsavedText();
      if (activeId === null || text === null) return false;
      const included =
        "ids" in input
          ? input.ids.includes(activeId)
          : !input.except?.includes(activeId) &&
            (!readyOnly ||
              list.rows.some(
                (row) => row.id === activeId && row.canApplyInBulk,
              ));
      if (!included) return false;
      showToast(
        text === "writing"
          ? {
              title: "The cover letter is still being written",
              description: "Approve and apply once it’s there.",
              tone: "warning",
            }
          : {
              title: "Save or cancel your text first",
              description:
                "What you wrote for the open job isn’t saved yet, so it wouldn’t be part of the application.",
              tone: "warning",
            },
      );
      return true;
    },
    [showToast],
  );

  return { target, waitsForText };
}
