import { pageHost } from "./record/record-description";
import {
  applicationPageUrl,
  type ApplicationDetails,
  type TrackedApplication,
  type TrackerRow,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import {
  Briefcase,
  ExternalLink,
  FileText,
  History,
  ArchiveRestore,
} from "lucide-react";
import { openUrlInJobFinderBrowser } from "../shared/navigation/open-outside-links";
import { savedJobHref } from "../shared/navigation/job-finder-route-hrefs";
import { useApplyActions } from "./actions/apply-actions";
import { TrackerBadge } from "./tracking/tracker-badge";
import { DetailFold, DetailFolds } from "./detail-fold";
import { ApplicationSoFar } from "./record/application-so-far";
import { ApplicationTimeline } from "./timeline/application-timeline";
import { useApplicationDraft } from "./timeline/application-event-draft";
import { useApplicationTrackerActions } from "./tracking/use-application-tracker-actions";
import { useId } from "react";
import { useNavigate } from "react-router-dom";
import { useDeviceOffline } from "../shared/notices/use-device-offline";
import {
  DetailSheetBack,
  ListReadError,
  useListDetailRegionId,
} from "../lists";
import { cn } from "@renderer/lib/cn";
import { JobPosting } from "./job-posting";
import { EventOutcomeDialog } from "./timeline/event-outcome";
import type { ApplicationDetailProps } from "./application-detail-props";
import {
  useDisplayedApplication,
  useApplicationDetailMotion,
} from "./use-displayed-application";

import { useTimelineFocus } from "./timeline/use-timeline-focus";

import { renderApplicationReadState } from "./application-detail-read-state";
import {
  applicationDetailState,
  applicationRelatedLinks,
} from "./application-detail-state";

import { applicationAddTag } from "./actions/application-detail-commands";

import { ApplicationDetailHeader } from "./application-detail-header";
import { DETAIL_FRAME_CLASS } from "./application-detail-style";

import { ApplicationWorkStatus } from "./handoff/application-work-status";
import { ApplicationRecordSummary } from "./application-record-summary";
import { ApplicationWorkRecord } from "./handoff/application-work";

import { ApplicationTags } from "./application-tags";
import { formatDay } from "./tracking/tracker-format";

/** One application: where it stands, what is next, and its history. */
export function ApplicationDetail(props: ApplicationDetailProps) {
  const regionId = useListDetailRegionId();
  const detailId = props.id ?? regionId;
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

  const state = shown ? applicationDetailState(shown.row, work) : null;
  const apply = useApplyActions({
    details: work,
    applyUrl: shown ? applicationPageUrl(shown.job) : null,
    hideActionNeededLine: state?.hideActionNeededLine ?? false,
    ...(shown ? { trackerStatus: shown.row.status } : {}),
  });

  if (!shown || !state)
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
  const links = applicationRelatedLinks({
    row,
    events,
    work,
    sendOpen: state.sendOpen,
    job,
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
        actions={apply.actions}
        state={state}
        links={links}
        tracking={tracking}
        setOutcomeTarget={timeline.setOutcomeTarget}
      />
      <ApplicationDetailBody
        shown={shown}
        state={state}
        work={work}
        links={links}
        apply={apply}
        tracking={tracking}
        current={current}
        timeline={timeline}
        framed={framed}
      />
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

function ApplicationDetailBody({
  shown,
  state,
  work,
  links,
  apply,
  tracking,
  current,
  timeline,
  framed,
}: {
  shown: TrackedApplication;
  state: ReturnType<typeof applicationDetailState>;
  work: ApplicationDetails | null;
  links: ReturnType<typeof applicationRelatedLinks>;
  apply: ReturnType<typeof useApplyActions>;
  tracking: ReturnType<typeof useApplicationTrackerActions>;
  current: ReturnType<typeof useApplicationDraft>;
  timeline: ReturnType<typeof useTimelineFocus>;
  framed: boolean;
}) {
  const { job, row, events } = shown;
  const timelineHeadingId = useId();
  const offline = useDeviceOffline();
  const { addTag } = applicationAddTag({
    tag: current.draft.tag,
    run: tracking.run,
    job,
    editDraft: current.editDraft,
  });

  const resumeLink = state.recordJumpsShown ? null : (
    <OpenInShortlisted jobId={job.id} />
  );

  return (
    <div
      className={cn(
        // Inherited: notes, quotes and long URLs anywhere in the body
        // wrap inside the pane rather than clip at its right edge.
        "grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4 wrap-anywhere",
        framed &&
          "min-h-0 flex-1 overflow-y-auto px-6 py-5 scroll-edge-shadow [--scroll-edge-inset:1.25rem]",
      )}
      data-detail-body-job-id={job.id}
      data-detail-body-state="loaded"
      data-locked-pane-scroll-region={framed ? true : undefined}
    >
      <ArchivedApplicationBanner row={row} tracking={tracking} />
      <div className="grid min-w-0 gap-2 rounded-(--radius-panel) bg-(--surface-well) p-3">
        <TrackerBadge
          focusable
          status={{
            ...state.status,
            label:
              state.reason === "question"
                ? "Needs your answer"
                : state.status.label,
          }}
        />
        <ApplicationWorkStatus
          shown={shown}
          state={state}
          work={work}
          offline={offline}
        />
        {apply.content}
      </div>
      <ApplicationSoFar
        row={row}
        work={work}
        recordedProgress={apply.progress}
      />
      <ApplicationRecordSummary
        shown={shown}
        state={state}
        work={work}
        links={links}
      />
      {/* One list of folds with one line between each, no gaps. */}
      <DetailFolds key={`folds:${job.id}`}>
        <div className="grid min-w-0 border-b border-(--surface-panel-border)">
          {!state.record && resumeLink ? (
            <DetailFold
              key={`resume:${job.id}`}
              icon={FileText}
              summary="Resume"
              meta={work?.resumeFileName ?? undefined}
            >
              {resumeLink}
            </DetailFold>
          ) : null}
          <ApplicationWorkRecord details={work} resumeLink={resumeLink} />
          <DetailFold
            key={`listing:${job.id}`}
            icon={Briefcase}
            summary="Job listing"
            meta={pageHost(job.url) ?? undefined}
          >
            {!state.recordJumpsShown && !links.hideListingLink ? (
              <Button
                className="justify-self-start"
                onClick={() => openUrlInJobFinderBrowser(job.url)}
                size="toolbar"
                variant="soft"
              >
                <ExternalLink aria-hidden /> Listing
              </Button>
            ) : null}
            <JobPosting
              formUrl={links.formUrl}
              hideFormLinks={links.hideFormLinks}
              job={job}
            />
          </DetailFold>
          <DetailFold
            key={`timeline:${job.id}`}
            icon={History}
            summary="Notes and timeline"
            meta={
              events.length
                ? `${events.length} ${events.length === 1 ? "entry" : "entries"}`
                : undefined
            }
          >
            <ApplicationTimeline
              shown={shown}
              timeline={timeline}
              current={current}
              run={tracking.run}
              timelineHeadingId={timelineHeadingId}
            />
          </DetailFold>
        </div>
      </DetailFolds>
      <ApplicationTags
        row={row}
        run={tracking.run}
        job={job}
        addTag={addTag}
        editDraft={current.editDraft}
        tag={current.draft.tag}
      />
    </div>
  );
}

function OpenInShortlisted({ jobId }: { jobId: number }) {
  const navigate = useNavigate();
  return (
    <Button
      className="justify-self-start"
      data-open-resume
      onClick={() => void navigate(savedJobHref(jobId, "shortlisted"))}
      size="toolbar"
      title="Read or edit the resume and cover letter in Shortlisted"
      type="button"
      variant="soft"
    >
      View resume
    </Button>
  );
}

export { useTrackerChangeToast } from "./tracking/tracker-change-toast";
export {
  useSetStatus,
  useSetArchived,
} from "./tracking/tracker-status-actions";

function ArchivedApplicationBanner({
  row,
  tracking,
}: {
  row: TrackerRow;
  tracking: ReturnType<typeof useApplicationTrackerActions>;
}) {
  const { archiving, archive } = tracking;
  return row.archivedAt ? (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-(--radius-field) bg-(--surface-well) px-3 py-2 text-sm"
      data-archived-banner
    >
      <span className="min-w-0 text-foreground-soft">
        Archived {formatDay(row.archivedAt)} · Receipts, answers, and timeline
        are preserved.
      </span>
      <Button
        data-restore-application
        disabled={archiving}
        onClick={() => archive(row.id, false)}
        size="toolbar"
        type="button"
        variant="soft"
      >
        <ArchiveRestore aria-hidden />
        Restore
      </Button>
    </div>
  ) : null;
}
