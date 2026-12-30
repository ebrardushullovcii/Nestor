import { NeedsWorkbenchProgress } from "./needs-workbench-progress";
import type { NeedsYouTriage } from "@nestor/contracts";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { CountFigure, countText } from "../lists";
import { PageHeader } from "../shared/page-header";
import type { NeedsWorkbenchProps } from "./needs-view-props";
import { SavedAnswersLink, VIEW_HINTS } from "./needs-view-tabs";
import type { workbenchWorkload } from "./workbench-counts";

export function NeedsWorkbenchHeader({
  triage,
  work,
  actionable,
  applicationBreakdown,
  props,
  known,
  byApplicationCount,
  byApplicationKnown,
  total,
}: {
  triage: NeedsYouTriage | null;
  work: ReturnType<typeof workbenchWorkload> | null;
  actionable: number | null;
  applicationBreakdown: string | null;
  props: NeedsWorkbenchProps;
  known: boolean | null;
  byApplicationCount: number;
  byApplicationKnown: boolean;
  total: number | null;
}) {
  return (
    <div className="grid w-full min-w-0 max-w-6xl gap-2 pb-3">
      <PageHeader
        actions={
          <div className="flex shrink-0 items-center gap-2">
            <NeedsWorkbenchProgress
              followUp={props.followUp}
              active={triage !== null}
            />
            <SavedAnswersLink />
          </div>
        }
        description={
          triage && work && actionable !== null && actionable > 0
            ? [
                `${actionable.toLocaleString()} waiting for you`,
                applicationBreakdown,
                triage.parked.length
                  ? `${triage.parked.length.toLocaleString()} parked for later`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")
            : triage?.parked.length
              ? `Nothing waiting for you · ${triage.parked.length.toLocaleString()} parked for later`
              : "Answer questions, finish browser steps and review applications."
        }
        title="Needs you"
      />
      <SegmentedControl
        className="self-start"
        label="Needs you view"
        onValueChange={props.onView}
        options={[
          {
            value: "workbench",
            label: (
              <span className="flex items-center gap-1.5">
                Workbench
                <CountFigure
                  count={actionable ?? 0}
                  known={Boolean(known && actionable !== null)}
                  slot="needs-you:workbench"
                />
              </span>
            ),
            title: VIEW_HINTS.workbench,
            ariaLabel: `Workbench ${countText(actionable ?? 0, Boolean(known && actionable !== null))}`,
          },
          {
            value: "application",
            label: (
              <span className="flex items-center gap-1.5">
                By application
                <CountFigure
                  count={byApplicationCount}
                  known={byApplicationKnown}
                  slot="needs-you:application"
                />
              </span>
            ),
            title: VIEW_HINTS.application,
            ariaLabel: `By application ${countText(byApplicationCount, byApplicationKnown)}`,
          },
          {
            value: "list",
            label: (
              <span className="flex items-center gap-1.5">
                All items
                <CountFigure
                  count={total ?? 0}
                  known={Boolean(known && total !== null)}
                  slot="needs-you:tasks"
                />
              </span>
            ),
            title: VIEW_HINTS.list,
            ariaLabel: `All items ${countText(total ?? 0, Boolean(known && total !== null))}`,
          },
        ]}
        value={props.byApplication ? "application" : "workbench"}
        variant="tabs"
      />
    </div>
  );
}
