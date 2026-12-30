import type { ReactNode } from "react";
import type { NeedsYouCounts, needsYouWorkload } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import type { Dispatch, SetStateAction } from "react";
import type { ListSelection, useDetailSheet } from "../lists";
import { CountFigure, countText, NO_SELECTION } from "../lists";
import { PageHeader } from "../shared/page-header";
import type { NeedsViewProps } from "./needs-view-props";
import { SavedAnswersLink, VIEW_HINTS } from "./needs-view-tabs";
import type { useTriage } from "./use-triage";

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
    <>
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
      />
      <SegmentedControl
        className="self-start"
        label="Needs you view"
        variant="tabs"
        value={tab}
        onValueChange={(value) =>
          value === "workbench" || value === "application"
            ? props.onView(value)
            : setTab(value)
        }
        options={[
          {
            value: "workbench" as const,
            label: (
              <span className="flex items-center gap-1.5">
                Workbench
                <CountFigure
                  count={workbenchCount}
                  known={allItemsKnown}
                  slot="needs-you:workbench"
                />
              </span>
            ),
            title: VIEW_HINTS.workbench,
            ariaLabel: `Workbench ${countText(workbenchCount, allItemsKnown)}`,
          },
          {
            value: "application" as const,
            label: (
              <span className="flex items-center gap-1.5">
                By application
                <CountFigure
                  count={(workload.blocked ?? 0) + (applicationCount ?? 0)}
                  known={allItemsKnown && workload.blocked !== null}
                  slot="needs-you:application"
                />
              </span>
            ),
            title: VIEW_HINTS.application,
            ariaLabel: `By application ${countText(
              (workload.blocked ?? 0) + (applicationCount ?? 0),
              allItemsKnown && workload.blocked !== null,
            )}`,
          },
          {
            value: "tasks",
            label: (
              <span className="flex items-center gap-1.5">
                All items
                <CountFigure
                  count={allItems}
                  known={allItemsKnown}
                  slot="needs-you:tasks"
                />
              </span>
            ),
            title: VIEW_HINTS.list,
            ariaLabel: `All items ${countText(allItems, allItemsKnown)}`,
          },
          // Saved answers live in Profile › Answers; an Assistant link
          // to the full manager still opens it here.
          ...(tab === "saved"
            ? [
                {
                  value: "saved" as const,
                  label: (
                    <span className="flex items-center gap-1.5">
                      Saved answers
                      <CountFigure
                        count={counts.saved + (counts.employerAnswers ?? 0)}
                        known={countsKnown}
                        slot="needs-you:saved"
                      />
                    </span>
                  ),
                  ariaLabel: `Saved answers ${countText(counts.saved + (counts.employerAnswers ?? 0), countsKnown)}`,
                },
              ]
            : []),
        ]}
      />
    </>
  );
}
