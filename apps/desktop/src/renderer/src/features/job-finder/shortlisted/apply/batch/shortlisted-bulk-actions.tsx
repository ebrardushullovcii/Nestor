import type {
  ResumeCommandInput,
  ShortlistedPage,
  ShortlistedRow,
} from "@nestor/contracts";
import { useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { isSelected, type ListSelection } from "../../../lists";
import { plural } from "../../../shared/triage-format";

import { describeError } from "../../resume/notices/resume-command-error";
import type { ShortlistedSort, Tab } from "../../list/use-shortlist-tab";

/**
 * A rough AI cost for writing resumes again, from measured usage on the
 * default model (about $0.003 to write one, up to about $0.01 when the
 * posting is read again first). An estimate, never a quote.
 */
function formatRewriteCost(count: number): string {
  const low = count * 0.003;
  const high = count * 0.01;
  const usd = (value: number) =>
    value < 0.01 ? "<$0.01" : `$${value.toFixed(2)}`;
  return low === high ? usd(low) : `${usd(low)}–${usd(high)}`;
}

function describeAggressiveApproval(total: number, aggressive: number): string {
  const drafts =
    aggressive === 1
      ? `${total === 1 ? "This is" : "1 of these is"} an Aggressive draft. Its proposed assumptions stretch your experience, and approving here skips reading it.`
      : `${aggressive.toLocaleString()} of these are Aggressive drafts. Their proposed assumptions stretch your experience, and approving here skips reading them one by one.`;
  return `${drafts} Apply sends each approved draft exactly as it is now. A draft that changes before approval finishes is left for you to review.`;
}

interface BulkRewriteResult {
  requested: number;
  started: number;
  errors: string[];
}

/**
 * Restarts resume generation for ticked Shortlisted jobs that have a written
 * draft or a plain failure (leaving posting-check failures on Recheck).
 */
interface RunBulkRewriteSelectedInput {
  selection: ListSelection;
  rows: readonly ShortlistedRow[];
  filter: Omit<
    ResumeCommandInput<"list_shortlisted">,
    "sort" | "cursor" | "limit"
  >;
  sort: ShortlistedSort;
  isPlainFailure: (row: ShortlistedRow) => boolean;
}

export async function runBulkRewriteSelected(
  options: RunBulkRewriteSelectedInput,
): Promise<BulkRewriteResult> {
  const { selection, rows, filter, sort, isPlainFailure } = options;
  const requests = new Map<number, string | undefined>();
  const errors: string[] = [];

  const collect = (pageRows: readonly ShortlistedRow[]) => {
    for (const row of pageRows) {
      if (!isSelected(selection, row.id)) continue;
      if (row.resume?.state === "ready") requests.set(row.id, undefined);
      else if (isPlainFailure(row) && row.resume?.failedAt)
        requests.set(row.id, row.resume.failedAt);
    }
  };

  if (!selection.all) collect(rows);
  else {
    let cursor: string | null = null;
    do {
      const page: ShortlistedPage = await window.nestor.resumes.run(
        "list_shortlisted",
        { ...filter, sort, cursor, limit: 200 },
      );
      collect(page.rows);
      cursor = page.nextCursor;
    } while (cursor !== null);
  }

  for (const [jobId, expectedFailedAt] of requests) {
    try {
      await window.nestor.resumes.run("rewrite_resume", {
        jobId,
        ...(expectedFailedAt ? { expectedFailedAt } : {}),
      });
    } catch (error) {
      errors.push(describeError(error));
    }
  }

  return {
    requested: requests.size,
    started: requests.size - errors.length,
    errors,
  };
}

interface ShortlistedBulkConfirmActionsProps {
  tab: Tab;
  busy: string | null;
  counting: boolean;
  readySelected: number;
  aggressiveSelected: number;
  rewritableSelected: number;
  onConfirmRewrite: () => void;
  onConfirmApproveAll: () => void;
}

/**
 * Confirmation-gated bulk selection actions for Shortlisted › To review:
 * - Write again N (rewrites written drafts & plain failures at their current level)
 * - Approve all N (approves selected drafts including Aggressive after confirm)
 */
export function ShortlistedBulkConfirmActions({
  tab,
  busy,
  counting,
  readySelected,
  aggressiveSelected,
  rewritableSelected,
  onConfirmRewrite,
  onConfirmApproveAll,
}: ShortlistedBulkConfirmActionsProps) {
  const [confirmRewrite, setConfirmRewrite] = useState(false);
  const [confirmBulkAggressive, setConfirmBulkAggressive] = useState(false);

  if (tab !== "shortlisted") return null;

  const totalApprove = readySelected + aggressiveSelected;

  return (
    <>
      {rewritableSelected > 0 ? (
        <>
          <Button
            aria-label={`Write ${plural(rewritableSelected, "selected resume", "selected resumes")} again`}
            disabled={busy !== null || counting}
            onClick={() => setConfirmRewrite(true)}
            pending={busy === "rewrite"}
            size="toolbar"
            variant="soft"
          >
            {`Write again ${counting ? "" : rewritableSelected.toLocaleString()}`.trim()}
          </Button>
          <Dialog
            description={`Each resume is written again with the current system at its own level. This replaces the current draft and clears its approval, so Aggressive drafts need approving again. Estimated AI cost: about ${formatRewriteCost(rewritableSelected)}. Failed posting checks are not included; use Recheck for those.`}
            footer={
              <>
                <Button
                  onClick={() => setConfirmRewrite(false)}
                  size="toolbar"
                  type="button"
                  variant="ghost"
                >
                  Cancel
                </Button>
                <Button
                  onClick={() => {
                    setConfirmRewrite(false);
                    onConfirmRewrite();
                  }}
                  size="toolbar"
                  type="button"
                >
                  {`Write ${rewritableSelected.toLocaleString()} again`}
                </Button>
              </>
            }
            onClose={() => setConfirmRewrite(false)}
            open={confirmRewrite}
            size="sm"
            title={`Write ${plural(rewritableSelected, "resume", "resumes")} again?`}
          />
        </>
      ) : null}
      {aggressiveSelected > 0 ? (
        <>
          <Button
            aria-label={`Approve ${totalApprove.toLocaleString()} selected, including ${aggressiveSelected.toLocaleString()} Aggressive`}
            disabled={busy !== null || counting}
            onClick={() => setConfirmBulkAggressive(true)}
            size="toolbar"
            variant="soft"
          >
            {`Approve all ${counting ? "" : totalApprove.toLocaleString()}`.trim()}
          </Button>
          <Dialog
            description={describeAggressiveApproval(
              totalApprove,
              aggressiveSelected,
            )}
            footer={
              <>
                <Button
                  onClick={() => setConfirmBulkAggressive(false)}
                  size="toolbar"
                  type="button"
                  variant="ghost"
                >
                  Cancel
                </Button>
                <Button
                  onClick={() => {
                    setConfirmBulkAggressive(false);
                    onConfirmApproveAll();
                  }}
                  size="toolbar"
                  type="button"
                >
                  {`Approve ${plural(totalApprove, "resume", "resumes")}`}
                </Button>
              </>
            }
            onClose={() => setConfirmBulkAggressive(false)}
            open={confirmBulkAggressive}
            size="sm"
            title={
              totalApprove === 1
                ? "Approve this resume without reviewing it?"
                : `Approve ${totalApprove.toLocaleString()} resumes without reviewing each?`
            }
          />
        </>
      ) : null}
    </>
  );
}
