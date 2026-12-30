import {
  TRACKER_QUIET_DAYS,
  type TrackerFilter,
  type TrackerSort,
} from "@nestor/contracts";

export const QUIET_DAYS = TRACKER_QUIET_DAYS;

export type FilterState = TrackerFilter & { sort: TrackerSort };

export const NO_FILTER: FilterState = {
  statuses: [],
  tag: null,
  company: null,
  text: "",
  due: false,
  quietForDays: null,
  archived: false,
  sort: "recent",
};
