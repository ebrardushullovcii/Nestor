import { type TrackerRow } from "@nestor/contracts";
import { type BesideList } from "../lists";

export type ApplicationDetailProps = {
  jobId: number | null;
  /** The selected row already has the title while its full record loads. */
  rows?: readonly TrackerRow[];
  firstRead?: boolean;
  /** Explicit region id when rendered outside `ListDetailLayout` (e.g. board sheet). */
  id?: string;
  /** Stacked under a sheet: closes the sheet back to the list. */
  onBack?: () => void;
  /**
   * Draw the shared detail frame (bordered panel, header over a scrolling
   * body), as Find jobs, Shortlisted and Needs you do. Off inside the
   * board's sheet, which is that frame already.
   */
  framed?: boolean;
  /** The list beside it: with nothing in it, there is nothing to pick. */
  list?: BesideList;
  /** Filters Applications to every record for this employer. */
  onFilterCompany?: ((company: string) => void) | undefined;
};
