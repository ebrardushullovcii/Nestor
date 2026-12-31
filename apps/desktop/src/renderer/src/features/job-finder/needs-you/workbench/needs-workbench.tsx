import { Button } from "@renderer/components/ui/button";
import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import { CountFigure } from "../../lists";
import { handoffText } from "../../shared/handoff-text";
import type { NeedsViewProps } from "../needs-view-props";
import { NeedsYouWorkbenchScreen } from "../needs-you-workbench-screen";
import { SubmissionLink } from "../browser-steps/submission-link";
import { UncertainSendsCard } from "../sends/uncertain-sends-card";
import {
  useAnsweredQueues,
  useApplicationNeeds,
  useOpenReady,
} from "../use-application-needs";
import type { useTriage } from "./use-triage";
import { workbenchWorkload } from "./workbench-counts";

export function Workbench(
  props: NeedsViewProps & {
    byApplication: boolean;
    workbench: ReturnType<typeof useTriage>;
  },
) {
  const ready = useApplicationNeeds("ready");
  const uncertain = useApplicationNeeds("uncertain");
  const queues = useAnsweredQueues(
    props.followUp.recipients,
    uncertain.rows,
    ready.rows,
  );
  const { opening, openReady } = useOpenReady();
  const pending = ready.loading || uncertain.loading;
  const failed = ready.error || uncertain.error;
  const queuesUnavailable = pending || failed;
  const hasOpenWorkbenchWork = props.workbench.triage
    ? workbenchWorkload(props.workbench.triage).cards > 0
    : false;
  return (
    <NeedsYouWorkbenchScreen
      workbench={props.workbench}
      key={props.byApplication ? "application" : "workbench"}
      byApplication={props.byApplication}
      // Every view counts continued applications the same way: roles already
      // listed under Check uncertain sends are not counted twice (T1).
      followUp={{ ...props.followUp, recipients: queues.progress }}
      applicationCount={
        queuesUnavailable ? null : ready.rows.length + uncertain.rows.length
      }
      readyCount={queuesUnavailable ? null : ready.rows.length}
      unconfirmedCount={queuesUnavailable ? null : uncertain.rows.length}
      applicationIds={
        queuesUnavailable
          ? null
          : [...ready.rows, ...uncertain.rows].map((row) => row.id)
      }
      onView={props.onView}
      applicationNeeds={
        queuesUnavailable || ready.rows.length || uncertain.rows.length ? (
          <div className="grid min-w-0 gap-4">
            {failed ? (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-2 text-sm"
              >
                Couldn’t refresh applications. {failed}
                <Button
                  size="sm"
                  variant="soft"
                  onClick={() => {
                    void ready.refresh();
                    void uncertain.refresh();
                  }}
                >
                  Try again
                </Button>
              </div>
            ) : pending && (props.workbench.triage || props.workbench.error) ? (
              <LoadingPlaceholder>
                <p role="status" className="text-sm text-foreground-soft">
                  Checking applications…
                </p>
              </LoadingPlaceholder>
            ) : null}
            {uncertain.rows.length ? (
              <UncertainSendsCard
                compact={hasOpenWorkbenchWork}
                rows={queues.uncertain}
                answered={queues.shown}
                onRefresh={() => void uncertain.refresh()}
                onSettled={uncertain.remove}
              />
            ) : null}
            {ready.rows.length ? (
              <section
                aria-label="Ready for you to send"
                data-needs-group="ready"
                className="grid min-w-0 gap-2 surface-panel-shell rounded-(--radius-panel) border border-(--surface-panel-border) p-4"
              >
                {/* The same heading role as Check uncertain sends (T2). */}
                <h2 className="text-sm font-medium text-foreground">
                  Ready to send{" "}
                  <CountFigure
                    count={ready.rows.length}
                    known
                    slot="needs-you:ready"
                  />
                </h2>
                <ul className="grid min-w-0 divide-y divide-(--surface-panel-border)">
                  {queues.ready.map((row) => (
                    <li
                      key={row.id}
                      data-ready-application-id={row.id}
                      data-answer-application={
                        queues.shown.has(row.id) ? row.id : undefined
                      }
                      className="flex min-w-0 flex-wrap items-center gap-2 py-2"
                    >
                      <div className="min-w-0 flex-1 basis-52 text-sm [overflow-wrap:anywhere]">
                        <SubmissionLink row={row} />
                        {queues.shown.has(row.id) ? (
                          <p className="font-medium" role="status">
                            Ready to review
                          </p>
                        ) : null}
                        {row.error ? (
                          <p className="text-xs text-foreground-soft">
                            {handoffText(row.error, null)}
                          </p>
                        ) : null}
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        pending={opening === row.id}
                        disabled={opening !== null}
                        onClick={() => void openReady(row.id)}
                      >
                        Open form
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        ) : null
      }
    />
  );
}
