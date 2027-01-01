import { openRecordLabel } from "../shared/tools/assistant-context-capture";
import type { RefObject } from "react";
import type { ShortlistActionState } from "./shortlist-screen-model";
import { shortlistTabCounts } from "./list/shortlist-counts";
import { useAssistantContextSource } from "../shared/tools/assistant-provider";
import { isSelected } from "../lists";

export function useShortlistAssistantContext({
  latest,
}: {
  latest: RefObject<ShortlistActionState>;
}) {
  useAssistantContextSource("shortlisted", () => {
    const { list, activeId, view, selection, tab, text } = latest.current;
    return {
      screen: "review_queue",
      focus:
        activeId === null
          ? null
          : {
              kind: "job",
              id: String(activeId),
              label: openRecordLabel(view.job),
            },
      list: {
        listKind: "shortlist",
        selectedIds: list.rows
          .filter((row) => isSelected(selection, row.id))
          .map((row) => String(row.id)),
        displayedIds: list.rows.map((row) => String(row.id)),
        filteredIds: [],
        totalFilteredCount: list.total,
        // Name the tab and both counts: an empty tab is not a filter.
        filterSummary: JSON.stringify({
          stage: tab,
          tab: tab === "shortlisted" ? "To review" : "Approved",
          ...shortlistTabCounts(list.counts),
          approved: list.counts.resume,
          shortlistStatus: latest.current.filter.shortlistStatus,
          text,
          allSelected: selection.all,
          except: selection.all ? [...selection.ids] : [],
          // Select all spans unloaded rows too: the Assistant acts on this
          // exact choice, as the list's own bulk actions do.
          ...(selection.all
            ? {
                selection: {
                  filter: latest.current.filter,
                  except: [...selection.ids],
                },
              }
            : {}),
        }),
        campaignId: null,
      },
      editor:
        activeId === null
          ? null
          : {
              editor: "resume",
              draftId: view.draft?.id ?? null,
              draftVersion: 0,
              selection: null,
              jobId: String(activeId),
              savedRevision: view.resume?.updatedAt ?? null,
              hasUnsavedEdits:
                view.dirty ||
                view.saveStatus === "saving" ||
                view.saveStatus === "failed",
              mode: view.resume?.level === "original" ? "original" : "editable",
            },
    };
  });
}
