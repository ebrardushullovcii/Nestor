import {
  type TrackedApplication,
  type JobDetail,
  type ApplicationDetails,
} from "@nestor/contracts";
import type {
  applicationDetailState,
  applicationRelatedLinks,
} from "./application-detail-state";
import type { useApplicationTrackerActions } from "./use-application-tracker-actions";

import { Archive, ExternalLink, FileText } from "lucide-react";
import type { useNavigate } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { savedJobHref } from "../shared/job-finder-route-hrefs";
import { openUrlInJobFinderBrowser } from "../shared/open-outside-links";
import { TrackerBadge } from "./tracker-badge";
import { isQuietAppliedRow } from "./tracker-format";
import { StopApply } from "./application-work";
import { type EventOutcomeTarget } from "./event-outcome";
import type { ApplicationDetailProps } from "./application-detail-props";
import { isArchivableStatus } from "./tracker-status-actions";

import { ApplicationTitle } from "./application-title";
import { StageStatus } from "./application-stage-status";

function applicationIdentityActions({
  navigate,
  job,
  hideListingLink,
}: {
  navigate: ReturnType<typeof useNavigate>;
  job: JobDetail;
  hideListingLink: boolean;
}) {
  const identityActions = (
    <>
      <Button
        data-open-resume
        onClick={() => void navigate(savedJobHref(job.id, "shortlisted"))}
        size="toolbar"
        title="Open resume and cover letter in Shortlisted"
        type="button"
        variant="ghost"
      >
        <FileText aria-hidden />
        Resume
      </Button>
      {!hideListingLink ? (
        <Button
          onClick={() => openUrlInJobFinderBrowser(job.url)}
          size="toolbar"
          variant="ghost"
        >
          <ExternalLink aria-hidden />
          Listing
        </Button>
      ) : null}
    </>
  );

  return { identityActions };
}

export function ApplicationDetailHeader({
  headerClass,
  shown,
  work,
  onFilterCompany,
  state,
  tracking,
  links,
  setOutcomeTarget,
  navigate,
}: {
  headerClass: string;
  shown: TrackedApplication;
  work: ApplicationDetails | null;
  onFilterCompany: ApplicationDetailProps["onFilterCompany"];
  state: ReturnType<typeof applicationDetailState>;
  tracking: ReturnType<typeof useApplicationTrackerActions>;
  links: ReturnType<typeof applicationRelatedLinks>;
  setOutcomeTarget: (target: EventOutcomeTarget | null) => void;
  navigate: ReturnType<typeof useNavigate>;
}) {
  const { job, row } = shown;
  const { applyOwned, status, recordJumpsShown, lane } = state;
  const { archiving, markingNoReply, archive, setStatus, markNoReply } =
    tracking;
  const { stageRoundKind, activeStageEvent, hideListingLink } = links;
  const { identityActions } = applicationIdentityActions({
    navigate,
    job,
    hideListingLink,
  });
  return (
    <header className={headerClass} data-detail-header-job-id={job.id}>
      <ApplicationTitle job={row} onFilterCompany={onFilterCompany} />
      {applyOwned ? (
        <div className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <TrackerBadge detail status={status} />
            {recordJumpsShown ? null : identityActions}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!row.archivedAt && lane === "not_sent" && row.work !== "queued" ? (
              <Button
                data-archive-application
                disabled={archiving}
                onClick={() => archive(job.id, true)}
                size="toolbar"
                title="Archive out of the active queue (receipts and history are preserved)"
                type="button"
                variant="outline"
              >
                <Archive aria-hidden />
                Archive
              </Button>
            ) : null}
            <StopApply details={work} />
          </div>
        </div>
      ) : (
        <>
          {recordJumpsShown ? null : (
            <div className="-ml-2.5 flex flex-wrap items-center gap-1">
              {identityActions}
            </div>
          )}
          <StageStatus
            archived={Boolean(row.archivedAt)}
            archiving={archiving}
            canArchive={!row.archivedAt && isArchivableStatus(row.status)}
            canMarkNoReply={isQuietAppliedRow(row)}
            markingNoReply={markingNoReply}
            statusSource={row.statusSource}
            stageEventStatus={row.stageEventStatus}
            hasFutureRoundEvent={Boolean(
              activeStageEvent &&
              activeStageEvent.doneAt === null &&
              activeStageEvent.dueAt !== null &&
              Date.parse(activeStageEvent.dueAt) > Date.now(),
            )}
            onUpdateRoundStatus={
              stageRoundKind && !row.archivedAt
                ? () =>
                    setOutcomeTarget({
                      jobId: job.id,
                      company: row.company,
                      jobTitle: row.title,
                      applicationStatus: row.status,
                      kind: stageRoundKind,
                      event: activeStageEvent,
                    })
                : undefined
            }
            onArchive={() => archive(job.id, true)}
            onChange={(next) => void setStatus({ ids: [job.id] }, next)}
            onMarkNoReply={() => markNoReply(job.id)}
            status={row.status}
          />
        </>
      )}
    </header>
  );
}
