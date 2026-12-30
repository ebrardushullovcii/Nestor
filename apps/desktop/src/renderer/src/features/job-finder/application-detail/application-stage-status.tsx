import {
  CLOSED_TRACKER_STATUSES,
  TRACKER_STATUS_LABEL,
  type TrackerRow,
  type TrackerStatus,
} from "@nestor/contracts";
import { Archive } from "lucide-react";
import { useId } from "react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { OPEN_STATUSES } from "./tracker-format";
import { eventStatusLabel, isTrackedRoundKind } from "./event-outcome";

type StageStatusProps = {
  status: TrackerStatus;
  statusSource?: TrackerRow["statusSource"];
  stageEventStatus?: TrackerRow["stageEventStatus"];
  hasFutureRoundEvent?: boolean;
  onUpdateRoundStatus?: (() => void) | undefined;
  onChange: (status: Exclude<TrackerStatus, "applying" | "not_sent">) => void;
  archived?: boolean;
  canArchive?: boolean;
  archiving?: boolean;
  onArchive?: () => void;
  canMarkNoReply?: boolean;
  markingNoReply?: boolean;
  onMarkNoReply?: () => void;
};

/**
 * Where an application stands: one status menu, and under it a progress
 * line through the open stages (Applied to Offer) with the current one
 * named. A closed application shows the line quiet and says how it closed.
 */
export function StageStatus(props: StageStatusProps) {
  const closed = CLOSED_TRACKER_STATUSES.includes(props.status);
  const at = OPEN_STATUSES.indexOf(props.status);
  const id = useId();
  const roundKind = isTrackedRoundKind(props.status) ? props.status : null;
  const roundSubLabel =
    roundKind && props.stageEventStatus && props.stageEventStatus !== "open"
      ? eventStatusLabel(roundKind, props.stageEventStatus)
      : null;
  const roundButtonLabel = roundSubLabel
    ? "Update status"
    : roundKind === "assessment"
      ? "Mark submitted"
      : props.hasFutureRoundEvent
        ? "Update status"
        : "Log outcome";
  return (
    <div className="grid gap-2" data-application-stage>
      <div className="flex flex-wrap items-center gap-2">
        <label
          className="w-12 shrink-0 text-(length:--text-small) text-foreground-soft"
          htmlFor={id}
        >
          Status
        </label>
        <select
          // Matches the 32px toolbar rowmates ("Mark no reply", "Archive")
          // beside it (K1/K2) in both height and corner radius, with the shared
          // inset chevron (globals.css).
          className="h-8 w-48 max-w-full rounded-(--radius-button) border border-(--field-border) bg-(--field) px-2.5 text-(length:--text-small) font-medium text-foreground transition-[border-color] duration-(--duration-fast) outline-none hover:border-(--field-border-hover) focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow) disabled:cursor-not-allowed disabled:opacity-60"
          disabled={props.archived}
          id={id}
          onChange={(event) =>
            props.onChange(
              event.target.value as Exclude<
                TrackerStatus,
                "applying" | "not_sent"
              >,
            )
          }
          value={props.status}
        >
          <optgroup label="In progress">
            {OPEN_STATUSES.map((value) => (
              <option key={value} value={value}>
                {TRACKER_STATUS_LABEL[value]}
              </option>
            ))}
          </optgroup>
          <optgroup label="Closed">
            {CLOSED_TRACKER_STATUSES.map((value) => (
              <option key={value} value={value}>
                {TRACKER_STATUS_LABEL[value]}
              </option>
            ))}
          </optgroup>
        </select>
        {roundKind && props.onUpdateRoundStatus ? (
          <Button
            data-update-round-status
            onClick={props.onUpdateRoundStatus}
            size="toolbar"
            title={
              roundKind === "assessment"
                ? "Update assessment status and optional notes"
                : "Log interview status and optional notes"
            }
            type="button"
            variant="outline"
          >
            {roundButtonLabel}
          </Button>
        ) : null}
        {props.canMarkNoReply && props.onMarkNoReply ? (
          <Button
            data-mark-no-reply
            disabled={props.markingNoReply}
            onClick={props.onMarkNoReply}
            size="toolbar"
            title="Close as No reply (receipts and history are preserved)"
            type="button"
            variant="outline"
          >
            Mark no reply
          </Button>
        ) : null}
        {props.canArchive && props.onArchive ? (
          <Button
            data-archive-application
            disabled={props.archiving}
            onClick={props.onArchive}
            size="toolbar"
            title="Archive out of the active queue (receipts and history are preserved)"
            type="button"
            variant="outline"
          >
            <Archive aria-hidden />
            Archive
          </Button>
        ) : null}
      </div>
      <StageProgress
        closed={closed}
        at={at}
        props={props}
        roundSubLabel={roundSubLabel}
      />
    </div>
  );
}

function StageProgress({
  closed,
  at,
  props,
  roundSubLabel,
}: {
  closed: boolean;
  at: number;
  props: StageStatusProps;
  roundSubLabel: string | null;
}) {
  return (
    <div className="grid gap-1">
      {closed ? null : (
        <ol
          aria-label={`Stage ${at + 1} of ${OPEN_STATUSES.length}: ${TRACKER_STATUS_LABEL[props.status]}`}
          className="m-0 flex list-none gap-1 p-0"
          data-stage-progress
        >
          {OPEN_STATUSES.map((value, index) => (
            <li
              className={cn(
                "h-1.5 flex-1 rounded-full",
                index <= at ? "bg-primary" : "bg-(--surface-progress-track)",
              )}
              data-reached={index <= at ? "" : undefined}
              key={value}
              title={TRACKER_STATUS_LABEL[value]}
            />
          ))}
        </ol>
      )}
      <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs text-foreground-muted">
        {closed ? (
          <span>Closed · {TRACKER_STATUS_LABEL[props.status]}</span>
        ) : (
          <span className="inline-flex flex-wrap items-baseline gap-x-1">
            {OPEN_STATUSES.map((value, index) => (
              <span className="whitespace-nowrap" key={value}>
                {index > 0 ? "→ " : ""}
                <span
                  className={cn(index === at && "font-medium text-foreground")}
                >
                  {TRACKER_STATUS_LABEL[value]}
                  {index === at && roundSubLabel ? ` · ${roundSubLabel}` : ""}
                </span>
              </span>
            ))}
          </span>
        )}
        {props.statusSource === "mailbox" || props.statusSource === "board" ? (
          <span
            className="whitespace-nowrap"
            data-status-source={props.statusSource}
          >
            Updated from{" "}
            {props.statusSource === "board" ? "job board" : "mailbox"}
          </span>
        ) : null}
      </p>
    </div>
  );
}
