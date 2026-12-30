import { ApplicationTimeline } from "./application-timeline";
import { useApplicationDraft } from "./application-event-draft";
import { useApplicationTrackerActions } from "./use-application-tracker-actions";
import { useId } from "react";
import { useNavigate } from "react-router-dom";
import { useDeviceOffline } from "../shared/use-device-offline";
import {
  DetailSheetBack,
  ListReadError,
  useListDetailRegionId,
} from "../lists";
import { cn } from "@renderer/lib/cn";
import { JobPosting } from "./job-posting";
import { EventOutcomeDialog } from "./event-outcome";
import type { ApplicationDetailProps } from "./application-detail-props";
import {
  useDisplayedApplication,
  useApplicationDetailMotion,
} from "./use-displayed-application";

import { useTimelineFocus } from "./use-timeline-focus";

import { renderApplicationReadState } from "./application-detail-read-state";
import {
  applicationDetailState,
  applicationRelatedLinks,
} from "./application-detail-state";

import { applicationAddTag } from "./application-detail-commands";

import { ApplicationDetailHeader } from "./application-detail-header";
import {
  DETAIL_FRAME_CLASS,
  SECTION_RULE_CLASS,
} from "./application-detail-style";

import { ArchivedApplicationBanner } from "./archived-application-banner";
import { ApplicationWorkStatus } from "./application-work-status";
import { ApplicationRecordPanels } from "./application-record-panels";

import { ApplicationTags } from "./application-tags";

/** One application: where it stands, what is next, and its history. */
export function ApplicationDetail(props: ApplicationDetailProps) {
  const regionId = useListDetailRegionId();
  const detailId = props.id ?? regionId;
  const timelineHeadingId = useId();
  const navigate = useNavigate();
  const offline = useDeviceOffline();
  const framed = props.framed ?? true;
  const headerClass = cn(
    "grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)] gap-3",
    framed && "border-b border-(--surface-panel-border) px-6 py-5",
  );
  const { shown, readError, reload, holdOver, work, stale } =
    useDisplayedApplication({ props });

  const tracking = useApplicationTrackerActions();
  const current = useApplicationDraft(shown?.job.id ?? props.jobId);
  const timeline = useTimelineFocus();
  const { detailRef } = useApplicationDetailMotion({ shown });

  if (!shown)
    return renderApplicationReadState({
      props,
      detailId,
      readError,
      framed,
      reload,
      headerClass,
      holdOver,
    });

  const { job, row, events } = shown;
  const state = applicationDetailState(row, work);
  const links = applicationRelatedLinks({
    row,
    events,
    work,
    sendOpen: state.sendOpen,
    job,
  });
  const { addTag } = applicationAddTag({
    tag: current.draft.tag,
    run: tracking.run,
    job,
    editDraft: current.editDraft,
  });

  return (
    <section
      aria-busy={stale || undefined}
      aria-label={`Application to ${job.company}`}
      data-job-detail-id={job.id}
      inert={stale || undefined}
      ref={detailRef}
      className={cn(
        "flex min-h-0 min-w-0 flex-col",
        framed
          ? DETAIL_FRAME_CLASS
          : "gap-4 overflow-y-auto stacked:rounded-(--radius-panel) stacked:bg-(--background) stacked:p-3",
      )}
      data-locked-pane-scroll-region={framed ? undefined : true}
      id={detailId}
    >
      {props.onBack ? <DetailSheetBack onBack={props.onBack} /> : null}
      {readError ? (
        <ListReadError
          error={readError}
          inline
          inlineText="Couldn’t read the latest for this application. What you see, and anything you were writing, is kept."
          onRetry={() => void reload()}
          what="This application"
        />
      ) : null}
      {/* Keep the pinned header compact (identity + single-line status/actions)
          so multi-paragraph status or handoff narratives scroll cleanly below. */}

      <ApplicationDetailHeader
        headerClass={headerClass}
        shown={shown}
        onFilterCompany={props.onFilterCompany}
        work={work}
        state={state}
        links={links}
        tracking={tracking}
        setOutcomeTarget={timeline.setOutcomeTarget}
        navigate={navigate}
      />
      <div
        className={cn(
          // Inherited: notes, quotes and long URLs anywhere in the body
          // wrap inside the pane rather than clip at its right edge.
          "grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4 wrap-anywhere",
          framed && "min-h-0 flex-1 overflow-y-auto px-6 py-5",
        )}
        data-detail-body-job-id={job.id}
        data-detail-body-state="loaded"
        data-locked-pane-scroll-region={framed ? true : undefined}
      >
        <ArchivedApplicationBanner row={row} tracking={tracking} />
        <ApplicationWorkStatus
          shown={shown}
          state={state}
          work={work}
          offline={offline}
        />
        <ApplicationRecordPanels
          shown={shown}
          state={state}
          work={work}
          links={links}
        />
        <div className={SECTION_RULE_CLASS}>
          <JobPosting
            formUrl={links.formUrl}
            hideFormLinks={links.hideFormLinks}
            job={job}
          />
        </div>
        <ApplicationTags
          row={row}
          run={tracking.run}
          job={job}
          addTag={addTag}
          editDraft={current.editDraft}
          tag={current.draft.tag}
        />
        <ApplicationTimeline
          shown={shown}
          timeline={timeline}
          current={current}
          run={tracking.run}
          timelineHeadingId={timelineHeadingId}
        />
      </div>
      <EventOutcomeDialog
        onClose={() => timeline.setOutcomeTarget(null)}
        onSaved={(summary, result) =>
          tracking.showChange(summary, result, `${row.company} · ${row.title}`)
        }
        open={timeline.outcomeTarget !== null}
        target={timeline.outcomeTarget}
      />
    </section>
  );
}

export { useTrackerChangeToast } from "./tracker-change-toast";
export { useSetStatus, useSetArchived } from "./tracker-status-actions";
