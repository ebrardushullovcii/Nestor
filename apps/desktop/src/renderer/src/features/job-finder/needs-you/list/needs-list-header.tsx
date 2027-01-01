import type { ReactNode } from "react";
import type { NeedsYouCounts, needsYouWorkload } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import type { Dispatch, SetStateAction } from "react";
import type { ListSelection, useDetailSheet } from "../../lists";
import { NO_SELECTION } from "../../lists";
import { PageHeader } from "../../shared/layout/page-header";
import type { NeedsViewProps } from "../needs-view-props";
import { NeedsYouTabs, SavedAnswersLink } from "../needs-view-tabs";
import type { useTriage } from "../workbench/use-triage";

export function NeedsListHeader({
  tab,
  setCreating,
  setEditing,
  setSelection,
  sheet,
  headerDescription,
  props,
  setTab,
  workbenchCount,
  allItemsKnown,
  workload,
  applicationCount,
  allItems,
  counts,
  countsKnown,
  progress,
}: {
  tab: "tasks" | "saved";
  setCreating: Dispatch<SetStateAction<boolean>>;
  setEditing: Dispatch<SetStateAction<boolean>>;
  setSelection: Dispatch<SetStateAction<ListSelection>>;
  sheet: ReturnType<typeof useDetailSheet>;
  headerDescription: string;
  props: NeedsViewProps & { workbench: ReturnType<typeof useTriage> };
  setTab: Dispatch<SetStateAction<"tasks" | "saved">>;
  workbenchCount: number;
  allItemsKnown: boolean;
  workload: ReturnType<typeof needsYouWorkload>;
  applicationCount: number | undefined;
  allItems: number;
  counts: NeedsYouCounts;
  countsKnown: boolean;
  progress: ReactNode;
}) {
  return (
    <PageHeader
      actions={
        tab === "tasks" ? (
          // The same plain link as Workbench and By application.
          <div className="flex shrink-0 items-center gap-2">
            {progress}
            <SavedAnswersLink />
          </div>
        ) : tab === "saved" ? (
          <Button
            size="sm"
            onClick={() => {
              setCreating(true);
              setEditing(false);
              setSelection(NO_SELECTION);
              sheet.openIfStacked();
            }}
          >
            Add answer
          </Button>
        ) : undefined
      }
      title="Needs you"
      description={headerDescription}
      tabs={
        <NeedsYouTabs
          counts={{
            workbench: allItemsKnown ? workbenchCount : null,
            application:
              allItemsKnown && workload.blocked !== null
                ? workload.blocked + (applicationCount ?? 0)
                : null,
            list: allItemsKnown ? allItems : null,
            ...(tab === "saved"
              ? {
                  saved: countsKnown
                    ? counts.saved + (counts.employerAnswers ?? 0)
                    : null,
                }
              : {}),
          }}
          onView={(view) =>
            view === "workbench" || view === "application"
              ? props.onView(view)
              : setTab(view === "saved" ? "saved" : "tasks")
          }
          view={tab === "saved" ? "saved" : "list"}
        />
      }
    />
  );
}
