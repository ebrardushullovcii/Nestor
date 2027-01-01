import type { ShortlistedRow } from "@nestor/contracts";
import type { ListSelection } from "../lists/selection/list-selection";
import type { RecheckScope } from "./apply/shortlist-retry";
import type {
  useShortlistTab,
  Tab,
  ShortlistedSort,
} from "./list/use-shortlist-tab";
import type { useResume } from "./resume/use-resume";

type ShortlistTab = ReturnType<typeof useShortlistTab>;

export type ShortlistBusyAction =
  | "rewrite"
  | "approve"
  | "approve_apply"
  | "apply"
  | "move"
  | "failures"
  | "postings"
  | null;

export interface LinkedShortlistRow {
  id: number;
  stage: Tab;
}

export interface SettledShortlistRow {
  row: ShortlistedRow;
  stage: Tab;
  /** Where the row stood: before this row id, or at this index. */
  beforeId: number | null;
  index: number;
}

export interface ShortlistActionState {
  tabs: Record<Tab, ShortlistTab>;
  list: ShortlistTab["list"];
  activeId: number | null;
  displayedJobId: number | null;
  view: ReturnType<typeof useResume>;
  selection: ListSelection;
  tab: Tab;
  text: string;
  filter: ShortlistTab["filter"];
  sort: ShortlistedSort;
  busy: ShortlistBusyAction;
}

export interface ShortlistRecheck {
  scope: RecheckScope;
  count: number;
  unverified: number;
  excluded: number;
}

export interface ShortlistApproveOptions {
  queueApply?: boolean;
  selected?: boolean;
  /** Bulk approval checks the exact Aggressive draft version read after confirmation. */
  includeAggressive?: boolean;
}

export type ShortlistApplyScope = "open" | "selected" | "all" | "page";

export interface ShortlistApplyOptions {
  skipEmployersWithOpenNeedsYou?: boolean;
  namedJobId?: number;
}
