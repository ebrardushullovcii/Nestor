import type { ApplicationRow } from "@nestor/contracts";
import type { ToastInput } from "@renderer/components/ui/toast";
import type { Dispatch, JSX, RefObject, SetStateAction } from "react";
import { ApplicationDetail } from "../../../application-detail/application-detail";
import type { useDetailSheet } from "../../../lists";
import {
  besideList,
  DetailSheetBack,
  EmptyPane,
  LIST_DETAIL_REGION_ID,
} from "../../../lists";
import type { useWorkThrough } from "../../../shared/notices/work-through";
import { siteCheck } from "../../../shared/notices/work-through";
import { CreateAnswerPane } from "../../profile-answers/create-answer-pane";
import type { Item, SiteRow } from "../rows/needs-list-items";
import { toWorkItem } from "../rows/needs-list-items";
import { SavedAnswerPane } from "../../profile-answers/saved-answer-pane";
import { SourceNeedPane } from "../../task/source-need-pane";
import type { useNeedsTaskPage } from "../../task/use-needs-task-page";

export function NeedsListDetail({
  sheet,
  tab,
  creating,
  setEditing,
  setCreating,
  pinned,
  setActiveId,
  showToast,
  list,
  readyRow,
  activeId,
  rows,
  site,
  checks,
  taskPane,
  missing,
  forget,
  pending,
}: {
  sheet: ReturnType<typeof useDetailSheet>;
  tab: "tasks" | "saved";
  creating: boolean;
  setEditing: Dispatch<SetStateAction<boolean>>;
  setCreating: Dispatch<SetStateAction<boolean>>;
  pinned: RefObject<number | null>;
  setActiveId: Dispatch<SetStateAction<number | null>>;
  showToast: (toast: ToastInput) => void;
  list: ReturnType<typeof useNeedsTaskPage>["list"];
  readyRow: ApplicationRow | undefined;
  activeId: number | null;
  rows: readonly Item[];
  site: SiteRow | undefined;
  checks: ReturnType<typeof useWorkThrough>["checks"];
  taskPane: (id: number, preparing: boolean) => JSX.Element;
  missing: (id: number) => void;
  forget: (ids: number[], everything?: boolean) => Promise<void>;
  pending: ReturnType<typeof useNeedsTaskPage>["pending"];
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col stacked:overflow-hidden stacked:rounded-(--radius-panel) stacked:border stacked:border-(--surface-panel-border) stacked:bg-(--surface-panel-shell) [&>*:last-child]:flex-1 stacked:[&>section]:rounded-none stacked:[&>section]:border-0">
      <DetailSheetBack onBack={sheet.close} />
      {tab === "saved" && creating ? (
        <CreateAnswerPane
          onEditing={setEditing}
          onCreated={(value) => {
            setCreating(false);
            setEditing(false);
            pinned.current = value.id;
            setActiveId(value.id);
            showToast({
              title: "Answer saved for future forms.",
              tone: "success",
            });
            void list.refresh();
          }}
        />
      ) : readyRow ? (
        <ApplicationDetail
          key={`ready:${readyRow.id}`}
          jobId={readyRow.jobId}
        />
      ) : activeId === null ? (
        <EmptyPane
          label="Details"
          list={besideList({
            rows,
            loading: list.loading,
            error: list.error,
          })}
        >
          Pick an item to see it here.
        </EmptyPane>
      ) : tab === "tasks" && site ? (
        <section
          id={LIST_DETAIL_REGION_ID}
          aria-label={
            site.kind === "captcha" ? "Site verification" : "Site sign-in"
          }
          data-needs-detail-id={activeId}
          className="surface-panel-shell overflow-y-auto rounded-(--radius-panel) border border-(--surface-panel-border) p-5"
        >
          <SourceNeedPane
            key={site.id}
            check={siteCheck(
              checks,
              site.tasks.map((task) => task.id),
            )}
            host={site.host}
            prompt={site.tasks[0]?.prompt}
            site={toWorkItem(site)}
          />
        </section>
      ) : tab === "tasks" ? (
        taskPane(activeId, false)
      ) : (
        <SavedAnswerPane
          key={`answer:${activeId}`}
          id={activeId}
          onEditing={setEditing}
          onMissing={missing}
          onSaved={(message) => {
            showToast({ title: message, tone: "success" });
            void list.refresh();
          }}
          onForget={forget}
        />
      )}
      {pending && taskPane(pending.id, true)}
    </div>
  );
}
