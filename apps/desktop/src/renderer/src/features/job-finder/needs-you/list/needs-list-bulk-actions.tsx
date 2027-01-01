import { Button } from "@renderer/components/ui/button";
import type { ToastInput } from "@renderer/components/ui/toast";
import type { Dispatch, SetStateAction } from "react";
import type { ListSelection } from "../../lists";
import { isSelected } from "../../lists";
import { describeFailure } from "../../shared/notices/describe-failure";
import { failureToast } from "../needs-action-error";
import { plural } from "../../shared/triage-format";
import type { useNeedsSelection } from "./use-needs-selection";
import type { useNeedsSiteRows } from "./rows/use-needs-site-rows";
import type { useNeedsTaskPage } from "../task/use-needs-task-page";

export function NeedsListBulkActions({
  tab,
  visibleSelection,
  sitesFailed,
  sites,
  workError,
  startWork,
  selectedCount,
  resolvingWork,
  sitesPending,
  busy,
  resolvedSelection,
  setBusy,
  forget,
  selection,
  list,
  showToast,
}: {
  tab: "tasks" | "saved";
  visibleSelection: {
    ids: Set<number>;
    all: boolean;
    anchor: number | null;
    selecting?: boolean;
    loadedAll?: boolean;
  };
  sitesFailed: boolean;
  sites: ReturnType<typeof useNeedsSiteRows>["sites"];
  workError: string | null;
  startWork: () => Promise<void>;
  selectedCount: number;
  resolvingWork: boolean;
  sitesPending: boolean;
  busy: boolean;
  resolvedSelection: ReturnType<typeof useNeedsSelection>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  forget: (ids: number[], everything?: boolean) => Promise<void>;
  selection: ListSelection;
  list: ReturnType<typeof useNeedsTaskPage>["list"];
  showToast: (toast: ToastInput) => void;
}) {
  return tab === "tasks" ? (
    visibleSelection.all && sitesFailed ? (
      // A site page failed: the sign-ins it holds are not
      // counted, so nothing starts until they are.
      <span className="flex items-center gap-2" role="alert">
        <span className="hidden truncate text-(length:--text-small) text-(--warning-text) @2xl/listbar:inline">
          Couldn’t read every job site
        </span>
        <Button
          onClick={() => void sites.loadMore()}
          size="toolbar"
          title={
            sites.error
              ? describeFailure(sites.error, {
                  action: "read every job site",
                }).userMessage
              : undefined
          }
          variant="ghost"
        >
          Try again
        </Button>
      </span>
    ) : workError ? (
      // The full selection could not be read: say so here,
      // with the way on, rather than start a part of it.
      <span className="flex items-center gap-2" role="alert">
        <span className="hidden truncate text-(length:--text-small) text-(--warning-text) @2xl/listbar:inline">
          Couldn’t read every selected item
        </span>
        <Button
          onClick={() => void startWork()}
          size="toolbar"
          title={workError}
          variant="ghost"
        >
          Try again
        </Button>
      </span>
    ) : (
      <Button
        aria-label={`Work through ${plural(selectedCount, "selected item", "selected items")}`}
        disabled={resolvingWork || (visibleSelection.all && sitesPending)}
        pending={resolvingWork}
        size="toolbar"
        onClick={() => void startWork()}
      >
        {visibleSelection.all && sitesPending
          ? "Work through"
          : `Work through ${selectedCount.toLocaleString()}`}
      </Button>
    )
  ) : (
    <Button
      aria-label={`Forget ${plural(selectedCount, "selected answer", "selected answers")}`}
      size="toolbar"
      variant="ghost"
      pending={busy}
      disabled={
        busy || resolvedSelection.pending || Boolean(resolvedSelection.error)
      }
      onClick={() => {
        setBusy(true);
        void forget(
          selection.all
            ? list.rows
                .filter((row) => isSelected(visibleSelection, row.id))
                .map((row) => row.id)
            : [...visibleSelection.ids],
          selection.all,
        )
          .catch((error) =>
            showToast(failureToast(error, "forget saved answers")),
          )
          .finally(() => setBusy(false));
      }}
    >
      {`Forget ${selectedCount.toLocaleString()}`}
    </Button>
  );
}
