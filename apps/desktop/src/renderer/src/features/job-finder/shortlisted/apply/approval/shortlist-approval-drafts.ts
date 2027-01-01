import type { ShortlistedPage } from "@nestor/contracts";
import { isSelected } from "../../../lists";
import { describeError } from "../../resume/notices/resume-command-error";
import type { ApprovalResult } from "./shortlist-approval-outcome";
import type { ShortlistActionState } from "../../shortlist-screen-model";

type SelectedWork = Pick<
  ShortlistActionState,
  "selection" | "tab" | "filter" | "sort"
>;
type RecordedDrafts = Pick<
  ApprovalResult,
  "titles" | "failures" | "skippedAggressive"
>;

async function readFilteredDrafts(
  { selection, filter, sort }: SelectedWork,
  result: RecordedDrafts,
  includeAggressive: boolean,
) {
  const ids: number[] = [];
  const pendingAggressive: number[] = [];
  // Resolve the selection before any approval moves rows or changes a cursor.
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
    for (const row of page.rows) {
      if (!isSelected(selection, row.id) || row.resume?.state !== "ready")
        continue;
      if (row.resume.level === "aggressive" && !includeAggressive) {
        result.skippedAggressive += 1;
        continue;
      }
      (row.resume.level === "aggressive" ? pendingAggressive : ids).push(
        row.id,
      );
      result.titles.set(row.id, row.title);
    }
    cursor = page.nextCursor;
  } while (cursor !== null);
  return { ids, pendingAggressive };
}

async function readTickedDrafts(
  { selection, tab }: SelectedWork,
  result: RecordedDrafts,
  includeAggressive: boolean,
) {
  const ids: number[] = [];
  const aggressiveVersions = new Map<number, string>();
  for (const id of selection.ids) {
    try {
      const candidate = await window.nestor.resumes.run("get_resume", {
        jobId: id,
      });
      if (candidate.job.stage !== tab || candidate.resume?.state !== "ready")
        continue;
      if (candidate.resume.level === "aggressive") {
        if (!includeAggressive) {
          result.skippedAggressive += 1;
          continue;
        }
        aggressiveVersions.set(id, candidate.resume.updatedAt);
      }
      ids.push(id);
      result.titles.set(id, candidate.job.title);
    } catch (error) {
      result.failures.set(id, describeError(error));
    }
  }
  return { ids, aggressiveVersions };
}

export async function collectSelectedApprovals(
  selection: SelectedWork,
  result: RecordedDrafts,
  includeAggressive: boolean,
) {
  if (!selection.selection.all)
    return readTickedDrafts(selection, result, includeAggressive);
  const { ids, pendingAggressive } = await readFilteredDrafts(
    selection,
    result,
    includeAggressive,
  );
  // Select-all pages carry no draft version. Read each Aggressive draft once
  // so the approval names the version confirmed now.
  const aggressiveVersions = new Map<number, string>();
  for (const id of pendingAggressive) {
    try {
      const candidate = await window.nestor.resumes.run("get_resume", {
        jobId: id,
      });
      if (
        candidate.resume?.state === "ready" &&
        candidate.resume.level === "aggressive"
      ) {
        ids.push(id);
        aggressiveVersions.set(id, candidate.resume.updatedAt);
      }
    } catch (error) {
      result.failures.set(id, describeError(error));
    }
  }
  return { ids, aggressiveVersions };
}

interface ApprovalDrafts {
  ids: number[];
  aggressiveVersions: Map<number, string>;
  ticked: boolean;
  activeId: number | null;
  view: ShortlistActionState["view"];
}

export async function approveDrafts(
  { ids, aggressiveVersions, ticked, activeId, view }: ApprovalDrafts,
  { approved, failures }: ApprovalResult,
) {
  for (const id of ids) {
    try {
      // Keep a conflict or a failed PDF local to this job. Flush just before
      // approval, including edits made during a long batch.
      await view.flush({ ids: [id] });
      const expectedUpdatedAt =
        !ticked && id === activeId
          ? view.latestUpdatedAt(id)
          : aggressiveVersions.get(id);
      await window.nestor.resumes.run("approve_resume", {
        jobId: id,
        ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
      });
      approved.push(id);
    } catch (error) {
      if (!ticked) throw error;
      failures.set(id, describeError(error));
    }
  }
}
