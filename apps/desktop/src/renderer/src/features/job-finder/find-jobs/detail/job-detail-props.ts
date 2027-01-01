import type { JobDetail, JobRow, TriageStage } from "@nestor/contracts";
import { type BesideList } from "../../lists";
import type { TriageAction } from "../fit/triage-actions";

export interface JobDetailPaneProps {
  sourceIds?: readonly string[] | undefined;
  reviewText?: string | undefined;
  onRescore?: (id: number) => void;
  onShowInList?: (() => void) | undefined;
  /** Filters the Find jobs list to all roles from this employer. */
  onFilterCompany?: ((company: string) => void) | undefined;
  /** Hides all roles matching the current stage from this employer (with Undo). */
  onHideCompany?: ((company: string) => void) | undefined;
  /** Called with the rendered detail's job id so the list highlight flips in the same frame. */
  onDisplayedJobIdChange?: ((id: number | null) => void) | undefined;
  /** Called when a fresh job detail loads so the list row reflects live fit scores in place. */
  onLoadedJob?: ((job: JobDetail) => void) | undefined;
  /** Row summary for `jobId` so a background re-sort never flashes a removed job beside a new row. */
  fallbackRow?: JobRow | null | undefined;
  /** Checks whether a previously shown job id is still present in the visible list. */
  isRowInList?: ((id: number) => boolean) | undefined;
  jobId: number | null;
  stage: TriageStage;
  actions: readonly TriageAction[];
  onMove: (to: TriageStage) => void;
  /** The list is still loading: no "pick a job" while a job is on its way. */
  listLoading?: boolean;
  /** Stacked under a sheet: closes the sheet back to the list. */
  onBack?: () => void;
  /**
   * Rows are ticked: the bulk bar's "Shortlist 3" is the filled action, so
   * this job's own move steps down to outline.
   */
  bulkActive?: boolean;
  /** The list beside it: with nothing in it, there is nothing to pick. */
  list?: BesideList;
  /** The screen's first list read is still under way. */
  firstRead?: boolean;
}
