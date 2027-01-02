import { isSelected, type ListSelection } from "../../lists";
import { useAssistantContextSource } from "../../shared/tools/assistant-provider";
import { isSite, type Item } from "./rows/needs-list-items";
import type { useNeedsListFilter } from "./use-needs-list-filter";

/** One sign-in row stands for every item waiting on that site. */
const recordIds = (row: Item) =>
  isSite(row) ? row.tasks.map((task) => String(task.id)) : [String(row.id)];

/** Tell the chat what this list shows, what is open and what is ticked. */
export function useNeedsAssistantContext({
  filters,
  rows,
  visibleSelection: selection,
  total,
  activeId,
}: {
  filters: ReturnType<typeof useNeedsListFilter>;
  rows: readonly Item[];
  visibleSelection: ListSelection;
  total: number;
  activeId: number | null;
}) {
  useAssistantContextSource("needs-you", () => ({
    screen: "actions",
    list: {
      listKind: filters.tab === "saved" ? "saved_answers" : "needs_you",
      selectedIds: rows
        .filter((row) => isSelected(selection, row.id))
        .flatMap(recordIds)
        .slice(0, 500),
      displayedIds: rows.flatMap(recordIds).slice(0, 300),
      filteredIds: [],
      totalFilteredCount: total,
      filterSummary: JSON.stringify({
        text: filters.text,
        ...(filters.tab === "tasks"
          ? { kind: filters.kind, employer: filters.employer }
          : {}),
        openId: activeId,
        allSelected: selection.all,
        except: selection.all ? [...selection.ids] : [],
      }),
      campaignId: null,
    },
  }));
}
