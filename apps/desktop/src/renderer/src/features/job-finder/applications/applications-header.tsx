import type { useSavedApplicationViews } from "./list/use-applications-filters";
import { PageHeader } from "../shared/layout/page-header";
import { NoticeStack } from "../shared/notices/notice-stack";

import { ListShortcuts } from "./list/use-applications-list-keys";

import type { useApplicationsReplyTracking } from "./use-applications-reply-tracking";

import { SaveViewForm } from "./list/application-view-menu";
import { ApplicationsHeaderActions } from "./applications-header-actions";

import type { ReactNode, RefObject } from "react";
import type { useApplicationsView } from "./list/application-view-preferences";
import type {
  useApplicationsSelection,
  useApplicationsSelectionEffects,
} from "./list/use-applications-selection";
import type { useApplicationsListInteractions } from "./list/use-applications-list-interactions";

export function ApplicationsHeader({
  view,
  replies,
  selectionState,
  rows,
  hasSentApplications,
  headerRef,
  tabs,
  below,
  saved,
  exportCsv,
}: {
  view: ReturnType<typeof useApplicationsView>;
  replies: ReturnType<typeof useApplicationsReplyTracking>;
  selectionState: ReturnType<typeof useApplicationsSelection> &
    ReturnType<typeof useApplicationsSelectionEffects>;
  rows: ReturnType<typeof useApplicationsListInteractions>["rows"];
  hasSentApplications: boolean;
  headerRef: RefObject<HTMLDivElement | null>;
  tabs: ReactNode;
  below: ReactNode;
  saved: ReturnType<typeof useSavedApplicationViews>;
  exportCsv: () => Promise<void>;
}) {
  const { prefs } = view;
  const { listKeys } = selectionState;
  const { boardNotice, replyCheck, replyNotices } = replies;
  return (
    <div
      className="@container/apps-header flex min-w-0 flex-col gap-1"
      ref={headerRef}
    >
      {prefs.layout === "list" ? <ListShortcuts {...listKeys} /> : null}
      <div className="min-w-0 @max-[52rem]/apps-header:[&_[data-page-header]]:grid @max-[52rem]/apps-header:[&_[data-page-header]]:grid-cols-[minmax(0,1fr)_auto] @max-[52rem]/apps-header:[&_[data-page-header]]:gap-y-1 @max-[52rem]/apps-header:[&_[data-page-header]>div:first-child]:contents @max-[52rem]/apps-header:[&_[data-application-filters]]:order-last @max-[52rem]/apps-header:[&_[data-application-filters]]:col-span-2">
        <PageHeader
          actions={
            <ApplicationsHeaderActions
              view={view}
              replies={replies}
              selectionState={selectionState}
              hasSentApplications={hasSentApplications}
              saved={saved}
              handleActivate={rows.handleActivate}
              exportCsv={exportCsv}
            />
          }
          description="Every application, where it stands and what is next."
          title="Applications"
          tabs={tabs}
        />
      </div>
      {/* One status bar for every notice (C3); the rest fold behind +N more. */}
      <NoticeStack
        animate
        rows={[
          ...(boardNotice ? [boardNotice] : []),
          ...(replyCheck.showNotice ? replyNotices : []),
        ]}
      />
      {saved.naming !== null ? (
        <SaveViewForm
          name={saved.naming}
          setName={saved.setNaming}
          saveView={saved.saveView}
          cancel={() => {
            saved.setNaming(null);
            headerRef.current
              ?.querySelector<HTMLButtonElement>(
                "[data-applications-view-actions]",
              )
              ?.focus();
          }}
        />
      ) : null}
      {below}
    </div>
  );
}
