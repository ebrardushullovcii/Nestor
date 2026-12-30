import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import { memo } from "react";
import {
  DetailSheetBack,
  EmptyPane,
  ListReadError,
  useListDetailRegionId,
} from "../lists";
import { describeJobDetail } from "./describe-job-detail";
import { renderJobDetailBody } from "./job-detail-body";
import { renderJobDetailHeader } from "./job-detail-header";
import type { JobDetailPaneProps } from "./job-detail-props";
import { useDisplayedJobDetail } from "./use-displayed-job-detail";

/**
 * The detail pane while a job loads, laid out block for block like the
 * loaded one: the header with title, place, facts and the two moves, then
 * the fit line and a few paragraphs.
 */
function JobDetailSkeleton(props: { immediate?: boolean }) {
  const detailId = useListDetailRegionId();
  return (
    <section
      aria-busy="true"
      aria-label="Job details"
      className="surface-panel-shell flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)"
      data-job-detail-skeleton
      id={detailId}
    >
      <LoadingPlaceholder immediate={props.immediate ?? false}>
        <div className="grid shrink-0 gap-3 border-b border-(--surface-panel-border) px-6 py-5">
          <div className="grid gap-1">
            <div className="flex min-h-[1lh] items-center text-(length:--text-heading-2) leading-snug">
              <span className="skeleton block h-[0.8em] w-2/3" />
            </div>
            <div className="flex min-h-[1lh] items-center text-(length:--text-description)">
              <span className="skeleton block h-[0.8em] w-2/5" />
            </div>
            <div className="flex min-h-[1lh] items-center text-(length:--text-small)">
              <span className="skeleton block h-[0.8em] w-1/2" />
            </div>
          </div>
          <div className="flex min-h-[1lh] items-center text-(length:--text-heading-3)">
            <span className="skeleton block h-[0.8em] w-36" />
          </div>
          <div className="flex items-center gap-2">
            <span className="skeleton block h-8 w-28" />
            <span className="skeleton block h-8 w-20" />
            <span className="skeleton block h-8 w-28" />
          </div>
        </div>
        <div className="grid content-start gap-3 px-6 py-5">
          {["w-full", "w-11/12", "w-4/5", "w-full", "w-3/5"].map(
            (width, index) => (
              <span className={`skeleton block h-3.5 ${width}`} key={index} />
            ),
          )}
        </div>
      </LoadingPlaceholder>
    </section>
  );
}
export const JobDetailPane = memo(function JobDetailPane(
  props: JobDetailPaneProps,
) {
  const detailId = useListDetailRegionId();
  const detail = useDisplayedJobDetail({ props });
  const { job, loaded, fallbackJob, error, retry, detailRef } = detail;
  if (props.jobId === null) {
    // The screen's first read: the list paints its placeholder rows at once,
    // so the pane beside them does too, rather than an empty box. The same
    // instance stays shown while the first job's details arrive. A later
    // tab or filter switch keeps the short wait before any placeholder.
    if (props.listLoading)
      return <JobDetailSkeleton immediate={props.firstRead ?? false} />;
    return (
      <EmptyPane className="h-full" label="Job details" list={props.list}>
        Pick a job to see it here.
      </EmptyPane>
    );
  }
  if (!job && error)
    return (
      <EmptyPane className="h-full" label="Job details" state>
        <ListReadError
          error={error}
          kept={null}
          onRetry={retry}
          what="This job"
        />
      </EmptyPane>
    );
  // A job opened by a link or remembered from before can be asked for while
  // the screen's first read runs: the same first-frame placeholder.
  if (!job) return <JobDetailSkeleton immediate={props.firstRead ?? false} />;

  const isFallbackPreview = !loaded && job === fallbackJob;
  const detailFacts = describeJobDetail({ props, job });
  return (
    <section
      aria-busy={loaded ? undefined : true}
      aria-label="Job details"
      data-job-detail-id={job.id}
      ref={detailRef}
      className="surface-panel-shell flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)"
      id={detailId}
    >
      {props.onBack ? (
        // Stacked, the details are a sheet over the list: one way back to
        // it, with the open row still chosen and in view.
        <DetailSheetBack onBack={props.onBack} />
      ) : null}
      {renderJobDetailHeader({ props, job, detail, facts: detailFacts })}
      {renderJobDetailBody({
        isFallbackPreview,
        props,
        job,
        detail,
        facts: detailFacts,
      })}
    </section>
  );
});
