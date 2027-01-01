import type { NeedsYouTriage } from "@nestor/contracts";
import { PageHeader } from "../../shared/layout/page-header";
import type { NeedsWorkbenchProps } from "../needs-view-props";
import { NeedsYouTabs, SavedAnswersLink } from "../needs-view-tabs";
import type { workbenchWorkload } from "./workbench-counts";
import { useAnswerProgress } from "../progress/answer-progress";
import type { AnswerFollowUp } from "../progress/answer-progress-types";
import { AnswerProgressRows } from "../progress/answer-progress-rows";
import { NeedsProgressDialog } from "../progress/needs-progress-dialog";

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
        tabs={
          <NeedsYouTabs
            counts={{
              workbench: known ? actionable : null,
              application: byApplicationKnown ? byApplicationCount : null,
              list: known ? total : null,
            }}
            onView={(view) => {
              if (view !== "saved") props.onView(view);
            }}
            view={props.byApplication ? "application" : "workbench"}
          />
        }
        title="Needs you"
      />
    </div>
  );
}

function NeedsWorkbenchProgress({
  followUp,
  active,
}: {
  followUp: AnswerFollowUp;
  active: boolean;
}) {
  const { recipients, dismiss, retained } = followUp;
  const progress = useAnswerProgress(active ? recipients : null);
  const available =
    active &&
    recipients.length > 0 &&
    !!window.nestor.jobFinder?.applicationsForJobs;
  return (
    <NeedsProgressDialog available={available}>
      {(close) =>
        available ? (
          <AnswerProgressRows
            inDialog
            {...progress}
            recipients={recipients}
            retained={retained}
            onLeave={close}
            onDismiss={() => {
              dismiss(recipients);
              close();
            }}
          />
        ) : (
          <p className="text-sm text-foreground-soft" role="status">
            No continued applications to review.
          </p>
        )
      }
    </NeedsProgressDialog>
  );
}
