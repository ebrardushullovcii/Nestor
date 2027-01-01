import type { JobHideOwner, JobRow, JobStage } from "@nestor/contracts";
import { toIso } from "../../shared/to-iso";
import { fromWorkModeMask } from "./job-list-filter";

export const ROW_COLUMNS = `j.id, j.stage, j.stage_at, j.stage_note, j.hide_owner, j.title, j.company, j.location,
  j.work_modes, j.salary_text, j.fit_score, j.fit_summary, j.fit_short, j.fit_stale, j.posted_at,
  j.found_at, j.found_by, j.source_label, j.source_count`;

export type RowRecord = {
  current_score?: number;
  fresh_at?: number;
  id: number;
  stage: JobStage;
  stage_at: number;
  stage_note: string | null;
  hide_owner: JobHideOwner | null;
  title: string;
  company: string;
  location: string;
  work_modes: number;
  salary_text: string | null;
  fit_score: number;
  fit_summary: string | null;
  fit_short: string | null;
  fit_stale: number;
  previous_fit_score?: number | null;
  posted_at: number;
  found_at: number;
  found_by: string | null;
  source_label: string;
  source_count: number;
};

export function toRow(record: RowRecord, hideDeferred = false): JobRow {
  return {
    id: record.id,
    stage: record.stage,
    stageChangedAt: toIso(record.stage_at),
    stageNote: record.stage_note,
    ...(record.hide_owner ? { hideOwner: record.hide_owner } : {}),
    title: record.title,
    company: record.company,
    location: record.location,
    workModes: fromWorkModeMask(record.work_modes),
    salaryText: record.salary_text,
    fitScore: record.fit_score >= 0 ? record.fit_score : null,
    fitSummary: record.fit_summary,
    fitShort: record.fit_short,
    ...(record.previous_fit_score != null
      ? { previousFitScore: record.previous_fit_score }
      : {}),
    // Ordinary lists retain the fit band until a deferred row is opened.
    // Saved review never queues a refresh, so show the same "Earlier score"
    // as the detail pane there. Locked and retired scores stay unchanged.
    fitStale:
      record.stage === "shortlisted" ||
      record.stage === "resume" ||
      record.stage === "applied"
        ? false
        : hideDeferred
          ? record.fit_stale !== 0 &&
            record.fit_stale !== 3 &&
            record.fit_stale !== 4
          : record.fit_stale !== 0 && record.fit_stale !== 3,
    postedAt: record.posted_at > 0 ? toIso(record.posted_at) : null,
    foundAt: toIso(record.found_at),
    searchId: record.found_by,
    sourceLabel: record.source_label,
    sourceCount: record.source_count,
  };
}
