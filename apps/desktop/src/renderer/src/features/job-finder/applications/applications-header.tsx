import { PageHeader } from "../shared/page-header";
import { NoticeStack } from "../shared/notice-stack";

import { ListShortcuts } from "./use-applications-list-keys";

import type { useApplicationsReplyTracking } from "./use-applications-reply-tracking";

import { ApplicationsHeaderActions } from "./applications-header-actions";

import type { ReactNode, RefObject } from "react";
import type { useApplicationsView } from "./application-view-preferences";
import type {
  useApplicationsSelection,
  useApplicationsSelectionEffects,
} from "./use-applications-selection";
import type { useApplicationsListInteractions } from "./use-applications-list-interactions";

export function ApplicationsHeader({
  view,
  replies,
  selectionState,
  rows,
  counts,
  headerRef,
  filters,
  exportCsv,
}: {
  view: ReturnType<typeof useApplicationsView>;
  replies: ReturnType<typeof useApplicationsReplyTracking>;
  selectionState: ReturnType<typeof useApplicationsSelection> &
    ReturnType<typeof useApplicationsSelectionEffects>;
  rows: ReturnType<typeof useApplicationsListInteractions>["rows"];
  counts: { dueCount: number; hasSentApplications: boolean };
  headerRef: RefObject<HTMLDivElement | null>;
  filters: ReactNode;
  exportCsv: () => Promise<void>;
}) {
  const { prefs } = view;
  const { listKeys } = selectionState;
  const { boardNotice, replyCheck, replyNotices } = replies;
  return (
    <div className="flex min-w-0 flex-col gap-1" ref={headerRef}>
      {prefs.layout === "list" ? <ListShortcuts {...listKeys} /> : null}
      <PageHeader
        actions={
          <ApplicationsHeaderActions
            view={view}
            replies={replies}
            selectionState={selectionState}
            counts={counts}
            handleActivate={rows.handleActivate}
            exportCsv={exportCsv}
          />
        }
        description="Every application, where it stands and what is next."
        title="Applications"
      />
      {/* One status bar for every notice (C3); the rest fold behind +N more. */}
      <NoticeStack
        animate
        rows={[
          ...(boardNotice ? [boardNotice] : []),
          ...(replyCheck.showNotice ? replyNotices : []),
        ]}
      />
      {filters}
    </div>
  );
}
