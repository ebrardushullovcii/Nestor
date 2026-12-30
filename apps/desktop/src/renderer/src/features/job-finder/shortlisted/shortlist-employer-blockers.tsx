import type { ReactNode, RefObject, Dispatch, SetStateAction } from "react";
import type { useShortlistTab } from "./use-shortlist-tab";
import type { NavigateFunction } from "react-router-dom";
import { X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";

interface ShortlistEmployerBlockersProps {
  employerBlockerKey: string | null;
  dismissedBlockerKey: string | null;
  hasListMaintenance: boolean;
  blockedBulkCount: number;
  listMaintenanceSummary: ReactNode;
  pendingBlockerFocusRef: RefObject<"show" | "dismiss" | null>;
  setDismissedBlockerKey: (next: string | null) => void;
  dismissBlockersButtonRef: RefObject<HTMLButtonElement | null>;
  employerBlockers: NonNullable<
    ReturnType<typeof useShortlistTab>["list"]["employerNeedsYouBlockers"]
  >;
  listMaintenanceButtons: ReactNode;
  blockersExpanded: boolean;
  setBlockersExpanded: Dispatch<SetStateAction<boolean>>;
  navigate: NavigateFunction;
  showBlockersButtonRef: RefObject<HTMLButtonElement | null>;
}

export function ShortlistEmployerBlockers({
  employerBlockerKey,
  dismissedBlockerKey,
  hasListMaintenance,
  blockedBulkCount,
  listMaintenanceSummary,
  pendingBlockerFocusRef,
  setDismissedBlockerKey,
  dismissBlockersButtonRef,
  employerBlockers,
  listMaintenanceButtons,
  blockersExpanded,
  setBlockersExpanded,
  navigate,
  showBlockersButtonRef,
}: ShortlistEmployerBlockersProps) {
  return employerBlockerKey !== null &&
    dismissedBlockerKey !== employerBlockerKey ? (
    <div
      className="grid min-w-0 gap-1 text-xs leading-4 text-foreground-soft"
      data-shortlisted-employer-blockers
      data-shortlisted-list-maintenance={hasListMaintenance ? "" : undefined}
      role="status"
    >
      <div className="flex min-w-0 items-center justify-between gap-1">
        <p className="flex min-w-0 flex-1 items-baseline gap-1.5 text-(length:--text-small) font-medium leading-5 text-foreground tabular-nums">
          <span
            aria-hidden="true"
            className="inline-flex h-lh shrink-0 items-center"
          >
            <span className="size-1.5 rounded-full bg-(--warning-text)" />
          </span>
          <span className="min-w-0 wrap-break-word">
            {`${blockedBulkCount.toLocaleString()} blocked by Needs you`}
          </span>
        </p>
        <Button
          aria-label="Dismiss employer Needs you notice"
          className="shrink-0"
          onClick={() => {
            pendingBlockerFocusRef.current = "show";
            setDismissedBlockerKey(employerBlockerKey);
          }}
          ref={dismissBlockersButtonRef}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {employerBlockers.length > 0 || listMaintenanceButtons ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
          {employerBlockers.length > 0 ? (
            <Button
              aria-expanded={blockersExpanded}
              className="shrink-0 whitespace-nowrap px-0 underline decoration-current/40 underline-offset-2 hover:decoration-current"
              onClick={() => setBlockersExpanded((open) => !open)}
              size="xs"
              title={employerBlockers
                .map((blocker) => blocker.company)
                .join(", ")}
              type="button"
              variant="ghost"
            >
              {blockersExpanded
                ? "Hide employers"
                : employerBlockers.length === 1
                  ? "Show employer"
                  : `Show ${employerBlockers.length.toLocaleString()} employers`}
            </Button>
          ) : null}
          {listMaintenanceButtons}
        </div>
      ) : null}
      {/* Show individual employers only on request. */}
      <div className={blockersExpanded ? "grid min-w-0" : "hidden"}>
        {blockersExpanded ? listMaintenanceSummary : null}
        {(blockersExpanded ? employerBlockers : []).map((blocker) => {
          const detail = `${blocker.company} (${blocker.openTaskCount} open · ${blocker.waitingApplicationCount} ${blocker.waitingApplicationCount === 1 ? "app" : "apps"})`;
          return (
            <button
              key={blocker.employerKey}
              aria-label={detail}
              className="group/blocker flex min-h-6 w-full min-w-0 items-center gap-1.5 pl-3 text-left"
              onClick={() =>
                void navigate(
                  `/job-finder/actions?employer=${encodeURIComponent(blocker.company)}`,
                )
              }
              title={detail}
              type="button"
            >
              <span className="min-w-0 truncate underline decoration-current/40 underline-offset-2 group-hover/blocker:text-foreground group-hover/blocker:decoration-current">
                {blocker.company}
              </span>
              <span className="shrink-0 whitespace-nowrap tabular-nums text-foreground-muted">
                {`(${blocker.openTaskCount.toLocaleString()} open)`}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  ) : hasListMaintenance || employerBlockerKey !== null ? (
    <div
      className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-foreground-soft"
      data-shortlisted-employer-blockers-collapsed={
        employerBlockerKey !== null ? "" : undefined
      }
      data-shortlisted-list-maintenance={hasListMaintenance ? "" : undefined}
    >
      {listMaintenanceSummary}
      {listMaintenanceButtons}
      {employerBlockerKey !== null ? (
        <Button
          aria-label={`Show blocked ${employerBlockers.length === 1 ? "employer" : "employers"} (${blockedBulkCount.toLocaleString()})`}
          className="w-auto min-w-0 max-w-full whitespace-nowrap px-0 underline decoration-current/40 underline-offset-2 hover:decoration-current"
          onClick={() => {
            pendingBlockerFocusRef.current = "dismiss";
            setDismissedBlockerKey(null);
          }}
          ref={showBlockersButtonRef}
          size="xs"
          type="button"
          variant="ghost"
        >
          <span className="truncate">
            {`Show blocked ${employerBlockers.length === 1 ? "employer" : "employers"} (${blockedBulkCount.toLocaleString()})`}
          </span>
        </Button>
      ) : null}
    </div>
  ) : null;
}
