import type { ShortlistBusyAction } from "../shortlist-screen-model";
import type {
  useShortlistTab,
  ShortlistedSort,
} from "../list/use-shortlist-tab";
import type { useToast } from "@renderer/components/ui/toast";
import type { RetryGroup, RecheckScope } from "./shortlist-retry";
import {
  retryGroup,
  isSettledPostingRetry,
  isUnverifiedPostingRetry,
} from "./shortlist-retry";
import { type ShortlistedPage, type ShortlistedRow } from "@nestor/contracts";
import { isSelected, NO_SELECTION, plural } from "../../lists";
import { runBulkRewriteSelected } from "./batch/shortlisted-bulk-actions";
import { describeError } from "../resume/notices/resume-command-error";

interface ShortlistMaintenanceActionsInput {
  busy: ShortlistBusyAction;
  setBusy: (action: ShortlistBusyAction) => void;
  selection: ReturnType<typeof useShortlistTab>["selection"];
  list: ReturnType<typeof useShortlistTab>["list"];
  filter: ReturnType<typeof useShortlistTab>["filter"];
  sort: ShortlistedSort;
  setSelection: ReturnType<typeof useShortlistTab>["setSelection"];
  showToast: ReturnType<typeof useToast>["showToast"];
  selecting: boolean;
}

export function shortlistMaintenanceActions({
  busy,
  setBusy,
  selection,
  list,
  filter,
  sort,
  setSelection,
  showToast,
  selecting,
}: ShortlistMaintenanceActionsInput) {
  /**
   * Writes the ticked jobs' resumes again with the current system, at each
   * job's own level: written drafts and plain failures. Rewriting replaces the
   * draft, so an approval on it is cleared and Aggressive drafts need approving
   * again. Posting-check failures keep their own Recheck action.
   */
  async function rewriteSelected() {
    if (busy !== null) return;
    setBusy("rewrite");
    try {
      const { started, errors } = await runBulkRewriteSelected({
        selection,
        rows: list.rows,
        filter,
        sort,
        isPlainFailure: (row) => retryGroup(row) === "failures",
      });
      setSelection((current) =>
        current === selection ? NO_SELECTION : current,
      );
      showToast({
        title: started
          ? `Writing ${plural(started, "resume")} again`
          : "No resumes restarted",
        ...(errors.length
          ? {
              tone: "warning",
              description: `${errors.length} couldn’t restart. ${errors[0]}`,
            }
          : {}),
      });
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
      void list.refresh();
    }
  }

  async function retryResumes(
    group: RetryGroup,
    options?: { scope?: RecheckScope },
  ) {
    if (busy !== null) return;
    const scope = options?.scope ?? "all";
    setBusy(group);
    const requests = new Map<number, string>();
    const errors: string[] = [];
    try {
      // Resolve all pages before changing any rows. Explicit ticks are local,
      // while Select all spans the filter with the unchecked jobs removed.
      const collect = (rows: readonly ShortlistedRow[]) => {
        for (const row of rows) {
          if (selecting && !isSelected(selection, row.id)) continue;
          if (retryGroup(row) !== group || !row.resume?.failedAt) continue;
          if (group === "postings") {
            if (scope === "unverified" && !isUnverifiedPostingRetry(row))
              continue;
            if (scope === "settled" && !isSettledPostingRetry(row)) continue;
          }
          requests.set(row.id, row.resume.failedAt);
        }
      };
      if (selecting && !selection.all) collect(list.rows);
      else {
        let cursor: string | null = null;
        do {
          const page: ShortlistedPage = await window.nestor.resumes.run(
            "list_shortlisted",
            {
              ...filter,
              sort,
              cursor,
              limit: 200,
            },
          );
          collect(page.rows);
          cursor = page.nextCursor;
        } while (cursor !== null);
      }
      for (const [jobId, expectedFailedAt] of requests) {
        try {
          await window.nestor.resumes.run("rewrite_resume", {
            jobId,
            expectedFailedAt,
          });
        } catch (error) {
          errors.push(describeError(error));
        }
      }
      if (selecting)
        setSelection((current) =>
          current === selection ? NO_SELECTION : current,
        );
      const started = requests.size - errors.length;
      showToast({
        title: started
          ? `${group === "postings" ? "Rechecking" : "Retrying"} ${plural(started, "job")}`
          : "No jobs restarted",
        ...(errors.length
          ? {
              tone: "warning",
              description: `${errors.length} couldn’t restart. ${errors[0]}`,
            }
          : {}),
      });
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
      void list.refresh();
    }
  }

  return { rewriteSelected, retryResumes };
}
