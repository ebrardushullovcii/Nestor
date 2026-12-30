import type { RetryGroup, RecheckScope } from "./shortlist-retry";
import type { Tab, useShortlistTab } from "./use-shortlist-tab";
import type {
  ShortlistBusyAction,
  ShortlistRecheck,
} from "./shortlist-screen-model";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { plural } from "../lists";

const maintenanceLinkClass =
  "px-0 underline decoration-current/40 underline-offset-2 hover:decoration-current";

interface ShortlistMaintenanceControlsInput {
  retryResumes: (
    group: RetryGroup,
    options?: { scope?: RecheckScope },
  ) => Promise<void>;
  tab: Tab;
  list: ReturnType<typeof useShortlistTab>["list"];
  retryCounts: { failures: number; postings: number };
  selecting: boolean;
  filtered: boolean;
  settledExcludedPostings: number;
  unverifiedPostings: number;
  busy: ShortlistBusyAction;
  counting: boolean;
  setRecheckConfirm: (value: ShortlistRecheck | null) => void;
}

export function shortlistMaintenanceControls({
  retryResumes,
  tab,
  list,
  retryCounts,
  selecting,
  filtered,
  settledExcludedPostings,
  unverifiedPostings,
  busy,
  counting,
  setRecheckConfirm,
}: ShortlistMaintenanceControlsInput) {
  // Retry and Recheck act on the list (all, matching or selected jobs), so
  // they fold cleanly into the list's single top notice bar (`C3`) rather than
  // stacking a second notice box at the bottom of the list pane.
  const hasListMaintenance =
    tab === "shortlisted" &&
    !list.loading &&
    (retryCounts.failures > 0 || retryCounts.postings > 0);
  const listMaintenanceSummary = maintenanceSummary({
    hasListMaintenance,
    selecting,
    filtered,
    settledExcludedPostings,
    unverifiedPostings,
    retryCounts,
  });
  const listMaintenanceButtons = hasListMaintenance ? (
    <>
      {retryCounts.failures > 0 ? (
        <Button
          className={maintenanceLinkClass}
          disabled={busy !== null || counting}
          onClick={() => void retryResumes("failures")}
          pending={busy === "failures"}
          size="xs"
          title="Retry failed resume writes. Posting checks are separate."
          variant="ghost"
        >
          {`Retry ${plural(retryCounts.failures, "failure")}`}
        </Button>
      ) : null}
      {retryCounts.postings > 0 ? (
        unverifiedPostings > 0 && settledExcludedPostings > 0 ? (
          <>
            <Button
              className={maintenanceLinkClass}
              disabled={busy !== null || counting}
              onClick={() => {
                if (unverifiedPostings >= 10) {
                  setRecheckConfirm({
                    scope: "unverified",
                    count: unverifiedPostings,
                    unverified: unverifiedPostings,
                    excluded: 0,
                  });
                } else {
                  void retryResumes("postings", {
                    scope: "unverified",
                  });
                }
              }}
              pending={busy === "postings"}
              size="xs"
              title="Recheck postings that couldn’t be read yet. Closed and restricted postings stay untouched."
              variant="ghost"
            >
              {`Recheck ${plural(unverifiedPostings, "unverified posting")}`}
            </Button>
            <Button
              className={maintenanceLinkClass}
              disabled={busy !== null || counting}
              onClick={() => {
                if (settledExcludedPostings > 1) {
                  setRecheckConfirm({
                    scope: "settled",
                    count: settledExcludedPostings,
                    unverified: 0,
                    excluded: settledExcludedPostings,
                  });
                } else {
                  void retryResumes("postings", { scope: "settled" });
                }
              }}
              pending={busy === "postings"}
              size="xs"
              title="Check already-closed or location/eligibility-restricted postings again."
              variant="ghost"
            >
              {`Recheck ${settledExcludedPostings.toLocaleString()} closed or restricted`}
            </Button>
          </>
        ) : (
          <Button
            className={maintenanceLinkClass}
            disabled={busy !== null || counting}
            onClick={() => {
              const needsConfirm =
                retryCounts.postings > 1 &&
                (settledExcludedPostings > 0 || retryCounts.postings >= 10);
              if (needsConfirm) {
                setRecheckConfirm({
                  scope: "all",
                  count: retryCounts.postings,
                  unverified: unverifiedPostings,
                  excluded: settledExcludedPostings,
                });
              } else {
                void retryResumes("postings");
              }
            }}
            pending={busy === "postings"}
            size="xs"
            title={
              settledExcludedPostings > 0 && unverifiedPostings === 0
                ? "Check these closed or restricted postings again. You’ll confirm before bulk rechecking."
                : "Check these postings again and write resumes if the reader finds they are available."
            }
            variant="ghost"
          >
            {`Recheck ${plural(retryCounts.postings, "posting")}`}
          </Button>
        )
      ) : null}
    </>
  ) : null;

  return { hasListMaintenance, listMaintenanceSummary, listMaintenanceButtons };
}

function maintenanceSummary({
  hasListMaintenance,
  selecting,
  filtered,
  settledExcludedPostings,
  unverifiedPostings,
  retryCounts,
}: Pick<
  ShortlistMaintenanceControlsInput,
  | "selecting"
  | "filtered"
  | "settledExcludedPostings"
  | "unverifiedPostings"
  | "retryCounts"
> & { hasListMaintenance: boolean }) {
  // The Retry button already counts failures. Keep the second line about
  // postings when both actions are available, even in the narrow split.
  const maintenanceScope = selecting
    ? "Selected jobs"
    : filtered
      ? "Matching jobs"
      : null;
  const postingBreakdown =
    settledExcludedPostings > 0
      ? `${unverifiedPostings.toLocaleString()} unverified · ${settledExcludedPostings.toLocaleString()} closed or restricted`
      : null;
  return hasListMaintenance ? (
    <HintTip
      content={
        retryCounts.postings > 0
          ? [maintenanceScope, postingBreakdown].filter(Boolean).join(" · ")
          : null
      }
    >
      <span className="block text-xs font-normal text-foreground-soft tabular-nums">
        {retryCounts.postings > 0
          ? settledExcludedPostings > 0
            ? `${plural(retryCounts.postings, "posting")} to recheck`
            : plural(unverifiedPostings, "unverified posting")
          : (maintenanceScope ??
            `${plural(retryCounts.failures, "resume")} failed`)}
      </span>
    </HintTip>
  ) : null;
}
