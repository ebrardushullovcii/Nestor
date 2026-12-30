import { ListDetailLayout } from "../lists";
import { useFindContent } from "./use-find-content";
import { useFindRoute } from "./use-find-route";
import { useFindCommands, useFindWorkspace } from "./use-find-workspace";

/**
 * Find jobs: choose a few things, search, and triage what comes in. Jobs
 * appear as a search finds them; shortlist, hide or move them back with a
 * click or a key, one at a time or all at once, and Undo any move.
 */
export function FindJobsScreen() {
  const route = useFindRoute();
  const workspace = useFindWorkspace(route);
  const commands = useFindCommands(route, workspace);
  const { header, tabs, detail, list, layout, noJobsYet } = useFindContent(
    route,
    workspace,
    commands,
  );
  const { screenRef } = workspace.width;
  return (
    <div
      // The same stable scrollbar lane and 12px top clearance as every other
      // route so top-row buttons stay clear of the shell header mask while
      // tighter band gaps (6px) still show six whole rows at 1280×720.
      className="flex h-full min-h-0 flex-col gap-1.5 overflow-y-auto pt-3 [scrollbar-gutter:stable]"
      ref={screenRef}
    >
      {header.pageHeader}
      {header.searchPanel}
      {/* Wide, the search's status line sits beside the tabs, in the room
          they leave, so the search card is one row and the list gets the
          height of a row more. */}
      {tabs.tabsRow}
      <ListDetailLayout
        detailId="find-jobs-list-detail"
        {...(noJobsYet
          ? { columnsClassName: "split:grid-cols-[minmax(0,1fr)]" }
          : {})}
        sheet={layout.listDetailSheet}
        state={layout.listDetailState}
        detail={detail}
        list={list}
      />
    </div>
  );
}
