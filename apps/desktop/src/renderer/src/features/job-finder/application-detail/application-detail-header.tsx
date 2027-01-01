import { type TrackedApplication } from "@nestor/contracts";
import type {
  applicationDetailState,
  applicationRelatedLinks,
} from "./application-detail-state";
import type { useApplicationTrackerActions } from "./tracking/use-application-tracker-actions";

import { Archive } from "lucide-react";
import { ActionMenu, type MenuAction } from "../shared/tools/action-menu";
import { isQuietAppliedRow } from "./tracking/tracker-format";
import { type EventOutcomeTarget } from "./timeline/event-outcome";
import type { ApplicationDetailProps } from "./application-detail-props";
import { isArchivableStatus } from "./tracking/tracker-status-actions";

import { ApplicationTitle } from "./application-title";
import { StageStatus } from "./handoff/application-stage-status";

export function ApplicationDetailHeader({
  headerClass,
  shown,
  actions,
  onFilterCompany,
  state,
  tracking,
  links,
  setOutcomeTarget,
}: {
  headerClass: string;
  shown: TrackedApplication;
  actions: readonly MenuAction[];
  onFilterCompany: ApplicationDetailProps["onFilterCompany"];
  state: ReturnType<typeof applicationDetailState>;
  tracking: ReturnType<typeof useApplicationTrackerActions>;
  links: ReturnType<typeof applicationRelatedLinks>;
  setOutcomeTarget: (target: EventOutcomeTarget | null) => void;
}) {
  const { job, row } = shown;
  const { applyOwned, lane } = state;
  const { archiving, markingNoReply, archive, setStatus, markNoReply } =
    tracking;
  const { stageRoundKind, activeStageEvent } = links;
  const canArchive =
    !row.archivedAt &&
    (applyOwned
      ? lane === "not_sent" && row.work !== "queued"
      : isArchivableStatus(row.status));
  const menu = [...actions];
  if (canArchive)
    menu.push({
      label: "Archive",
      icon: Archive,
      disabled: archiving,
      data: { "data-archive-application": "" },
      title:
        "Archive out of the active queue (receipts and history are preserved)",
      onSelect: () => archive(job.id, true),
      restoreFocus: true,
    });
  return (
    <header className={headerClass} data-detail-header-job-id={job.id}>
      <div className="flex min-w-0 items-start justify-between gap-2">
        <ApplicationTitle job={row} onFilterCompany={onFilterCompany} />
        {menu.length ? (
          <ActionMenu
            key={job.id}
            label="More actions"
            actions={menu}
            width={264}
          />
        ) : null}
      </div>
      {applyOwned ? null : (
        <StageStatus
          archived={Boolean(row.archivedAt)}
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
          onChange={(next) => void setStatus({ ids: [job.id] }, next)}
          onMarkNoReply={() => markNoReply(job.id)}
          status={row.status}
        />
      )}
    </header>
  );
}
