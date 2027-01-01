import { isSelected, type ListSelection } from "../../lists";
import type { FilterState } from "./application-list-filter";
import type { useApplicationsList } from "./use-applications-list";

export function applicationSelectionActions({
  filter,
  selecting,
  groupId,
  selectedCount,
  selection,
  list,
}: {
  filter: FilterState;
  selecting: boolean;
  groupId: string | null;
  selectedCount: number;
  selection: ListSelection;
  list: ReturnType<typeof useApplicationsList>["list"];
}) {
  const showQuickNoReply =
    filter.quietForDays !== null && !filter.archived && !selecting;
  const showBulkArchive =
    !filter.archived &&
    (groupId === "not_sent" ||
      groupId === "closed" ||
      filter.statuses.length === 0);
  const showBulkMarkNoReply =
    !filter.archived && (filter.quietForDays !== null || groupId === "applied");
  // Apply-owned rows cannot move. An all-pages selection can also include
  // hiring stages beyond the currently loaded rows.
  const showBulkMove =
    !filter.archived &&
    selectedCount > 0 &&
    (selection.all && list.nextCursor !== null
      ? !["applying", "ready", "needs_you", "not_sent"].includes(groupId ?? "")
      : list.rows.some(
          (row) =>
            isSelected(selection, row.id) &&
            row.status !== "applying" &&
            row.status !== "not_sent",
        ));

  return {
    showQuickNoReply,
    showBulkMarkNoReply,
    showBulkArchive,
    showBulkMove,
  };
}
