/**
 * The shared pieces of every Job Finder list screen (Find jobs, Shortlisted,
 * Applications, Needs you): one list and details layout, one row, one
 * selection model, the same keys, and lists that stay current through
 * `jobs:changed` events from the job store.
 */
export {
  isMacPlatform,
  modShortcut,
} from "@renderer/components/workspace/platform";
export {
  cleanDescription,
  getCleanedDescription,
} from "@renderer/lib/job-description";
export { CountFigure } from "./count-figure";
export { countText, countWords } from "./count-text";
export { EmptyPane, besideList, type BesideList } from "./empty-pane";
export { Fit } from "./fit";
export {
  STAGE_LABEL,
  describeAge,
  describeDay,
  describeEmployerPacing,
  describeFit,
  describeFullDay,
  describeScoredAt,
  describeWhere,
  describeWorkModes,
  formatCount,
  plural,
  type FitLevel,
} from "./job-format";
export {
  LIST_DETAIL_REGION_ID,
  ListDetailLayout,
  isStackedLayout,
  useListDetailRegionId,
} from "./list-detail-layout";
export { ListPane } from "./list-pane";
export { ListReadError, readErrorText } from "./list-read-error";
export {
  ActiveFilter,
  EmployerFilter,
  FilterGroup,
  FilterOption,
  ListFilters,
  ListSearch,
  ListSort,
  ListSummary,
  ListTools,
} from "./list-tools";
export { ListRowCheck } from "./list-row-check";
export { LIST_ROW_SELECT_PAD_CLASS, ListRowFrame } from "./list-row-frame";
export { listRowPlacement, type ListRowState } from "./list-row-placement";
export { useRowPress } from "./list-row-press";
export { ListRowSkeleton } from "./list-row-skeleton";
export { prepareListRowTransition } from "./list-row-transition";
export {
  NO_SELECTION,
  SELECTING,
  allLoadedSelected,
  clearSelected,
  countSelected,
  isSelected,
  isSelecting,
  selectAll,
  stepSelectAll,
  toSelectionInput,
  toggleSelection,
  type ListSelection,
} from "./list-selection";
export { DetailSheetBack, useDetailSheet } from "./use-detail-sheet";
export { prefetchJobDetails, useJobDetail } from "./use-job-detail";
export { useJobList } from "./use-job-list";
export { useListKeys, type ListKeys } from "./use-list-keys";
export { useSelectAllCount } from "./use-select-all-count";
export { useStoreList } from "./use-store-list";
